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
  assert.deepEqual(Object.keys(services).sort(), ['refresh', 'start', 'stop']);
  for (const value of Object.values(services)) {
    assert.deepEqual(Object.keys(value.fields), ['entry_id']);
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

test('HA none mode bypasses signing and key storage while legacy entries default to JWT', () => {
  const api = read('api.py');
  assert.match(api, /key=None/);
  assert.match(api, /headers = \{\}\s+if self\.key is not None:[\s\S]*headers\["Authorization"\]/);
  const flow = read('config_flow.py');
  assert.match(flow, /vol\.In\(\[AUTH_NONE, AUTH_JWT\]\)/);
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

test('HA install archive includes integration, cards, wrapper and guide without router files', () => {
  const build = spawnSync(process.execPath, ['scripts/build-ha.mjs'], { encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  const version = JSON.parse(read('manifest.json')).version;
  const name = `openclash-ha-control-ha-${version}.tar.gz`;
  const archive = resolve('dist', name);
  const listing = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  const files = listing.stdout.replaceAll('\\', '/').split(/\r?\n/);
  for (const file of ['custom_components/openclash_ha_control/config_flow.py', 'www/openclash-ha-control/card-common.js',
    'www/openclash-ha-control/openclash-control-card.js', 'www/openclash-ha-control/proxy-node-card.js',
    'packages/openclash-ha-control.yaml', 'HA_INSTALLATION.md']) assert.ok(files.includes(file), file);
  assert.ok(files.every(file => !file || /^(custom_components\/|www\/|packages\/|HA_INSTALLATION\.md$)/.test(file)));
  assert.ok(files.every(file => !/\.pyc|__pycache__|secrets|router\//.test(file)));
  assert.equal(readFileSync(`${archive}.sha256`, 'utf8'), `${createHash('sha256').update(readFileSync(archive)).digest('hex')}  ${name}\n`);
  const wrapper = spawnSync('tar', ['-xOzf', archive, 'packages/openclash-ha-control.yaml'], { encoding: 'utf8' });
  assert.equal(wrapper.status, 0, wrapper.stderr);
  assert.deepEqual(YAML.parse(wrapper.stdout), YAML.parse(readFileSync(resolve('homeassistant', 'packages', 'openclash-jwt.yaml'), 'utf8')));
});

test('HA always consumes a collection and owns selection and quota policy', () => {
  const coordinator = read('coordinator.py');
  assert.match(coordinator, /await self\.client\.request\("\/quota\/all"\)/);
  assert.doesNotMatch(coordinator, /request\("\/quota"\)/);
  assert.match(coordinator, /self\.quota = select_quota\(/);
  assert.match(coordinator, /except \(BridgeError, ValueError\)/);
  const helper = read('quota.py');
  assert.match(helper, /used = upload \+ download/);
  assert.match(helper, /max\(total - used, 0\)/);
  assert.match(helper, /if len\(matches\) != 1:/);
  assert.match(read('config_flow.py'), /class OpenClashOptionsFlow/);
  assert.match(read('__init__.py'), /entry\.add_update_listener\(async_update_options\)/);
});
