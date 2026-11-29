"""Pure HA subscription selection and quota policy."""

MAX_BYTES = 9007199254740991


def calculate_quota(record, zero_total_unlimited=False):
    """Validate exact raw bytes and derive HA telemetry without mutating cache."""
    result = dict(record)
    for field in ("used", "remaining", "remaining_percent", "quota_type"):
        result.pop(field, None)
    values = [record.get(field) for field in ("upload", "download", "total")]
    if any(type(value) is not int or not 0 <= value <= MAX_BYTES for value in values):
        raise ValueError("Invalid quota bytes")
    upload, download, total = values
    used = upload + download
    if used > MAX_BYTES:
        raise ValueError("Quota usage overflow")
    expire = record.get("expire")
    if expire is not None and (type(expire) is not int or not 0 <= expire <= MAX_BYTES):
        raise ValueError("Invalid quota expiry")
    result.update(used=used, remaining=None, remaining_percent=None,
                  expire=expire or None,
                  quota_type="limited" if total > 0 else "unlimited" if zero_total_unlimited else "unknown")
    if total > 0:
        result["remaining"] = max(total - used, 0)
        result["remaining_percent"] = result["remaining"] / total * 100
    return result


def select_quota(collection, subscription_id="", zero_total_unlimited=False):
    """Select an exact HA identity or a sole record; never guess among sources."""
    records = collection.get("subscriptions")
    if not isinstance(records, list) or any(not isinstance(item, dict) for item in records):
        raise ValueError("Invalid subscription collection")
    matches = [item for item in records if item.get("id") == subscription_id] if subscription_id else records
    if len(matches) != 1:
        raise ValueError("Quota unavailable: select a subscription ID in Home Assistant" if not subscription_id
                         else "Selected subscription is unavailable")
    record = matches[0]
    if record.get("available") is not True:
        return {key: value for key, value in record.items()
                if key not in ("used", "remaining", "remaining_percent", "quota_type")}
    return calculate_quota(record, zero_total_unlimited)
