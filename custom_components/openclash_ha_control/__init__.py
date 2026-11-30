"""OpenClash integration lifecycle and completion-aware services."""

import probatio
from homeassistant.exceptions import ConfigEntryError, ConfigEntryNotReady, HomeAssistantError
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import BridgeClient
from .auth import key_store, load_private_key
from .const import AUTH_JWT, AUTH_NONE, CONF_AUTH_MODE, CONF_KEY_REF, CONF_URL, DOMAIN, PLATFORMS
from .coordinator import OpenClashCoordinator, quota_store


async def async_setup_entry(hass, entry):
    key = None
    mode = entry.data.get(CONF_AUTH_MODE, AUTH_JWT)
    if mode not in (AUTH_NONE, AUTH_JWT):
        raise ConfigEntryError("Unsupported authentication mode; remove and add the integration again")
    if mode == AUTH_JWT:
        reference = entry.data.get(CONF_KEY_REF)
        if not reference:
            raise ConfigEntryError("Signing key missing; remove and add the integration again")
        stored = await key_store(hass, reference).async_load()
        if not stored or "private_key" not in stored:
            raise ConfigEntryError("Signing key missing; remove and add the integration again")
        try:
            key = await hass.async_add_executor_job(load_private_key, stored["private_key"])
        except (ValueError, TypeError):
            raise ConfigEntryError("Signing key invalid; remove and add the integration again") from None
    client = BridgeClient(hass, async_get_clientsession(hass), entry.data[CONF_URL], key)
    coordinator = OpenClashCoordinator(hass, entry, client)
    try:
        await coordinator.async_config_entry_first_refresh()
    except ConfigEntryNotReady:
        if not coordinator.quota_ok:
            raise
    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = coordinator
    from .node_services import register_services
    from .frontend import async_setup_frontend
    register_services(hass)
    await async_setup_frontend(hass)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(async_update_options))

    def handler(action):
        async def execute(call):
            entries = hass.data.get(DOMAIN, {})
            entry_id = call.data.get("entry_id")
            if entry_id is None and len(entries) == 1:
                entry_id = next(iter(entries))
            if entry_id not in entries:
                raise HomeAssistantError("Specify a loaded OpenClash config entry_id")
            await entries[entry_id].async_command(action)
        return execute

    for service in ("start", "stop", "refresh"):
        if not hass.services.has_service(DOMAIN, service):
            hass.services.async_register(DOMAIN, service, handler(service),
                                         schema=probatio.Schema({probatio.Optional("entry_id"): str}))
    return True


async def async_update_options(hass, entry):
    coordinator = hass.data[DOMAIN][entry.entry_id]
    coordinator.quota_checked = 0
    await coordinator.async_request_refresh()


async def async_unload_entry(hass, entry):
    coordinator = hass.data[DOMAIN][entry.entry_id]
    if coordinator.command_lock.locked() or (coordinator.command_task is not None and not coordinator.command_task.done()):
        return False
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    hass.data[DOMAIN].pop(entry.entry_id)
    if not hass.data[DOMAIN]:
        for service in ("start", "stop", "refresh", "get_latency_service", "api_call_service"):
            hass.services.async_remove(DOMAIN, service)
    return True


async def async_remove_entry(hass, entry):
    await quota_store(hass, entry.entry_id).async_remove()
    # Unload/restart must retain the key. Only removing the entry deletes it.
    if reference := entry.data.get(CONF_KEY_REF):
        await key_store(hass, reference).async_remove()
