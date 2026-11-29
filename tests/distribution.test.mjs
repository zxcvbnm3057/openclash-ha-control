import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('router executable text uses Unix line endings and valid interpreter declarations', async () => {
  let count = 0;
  async function visit(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const filename = path.join(directory, item.name);
      if (item.isDirectory()) { await visit(filename); continue; }
      if (!filename.endsWith('.sh') && !filename.includes(`${path.sep}init.d${path.sep}`) && item.name !== 'api') continue;
      const source = await readFile(filename, 'utf8');
      assert.ok(!source.includes('\r'), `${filename}: CRLF breaks router interpreters`);
      assert.match(source, /^#!\/(?:bin\/sh|usr\/bin\/lua)/, filename);
      count++;
    }
  }
  await visit(path.join(root, 'router'));
  assert.equal(count, 2, 'packaged service and CGI entrypoint must be executable text');
});

test('documented card resources and acceptance tools exist in the distribution', async () => {
  for (const relative of [
    'custom_components/openclash_ha_control/frontend/proxy-node-card.js',
    'custom_components/openclash_ha_control/frontend/openclash-control-card.js',
    'custom_components/openclash_ha_control/frontend/card-common.js',
    'scripts/test-bridge-api.mjs',
    'scripts/test-router-control.mjs',
    'router/files/etc/init.d/openclash-ha-bridge'
  ]) assert.ok((await readFile(path.join(root, relative))).length > 0, relative);
});
