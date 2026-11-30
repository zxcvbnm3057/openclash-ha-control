"""Shared status polling and completion-aware operations."""

import asyncio
from datetime import timedelta
import logging
import re
import time

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import BridgeError
from .const import DOMAIN, OPERATION_TIMEOUT, POLL_SECONDS, QUOTA_SECONDS
from .quota import select_quota
from .plans import attribution, infer_main_group

_LOGGER = logging.getLogger(__name__)


def quota_store(hass, entry_id):
    return Store(hass, 1, f"{DOMAIN}.quota.{entry_id}", private=True)


class OpenClashCoordinator(DataUpdateCoordinator):
    def __init__(self, hass, entry, client):
        super().__init__(hass, _LOGGER, name=DOMAIN, config_entry=entry,
                         update_interval=timedelta(seconds=POLL_SECONDS))
        self.client = client
        self.entry = entry
        self.command_lock = asyncio.Lock()
        self.fetch_lock = asyncio.Lock()
        self.operation = None
        self.operation_id = None
        self.command_task = None
        self.command_action = None
        self.quota = {}
        self.quota_ok = False
        self.quota_checked = 0.0
        self.quota_result = {"subscriptions": []}
        self.quota_fetch_ok = False
        self.providers = {}
        self.active_subscription = None
        self.main_group = None
        self.attribution_error = None
        self.proxies = {}
        self.mode = None
        self.nodes_ok = False
        self.latency_limit = asyncio.Semaphore(4)
        self.quota_store = quota_store(hass, entry.entry_id)
        self.quota_cache_loaded = False
        self.last_quota = None

    async def _async_load_quota_cache(self):
        if self.quota_cache_loaded:
            return
        self.quota_cache_loaded = True
        try:
            cached = await self.quota_store.async_load()
        except (HomeAssistantError, OSError, ValueError, TypeError) as err:
            _LOGGER.warning("OpenClash quota cache load failed: %s", err)
            return
        if not isinstance(cached, dict) or not isinstance(cached.get("quota"), dict):
            return
        quota = cached["quota"]
        if quota.get("available") is not True or not isinstance(cached.get("active_subscription"), str):
            return
        self.last_quota = cached

    def _use_cached_quota(self, reason):
        if self.last_quota is None:
            return False
        self.quota = {**self.last_quota["quota"], "cached": True, "stale": True}
        self.quota_ok = True
        self.active_subscription = self.last_quota["active_subscription"]
        self.attribution_error = reason
        return True

    async def _async_save_quota_cache(self):
        if self.quota.get("available") is not True:
            return
        snapshot = {"quota": self.quota, "active_subscription": self.active_subscription}
        if snapshot == self.last_quota:
            return
        self.last_quota = snapshot
        try:
            await self.quota_store.async_save(snapshot)
        except (HomeAssistantError, OSError, ValueError, TypeError) as err:
            _LOGGER.warning("OpenClash quota cache save failed: %s", err)

    async def _async_update_data(self):
        async with self.fetch_lock:
            await self._async_load_quota_cache()
            try:
                status = await self.client.request("/status")
                if (status.get("service_state") not in ("starting", "stopping", "running", "stopped", "error", "unknown")
                        or type(status.get("openclash_running")) not in (bool, type(None))
                        or type(status.get("mihomo_available")) is not bool):
                    raise BridgeError("Invalid bridge status")
            except BridgeError as err:
                self.nodes_ok = False
                self.quota_checked = 0
                self._use_cached_quota("bridge_disconnected_using_cached_quota")
                raise UpdateFailed(str(err)) from None
            if time.monotonic() - self.quota_checked >= QUOTA_SECONDS:
                self.quota_checked = time.monotonic()
                try:
                    result = await self.client.request("/quota/all")
                    records = result.get("subscriptions")
                    if not isinstance(records, list):
                        raise ValueError("Invalid subscription collection")
                    self.quota_result = result
                    self.quota_fetch_ok = True
                except (BridgeError, ValueError) as err:
                    self.quota_fetch_ok = False
                    self.quota_ok = False
                    _LOGGER.warning("OpenClash quota update failed: %s", err)
            if status.get("openclash_running") is False or not status["mihomo_available"]:
                self.nodes_ok = False
                if not self._use_cached_quota("mihomo_disconnected_using_cached_quota"):
                    self.quota = {}
                    self.quota_ok = False
                return {"status": status, "quota": self.quota}
            providers_failed = False
            try:
                proxies, configs = await asyncio.gather(
                    self.client.request("/proxies"), self.client.request("/configs"))
                if (not isinstance(proxies.get("proxies"), dict)
                        or configs.get("mode") not in ("rule", "global", "direct")):
                    raise BridgeError("Invalid node response")
                self.proxies = {name: node for name, node in proxies["proxies"].items()
                                if isinstance(name, str) and isinstance(node, dict)}
                self.mode = configs["mode"]
                self.nodes_ok = True
                self.main_group = (self.entry.options.get("main_group", "").strip()
                                   or infer_main_group(self.proxies, self.mode))
                if self.mode == "direct":
                    if not self._use_cached_quota("direct_mode_using_cached_quota"):
                        self.active_subscription = None
                        self.quota = {}
                        self.quota_ok = False
                        self.attribution_error = "direct_mode_no_cached_quota"
                    return {"status": status, "quota": self.quota}
                try:
                    provider_data = await self.client.request("/providers/proxies")
                    self.providers = provider_data.get("providers")
                    if not isinstance(self.providers, dict):
                        raise BridgeError("Invalid provider response")
                except BridgeError as err:
                    providers_failed = True
                    self.providers = {}
                    _LOGGER.warning("OpenClash provider update failed: %s", err)
            except BridgeError as err:
                self.nodes_ok = False
                _LOGGER.warning("OpenClash node update failed: %s", err)
            self.active_subscription = None
            try:
                if self.nodes_ok and self.quota_fetch_ok:
                    self.active_subscription, reason = attribution(
                        self.main_group, self.quota_result, self.proxies, self.providers,
                        self.entry.options.get("source_mapping", {}))
                    if not self.active_subscription and self.main_group:
                        raise ValueError(reason)
                if not self.active_subscription:
                    raise ValueError("Cannot infer main Selector; specify main_group in integration options"
                                     if not self.main_group else
                                     "Current node has no unambiguous subscription source")
                self.quota = select_quota(self.quota_result, self.active_subscription,
                                          self.entry.options.get("zero_total_unlimited", False))
                if (self.quota.get("available") is not True and self.last_quota is not None
                        and self.last_quota["active_subscription"] == self.active_subscription
                        and self._use_cached_quota("quota_refresh_failed_using_cached_quota")):
                    return {"status": status, "quota": self.quota}
                self.quota["cached"] = False
                self.quota_ok = self.quota_fetch_ok
                self.attribution_error = None
                await self._async_save_quota_cache()
            except (ValueError, TypeError) as err:
                if self.attribution_error != str(err):
                    _LOGGER.warning("OpenClash quota attribution failed: %s", err)
                self.attribution_error = str(err)
                if not ((not self.nodes_ok or not self.quota_fetch_ok or providers_failed
                         or self.quota_result.get("discovery_error"))
                        and self._use_cached_quota(str(err))):
                    self.quota = {}
                    self.quota_ok = False
            return {"status": status, "quota": self.quota}

    async def async_node_command(self, path, data):
        try:
            result = await self.client.request(path, control=True, data=data)
            await self.async_request_refresh()
            return result
        except BridgeError as err:
            raise HomeAssistantError(str(err)) from None

    @property
    def service_state(self):
        return self.operation or (self.data or {}).get("status", {}).get("service_state")

    async def async_command(self, action):
        if action not in ("start", "stop", "refresh"):
            raise HomeAssistantError("Unsupported OpenClash operation")
        task = getattr(self, "command_task", None)
        if task is not None and not task.done():
            if self.command_action != action:
                raise HomeAssistantError("An opposing OpenClash operation is already in progress")
            await asyncio.shield(task)
            return
        self.command_action = action
        self.command_task = asyncio.create_task(self._async_execute_command(action))
        await asyncio.shield(self.command_task)

    async def _async_execute_command(self, action):
        if self.command_lock.locked():
            raise HomeAssistantError("An OpenClash operation is already in progress")
        async with self.command_lock:
            self.operation = {"start": "starting", "stop": "stopping"}.get(action)
            self.operation_id = None
            self.async_update_listeners()
            try:
                async with asyncio.timeout(OPERATION_TIMEOUT):
                    result = await self.client.request("/quota/refresh" if action == "refresh" else f"/{action}", control=True)
                    operation_id = result.get("operation_id")
                    if not isinstance(operation_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", operation_id):
                        raise BridgeError("Invalid operation response")
                    self.operation_id = operation_id
                    self.async_update_listeners()
                    while result.get("state") in ("pending", "running"):
                        await asyncio.sleep(5)
                        await self.async_refresh()
                        result = await self.client.request(f"/operations/{operation_id}")
                    if result.get("state") != "succeeded":
                        raise BridgeError("Bridge operation failed")
                    self.quota_checked = 0
                    await self.async_refresh()
                    if not self.last_update_success:
                        raise BridgeError("Cannot confirm final bridge status")
                    if action == "refresh" and (not self.quota_ok or self.quota.get("stale")):
                        raise BridgeError("Cannot retrieve refreshed quota")
                    if action in ("start", "stop"):
                        desired = action == "start"
                        status = self.data["status"]
                        if status.get("openclash_running") is not desired or status.get("enabled") is not desired:
                            raise BridgeError("Bridge did not reach the requested state")
            except (BridgeError, TimeoutError):
                raise HomeAssistantError("OpenClash operation failed or timed out; check router status before retrying") from None
            finally:
                self.operation = None
                self.async_update_listeners()
