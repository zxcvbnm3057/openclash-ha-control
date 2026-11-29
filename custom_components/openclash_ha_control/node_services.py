"""Response services for the bundled node card."""

from urllib.parse import unquote, urlsplit

import voluptuous as vol
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError

from .api import BridgeError
from .const import DOMAIN

SERVICES = ("get_latency_service", "api_call_service")


def register_services(hass):
    async def execute(call):
        entries = hass.data.get(DOMAIN, {})
        entry_id = call.data.get("entry_id")
        if entry_id is None and len(entries) == 1:
            entry_id = next(iter(entries))
        coordinator = entries.get(entry_id)
        if coordinator is None:
            raise HomeAssistantError("Specify a loaded OpenClash entry_id")
        try:
            if call.service == "get_latency_service":
                node, url, timeout = (call.data[key] for key in ("node", "url", "timeout"))
                parsed = urlsplit(url)
                if (not node or len(node.encode()) > 512 or any(ord(c) < 32 or ord(c) == 127 for c in node)
                        or parsed.scheme not in ("http", "https") or not parsed.hostname
                        or parsed.username is not None or parsed.password is not None
                        or parsed.fragment or '\\' in url
                        or len(url) > 2048 or any(ord(c) <= 32 or ord(c) == 127 for c in url)):
                    raise HomeAssistantError("Invalid latency parameters")
                async with coordinator.latency_limit:
                    return await coordinator.client.request("/delay", control=True,
                                                            data={"node": node, "url": url, "timeout": timeout})
            endpoint = call.data["api_endpoint"]
            if endpoint == "configs":
                return {"response": await coordinator.client.request("/configs")}
            if endpoint == "providers/proxies":
                return {"response": await coordinator.client.request("/providers/proxies")}
            if endpoint == "proxies" or endpoint.startswith("proxies/"):
                result = await coordinator.client.request("/proxies")
                if endpoint == "proxies":
                    return {"response": result}
                name = unquote(endpoint[len("proxies/"):], errors="strict")
                node = result.get("proxies", {}).get(name)
                if not isinstance(node, dict):
                    raise HomeAssistantError("Proxy group unavailable")
                return {"response": node}
            raise HomeAssistantError("Unsupported read endpoint")
        except (BridgeError, ValueError) as err:
            raise HomeAssistantError(str(err)) from None

    schemas = {
        "get_latency_service": {vol.Required("node"): str, vol.Required("url"): str,
                                vol.Required("timeout"): vol.All(int, vol.Range(min=1, max=5000))},
        "api_call_service": {vol.Required("api_endpoint"): str,
                             vol.Optional("api_method", default="GET"): vol.In(["GET"])},
    }
    for service, fields in schemas.items():
        if not hass.services.has_service(DOMAIN, service):
            hass.services.async_register(DOMAIN, service, execute,
                                         schema=vol.Schema({vol.Optional("entry_id"): str, **fields}),
                                         supports_response=SupportsResponse.ONLY)
