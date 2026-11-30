import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parser } from '@lezer/python';
import YAML from 'yaml';

const root = resolve('custom_components', 'openclash_ha_control');
const read = name => readFileSync(resolve(root, name), 'utf8');

test('dashboard quota and expiry cards remain visible without a live connection', () => {
  const example = readFileSync('README.md', 'utf8').match(/```yaml\r?\n([\s\S]*?)```/)[1];
  const { cards } = YAML.parse(example);
  assert.deepEqual(cards.map(card => card.entity), [
    'sensor.openclash_ha_quota_remaining_percent', 'sensor.openclash_ha_quota_expire',
  ]);
  for (const card of cards) {
    assert.equal(card.type, 'custom:mushroom-template-card');
    assert.equal(card.conditions, undefined);
    assert.match(card.secondary, /未知/);
    assert.match(card.secondary, /缓存/);
  }
});

test('HA integration Python sources parse without syntax errors', () => {
  const paths = readdirSync(root).filter(name => name.endsWith('.py')).map(name => resolve(root, name));
  paths.push(resolve('tests', 'ha-integration_unittest.py'), resolve('tests', 'quota_unittest.py'));
  for (const path of paths) {
    const tree = parser.parse(readFileSync(path, 'utf8'));
    const errors = [];
    tree.iterate({ enter(node) { if (node.type.isError) errors.push(node.from); } });
    assert.deepEqual(errors, [], path);
  }
});

test('HA manifest, translations and service descriptions are usable', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.domain, 'openclash_ha_control');
  assert.equal(manifest.config_flow, true);
  const strings = JSON.parse(read('strings.json'));
  assert.deepEqual(JSON.parse(read('translations/en.json')), strings);
  for (const language of ['en', 'zh-Hans']) {
    const translated = JSON.parse(read(`translations/${language}.json`));
    assert.match(translated.config.step.public_key.description, /\{public_key\}/);
    assert.match(translated.config.step.public_key.description, /\{url\}/);
  }
  const services = YAML.parse(read('services.yaml'));
  assert.deepEqual(Object.keys(services).sort(), ['api_call_service', 'get_latency_service', 'refresh', 'start', 'stop']);
  for (const value of Object.values(services)) {
    assert.ok(value.fields.entry_id);
  }
});

test('HA signing and persistence boundary remain explicit', () => {
  const auth = read('auth.py');
  assert.match(auth, /key_size=2048/);
  assert.match(auth, /"exp": now \+ 60/);
  assert.match(auth, /"nbf": now/);
  assert.match(auth, /private=True/);
  const flow = read('config_flow.py');
  assert.ok(flow.indexOf('await client.request("/health")') < flow.indexOf('await store.async_save'));
  assert.match(flow, /data = \{CONF_URL: self\._url, CONF_AUTH_MODE: self\._auth_mode\}/);
  assert.match(flow, /if reference is not None:/);
  assert.doesNotMatch(read('api.py'), /ssl=False|verify_ssl=False/);
});

test('quota and service entities expose domain-appropriate network icons', () => {
  const sensor = read('sensor.py');
  const sw = read('switch.py');
  assert.match(sensor, /"upload": "mdi:upload-network"/);
  assert.match(sensor, /"download": "mdi:download-network"/);
  assert.match(sensor, /"remaining_percent": "mdi:chart-donut"/);
  assert.match(sw, /mdi:lan-connect/);
  assert.match(sw, /mdi:lan-disconnect/);
});

test('HA none mode bypasses signing and key storage while legacy entries default to JWT', () => {
  const api = read('api.py');
  assert.match(api, /key=None/);
  assert.match(api, /headers = \{\}\s+if self\.key is not None:[\s\S]*headers\["Authorization"\]/);
  const flow = read('config_flow.py');
  assert.match(flow, /probatio\.In\(\[AUTH_NONE, AUTH_JWT\]\)/);
  assert.match(flow, /if self\._auth_mode == AUTH_NONE:[\s\S]*return self\._async_create_connection\(\)\s+else:[\s\S]*generate_key_pair/);
  const lifecycle = read('__init__.py');
  assert.match(lifecycle, /entry\.data\.get\(CONF_AUTH_MODE, AUTH_JWT\)/);
  assert.match(lifecycle, /if mode == AUTH_JWT:[\s\S]*key_store/);
  assert.match(lifecycle, /if reference := entry\.data\.get\(CONF_KEY_REF\):\s+await key_store/);
  for (const language of ['en', 'zh-Hans']) {
    const translated = JSON.parse(read(`translations/${language}.json`));
    assert.ok(translated.config.step.user.data.auth_mode);
  }
});

