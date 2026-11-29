import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import fengari from 'fengari';
import { parser as pythonParser } from '@lezer/python';

const root = fileURLToPath(new URL('..', import.meta.url));
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;
const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
let checked = 0;
async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (['node_modules', '.git', 'dist', '.tmp', '__pycache__'].includes(entry.name)) continue;
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) { await walk(filename); continue; }
    const source = await readFile(filename, 'utf8');
    if (/\.(yaml|yml)$/.test(filename)) {
      const doc = parseDocument(source, {
        customTags: ['!secret', '!include', '!include_dir_named', '!include_dir_merge_list']
          .map(tag => ({ tag, resolve: value => value }))
      });
      if (doc.errors.length) throw new Error(`${filename}: ${doc.errors.join('; ')}`);
    } else if (filename.endsWith('.py')) {
      const tree = pythonParser.parse(source);
      tree.iterate({ enter(node) {
        if (node.type.isError) throw new Error(`${filename}: Python syntax error near offset ${node.from}`);
      } });
    } else if (filename.endsWith('.lua')) {
      const status = lauxlib.luaL_loadbuffer(state, to_luastring(source), null, to_luastring(filename));
      if (status !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(state, -1)));
      lua.lua_pop(state, 1);
    } else if (/\.(js|mjs)$/.test(filename)) {
      const result = spawnSync(process.execPath, ['--check', filename], { encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr);
    } else if (filename.endsWith('.json')) {
      JSON.parse(source);
    } else continue;
    checked++;
  }
}
await walk(root);
lua.lua_close(state);
console.log(`Checked ${checked} JS, Python, Lua, JSON and YAML files. Python is syntax-only via Lezer; Lua uses Fengari (Lua 5.3). HA and target Lua 5.1 still require device verification.`);
