"""Switch tracks runtime; commands wait for confirmed completion."""

from homeassistant.components.switch import SwitchEntity
from .entity import OpenClashEntity


async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([OpenClashSwitch(hass.data[entry.domain][entry.entry_id], "openclash", "OpenClash")])


class OpenClashSwitch(OpenClashEntity, SwitchEntity):
    entity_domain = "switch"

    @property
    def available(self):
        return super().available and isinstance(self.status.get("openclash_running"), bool)

    @property
    def is_on(self):
        return self.status.get("openclash_running")

    @property
    def icon(self):
        return "mdi:lan-connect" if self.is_on else "mdi:lan-disconnect"

    async def async_turn_on(self, **kwargs):
        await self.coordinator.async_command("start")

    async def async_turn_off(self, **kwargs):
        await self.coordinator.async_command("stop")
