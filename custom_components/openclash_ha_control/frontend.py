"""Serve the cards shipped with the integration."""

import logging
from pathlib import Path

from homeassistant.components.http import StaticPathConfig
from homeassistant.components.lovelace.const import LOVELACE_DATA
from homeassistant.components.lovelace.resources import ResourceStorageCollection

from .const import VERSION

_LOGGER = logging.getLogger(__name__)
URL = "/openclash_ha_control"


async def async_setup_frontend(hass):
    if not hass.data.get("openclash_ha_control_frontend"):
        if hass.http is None:
            _LOGGER.warning("HTTP unavailable; OpenClash cards could not be registered")
            return
        await hass.http.async_register_static_paths([
            StaticPathConfig(URL, str(Path(__file__).parent / "frontend"), False)])
        hass.data["openclash_ha_control_frontend"] = True
    url = f"{URL}/proxy-node-card.js?v={VERSION}"
    lovelace = hass.data.get(LOVELACE_DATA)
    if lovelace is None or not isinstance(lovelace.resources, ResourceStorageCollection):
        _LOGGER.warning("Add module resource %s in Lovelace", url)
        return
    resources = lovelace.resources
    await resources.async_get_info()
    if not any(item["url"] == url for item in resources.async_items()):
        await resources.async_create_item({"res_type": "module", "url": url})
