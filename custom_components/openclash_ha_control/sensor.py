"""Service and automatically attributed subscription telemetry."""

from datetime import datetime, timezone
import math

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from .entity import OpenClashEntity
from .select import groups, group_key

QUOTA_FIELDS = ("upload", "download", "used", "total", "remaining", "remaining_percent", "expire", "updated_at")


async def async_setup_entry(hass, entry, async_add_entities):
    coordinator = hass.data[entry.domain][entry.entry_id]
    async_add_entities([OpenClashSensor(coordinator, "service_state")]
                       + [OpenClashSensor(coordinator, field) for field in QUOTA_FIELDS])
    known = set()

    def discover():
        additions = set(groups(coordinator)) - known
        known.update(additions)
        async_add_entities([GroupSensor(coordinator, name, latency)
                            for name in additions for latency in (False, True)])

    discover()
    entry.async_on_unload(coordinator.async_add_listener(discover))


class GroupSensor(OpenClashEntity, SensorEntity):
    entity_domain = "sensor"

    def __init__(self, coordinator, group, latency):
        super().__init__(coordinator, f"group_{group_key(group)}_{'latency' if latency else 'current'}",
                         f"{group} {'latency' if latency else 'current member'}")
        self.group, self.latency = group, latency
        if latency:
            self._attr_native_unit_of_measurement = "ms"
            self._attr_state_class = SensorStateClass.MEASUREMENT

    @property
    def available(self):
        return (super().available and self.coordinator.nodes_ok
                and self.group in groups(self.coordinator) and self.native_value is not None)

    @property
    def native_value(self):
        current = groups(self.coordinator).get(self.group, {}).get("now")
        if not self.latency:
            return current
        history = self.coordinator.proxies.get(current, {}).get("history", [])
        value = history[-1].get("delay") if isinstance(history, list) and history and isinstance(history[-1], dict) else None
        return value if type(value) in (float, int) and math.isfinite(value) and value > 0 else None

    @property
    def extra_state_attributes(self):
        node = groups(self.coordinator).get(self.group, {})
        return {"entry_id": self.coordinator.entry.entry_id, "group_name": self.group,
                "type": node.get("type"), "options": node.get("all", []), "current": node.get("now")}


class OpenClashSensor(OpenClashEntity, SensorEntity):
    entity_domain = "sensor"

    def __init__(self, coordinator, field):
        super().__init__(coordinator, field if field == "service_state" else f"quota_{field}", field.replace("_", " ").capitalize())
        self.field = field
        self._attr_icon = {
            "upload": "mdi:upload-network",
            "download": "mdi:download-network",
            "used": "mdi:database-arrow-up",
            "total": "mdi:database",
            "remaining": "mdi:database-check",
            "remaining_percent": "mdi:chart-donut",
            "service_state": "mdi:router-network",
        }.get(field)
        if field in ("expire", "updated_at"):
            self._attr_device_class = SensorDeviceClass.TIMESTAMP
        elif field in QUOTA_FIELDS:
            self._attr_native_unit_of_measurement = "%" if field == "remaining_percent" else "B"
            self._attr_suggested_display_precision = 2
            self._attr_state_class = SensorStateClass.MEASUREMENT
            if field != "remaining_percent":
                self._attr_device_class = SensorDeviceClass.DATA_SIZE
                self._attr_suggested_unit_of_measurement = "GiB"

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
            return {**super().extra_state_attributes,
                    "main_group": self.coordinator.main_group,
                    "attribution_error": self.coordinator.attribution_error,
                    "providers": list(self.coordinator.providers),
                    "nodes_available": self.coordinator.nodes_ok,
                    "proxies": self.coordinator.proxies if self.coordinator.nodes_ok else {},
                    "provider_nodes": self.coordinator.providers if self.coordinator.nodes_ok else {},
                    "subscription_sources": [
                        {"id": record.get("id"), "name": record.get("name")}
                        for record in self.coordinator.quota_result.get("subscriptions", [])
                        if isinstance(record, dict)]}
        quota = self.coordinator.quota
        return {**{key: quota.get(key) for key in ("id", "name", "quota_type", "available", "stale", "updated_at", "last_attempt_at", "last_error")},
                "active_subscription": self.coordinator.active_subscription,
                "main_group": self.coordinator.main_group,
                "attribution_error": self.coordinator.attribution_error}
