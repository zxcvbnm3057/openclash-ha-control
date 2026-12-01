import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { archive, tar } from './ipk-lib.mjs';
import { compileLmo } from './luci-lmo.mjs';
const root = fileURLToPath(new URL('..', import.meta.url));
const read = name => readFile(path.join(root, name));
const metadata = JSON.parse(await read('router/ipk/control.json'));
const entries = [];
const directories = new Set();
async function collect(folder, prefix = '') {
  for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) {
      if (!directories.has(name)) {
        directories.add(name);
        entries.push({ name: './' + name + '/', type: '5', mode: name === 'etc/openclash-ha-bridge' ? 0o700 : 0o755 });
      }
      await collect(path.join(folder, entry.name), name + '/');
    }
    else {
      const executable = name.startsWith('etc/init.d/') || name.endsWith('/cgi-bin/api');
      const source = await readFile(path.join(folder, entry.name));
      // The legacy LuCI parser escapes LF but emits CR verbatim into Lua strings.
      const data = name.startsWith('usr/lib/lua/luci/view/') && name.endsWith('.htm')
        ? source.toString('utf8').replace(/\r\n?/g, '\n')
        : source;
      entries.push({ name: './' + name, data, mode: name === 'etc/openclash-ha-bridge/config.json' ? 0o600 : executable ? 0o755 : 0o644 });
    }
  }
}
await collect(path.join(root, 'router/files'));
await collect(path.join(root, 'router/luci/root'));
entries.push({ name: './usr/lib/lua/luci/i18n/', type: '5', mode: 0o755 });
entries.push({ name: './usr/lib/lua/luci/i18n/openclash-ha-bridge.zh-cn.lmo', mode: 0o644,
  data: compileLmo((await read('router/luci/po/zh_Hans/openclash-ha-bridge.po')).toString('utf8')) });
const hooks = [];
for (const name of ['preinst', 'postinst', 'prerm', 'postrm']) hooks.push({ name: './' + name, data: (await read(`router/ipk/${name}`)).toString().replace(/\r\n/g, '\n'), mode: 0o755 });
const control = Object.entries({ ...metadata, 'Installed-Size': tar(entries).length }).map(([key, value]) => `${key}: ${value}`).join('\n') + '\n';
const data = archive(entries);
const controls = archive([{ name: './control', data: control }, { name: './conffiles', data: '/etc/openclash-ha-bridge/config.json\n' }, ...hooks]);
await mkdir(path.join(root, 'dist'), { recursive: true });
const output = `${metadata.Package}_${metadata.Version}_all.ipk`;
const ipk = archive([{ name: './debian-binary', data: '2.0\n' }, { name: './data.tar.gz', data }, { name: './control.tar.gz', data: controls }]);
await writeFile(path.join(root, 'dist', output), ipk);
await writeFile(path.join(root, 'dist', output + '.sha256'), createHash('sha256').update(ipk).digest('hex') + '  ' + output + '\n');
console.log(`Built dist/${output} (OpenWrt gzip/tar IPK format, Architecture: all)`);
