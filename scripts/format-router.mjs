import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const directory = fileURLToPath(new URL('../router/', import.meta.url));
async function format(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const filename = path.join(folder, entry.name);
    if (entry.isDirectory()) { await format(filename); continue; }
    const source = await readFile(filename, 'utf8');
    if (source.includes('\r\n')) await writeFile(filename, source.replace(/\r\n/g, '\n'));
  }
}
await format(directory);
