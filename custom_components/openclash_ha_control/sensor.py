"""Service and HA-selected subscription telemetry."""

from datetime import datetime, timezone
import math

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from .entity import OpenClashEntity

QUOTA_FIELDS = ("upload", "download", "used", "total", "remaining", "remaining_percent", "expire", "updated_at")


async def async_setup_entry(hass, entry, async_add_entities):
    coordinator = hass.data[entry.domain][entry.entry_id]
    async_add_entities([OpenClashSensor(coordinator, "service_state")]
                       + [OpenClashSensor(coordinator, field) for field in QUOTA_FIELDS])


class OpenClashSensor(OpenClashEntity, SensorEntity):
    entity_domain = "sensor"

    def __init__(self, coordinator, field):
        super().__init__(coordinator, field if field == "service_state" else f"quota_{field}", field.replace("_", " ").capitalize())
        self.field = field
        if field in ("expire", "updated_at"):
            self._attr_device_class = SensorDeviceClass.TIMESTAMP
        elif field in QUOTA_FIELDS:
            self._attr_native_unit_of_measurement = "%" if field == "remaining_percent" else "B"
            self._attr_state_class = SensorStateClass.MEASUREMENT
            if field != "remaining_percent":
                self._attr_device_class = SensorDeviceClass.DATA_SIZE

    @property
    def available(self):
        if self.field == "service_state":
            return super().available
        value = self.coordinator.quota.get(self.field)
        valid = type(value) in (int, float) and math.isfinite(value) and value >= 0
        if self.field in ("expire", "updated_at"):
            valid = valid and 0 < value < 253402300800
        if self.field in ("remaining", "remaining_percent"):
            valid = valid and self.coordinator.quota.get("quota_type") == "limited"
        return (super().available and self.coordinator.quota_ok
                and self.coordinator.quota.get("available") is True and valid)

    @property
    def native_value(self):
        if self.field == "service_state":
            return self.coordinator.service_state
        value = self.coordinator.quota.get(self.field)
        if self.field in ("expire", "updated_at"):
            if type(value) not in (int, float) or not 0 < value < 253402300800:
                return None
            return datetime.fromtimestamp(value, timezone.utc)
        return value

    @property
    def extra_state_attributes(self):
        if self.field == "service_state":
            return super().extra_state_attributes
        quota = self.coordinator.quota
        return {key: quota.get(key) for key in ("id", "name", "quota_type", "available", "stale", "updated_at", "last_attempt_at", "last_error")}
