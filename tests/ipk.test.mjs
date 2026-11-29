import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { archive, unpack } from '../scripts/ipk-lib.mjs';
const metadata = JSON.parse(await readFile(new URL('../router/ipk/control.json', import.meta.url), 'utf8'));
const packagePath = `dist/${metadata.Package}_${metadata.Version}_${metadata.Architecture}.ipk`;
test('portable OpenWrt tar writer preserves permissions, payload and validates checksum', () => {
  const entries = unpack(archive([{name:'./etc/private.json',data:'{"a":1}',mode:0o600},{name:'./etc/init.d/bridge',data:'#!/bin/sh\n',mode:0o755}]));
  assert.equal(entries[0].mode,0o600); assert.equal(entries[1].mode,0o755);
  assert.equal(entries[0].data.toString(),'{"a":1}');
  assert.throws(()=>archive([{name:'../bad',data:''}]),/Invalid archive/);
});
test('IPK builds as all with complete data, conffiles, hooks and no credentials', async () => {
  const built = spawnSync(process.execPath,['scripts/build-ipk.mjs'],{encoding:'utf8'});
  assert.equal(built.status,0,built.stderr);
  const outer=unpack(await readFile(packagePath));
  const get=(items,name)=>{const found=items.find(e=>e.name==='./'+name);assert.ok(found,name);return found;};
  assert.equal(get(outer,'debian-binary').data.toString(),'2.0\n');
  const control=unpack(get(outer,'control.tar.gz').data);
  const fields=get(control,'control').data.toString();
  assert.ok(fields.split('\n').includes(`Version: ${metadata.Version}`));
  assert.match(fields,/Architecture: all\n/);assert.match(fields,/coreutils-timeout/);assert.match(fields,/openssl-util/);assert.match(fields,/luci-compat/);
  assert.equal(get(control,'conffiles').data.toString(),'/etc/openclash-ha-bridge/config.json\n');
  for(const hook of ['preinst','postinst','prerm','postrm'])assert.equal(get(control,hook).mode,0o755);
  const data=unpack(get(outer,'data.tar.gz').data);
  const created = new Set(['.']);
  for (const entry of data) {
    const name = entry.name.replace(/\/$/, '');
    const parent = name.slice(0, name.lastIndexOf('/'));
    assert.ok(created.has(parent), `opkg needs parent directory before ${name}`);
    if (entry.type === '5') created.add(name);
  }
  assert.equal(get(data,'etc/openclash-ha-bridge/').mode,0o700);
  assert.equal(get(data,'usr/lib/openclash-ha-bridge/').type,'5');
  assert.equal(get(data,'etc/openclash-ha-bridge/config.json').mode,0o600);
  assert.equal(get(data,'etc/init.d/openclash-ha-bridge').mode,0o755);
  assert.equal(get(data,'usr/lib/openclash-ha-bridge/www/cgi-bin/api').mode,0o755);
  get(data,'usr/lib/lua/luci/controller/openclash_ha_bridge.lua');
  const config=JSON.parse(get(data,'etc/openclash-ha-bridge/config.json').data);
  assert.deepEqual(config.auth,{mode:'none'});assert.ok(!('read_token' in config) && !('write_token' in config) && !('mihomo' in config));assert.ok(!('subscriptions' in config) && !('auto_discover' in config) && !('primary_subscription_id' in config));
  assert.ok(!data.some(e=>/ha-public\.pem|source-ids\.json|private\.pem/.test(e.name)));
  const listing=spawnSync('tar',['-tzf',packagePath],{encoding:'utf8'});
  assert.equal(listing.status,0,listing.stderr);assert.match(listing.stdout,/control.tar.gz/);
});
test('iStore metadata entry matches LuCI menu and dependency package',async()=>{
 const meta=JSON.parse(await readFile('router/istore/openclash-ha-bridge.json','utf8'));
 assert.equal(meta.entry,'/cgi-bin/luci/admin/services/openclash-ha-bridge');
 assert.deepEqual(meta.depends,['luci-app-openclash-ha-bridge']);
 await access('router/luci/root/usr/lib/lua/luci/controller/openclash_ha_bridge.lua');
});
