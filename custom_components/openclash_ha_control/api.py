"""Bounded HTTP transport; never include responses or credentials in errors."""

import asyncio
from urllib.parse import urlsplit, urlunsplit

import aiohttp

from .auth import sign_token


class BridgeError(Exception):
    """Safe bridge failure."""


class BridgeAuthError(BridgeError):
    """Public key not accepted."""


def normalize_url(value):
    if not isinstance(value, str) or any(ord(c) < 33 for c in value):
        raise ValueError("Invalid URL")
    parsed = urlsplit(value)
    if (parsed.scheme not in ("http", "https") or not parsed.hostname
            or parsed.username is not None or parsed.password is not None
            or parsed.query or parsed.fragment):
        raise ValueError("Invalid URL")
    port = parsed.port
    host = parsed.hostname.lower()
    host = f"[{host}]" if ":" in host else host
    if port and port != (443 if parsed.scheme == "https" else 80):
        host += f":{port}"
    return urlunsplit((parsed.scheme, host, parsed.path.rstrip("/"), "", ""))


class BridgeClient:
    def __init__(self, hass, session, url, key=None):
        self.hass, self.session, self.url, self.key = hass, session, normalize_url(url), key

    async def request(self, path, *, control=False, data=None):
        headers = {}
        if self.key is not None:
            token = await self.hass.async_add_executor_job(sign_token, self.key, "control" if control else "read")
            headers["Authorization"] = f"Bearer {token}"
        try:
            async with self.session.request(
                "POST" if control else "GET", self.url + path,
                headers=headers, **({"json": data} if data is not None else {}),
                timeout=aiohttp.ClientTimeout(total=10), allow_redirects=False,
            ) as response:
                if response.status in (401, 403):
                    raise BridgeAuthError("Bridge authentication rejected")
                if not 200 <= response.status < 300:
                    raise BridgeError(f"Bridge HTTP {response.status}")
                data = await response.json()
                if not isinstance(data, dict):
                    raise BridgeError("Invalid bridge response")
                return data
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
            raise BridgeError("Bridge request failed") from None
