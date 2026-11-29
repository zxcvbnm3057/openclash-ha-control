"""Mihomo mode and dynamically discovered writable groups."""

from hashlib import sha256

from homeassistant.components.select import SelectEntity
from homeassistant.exceptions import HomeAssistantError

from .entity import OpenClashEntity
from .plans import parse_mapping


def groups(coordinator):
    return {name: node for name, node in coordinator.proxies.items()
            if isinstance(node.get("all"), list)
            and all(isinstance(item, str) for item in node["all"])
            and isinstance(node.get("now"), str)}


def group_key(name):
    return sha256(name.encode()).hexdigest()[:24]


async def async_setup_entry(hass, entry, async_add_entities):
    coordinator = hass.data[entry.domain][entry.entry_id]
    known = set()
    async_add_entities([OpenClashSelect(coordinator), SubscriptionSelect(coordinator)])

    def discover():
        additions = [name for name, node in groups(coordinator).items()
                     if node.get("type") == "Selector" and name not in known]
        known.update(additions)
        async_add_entities([OpenClashSelect(coordinator, name) for name in additions])

    discover()
    entry.async_on_unload(coordinator.async_add_listener(discover))


class SubscriptionSelect(OpenClashEntity, SelectEntity):
    entity_domain = "select"

    def __init__(self, coordinator):
        super().__init__(coordinator, "subscription", "Subscription plan")

    @property
    def available(self):
        return super().available and self.coordinator.nodes_ok and bool(self.options)

    @property
    def options(self):
        try:
            mapping = parse_mapping(self.coordinator.entry.options.get("plan_mapping", "{}"))
        except (ValueError, TypeError):
            return []
        return [item["id"] for item in self.coordinator.subscriptions if item["id"] in mapping]

    @property
    def current_option(self):
        return self.coordinator.active_subscription

    @property
    def extra_state_attributes(self):
        try:
            mapping = parse_mapping(self.coordinator.entry.options.get("plan_mapping", "{}"))
        except (ValueError, TypeError):
            mapping = {}
        return {"entry_id": self.coordinator.entry.entry_id,
                "subscriptions": self.coordinator.subscriptions,
                "main_group": self.coordinator.entry.options.get("main_group", ""),
                "plan_mapping": mapping}

    async def async_select_option(self, option):
        if option not in self.options:
            raise HomeAssistantError("Subscription unavailable")
        await self.coordinator.async_select_plan(option)


class OpenClashSelect(OpenClashEntity, SelectEntity):
    entity_domain = "select"

    def __init__(self, coordinator, group=None):
        super().__init__(coordinator, "mode" if group is None else f"group_{group_key(group)}",
                         "Mode" if group is None else group)
        self.group = group

    @property
    def available(self):
        return (super().available and self.coordinator.nodes_ok
                and (self.group is None or groups(self.coordinator).get(self.group, {}).get("type") == "Selector"))

    @property
    def options(self):
        return (["rule", "global", "direct"] if self.group is None
                else groups(self.coordinator).get(self.group, {}).get("all", []))

    @property
    def current_option(self):
        return (self.coordinator.mode if self.group is None
                else groups(self.coordinator).get(self.group, {}).get("now"))

    @property
    def extra_state_attributes(self):
        node = groups(self.coordinator).get(self.group, {})
        return {"entry_id": self.coordinator.entry.entry_id, "group_name": self.group,
                "type": node.get("type"), "options": self.options, "current": self.current_option}

    async def async_select_option(self, option):
        if not self.available or option not in self.options:
            raise HomeAssistantError("Group unavailable or invalid option")
        await self.coordinator.async_node_command(
            "/mode" if self.group is None else "/select",
            {"mode": option} if self.group is None else {"group": self.group, "name": option})
