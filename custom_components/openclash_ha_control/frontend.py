"""Serve the cards shipped with the integration."""

import logging
from pathlib import Path

from homeassistant.components.http import StaticPathConfig

from .const import VERSION

_LOGGER = logging.getLogger(__name__)
URL = "/openclash_ha_control"


async def async_setup_frontend(hass):
    if not hass.data.get("openclash_ha_control_frontend"):
        if not getattr(hass, "http", None):
            _LOGGER.warning("HTTP unavailable; OpenClash cards could not be registered")
            return
        await hass.http.async_register_static_paths([
            StaticPathConfig(URL, str(Path(__file__).parent / "frontend"), False)])
        hass.data["openclash_ha_control_frontend"] = True
    try:
        lovelace = hass.data.get("lovelace")
        resources = getattr(lovelace, "resources", None)
        if resources is None and isinstance(lovelace, dict):
            resources = lovelace.get("resources")
        if resources is None or not hasattr(resources, "async_create_item"):
            raise ValueError("Manual Lovelace resources required")
        await resources.async_get_info()
        for card in ("openclash-control-card", "proxy-node-card"):
            url = f"{URL}/{card}.js?v={VERSION}"
            if not any(item.get("url") == url for item in resources.async_items()):
                await resources.async_create_item({"res_type": "module", "url": url})
    except Exception:
        _LOGGER.warning("Add module resources %s/openclash-control-card.js?v=%s and %s/proxy-node-card.js?v=%s in Lovelace", URL, VERSION, URL, VERSION)
