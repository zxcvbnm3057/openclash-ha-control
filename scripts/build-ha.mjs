import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(await readFile(join(root, 'custom_components', 'openclash_ha_control', 'manifest.json'), 'utf8'));
const name = `openclash-ha-control-ha-${version}.tar.gz`;
const output = join(root, 'dist', name);
await mkdir(join(root, 'dist'), { recursive: true });
await mkdir(join(root, '.tmp'), { recursive: true });
const staging = await mkdtemp(join(root, '.tmp', 'ha-build-'));
try {
  await cp(join(root, 'custom_components', 'openclash_ha_control'), join(staging, 'custom_components', 'openclash_ha_control'), {
    recursive: true, filter: source => !source.endsWith('__pycache__') && !source.endsWith('.pyc'),
  });
  await cp(join(root, 'homeassistant', 'lovelace'), join(staging, 'www', 'openclash-ha-control'), { recursive: true });
  await mkdir(join(staging, 'packages'), { recursive: true });
  await cp(join(root, 'homeassistant', 'packages', 'openclash-jwt.yaml'), join(staging, 'packages', 'openclash-ha-control.yaml'));
  await cp(join(root, 'docs', 'HA_INSTALLATION.md'), join(staging, 'HA_INSTALLATION.md'));
  const result = spawnSync('tar', ['-czf', output, '-C', staging, 'custom_components', 'www', 'packages', 'HA_INSTALLATION.md'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || 'tar failed');
  const hash = createHash('sha256').update(await readFile(output)).digest('hex');
  await writeFile(`${output}.sha256`, `${hash}  ${name}\n`);
  console.log(`Created ${output}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
