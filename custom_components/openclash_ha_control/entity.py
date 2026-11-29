"""Common device and stable entity identity."""

from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN


class OpenClashEntity(CoordinatorEntity):
    _attr_has_entity_name = True

    def __init__(self, coordinator, key, name):
        super().__init__(coordinator)
        self._attr_unique_id = f"{coordinator.entry.entry_id}_{key}"
        self._attr_name = name
        self.entity_id = f"{self.entity_domain}.openclash_ha_{key}"
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, coordinator.entry.entry_id)},
                                            name="OpenClash HA", manufacturer="OpenClash",
                                            model="HA Bridge")

    @property
    def status(self):
        return (self.coordinator.data or {}).get("status", {})

    @property
    def extra_state_attributes(self):
        return {"service_state": self.coordinator.service_state,
                "operation_id": self.coordinator.operation_id or self.status.get("operation_id"),
                "started_at": self.status.get("started_at"),
                "checked_at": self.status.get("checked_at"),
                "error": self.status.get("error")}
