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
from homeassistant.components.sensor import SensorDeviceClass, SensorStateClass
from custom_components.openclash_ha_control.sensor import OpenClashSensor
from custom_components.openclash_ha_control.binary_sensor import OpenClashBinary
from custom_components.openclash_ha_control.switch import OpenClashSwitch
from custom_components.openclash_ha_control.api import (
    BridgeAuthError, BridgeClient, BridgeError, normalize_url,
)
from custom_components.openclash_ha_control.auth import generate_key_pair, load_private_key, sign_token
from custom_components.openclash_ha_control.coordinator import OpenClashCoordinator
from custom_components.openclash_ha_control.config_flow import OpenClashConfigFlow, OpenClashOptionsFlow
from custom_components.openclash_ha_control import async_remove_entry, async_setup_entry
from custom_components.openclash_ha_control.select import OpenClashSelect, async_setup_entry as setup_selects
from custom_components.openclash_ha_control.node_services import register_services
from custom_components.openclash_ha_control.plans import active_plan


def coordinator_for_test():
    coordinator = object.__new__(OpenClashCoordinator)
    coordinator.quota_store = SimpleNamespace(async_load=AsyncMock(return_value=None),
                                              async_save=AsyncMock())
    coordinator.quota_cache_loaded = False
    coordinator.last_quota = None
    coordinator.quota_result = {"subscriptions": []}
    coordinator.main_group = None
    coordinator.attribution_error = None
    return coordinator


