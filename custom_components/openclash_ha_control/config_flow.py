"""Connect without authentication or pair a per-router RSA identity."""

import json
import secrets

import probatio
from homeassistant import config_entries
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import BridgeAuthError, BridgeClient, BridgeError, normalize_url
from .auth import generate_key_pair, key_store, load_private_key
from .const import AUTH_JWT, AUTH_NONE, CONF_AUTH_MODE, CONF_KEY_REF, CONF_URL, DOMAIN


class OpenClashConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    @staticmethod
    def async_get_options_flow(config_entry):
        return OpenClashOptionsFlow()

    async def async_step_user(self, user_input=None):
        errors = {}
        if user_input is not None:
            try:
                self._url = normalize_url(user_input[CONF_URL])
                self._auth_mode = user_input[CONF_AUTH_MODE]
            except ValueError:
                errors[CONF_URL] = "invalid_url"
            else:
                await self.async_set_unique_id(self._url)
                self._abort_if_unique_id_configured()
                if self._auth_mode == AUTH_NONE:
                    client = BridgeClient(self.hass, async_get_clientsession(self.hass), self._url)
                    try:
                        await self._async_validate(client)
                    except BridgeAuthError:
                        errors["base"] = "invalid_auth"
                    except BridgeError:
                        errors["base"] = "cannot_connect"
                    else:
                        return self._async_create_connection()
                else:
                    self._private, self._public = await self.hass.async_add_executor_job(generate_key_pair)
                    return await self.async_step_public_key()
        return self.async_show_form(step_id="user", data_schema=probatio.Schema({
            probatio.Required(CONF_URL): str,
            probatio.Required(CONF_AUTH_MODE, default=AUTH_NONE): probatio.In([AUTH_NONE, AUTH_JWT]),
        }), errors=errors)

    async def _async_validate(self, client):
        await client.request("/health")

    def _async_create_connection(self, reference=None):
        self._abort_if_unique_id_configured()
        data = {CONF_URL: self._url, CONF_AUTH_MODE: self._auth_mode}
        if reference is not None:
            data[CONF_KEY_REF] = reference
        return self.async_create_entry(title="OpenClash HA Control", data=data)

    async def async_step_public_key(self, user_input=None):
        errors = {}
        if user_input is not None:
            key = await self.hass.async_add_executor_job(load_private_key, self._private)
            client = BridgeClient(self.hass, async_get_clientsession(self.hass), self._url, key)
            try:
                await self._async_validate(client)
            except BridgeAuthError:
                errors["base"] = "invalid_auth"
            except BridgeError:
                errors["base"] = "cannot_connect"
            else:
                self._abort_if_unique_id_configured()
                reference = secrets.token_hex(16)
                store = key_store(self.hass, reference)
                try:
                    await store.async_save({"private_key": self._private})
                except Exception:
                    errors["base"] = "cannot_store"
                else:
                    return self._async_create_connection(reference)
        return self.async_show_form(step_id="public_key", data_schema=probatio.Schema({}), errors=errors,
                                    description_placeholders={"public_key": self._public, "url": self._url})


class OpenClashOptionsFlow(config_entries.OptionsFlow):
    async def async_step_init(self, user_input=None):
        errors = {}
        if user_input is None:
            options = self.config_entry.options
            suggested = {**options, "source_mapping": json.dumps(options.get("source_mapping", {}))}
        else:
            suggested = user_input
            try:
                mapping = json.loads(user_input.get("source_mapping", "{}") or "{}")
                if not isinstance(mapping, dict) or any(
                        not isinstance(k, str) or not k.strip() or not isinstance(v, str) or not v.strip()
                        for k, v in mapping.items()):
                    raise ValueError("Invalid source mapping")
            except (ValueError, TypeError):
                errors["source_mapping"] = "invalid_source_mapping"
            else:
                return self.async_create_entry(title="", data={
                    "main_group": user_input.get("main_group", "").strip(),
                    "zero_total_unlimited": user_input.get("zero_total_unlimited", False),
                    "source_mapping": mapping,
                })
        schema = probatio.Schema({
            probatio.Optional("zero_total_unlimited", default=False): bool,
            probatio.Optional("main_group"): str,
            probatio.Optional("source_mapping"): str,
        })
        return self.async_show_form(step_id="init", errors=errors,
                                    data_schema=self.add_suggested_values_to_schema(schema, suggested))
