"""Actual runtime and API availability."""

from homeassistant.components.binary_sensor import BinarySensorEntity
from .entity import OpenClashEntity


async def async_setup_entry(hass, entry, async_add_entities):
    coordinator = hass.data[entry.domain][entry.entry_id]
    async_add_entities([OpenClashBinary(coordinator, "running", "Running", "openclash_running"),
                        OpenClashBinary(coordinator, "api", "Mihomo API", "mihomo_available"),
                        OpenClashBinary(coordinator, "quota_stale", "Quota stale", None)])


class OpenClashBinary(OpenClashEntity, BinarySensorEntity):
    entity_domain = "binary_sensor"

    def __init__(self, coordinator, key, name, field):
        super().__init__(coordinator, key, name)
        self.field = field

    @property
    def available(self):
        if self.field is None:
            return super().available and self.coordinator.quota_ok
        return super().available and isinstance(self.status.get(self.field), bool)

    @property
    def is_on(self):
        if self.field is None:
            quota = self.coordinator.quota
            return quota.get("stale") is not False or quota.get("available") is not True
        return self.status.get(self.field)