test('HA install archive includes integration, cards and guide without YAML packages or router files', () => {
  const build = spawnSync(process.execPath, ['scripts/build-ha.mjs'], { encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  const version = JSON.parse(read('manifest.json')).version;
  const name = `openclash-ha-control-ha-${version}.tar.gz`;
  const archive = resolve('dist', name);
  const listing = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  const files = listing.stdout.replaceAll('\\', '/').split(/\r?\n/);
  for (const file of ['custom_components/openclash_ha_control/config_flow.py', 'custom_components/openclash_ha_control/frontend/card-common.js',
    'custom_components/openclash_ha_control/frontend/proxy-node-card.js',
    'HA_INSTALLATION.md']) assert.ok(files.includes(file), file);
  assert.ok(files.every(file => !file || /^(custom_components\/|HA_INSTALLATION\.md$)/.test(file)));
  assert.ok(files.every(file => !/^packages\//.test(file)));
  assert.ok(files.every(file => !/\.pyc|__pycache__|secrets|router\//.test(file)));
  assert.equal(readFileSync(`${archive}.sha256`, 'utf8'), `${createHash('sha256').update(readFileSync(archive)).digest('hex')}  ${name}\n`);
});

test('frontend resources use the integration release version', () => {
  assert.match(read('const.py'), new RegExp(`VERSION = "${JSON.parse(read('manifest.json')).version.replaceAll('.', '\\.') }"`));
  assert.match(read('frontend.py'), /from \.const import VERSION/);
  assert.match(read('frontend.py'), /\?v=\{VERSION\}/);
});

test('HA always consumes a collection and owns selection and quota policy', () => {
  const coordinator = read('coordinator.py');
  assert.match(coordinator, /await self\.client\.request\("\/quota\/all"\)/);
  assert.doesNotMatch(coordinator, /request\("\/quota"\)/);
  assert.match(coordinator, /self\.quota = select_quota\(/);
  assert.match(coordinator, /attribution\(/);
  assert.match(coordinator, /except \(BridgeError, ValueError\)/);
  const helper = read('quota.py');
  assert.match(helper, /used = upload \+ download/);
  assert.match(helper, /max\(total - used, 0\)/);
  assert.match(helper, /if len\(matches\) != 1:/);
  assert.match(read('config_flow.py'), /class OpenClashOptionsFlow/);
  assert.match(read('__init__.py'), /entry\.add_update_listener\(async_update_options\)/);
});

test('quota attribution follows observed nodes and has no manual selection or sole-source fallback', () => {
  const flow = read('config_flow.py');
  assert.doesNotMatch(flow, /subscription_id|plan_mapping/);
  assert.doesNotMatch(read('select.py'), /SubscriptionSelect|async_select_plan/);
  assert.doesNotMatch(read('coordinator.py'), /parse_mapping|plan_target|async_select_plan/);
  const provenance = read('plans.py');
  assert.match(provenance, /while current not in visited:/);
  assert.match(provenance, /node\["now"\] not in node\["all"\]/);
  assert.match(provenance, /len\(owners\) != 1/);
  assert.match(provenance, /r\.get\("name"\) == owner/);
  assert.match(provenance, /len\(matches\) != 1/);
  assert.match(provenance, /collection\.get\("discovery_error"\)/);
  assert.match(read('quota.py'), /if subscription_id and item\.get\("id"\) == subscription_id/);
  for (const language of ['en', 'zh-Hans']) {
    const translated = JSON.parse(read(`translations/${language}.json`));
    assert.deepEqual(Object.keys(translated.options.step.init.data).sort(), ['main_group', 'source_mapping', 'zero_total_unlimited']);
    assert.ok(!('subscription_id' in translated.config.step.user.data));
  }
});
