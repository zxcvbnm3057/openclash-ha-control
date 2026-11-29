"""Shared status polling and completion-aware operations."""

import asyncio
from datetime import timedelta
import logging
import re
import time

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import BridgeError
from .const import DOMAIN, OPERATION_TIMEOUT, POLL_SECONDS, QUOTA_SECONDS
from .quota import select_quota
from .plans import active_plan, parse_mapping, plan_target

_LOGGER = logging.getLogger(__name__)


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
        self.subscriptions = []
        self.quota_result = {"subscriptions": []}
        self.quota_fetch_ok = False
        self.providers = {}
        self.active_subscription = None
        self.proxies = {}
        self.mode = None
        self.nodes_ok = False
        self.latency_limit = asyncio.Semaphore(4)

    async def _async_update_data(self):
        async with self.fetch_lock:
            try:
                status = await self.client.request("/status")
                if (status.get("service_state") not in ("starting", "stopping", "running", "stopped", "error", "unknown")
                        or type(status.get("openclash_running")) not in (bool, type(None))
                        or type(status.get("mihomo_available")) is not bool):
                    raise BridgeError("Invalid bridge status")
            except BridgeError as err:
                raise UpdateFailed(str(err)) from None
            if time.monotonic() - self.quota_checked >= QUOTA_SECONDS:
                self.quota_checked = time.monotonic()
                try:
                    result = await self.client.request("/quota/all")
                    self.quota_result = result
                    records = result.get("subscriptions")
                    if not isinstance(records, list):
                        raise ValueError("Invalid subscription collection")
                    self.subscriptions = [{"id": item["id"], "name": item.get("name") if isinstance(item.get("name"), str) else item["id"]}
                                          for item in records
                                          if isinstance(item, dict) and isinstance(item.get("id"), str)]
                    self.quota_fetch_ok = True
                except (BridgeError, ValueError) as err:
                    self.quota_fetch_ok = False
                    self.quota_ok = False
                    _LOGGER.warning("OpenClash quota update failed: %s", err)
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
                if self.entry.options.get("main_group"):
                    try:
                        provider_data = await self.client.request("/providers/proxies")
                        self.providers = provider_data.get("providers", {})
                        if not isinstance(self.providers, dict):
                            self.providers = {}
                    except BridgeError:
                        self.providers = {}
            except BridgeError:
                self.nodes_ok = False
            self.active_subscription = None
            try:
                mapping = parse_mapping(self.entry.options.get("plan_mapping", "{}"))
                if self.nodes_ok:
                    self.active_subscription = active_plan(self.entry.options.get("main_group", ""), mapping, self.proxies, self.providers)
                if not self.active_subscription:
                    raise ValueError("Current node has no unambiguous subscription mapping")
                self.quota = select_quota(self.quota_result, self.active_subscription,
                                          self.entry.options.get("zero_total_unlimited", False))
                self.quota_ok = self.quota_fetch_ok
            except (ValueError, TypeError):
                self.quota = {}
                self.quota_ok = False
            return {"status": status, "quota": self.quota}

    async def async_select_plan(self, subscription):
        try:
            mapping = parse_mapping(self.entry.options.get("plan_mapping", "{}"))
            main_group = self.entry.options.get("main_group", "")
            await self.async_request_refresh()
            if not self.last_update_success or not self.nodes_ok or subscription not in mapping:
                raise ValueError("Plan unavailable")
            target = plan_target(mapping[subscription], self.proxies.get(main_group, {}), self.proxies, self.providers)
            if target is None:
                raise ValueError("Mapped group or provider node is not a main Selector member")
            await self.async_node_command("/select", {"group": main_group, "name": target})
            if not self.last_update_success or self.active_subscription != subscription or not self.quota_ok:
                raise ValueError("Cannot confirm active subscription")
        except (ValueError, TypeError) as err:
            raise HomeAssistantError(str(err)) from None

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
                    if action == "refresh" and not self.quota_ok:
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
