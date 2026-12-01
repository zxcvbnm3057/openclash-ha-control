import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {runInNewContext} from 'node:vm';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {lua,lauxlib,lualib,to_luastring,to_jsstring}=require('fengari');
const root=path.resolve('router/luci/root/usr/lib/lua/luci');
function runtime(){
 const L=lauxlib.luaL_newstate();lualib.luaL_openlibs(L);
 const execute=source=>{
  let rc=lauxlib.luaL_loadstring(L,to_luastring(source));
  if(rc===lua.LUA_OK)rc=lua.lua_pcall(L,0,0,0);
  assert.equal(rc,lua.LUA_OK,rc===lua.LUA_OK?'':to_jsstring(lua.lua_tostring(L,-1)));
 };
 execute(`package.preload.core=function() ${fs.readFileSync('router/files/usr/lib/openclash-ha-bridge/core.lua','utf8')} end`);
 execute(`
 files={};calls={};writes=0;bits=2048;random=0
 c={listen_address='192.168.1.1',port=8088,read_token='REPLACE_READ',write_token='REPLACE_WRITE',auth={mode='legacy'},subscriptions={},primary_subscription_id='main',mihomo={url='http://127.0.0.1:9090',secret='SECRET'},unknown={keep=true}}
 local fs={}
 function fs.stat() return true end
 function fs.mkdir(name,mode) assert(mode=='0700');return not busy end
 function fs.chmod(name,mode) assert(mode=='0700' or mode=='0600');return not permission_failure end
 function fs.unlink(name) files[name]=nil;return true end
 function fs.rmdir() return true end
 function fs.rename(a,b) files[b]=files[a];files[a]=nil;return true end
 io.open=function(name,mode)
  assert(mode=='wb');files[name]=''
  return {write=function(_,text) files[name]=text;return true end,close=function() return true end}
 end
 p={core=require('core'),null={},root='/runtime',config_path='/etc/openclash-ha-bridge/config.json'}
 function p.init() end
 function p.readjson(path) if path==p.root..'/quota.json' then return cache end;return c end
 function p.read(name) return files[name] end
 function p.id() random=random+1;return string.rep(tostring(random),32) end
 function p.atomic(name,value) if fail_atomic then error('disk_full') end;writes=writes+1;saved=value end
 function p.capture(args,seconds)
  calls[#calls+1]=args
  if args[1]=='openssl' then assert(seconds==2);return 'Public-Key: ('..bits..' bit)' end
  return 'service-json'
 end
 function p.config() assert(p.core.config(c),'config_invalid');return c end
 function p.status(config,probe) assert(probe==true);return {service_state='running',openclash_running=true,mihomo_available=true} end
 function p.decode() return {['openclash-ha-bridge']={instances={http={running=not stopped}}}} end
 function p.run(args,seconds,output,limit) assert(args[1]=='/etc/init.d/openclash-ha-bridge' and seconds==15 and limit==false);calls[#calls+1]=args;return not command_failure end
 function p.uci() return {get=function() return '192.168.9.1/24' end,unload=function() end} end
 package.loaded.platform=p;package.loaded['nixio.fs']=fs
 package.loaded['luci.i18n']={translate=function(s) return s end,translatef=string.format}
 `);
 execute(`ui=(function() ${fs.readFileSync(path.join(root,'model/openclash_ha_bridge.lua'),'utf8')} end)()
 pem='-----BEGIN PUBLIC KEY-----\\nYWJj\\n-----END PUBLIC KEY-----\\n'
 `);
 return execute;
}
test('Lua controller, CBI and model compile',()=>{
 const L=lauxlib.luaL_newstate();
 for(const file of ['controller/openclash_ha_bridge.lua','model/cbi/openclash_ha_bridge.lua','model/openclash_ha_bridge.lua']){
  const rc=lauxlib.luaL_loadstring(L,to_luastring(fs.readFileSync(path.join(root,file),'utf8')));
  assert.equal(rc,lua.LUA_OK,rc===lua.LUA_OK?'':to_jsstring(lua.lua_tostring(L,-1)));lua.lua_settop(L,0);
 }
});
test('old config saves as no authentication without credentials and preserves unrelated configuration',()=>{
 runtime()(`assert(ui.lan()=='192.168.9.1');local s=ui.settings();assert(not s.jwt and not s.read_token and not s.mihomo)
 assert(ui.save('192.168.9.1','8090',false,''));assert(writes==1 and saved.port==8090 and saved.unknown.keep and not saved.mihomo and saved.listener_configured)
 assert(not saved.read_token and not saved.write_token and saved.auth.mode=='none' and random==0 and p.core.config(saved))`);
});
test('CBI flag accepts native booleans as well as string form values',()=>{
 runtime()(`assert(ui.checked(true));assert(ui.checked('1'));assert(ui.checked(1));assert(not ui.checked(false));assert(not ui.checked('0'));assert(not ui.checked(nil))`);
});
test('saved public key reloads without exposing secrets and JWT status identifies auth',()=>{
 runtime()(`assert(ui.save('192.168.9.1','8088',true,pem));local settings=ui.settings();assert(settings.public_key==pem and settings.jwt and not settings.read_token and not settings.mihomo)
 local status=ui.status();assert(status.auth=='JWT' and status.public_key==nil)`);
});
test('settings contain no router subscription selection and save strips obsolete configuration',()=>{
 runtime()(`p.uci=function() error('must not discover') end
 local s=ui.settings();assert(s.subscriptions==nil and s.primary_subscription_id==nil)
 assert(ui.save('192.168.9.1','8088',false,''));assert(saved.subscriptions==nil and saved.primary_subscription_id==nil and saved.auto_discover==nil)`);
});
test('checked JWT survives CBI default-value removal on repeat saves',()=>{
 const cbi=fs.readFileSync(path.join(root,'model/cbi/openclash_ha_bridge.lua'),'utf8');
 assert.match(cbi,/jwt.rmempty = false/);assert.match(cbi,/jwt.optional = false/);
 runtime()(`assert(ui.save('192.168.9.1','8088',true,pem));assert(ui.save('192.168.9.1','8088',ui.checked('1'),''));assert(saved.auth.mode=='jwt')`);
});
test('LuCI has no subscription selection or sync settings',()=>{
 const cbi=fs.readFileSync(path.join(root,'model/cbi/openclash_ha_bridge.lua'),'utf8');
 assert.doesNotMatch(cbi,/primary_subscription_id|cached_primary|auto_discover|sync_mihomo/);
});
test('listener bootstrap depends on placeholder and saved state, independent of auth or controller secret',()=>{
 runtime()(`assert(ui.settings().bootstrap);c.mihomo.secret='';c.auth={mode='jwt'};assert(ui.settings().bootstrap)
 c.listen_address='192.168.9.1';assert(not ui.settings().bootstrap)
 c.listen_address='192.168.1.1';assert(ui.save('192.168.1.1','8088',true,pem));assert(not ui.settings().bootstrap and not saved.mihomo)`);
});
test('invalid listen settings fail before any atomic config write',()=>{
 for(const [address,port] of [['0.0.0.0','8088'],['999.1.1.1','8088'],['192.168.1.1;reboot','8088'],['192.168.1.1','80'],['192.168.1.1','65536'],['192.168.1.1','8e3']]){
  runtime()(`assert(not ui.save(${JSON.stringify(address)},${JSON.stringify(port)},false,''));assert(writes==0)`);
 }
});
test('public PEM only, bounded and exactly one block',()=>{
 runtime()(`assert(ui.pem(pem));assert(not ui.pem(pem..pem));assert(not ui.pem('junk'..pem));assert(not ui.pem(pem..'junk'));assert(not ui.pem(pem..string.rep(' ',16384)));assert(not ui.pem(pem:gsub('PUBLIC KEY','PRIVATE KEY')));assert(not ui.pem(nil))`);
});
test('explicit JWT validates RSA and installs fixed private key file without legacy fallback',()=>{
 runtime()(`assert(ui.save('192.168.9.1','8088',true,pem));assert(saved.auth.mode=='jwt' and saved.auth.public_key_file=='/etc/openclash-ha-bridge/ha-public.pem');assert(files[saved.auth.public_key_file]==pem)
 assert(not p.core.authorize(saved,'POST',saved.write_token));assert(ui.save('192.168.9.1','8088',false,''));assert(writes==2 and saved.auth.mode=='none');assert(files['/etc/openclash-ha-bridge/ha-public.pem']==pem);assert(ui.settings().public_key==pem);assert(p.core.authorize(saved,'POST',nil));assert(ui.save('192.168.9.1','8088',true,''));assert(saved.auth.mode=='jwt')`);
 runtime()(`bits=1024;assert(not ui.save('192.168.9.1','8088',true,pem));assert(writes==0 and not files['/etc/openclash-ha-bridge/ha-public.pem'])`);
 runtime()(`assert(not ui.save('192.168.9.1','8088',true,''));assert(writes==0)`);
 runtime()(`assert(ui.save('192.168.9.1','8088',false,pem));assert(saved.auth.mode=='none');assert(ui.save('192.168.9.1','8088',true,''));assert(saved.auth.mode=='jwt')`);
});
test('save failure restores previous public key; busy/permissions failures prevent writes',()=>{
 runtime()(`files['/etc/openclash-ha-bridge/ha-public.pem']='OLD';fail_atomic=true;assert(not ui.save('192.168.9.1','8088',true,pem));assert(files['/etc/openclash-ha-bridge/ha-public.pem']=='OLD')`);
 runtime()(`busy=true;assert(not ui.save('192.168.9.1','8088',false,''));assert(writes==0)`);
 runtime()(`permission_failure=true;assert(not ui.save('192.168.9.1','8088',false,''));assert(writes==0)`);
});
test('only Bridge start and stop are allowed, bounded and checked',()=>{
 runtime()(`assert(not ui.command('restart'));assert(not ui.command('start; reboot'));assert(#calls==0)
 assert(ui.command('stop'));assert(calls[1][2]=='stop');assert(ui.command('start'))
 assert(ui.save('192.168.9.1','8088',false,''));assert(ui.command('start'));command_failure=true;assert(not ui.command('stop'))`);
});
test('status reports independent Bridge, OpenClash/Mihomo and authentication fields',()=>{
 runtime()(`assert(ui.save('192.168.9.1','8088',false,''));local s=ui.status()
 assert(s.bridge=='Bridge is running' and s.openclash=='OpenClash is running, Mihomo detected' and s.auth=='No authentication')
 stopped=true; p.status=function() return {service_state='stopping',openclash_running=true,mihomo_available=false} end
 p.config=function() error('SECRET') end; s=ui.status()
 assert(s.bridge=='Bridge is stopped' and s.openclash=='OpenClash is stopping, Mihomo not detected' and s.auth=='Status unavailable')
 p.decode=function() return nil end; assert(ui.status().bridge=='Status unavailable')`);
});
test('admin session, dispatcher POST CSRF and CBI form are wired without config serialization',()=>{
 const controller=fs.readFileSync(path.join(root,'controller/openclash_ha_bridge.lua'),'utf8');
 const view=fs.readFileSync(path.join(root,'view/openclash_ha_bridge/controls.htm'),'utf8');
 const cbi=fs.readFileSync(path.join(root,'model/cbi/openclash_ha_bridge.lua'),'utf8');
 assert.match(controller,/page.sysauth = 'root'/);assert.match(controller,/post\('bridge_action'\)/);
 assert.match(controller,/call\('bridge_status'\)/);assert.match(controller,/status.sysauth = 'root'/);
 assert.match(view,/request.open\('POST'/);assert.match(view,/encodeURIComponent\(<%=json\(token\)%>\)/);
 assert.match(view,/request.open\('GET'/);assert.match(view,/setTimeout\(refreshStatus, 5000\)/);
 assert.match(view,/<button type="submit"/);assert.match(cbi,/m.submit = false/);
 assert.match(cbi,/SimpleForm\(/);assert.match(cbi,/state == FORM_VALID/);
 assert.match(controller,/form\('openclash_ha_bridge'\)/);
 assert.doesNotMatch(controller,/\bcbi\('openclash_ha_bridge'\)/);
 assert.doesNotMatch(view,/innerHTML|read_token|write_token|mihomo|config.json|location.reload/);
});
test('CBI allows blank public key for no-auth setup',()=>{
 const cbi=fs.readFileSync(path.join(root,'model/cbi/openclash_ha_bridge.lua'),'utf8');
 assert.match(cbi,/key.rmempty = true/);assert.match(cbi,/key.optional = true/);
});
test('status polling updates the three fields without touching unsaved form data',()=>{
 const view=fs.readFileSync(path.join(root,'view/openclash_ha_bridge/controls.htm'),'utf8');
 const script=view.match(/<script[^>]*>([\s\S]*)<\/script>/)[1].replace(/<%=([\s\S]*?)%>/g,(_,expr)=>{
  if(expr.includes('build_url')) return JSON.stringify(expr.includes("'status'")?'/status':'/action');
  if(expr.includes('token')) return '"test-token"';
  return '"Status unavailable"';
 });
 const ids=['bridge-result','bridge-start','bridge-stop','bridge-state','bridge-openclash','bridge-auth'];
 const elements=Object.fromEntries(ids.map(id=>[id,{}]));
 const requests=[];let next;
 class Request {
  open(method,url){ this.method=method;this.url=url; }
  send(body){ this.body=body;requests.push(this); }
  setRequestHeader(){}
  getResponseHeader(){ return 'text/plain'; }
  reply(status,response){ Object.assign(this,{status,response,responseText:response});this.onloadend(); }
 }
 runInNewContext(script,{
  document:{getElementById:id=>elements[id]},XMLHttpRequest:Request,
  setTimeout:fn=>{next=fn;},clearTimeout:()=>{next=null;}
 });
 assert.equal(requests[0].url,'/status');
 requests[0].reply(200,{bridge:'已停止',openclash:'正在运行，检测到 Mihomo',auth:'JWT'});
 assert.deepEqual(ids.slice(3).map(id=>elements[id].textContent),['已停止','正在运行，检测到 Mihomo','JWT']);
 elements['bridge-start'].onclick();
 assert.equal(next,null);
 assert.equal(requests[1].body,'token=test-token&action=start');
 requests[1].reply(200,'已执行启动命令。');
 assert.equal(requests[2].url,'/status');
 requests[2].reply(200,{bridge:'已启动',openclash:'正在运行，检测到 Mihomo',auth:'JWT'});
 assert.equal(elements['bridge-state'].textContent,'已启动');
 next();
 requests[3].reply(403,null);
 assert.equal(elements['bridge-state'].textContent,'Status unavailable');
});
