import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
run(process.execPath, ['scripts/check.mjs']);
run(process.execPath, ['scripts/test.mjs']);
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const output = `dist/openclash-ha-control-${version}.tar.gz`;
run('tar', ['-czf', output, 'router', 'homeassistant', 'custom_components', 'scripts', 'tests', 'package.json', 'package-lock.json', 'docs', 'README.md', 'design.md']);
const checksum = createHash('sha256').update(await readFile(new URL(`../${output}`, import.meta.url))).digest('hex');
await writeFile(new URL(`../${output}.sha256`, import.meta.url), `${checksum}  openclash-ha-control-${version}.tar.gz\n`);
console.log(`Created ${output}`);
