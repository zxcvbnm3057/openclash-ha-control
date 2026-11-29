"""Behavior tests; run in an existing HA environment, not the Node-only workspace.

python -m unittest discover -s tests -p ha-integration_unittest.py
Requires Home Assistant and its dependencies. No router or external network needed.
"""

import asyncio
import base64
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding
from homeassistant.exceptions import HomeAssistantError
from custom_components.openclash_ha_control.api import (
    BridgeAuthError, BridgeClient, BridgeError, normalize_url,
)
from custom_components.openclash_ha_control.auth import generate_key_pair, load_private_key, sign_token
from custom_components.openclash_ha_control.coordinator import OpenClashCoordinator
from custom_components.openclash_ha_control.config_flow import OpenClashConfigFlow
from custom_components.openclash_ha_control import async_remove_entry, async_setup_entry


class SigningTests(unittest.TestCase):
    def test_token_verifies_with_generated_public_key(self):
        private, public = generate_key_pair()
        key = load_private_key(private)
        with patch('custom_components.openclash_ha_control.auth.time.time', return_value=1234567890):
            first = sign_token(key, 'read')
            second = sign_token(key, 'read')
        header, payload, signature = first.split('.')
        decode = lambda part: base64.urlsafe_b64decode(part + '=' * (-len(part) % 4))
        self.assertEqual(json.loads(decode(header)), {'alg': 'RS256', 'typ': 'JWT'})
        claims = json.loads(decode(payload))
        self.assertEqual(claims['exp'] - claims['iat'], 60)
        self.assertEqual(claims['nbf'], claims['iat'])
        self.assertEqual(claims['scope'], 'read')
        self.assertEqual(claims['aud'], 'openclash-ha-bridge')
        self.assertEqual(claims['iss'], 'openclash-ha-control')
        self.assertNotEqual(first, second)
        key.public_key().verify(decode(signature), f'{header}.{payload}'.encode(), padding.PKCS1v15(), hashes.SHA256())
        self.assertIn('BEGIN PUBLIC KEY', public)
        with self.assertRaises(ValueError):
            sign_token(key, 'admin')

    def test_url_canonicalization_and_rejection(self):
        self.assertEqual(normalize_url('HTTP://ROUTER:80/cgi-bin/api/api/'), 'http://router/cgi-bin/api/api')
        self.assertEqual(normalize_url('https://[::1]:443/api'), 'https://[::1]/api')
        for url in ('file:///router', 'http://user:secret@router', 'http://router/?a=b', 'http://router/#x', 'http://router:bad', 'http://router/\n'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                normalize_url(url)


class TransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_public_key_step_only_persists_after_successful_confirmation(self):
        flow = OpenClashConfigFlow()
        flow.hass = MagicMock()
        flow.hass.async_add_executor_job = AsyncMock(return_value=object())
        flow._url = 'http://router/api'
        flow._private = 'private-pem'
        flow._public = 'public-pem'
        flow._auth_mode = 'jwt'
        flow._abort_if_unique_id_configured = MagicMock()
        flow.async_show_form = MagicMock(return_value={'type': 'form'})
        flow.async_create_entry = MagicMock(return_value={'type': 'create_entry'})
        store = SimpleNamespace(async_save=AsyncMock())
        prefix = 'custom_components.openclash_ha_control.config_flow.'
        with patch(prefix + 'key_store', return_value=store), patch(prefix + 'async_get_clientsession'), patch(prefix + 'BridgeClient') as client:
            await flow.async_step_public_key()
            store.async_save.assert_not_awaited()
            client.return_value.request = AsyncMock(side_effect=BridgeAuthError('rejected'))
            await flow.async_step_public_key({})
            store.async_save.assert_not_awaited()
            client.return_value.request = AsyncMock(return_value={'ok': True})
            await flow.async_step_public_key({})
            store.async_save.assert_awaited_once_with({'private_key': 'private-pem'})
        saved = flow.async_create_entry.call_args.kwargs['data']
        self.assertEqual(set(saved), {'url', 'key_ref', 'auth_mode'})
        self.assertEqual(saved['auth_mode'], 'jwt')
        self.assertNotIn('private-pem', str(saved))

    async def test_none_flow_validates_selection_without_generating_or_storing_key(self):
        flow = OpenClashConfigFlow()
        flow.hass = MagicMock()
        flow.hass.async_add_executor_job = AsyncMock()
        flow.async_set_unique_id = AsyncMock()
        flow._abort_if_unique_id_configured = MagicMock()
        flow.async_show_form = MagicMock(return_value={'type': 'form'})
        flow.async_create_entry = MagicMock(return_value={'type': 'create_entry'})
        prefix = 'custom_components.openclash_ha_control.config_flow.'
        request = AsyncMock(side_effect=[{'ok': True}, {'subscriptions': [{'id': 'chosen'}]}])
        with patch(prefix + 'key_store') as store, patch(prefix + 'generate_key_pair') as generate, patch(
            prefix + 'async_get_clientsession'
        ), patch(prefix + 'BridgeClient') as client:
            client.return_value.request = request
            await flow.async_step_user({'url': 'http://router/api', 'auth_mode': 'none', 'subscription_id': ' chosen '})
            self.assertEqual([call.args for call in request.call_args_list], [('/health',), ('/quota/all',)])
            self.assertEqual(flow.async_create_entry.call_args.kwargs['data'], {
                'url': 'http://router/api', 'auth_mode': 'none', 'subscription_id': 'chosen'})
            store.assert_not_called()
            generate.assert_not_called()
            flow.hass.async_add_executor_job.assert_not_awaited()
            flow.async_create_entry.reset_mock()
            request.side_effect = BridgeAuthError('rejected')
            await flow.async_step_user({'url': 'http://router/api', 'auth_mode': 'none'})
            self.assertEqual(flow.async_show_form.call_args.kwargs['errors'], {'base': 'invalid_auth'})
            flow.async_create_entry.assert_not_called()
            request.side_effect = [{'ok': True}, {'subscriptions': [{'id': 'other'}]}]
            await flow.async_step_user({'url': 'http://router/api', 'auth_mode': 'none', 'subscription_id': 'chosen'})
            flow.async_create_entry.assert_not_called()
            self.assertEqual(flow.async_show_form.call_args.kwargs['errors'], {'base': 'cannot_connect'})

    async def test_none_transport_never_signs_read_or_control(self):
        response = MagicMock(status=200)
        response.json = AsyncMock(return_value={'ok': True})
        context = MagicMock()
        context.__aenter__ = AsyncMock(return_value=response)
        context.__aexit__ = AsyncMock(return_value=False)
        session = MagicMock()
        session.request.return_value = context
        hass = SimpleNamespace(async_add_executor_job=AsyncMock())
        client = BridgeClient(hass, session, 'http://router/api')
        for control in (False, True):
            await client.request('/health' if not control else '/quota/refresh', control=control)
            self.assertEqual(session.request.call_args.kwargs['headers'], {})
            self.assertEqual(session.request.call_args.args[0], 'POST' if control else 'GET')
        hass.async_add_executor_job.assert_not_awaited()

    async def test_none_lifecycle_does_not_access_key_store(self):
        hass = MagicMock()
        hass.data = {}
        hass.config_entries.async_forward_entry_setups = AsyncMock()
        entry = MagicMock(data={'url': 'http://router/api', 'auth_mode': 'none'}, entry_id='entry')
        prefix = 'custom_components.openclash_ha_control.'
        with patch(prefix + 'key_store') as store, patch(prefix + 'BridgeClient') as client, patch(
            prefix + 'OpenClashCoordinator'
        ) as coordinator, patch(prefix + 'async_get_clientsession'):
            coordinator.return_value.async_config_entry_first_refresh = AsyncMock()
            self.assertTrue(await async_setup_entry(hass, entry))
            self.assertIsNone(client.call_args.args[3])
            await async_remove_entry(hass, entry)
            store.assert_not_called()

    async def test_legacy_jwt_lifecycle_loads_and_removes_reference(self):
        hass = MagicMock()
        hass.data = {}
        hass.async_add_executor_job = AsyncMock(return_value='loaded-key')
        hass.config_entries.async_forward_entry_setups = AsyncMock()
        entry = MagicMock(data={'url': 'http://router/api', 'key_ref': 'reference'}, entry_id='entry')
        store = SimpleNamespace(async_load=AsyncMock(return_value={'private_key': 'pem'}), async_remove=AsyncMock())
        prefix = 'custom_components.openclash_ha_control.'
        with patch(prefix + 'key_store', return_value=store), patch(prefix + 'BridgeClient') as client, patch(
            prefix + 'OpenClashCoordinator'
        ) as coordinator, patch(prefix + 'async_get_clientsession'):
            coordinator.return_value.async_config_entry_first_refresh = AsyncMock()
            await async_setup_entry(hass, entry)
            self.assertEqual(client.call_args.args[3], 'loaded-key')
            store.async_remove.assert_not_awaited()
            await async_remove_entry(hass, entry)
            store.async_remove.assert_awaited_once()

    async def test_auth_error_is_safe_and_redirects_disabled(self):
        response = MagicMock(status=401)
        context = MagicMock()
        context.__aenter__ = AsyncMock(return_value=response)
        context.__aexit__ = AsyncMock(return_value=False)
        session = MagicMock()
        session.request.return_value = context
        hass = SimpleNamespace(async_add_executor_job=AsyncMock(return_value='signed-token'))
        client = BridgeClient(hass, session, 'http://router/api', object())
        with self.assertRaises(BridgeAuthError) as caught:
            await client.request('/health')
        self.assertNotIn('signed-token', str(caught.exception))
        self.assertFalse(session.request.call_args.kwargs['allow_redirects'])
        self.assertEqual(session.request.call_args.kwargs['headers']['Authorization'], 'Bearer signed-token')

    async def test_operation_waits_and_checks_actual_runtime(self):
        coordinator = object.__new__(OpenClashCoordinator)
        coordinator.command_lock = asyncio.Lock()
        coordinator.operation = None
        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=[
            {'operation_id': 'abc', 'state': 'pending'},
            {'operation_id': 'abc', 'state': 'succeeded'},
        ]))
        coordinator.async_update_listeners = MagicMock()
        coordinator.async_refresh = AsyncMock()
        coordinator.last_update_success = True
        coordinator.data = {'status': {'enabled': True, 'openclash_running': True}}
        with patch('custom_components.openclash_ha_control.coordinator.asyncio.sleep', new_callable=AsyncMock) as sleep:
            await coordinator.async_command('start')
            sleep.assert_awaited_once_with(5)
        self.assertIsNone(coordinator.operation)
        self.assertEqual(coordinator.async_refresh.await_count, 2)
        coordinator.client.request = AsyncMock(return_value={'operation_id': 'def', 'state': 'succeeded'})
        with self.assertRaises(HomeAssistantError):
            await coordinator.async_command('stop')

    async def test_failed_status_not_silently_successful(self):
        coordinator = object.__new__(OpenClashCoordinator)
        coordinator.fetch_lock = asyncio.Lock()
        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=BridgeError('Bridge HTTP 503')))
        from homeassistant.helpers.update_coordinator import UpdateFailed
        with self.assertRaises(UpdateFailed):
            await coordinator._async_update_data()

    async def test_duplicate_commands_share_completion_opposite_is_rejected(self):
        coordinator = object.__new__(OpenClashCoordinator)
        release = asyncio.Event()
        entered = asyncio.Event()

        async def execute(action):
            entered.set()
            await release.wait()

        coordinator._async_execute_command = AsyncMock(side_effect=execute)
        first = asyncio.create_task(coordinator.async_command('start'))
        await entered.wait()
        second = asyncio.create_task(coordinator.async_command('start'))
        await asyncio.sleep(0)
        with self.assertRaises(HomeAssistantError):
            await coordinator.async_command('stop')
        self.assertFalse(second.done())
        release.set()
        await asyncio.gather(first, second)
        coordinator._async_execute_command.assert_awaited_once_with('start')

    async def test_quota_failure_warns_retains_cache_and_recovers(self):
        coordinator = object.__new__(OpenClashCoordinator)
        coordinator.fetch_lock = asyncio.Lock()
        coordinator.entry = SimpleNamespace(data={}, options={})
        coordinator.quota_checked = 0
        coordinator.quota_ok = True
        cached = {'available': True, 'used': 123}
        coordinator.quota = cached
        status = {'service_state': 'running', 'openclash_running': True,
                  'mihomo_available': True}
        fresh = {'id': 'stable', 'available': True, 'upload': 123, 'download': 333, 'total': 1000}
        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=[
            status, BridgeError('Bridge HTTP 503'), status, {'subscriptions': [fresh]},
        ]))
        prefix = 'custom_components.openclash_ha_control.coordinator.'
        with patch(prefix + 'time.monotonic', return_value=100), self.assertLogs(
            prefix.rstrip('.'), level='WARNING'
        ) as logs:
            result = await coordinator._async_update_data()
        self.assertFalse(coordinator.quota_ok)
        self.assertIs(result['quota'], cached)
        self.assertEqual(result['status'], status)
        self.assertIn('OpenClash quota update failed: Bridge HTTP 503', logs.output[0])
        with patch(prefix + 'time.monotonic', return_value=161):
            result = await coordinator._async_update_data()
        self.assertTrue(coordinator.quota_ok)
        self.assertEqual(result['quota']['used'], 456)
        self.assertEqual(result['quota']['id'], 'stable')
        self.assertEqual(coordinator.client.request.call_args.args, ('/quota/all',))

    async def test_selection_failure_does_not_disable_status(self):
        coordinator = object.__new__(OpenClashCoordinator)
        coordinator.fetch_lock = asyncio.Lock()
        coordinator.entry = SimpleNamespace(data={}, options={})
        coordinator.quota_checked = 0
        coordinator.quota_ok = True
        coordinator.quota = {}
        status = {'service_state': 'running', 'openclash_running': True,
                  'mihomo_available': True}
        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=[
            status, {'subscriptions': [{'id': 'a'}, {'id': 'b'}]},
        ]))
        with self.assertLogs('custom_components.openclash_ha_control.coordinator', level='WARNING') as logs:
            result = await coordinator._async_update_data()
        self.assertFalse(coordinator.quota_ok)
        self.assertEqual(result['status'], status)
        self.assertIn('select a subscription ID', logs.output[0])


if __name__ == '__main__':
    unittest.main()
