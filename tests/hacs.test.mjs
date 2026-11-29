import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
test('HACS discovers one integration and uses actual repository metadata', async () => {
  const hacs = JSON.parse(await readFile('hacs.json', 'utf8'));
  const manifest = JSON.parse(await readFile('custom_components/openclash_ha_control/manifest.json', 'utf8'));
  const dirs = (await readdir('custom_components', { withFileTypes: true })).filter(e=>e.isDirectory());
  assert.deepEqual(dirs.map(e=>e.name), [manifest.domain]);
  assert.equal(hacs.content_in_root, false);
  assert.equal(hacs.name, manifest.name);
  assert.equal(manifest.documentation, 'https://github.com/zxcvbnm3057/openclash-ha-control');
  assert.equal(manifest.issue_tracker, manifest.documentation + '/issues');
  assert.ok(manifest.codeowners.every(name => /^@[a-zA-Z0-9-]+$/.test(name)));
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
});
