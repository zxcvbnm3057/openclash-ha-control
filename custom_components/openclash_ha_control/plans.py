"""Explicit quota provenance; ambiguous or unavailable mappings fail closed."""

import json


def parse_mapping(value):
    def unique(pairs):
        result = {}
        for key, item in pairs:
            if key in result:
                raise ValueError("Duplicate plan mapping key")
            result[key] = item
        return result
    mapping = json.loads(value, object_pairs_hook=unique) if isinstance(value, str) else value
    if not isinstance(mapping, dict) or len(mapping) > 64:
        raise ValueError("Plan mapping must be a JSON object")
    for key, item in mapping.items():
        if (not isinstance(key, str) or not key or not isinstance(item, dict)
                or set(item) - {"group", "provider"} or not item
                or any(not isinstance(name, str) or not name or len(name.encode()) > 512
                       or any(ord(c) < 32 or ord(c) == 127 for c in name) for name in item.values())):
            raise ValueError("Each subscription ID must map to a group and/or provider")
    return mapping


def active_plan(main_group, mapping, proxies, providers):
    main = proxies.get(main_group, {})
    if main.get("type") != "Selector" or not isinstance(main.get("all"), list):
        return None
    current = main.get("now")
    if not isinstance(current, str) or current not in main["all"]:
        return None
    matches = set()
    for subscription, item in mapping.items():
        if item.get("group") == current and isinstance(proxies.get(current, {}).get("all"), list):
            matches.add(subscription)
        provider = providers.get(item.get("provider"), {})
        if not isinstance(provider, dict) or not isinstance(provider.get("proxies", []), list):
            continue
        if current not in proxies or not isinstance(proxies[current].get("all"), list):
            if any(node.get("name") == current for node in provider.get("proxies", []) if isinstance(node, dict)):
                matches.add(subscription)
    return next(iter(matches)) if len(matches) == 1 else None


def plan_target(item, main, proxies, providers):
    """Choose only a validated direct member of the main Selector."""
    if main.get("type") != "Selector" or not isinstance(main.get("all"), list):
        return None
    group = item.get("group")
    if group in main["all"] and isinstance(proxies.get(group, {}).get("all"), list):
        return group
    provider = providers.get(item.get("provider"), {})
    if not isinstance(provider, dict) or not isinstance(provider.get("proxies", []), list):
        return None
    members = {node.get("name") for node in provider.get("proxies", []) if isinstance(node, dict)}
    candidates = [name for name in main["all"] if name in members
                  and not isinstance(proxies.get(name, {}).get("all"), list)]
    return main.get("now") if main.get("now") in candidates else next(iter(candidates), None)
