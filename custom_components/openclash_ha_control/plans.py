"""Resolve observed node provenance without choosing a subscription."""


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
    main = proxies.get(main_group, {})
    if not isinstance(main, dict) or main.get("type") != "Selector":
        return None
    current = main_group
    visited = set()
    while current not in visited:
        visited.add(current)
        node = proxies.get(current)
        if not isinstance(node, dict):
            return None
        if "all" not in node:
            if node.get("type") in (None, "Direct", "Reject", "RejectDrop", "Pass"):
                return None
            break
        members = node.get("all")
        selected = node.get("now")
        if (node.get("type") not in ("Selector", "URLTest", "Fallback")
                or not isinstance(members, list) or not isinstance(selected, str)
                or selected not in members):
            return None
        current = selected
    else:
        return None
    owners = [name for name, provider in providers.items()
              if isinstance(provider, dict) and isinstance(provider.get("proxies"), list)
              and any(isinstance(node, dict) and node.get("name") == current
                      for node in provider["proxies"])]
    if len(owners) != 1:
        return None
    records = collection.get("subscriptions")
    if (collection.get("discovery_error") or not isinstance(records, list)
            or any(not isinstance(record, dict) for record in records)):
        return None
    matches = [record for record in records if record.get("name") == owners[0]]
    if len(matches) != 1:
        return None
    identity = matches[0].get("id")
    return identity if isinstance(identity, str) and identity else None