class QuotaSensorTests(unittest.TestCase):
    def test_switch_disables_during_local_and_external_transitions(self):
        coordinator = MagicMock()
        coordinator.entry.entry_id = 'entry'
        coordinator.last_update_success = True
        coordinator.data = {'status': {'openclash_running': True}}
        switch = OpenClashSwitch(coordinator, 'openclash', 'OpenClash')
        for state in ('starting', 'stopping'):
            coordinator.service_state = state
            self.assertFalse(switch.available)
            self.assertEqual(switch.icon, 'mdi:progress-clock')
        coordinator.service_state = 'running'
        self.assertTrue(switch.available)
        self.assertTrue(switch.is_on)

    def test_display_defaults_preserve_native_values_and_timestamp_behavior(self):
        coordinator = MagicMock()
        coordinator.entry.entry_id = 'entry'
        coordinator.quota = dict(upload=1610612736, download=0, used=1610612736,
                                 total=3221225472, remaining=1610612736,
                                 remaining_percent=50.12345, expire=1795910400,
                                 updated_at=1795910400)
        for field in ('upload', 'download', 'used', 'total', 'remaining'):
            sensor = OpenClashSensor(coordinator, field)
            self.assertEqual(sensor.native_value, coordinator.quota[field])
            self.assertEqual(sensor.native_unit_of_measurement, 'B')
            self.assertEqual(sensor.suggested_unit_of_measurement, 'GiB')
            self.assertEqual(sensor.suggested_display_precision, 2)
            self.assertEqual(sensor.device_class, SensorDeviceClass.DATA_SIZE)
            self.assertEqual(sensor.state_class, SensorStateClass.MEASUREMENT)
        percent = OpenClashSensor(coordinator, 'remaining_percent')
        self.assertEqual(percent.native_value, 50.12345)
        self.assertEqual(percent.native_unit_of_measurement, '%')
        self.assertEqual(percent.suggested_display_precision, 2)
        for field in ('expire', 'updated_at'):
            sensor = OpenClashSensor(coordinator, field)
            self.assertEqual(sensor.device_class, SensorDeviceClass.TIMESTAMP)
            self.assertEqual(sensor.native_value.timestamp(), coordinator.quota[field])
            self.assertIsNone(sensor.native_unit_of_measurement)
            self.assertIsNone(sensor.suggested_display_precision)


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
        self.assertEqual(normalize_url('HTTP://ROUTER:80/cgi-bin/api/'), 'http://router/cgi-bin/api')
        self.assertEqual(normalize_url('https://[::1]:443/api'), 'https://[::1]/api')
        for url in ('file:///router', 'http://user:secret@router', 'http://router/?a=b', 'http://router/#x', 'http://router:bad', 'http://router/\n'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                normalize_url(url)


class OptionsFlowTests(unittest.IsolatedAsyncioTestCase):
    async def test_erasing_main_selector_clears_the_prefill_on_reopen(self):
        saved = {'main_group': 'Old selector', 'zero_total_unlimited': True,
                 'source_mapping': {'Provider': 'source'}}
        entry = SimpleNamespace(options=saved)
        with patch.object(OpenClashOptionsFlow, 'config_entry', entry):
            flow = OpenClashOptionsFlow()
            flow.async_show_form = MagicMock(side_effect=lambda **kwargs: kwargs)
            flow.async_create_entry = MagicMock(side_effect=lambda **kwargs: kwargs)
            initial = (await flow.async_step_init())['data_schema']
            marker = next(key for key in initial.schema if key.schema == 'main_group')
            self.assertEqual(marker.description['suggested_value'], 'Old selector')
            for blank in ({}, {'main_group': ''}, {'main_group': '  '}):
                with self.subTest(blank=blank):
                    entry.options = saved
                    form = (await flow.async_step_init())['data_schema']
                    submitted = form({'zero_total_unlimited': True,
                                      'source_mapping': '{"Provider":"source"}', **blank})
                    entry.options = (await flow.async_step_init(submitted))['data']
                    self.assertEqual(entry.options, {**saved, 'main_group': ''})
                    reopened = (await flow.async_step_init())['data_schema']
                    marker = next(key for key in reopened.schema if key.schema == 'main_group')
                    self.assertEqual(marker.description['suggested_value'], '')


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

    async def test_none_flow_validates_health_without_generating_or_storing_key(self):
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
            self.assertEqual([call.args for call in request.call_args_list], [('/health',)])
            self.assertEqual(flow.async_create_entry.call_args.kwargs['data'], {
                'url': 'http://router/api', 'auth_mode': 'none'})
            store.assert_not_called()
            generate.assert_not_called()
            flow.hass.async_add_executor_job.assert_not_awaited()
            flow.async_create_entry.reset_mock()
            request.side_effect = BridgeAuthError('rejected')
            await flow.async_step_user({'url': 'http://router/api', 'auth_mode': 'none'})
            self.assertEqual(flow.async_show_form.call_args.kwargs['errors'], {'base': 'invalid_auth'})
            flow.async_create_entry.assert_not_called()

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
            with patch(prefix + 'quota_store') as quotas:
                quotas.return_value.async_remove = AsyncMock()
                await async_remove_entry(hass, entry)
                quotas.return_value.async_remove.assert_awaited_once()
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
            with patch(prefix + 'quota_store') as quotas:
                quotas.return_value.async_remove = AsyncMock()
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
        coordinator = coordinator_for_test()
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
        coordinator = coordinator_for_test()
        coordinator.fetch_lock = asyncio.Lock()
        coordinator.entry = SimpleNamespace(data={}, options={'main_group': 'Main'})
        coordinator.quota_result = {'subscriptions': []}
        coordinator.quota_checked = 0
        coordinator.quota_ok = True
        cached = {'available': True, 'used': 123}
        coordinator.quota = cached
        status = {'service_state': 'running', 'openclash_running': True,
                  'mihomo_available': True}
        fresh = {'id': 'stable', 'name': 'Source', 'available': True, 'upload': 123, 'download': 333, 'total': 1000}
        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=[
            status, BridgeError('Bridge HTTP 503'), {'proxies': {'Main': {'type': 'Selector', 'all': ['A'], 'now': 'A'}, 'A': {'type': 'Shadowsocks'}}}, {'mode': 'rule'}, {'providers': {'Source': {'proxies': [{'name': 'A'}]}}},
            status, {'subscriptions': [fresh]}, {'proxies': {'Main': {'type': 'Selector', 'all': ['A'], 'now': 'A'}, 'A': {'type': 'Shadowsocks'}}}, {'mode': 'rule'}, {'providers': {'Source': {'proxies': [{'name': 'A'}]}}},
        ]))
        prefix = 'custom_components.openclash_ha_control.coordinator.'
        with patch(prefix + 'time.monotonic', return_value=100), self.assertLogs(
            prefix.rstrip('.'), level='WARNING'
        ) as logs:
            result = await coordinator._async_update_data()
        self.assertFalse(coordinator.quota_ok)
        self.assertEqual(result['quota'], {})
        self.assertEqual(result['status'], status)
        self.assertIn('OpenClash quota update failed: Bridge HTTP 503', logs.output[0])
        with patch(prefix + 'time.monotonic', return_value=161):
            result = await coordinator._async_update_data()
        self.assertTrue(coordinator.quota_ok)
        self.assertEqual(result['quota']['used'], 456)
        self.assertEqual(result['quota']['id'], 'stable')
        coordinator.client.request.assert_any_await('/quota/all')

    async def test_stopped_core_retains_last_attributed_quota_as_stale_cache(self):
        coordinator = coordinator_for_test()
        coordinator.fetch_lock = asyncio.Lock()
        coordinator.entry = SimpleNamespace(options={})
        coordinator.quota_checked = float('inf')
        coordinator.quota = {'id': 'source', 'available': True, 'remaining_percent': 55.15,
                             'updated_at': 123, 'stale': False}
        coordinator.active_subscription = 'source'
        coordinator.last_quota = {'quota': coordinator.quota, 'active_subscription': 'source'}
        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=[
            {'service_state': 'stopped', 'openclash_running': False, 'mihomo_available': False},
        ]))
        result = await coordinator._async_update_data()
        self.assertTrue(coordinator.quota_ok)
        self.assertTrue(result['quota']['cached'])
        self.assertTrue(result['quota']['stale'])
        self.assertEqual(result['quota']['remaining_percent'], 55.15)
        self.assertEqual(result['quota']['updated_at'], 123)
        self.assertEqual(coordinator.active_subscription, 'source')
        coordinator.client.request.assert_awaited_once_with('/status')

    async def test_quota_cache_survives_bridge_disconnect_and_keeps_alert_available(self):
        from homeassistant.helpers.update_coordinator import UpdateFailed

        coordinator = coordinator_for_test()
        coordinator.fetch_lock = asyncio.Lock()
        coordinator.entry = SimpleNamespace(options={}, entry_id='entry')
        coordinator.quota_store = SimpleNamespace(async_load=AsyncMock(return_value={
            'quota': {'available': True, 'remaining_percent': 8, 'quota_type': 'limited',
                      'stale': False, 'updated_at': 123, 'expire': 1795910400},
            'active_subscription': 'source'}), async_save=AsyncMock())
        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=BridgeError('disconnected')))
        with self.assertRaises(UpdateFailed):
            await coordinator._async_update_data()
        coordinator.last_update_success = False
        percent = OpenClashSensor(coordinator, 'remaining_percent')
        expiry = OpenClashSensor(coordinator, 'expire')
        stale = OpenClashBinary(coordinator, 'quota_stale', 'Quota stale', None)
        self.assertTrue(percent.available)
        self.assertEqual(percent.native_value, 8)
        self.assertTrue(expiry.available)
        self.assertEqual(expiry.native_value.timestamp(), 1795910400)
        self.assertTrue(stale.available and stale.is_on)
        self.assertTrue(coordinator.quota['cached'])
        self.assertFalse(OpenClashSensor(coordinator, 'service_state').available)
        self.assertEqual(coordinator.active_subscription, 'source')

    async def test_selection_failure_does_not_disable_status(self):
        coordinator = coordinator_for_test()
        coordinator.fetch_lock = asyncio.Lock()
        coordinator.entry = SimpleNamespace(data={}, options={})
        coordinator.quota_checked = 0
        coordinator.quota_ok = True
        coordinator.quota = {}
        status = {'service_state': 'running', 'openclash_running': True,
                  'mihomo_available': True}
        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=[
            status, {'subscriptions': [{'id': 'a'}, {'id': 'b'}]},
            BridgeError('Unavailable'), BridgeError('Unavailable'),
        ]))
        result = await coordinator._async_update_data()
        self.assertFalse(coordinator.quota_ok)
        self.assertEqual(result['status'], status)
        self.assertEqual(result['quota'], {})


