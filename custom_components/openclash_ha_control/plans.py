"""Resolve observed node provenance without choosing a subscription."""

import unicodedata


def source_name(value):
    name = unicodedata.normalize("NFKC", value).strip().casefold()
    for suffix in (".yaml", ".yml"):
        if name.endswith(suffix):
            return name[:-len(suffix)]
    return name


def attribution(main_group, collection, proxies, providers, source_mapping=None):
    main = proxies.get(main_group)
    if not isinstance(main, dict) or main.get("type") != "Selector":
        return None, "main_selector_not_found"
    records = collection.get("subscriptions")
    if collection.get("discovery_error"):
        return None, "subscription_discovery_failed"
    if not isinstance(records, list) or any(not isinstance(r, dict) for r in records):
        return None, "invalid_subscription_collection"
    if not records:
        return None, "no_subscription_sources"
    current = main_group
    visited = set()
    while current not in visited:
        visited.add(current)
        node = proxies.get(current)
        if not isinstance(node, dict):
            return None, "selected_node_missing"
        if "all" not in node:
            if node.get("type") in (None, "Direct", "Reject", "RejectDrop", "Pass"):
                return None, "selected_node_has_no_subscription"
            break
        if (node.get("type") not in ("Selector", "URLTest", "Fallback")
                or not isinstance(node.get("all"), list)
                or not isinstance(node.get("now"), str)
                or node["now"] not in node["all"]):
            return None, "selected_group_not_attributable"
        current = node["now"]
    else:
        return None, "selected_group_cycle"
    config_sources = collection.get("config_sources", [])
    config_nodes = collection.get("config_nodes", [])
    if (not collection.get("config_error")
            and isinstance(config_sources, list) and len(config_sources) == 1
            and isinstance(config_nodes, list) and current in config_nodes):
        matches = [r for r in records if r.get("id") == config_sources[0]]
        if len(matches) == 1:
            return config_sources[0], None
    owners = [name for name, provider in providers.items()
              if isinstance(provider, dict) and isinstance(provider.get("proxies"), list)
              and any(isinstance(node, dict) and node.get("name") == current
                      for node in provider["proxies"])]
    if not owners:
        if collection.get("config_error"):
            return None, collection["config_error"]
        return None, "node_provider_not_found"
    if len(owners) != 1:
        return None, "node_provider_ambiguous"
    owner = owners[0]
    matches = [r for r in records if r.get("name") == owner]
    if not matches:
        matches = [r for r in records if isinstance(r.get("name"), str)
                   and source_name(r["name"]) == source_name(owner)]
    if len(matches) != 1:
        mapped = (source_mapping or {}).get(owner)
        if mapped:
            matches = [r for r in records if r.get("id") == mapped]
        if len(matches) != 1:
            return None, "provider_source_ambiguous" if matches else "provider_source_not_found"
    identity = matches[0].get("id")
    return (identity, None) if isinstance(identity, str) and identity else (None, "subscription_id_missing")


def infer_main_group(proxies, mode):
    if mode == "direct":
        return None
    if mode == "global":
        node = proxies.get("GLOBAL", {})
        return "GLOBAL" if node.get("type") == "Selector" else None
    selectors = {name for name, node in proxies.items()
                 if name != "GLOBAL" and isinstance(node, dict)
                 and node.get("type") == "Selector"}
    referenced = {member for name, node in proxies.items()
                  if name != "GLOBAL" and isinstance(node, dict)
                  and isinstance(node.get("all"), list)
                  for member in node["all"] if isinstance(member, str)}
    roots = selectors - referenced
    return next(iter(roots)) if len(roots) == 1 else None


def active_plan(main_group, collection, proxies, providers):
    return attribution(main_group, collection, proxies, providers)[0]