class NodeTests(unittest.IsolatedAsyncioTestCase):
    async def test_node_failure_does_not_fail_status_or_quota(self):
        coordinator = coordinator_for_test()
        coordinator.fetch_lock = asyncio.Lock()
        coordinator.entry = SimpleNamespace(data={}, options={})
        coordinator.quota_checked = float('inf')
        coordinator.quota = {'used': 123}
        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=[
            {'service_state': 'running', 'openclash_running': True, 'mihomo_available': False},
            BridgeError('Unavailable'), BridgeError('Unavailable'),
        ]))
        result = await coordinator._async_update_data()
        self.assertFalse(coordinator.nodes_ok)
        self.assertEqual(result['status']['service_state'], 'running')
        self.assertEqual(result['quota'], {})

    async def test_automatic_provenance_requires_one_provider_and_one_source(self):
        collection = {'subscriptions': [{'id': 'a', 'name': 'Source A'}, {'id': 'b', 'name': 'Source B'}]}
        proxies = {'Main': {'type': 'Selector', 'all': ['Auto', 'B'], 'now': 'Auto'},
                   'Auto': {'type': 'URLTest', 'all': ['A'], 'now': 'A'},
                   'A': {'type': 'Shadowsocks'}, 'B': {'type': 'Shadowsocks'}}
        providers = {'Source A': {'proxies': [{'name': 'A'}]}, 'Source B': {'proxies': [{'name': 'B'}]}}
        self.assertEqual(active_plan('Main', collection, proxies, providers), 'a')
        proxies['Main']['now'] = 'B'
        self.assertEqual(active_plan('Main', collection, proxies, providers), 'b')
        providers['Source A']['proxies'].append({'name': 'B'})
        self.assertIsNone(active_plan('Main', collection, proxies, providers))
        providers.pop('Source A')
        collection['subscriptions'].append({'id': 'duplicate', 'name': 'Source B'})
        self.assertIsNone(active_plan('Main', collection, proxies, providers))
        collection['subscriptions'] = [{'id': 'sole', 'name': 'Unrelated'}]
        self.assertIsNone(active_plan('Main', collection, proxies, providers))
        proxies['Main']['now'] = 'Main'
        proxies['Main']['all'].append('Main')
        self.assertIsNone(active_plan('Main', collection, proxies, providers))

    async def test_observed_node_changes_replace_cache_and_provider_failure_uses_it(self):
        coordinator = coordinator_for_test()
        coordinator.fetch_lock = asyncio.Lock()
        coordinator.entry = SimpleNamespace(data={'subscription_id': 'a'}, options={
            'main_group': 'Main', 'plan_mapping': '{"a":{"group":"Main"}}'})
        coordinator.quota_checked = float('inf')
        coordinator.quota_fetch_ok = True
        coordinator.quota_result = {'subscriptions': [
            {'id': identity, 'name': name, 'available': True, 'upload': used,
             'download': 0, 'total': 1000}
            for identity, name, used in [('a', 'Source A', 10), ('b', 'Source B', 20)]]}
        selected = 'A'
        provider_failure = False
        mode = 'rule'

        async def request(path):
            if path == '/status':
                return {'service_state': 'running', 'openclash_running': True, 'mihomo_available': True}
            if path == '/configs':
                return {'mode': mode}
            if path == '/proxies':
                return {'proxies': {'Main': {'type': 'Selector', 'all': ['A', 'B'], 'now': selected},
                                    'A': {'type': 'Shadowsocks'}, 'B': {'type': 'Shadowsocks'}}}
            if provider_failure:
                raise BridgeError('Unavailable')
            return {'providers': {'Source A': {'proxies': [{'name': 'A'}]},
                                  'Source B': {'proxies': [{'name': 'B'}]}}}

        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=request))
        await coordinator._async_update_data()
        self.assertEqual(coordinator.quota['id'], 'a')
        selected = 'B'
        await coordinator._async_update_data()
        self.assertEqual(coordinator.quota['id'], 'b')
        self.assertEqual(coordinator.quota['used'], 20)
        provider_failure = True
        result = await coordinator._async_update_data()
        self.assertTrue(coordinator.nodes_ok)
        self.assertTrue(coordinator.quota_ok)
        self.assertEqual(coordinator.active_subscription, 'b')
        self.assertEqual(result['quota']['used'], 20)
        self.assertTrue(result['quota']['cached'])
        provider_failure = False
        mode = 'direct'
        result = await coordinator._async_update_data()
        self.assertTrue(result['quota']['cached'])
        self.assertEqual(result['quota']['id'], 'b')
        mode = 'rule'
        result = await coordinator._async_update_data()
        self.assertFalse(result['quota']['cached'])
        self.assertEqual(coordinator.quota_store.async_save.await_count, 2)

    async def test_unprovable_routing_never_uses_a_sole_source(self):
        collection = {'subscriptions': [{'id': 'only', 'name': 'Provider'}]}
        providers = {'Provider': {'proxies': [{'name': 'A'}]}}
        proxies = {'Main': {'type': 'Selector', 'all': ['A'], 'now': 'A'},
                   'A': {'type': 'Shadowsocks'}}
        self.assertEqual(active_plan('Main', collection, proxies, providers), 'only')
        for kind in ('LoadBalance', 'Direct', 'Reject', 'Unknown'):
            proxies['A'] = {'type': kind, 'all': ['A'], 'now': 'A'}
            self.assertIsNone(active_plan('Main', collection, proxies, providers))
        proxies['A'] = {'type': 'Direct'}
        self.assertIsNone(active_plan('Main', collection, proxies, providers))
        proxies['A'] = {'type': 'Shadowsocks'}
        self.assertIsNone(active_plan('Main', collection, proxies, {}))
        collection['discovery_error'] = {'code': 'discovery_failed'}
        self.assertIsNone(active_plan('Main', collection, proxies, providers))

    async def test_dynamic_selects_reject_automatic_groups_and_removed_members(self):
        coordinator = MagicMock()
        coordinator.entry.entry_id = 'entry'
        coordinator.nodes_ok = coordinator.last_update_success = True
        coordinator.mode = 'rule'
        coordinator.subscriptions = []
        coordinator.proxies = {'Group': {'type': 'Selector', 'all': ['A'], 'now': 'A'},
                               'Auto': {'type': 'URLTest', 'all': ['A'], 'now': 'A'}}
        coordinator.async_node_command = AsyncMock()
        hass = SimpleNamespace(data={'openclash_ha_control': {'entry': coordinator}})
        entry = MagicMock(domain='openclash_ha_control', entry_id='entry')
        added = MagicMock()
        await setup_selects(hass, entry, added)
        self.assertEqual(sum(len(call.args[0]) for call in added.call_args_list), 2)
        group = OpenClashSelect(coordinator, 'Group')
        await group.async_select_option('A')
        coordinator.async_node_command.assert_awaited_once_with('/select', {'group': 'Group', 'name': 'A'})
        with self.assertRaises(HomeAssistantError):
            await group.async_select_option('removed')
        coordinator.proxies['Group']['type'] = 'URLTest'
        self.assertFalse(group.available)
        coordinator.proxies['New'] = {'type': 'Selector', 'all': ['B'], 'now': 'B'}
        coordinator.async_add_listener.call_args.args[0]()
        self.assertEqual(len(added.call_args.args[0]), 1)

    async def test_response_services_read_whitelist_and_delay_semaphore(self):
        coordinator = SimpleNamespace(latency_limit=asyncio.Semaphore(4))
        active = peak = 0

        async def request(path, **kwargs):
            nonlocal active, peak
            if path == '/delay':
                active += 1
                peak = max(peak, active)
                await asyncio.sleep(0)
                active -= 1
                self.assertTrue(kwargs['control'])
                return {'latency': {kwargs['data']['node']: 12}}
            self.assertEqual(path, '/proxies')
            return {'proxies': {'A /?#': {'type': 'Selector', 'now': 'A'}}}

        coordinator.client = SimpleNamespace(request=AsyncMock(side_effect=request))
        hass = SimpleNamespace(data={'openclash_ha_control': {'entry': coordinator}}, services=MagicMock())
        hass.services.has_service.return_value = False
        register_services(hass)
        handlers = {call.args[1]: call.args[2] for call in hass.services.async_register.call_args_list}
        read = handlers['api_call_service']
        result = await read(SimpleNamespace(service='api_call_service', data={'api_endpoint': 'proxies/A%20%2F%3F%23'}))
        self.assertEqual(result['response']['now'], 'A')
        with self.assertRaises(HomeAssistantError):
            await read(SimpleNamespace(service='api_call_service', data={'api_endpoint': 'connections'}))
        latency = handlers['get_latency_service']
        results = await asyncio.gather(*(latency(SimpleNamespace(service='get_latency_service', data={
            'node': str(index), 'url': 'https://example.test/204', 'timeout': 5000})) for index in range(9)))
        self.assertEqual(peak, 4)
        self.assertEqual(results[0], {'latency': {'0': 12}})


if __name__ == '__main__':
    unittest.main()
