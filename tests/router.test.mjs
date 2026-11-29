import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {lua,lauxlib,lualib,to_luastring,to_jsstring} = require('fengari');
const root=path.resolve('router/files/usr/lib/openclash-ha-bridge');
function run(code, modules=['core']) {
  const L=lauxlib.luaL_newstate(); lualib.luaL_openlibs(L);
  const execute=(source)=>{
    let rc=lauxlib.luaL_loadstring(L,to_luastring(source));
    if(rc===lua.LUA_OK) rc=lua.lua_pcall(L,0,lua.LUA_MULTRET,0);
    if(rc!==lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(L,-1)));
  };
  for(const name of modules) execute(`package.preload[${JSON.stringify(name)}]=function(...)\n${fs.readFileSync(path.join(root,name+'.lua'),'utf8')}\nend`);
  execute(code);
}
test('all router Lua sources compile in available Lua runtime',()=>{
  for(const name of fs.readdirSync(root).filter(n=>n.endsWith('.lua'))) {
    const L=lauxlib.luaL_newstate();
    const rc=lauxlib.luaL_loadstring(L,to_luastring(fs.readFileSync(path.join(root,name),'utf8')));
    assert.equal(rc,lua.LUA_OK,`${name}: ${rc===lua.LUA_OK?'':to_jsstring(lua.lua_tostring(L,-1))}`);
  }
});
test('node adapter restricts writes, encodes names, sanitizes configs and confirms readback',()=>run(`
local core=require('core'); local calls={}; local group={type='Selector',all={'A /?#','B'},now='B'}
local values={proxies={proxies={Group=group}},configs={mode='rule',secret='private'},group=group,delay={delay=42}}
local p={core=core,controller=function() return {url='http://127.0.0.1:9090',headers={Authorization='Bearer current'}} end,
 encode=function(v) return v end,decode=function(v) return values[v] end}
p.fetch=function(url,headers,budget,only,method,data)
 assert(headers.Authorization=='Bearer current');calls[#calls+1]={url=url,method=method,data=data}
 if method=='PUT' then group.now=data.name; return {} end
 if method=='PATCH' then values.configs.mode=data.mode;return {} end
 if url:find('/delay?',1,true) then assert(budget==7);return {},nil,'delay' end
 return {},nil,url:match('/proxies$') and 'proxies' or url:match('/configs$') and 'configs' or 'group'
end
package.preload.platform=function() return p end
local n=require('nodes')
local status,result=n.handle('/api/configs');assert(status==200 and result.mode=='rule' and result.secret==nil)
local old_fetch=p.fetch
p.fetch=function() values.providers={providers={P={url='https://private/token',proxies={{name='A',type='Shadowsocks',secret='private'}}}}};return {},nil,'providers' end
status,result=n.handle('/api/providers/proxies');assert(status==200 and result.providers.P.url==nil and result.providers.P.proxies[1].secret==nil and result.providers.P.proxies[1].name=='A')
p.fetch=old_fetch
status,result=n.handle('/api/select',{group='G /?#',name='A /?#'})
assert(status==200 and result.now=='A /?#')
assert(calls[#calls-1].url:find('/proxies/G%20%2F%3F%23',1,true) and calls[#calls-1].method=='PUT')
local count=#calls;assert(n.handle('/api/select',{group='G',name='absent'})==400 and #calls==count+1)
group.type='URLTest';assert(n.handle('/api/select',{group='G',name='B'})==400)
assert(n.handle('/api/mode',{mode='script'})==400)
status,result=n.handle('/api/mode',{mode='global'});assert(status==200 and result.mode=='global')
status,result=n.handle('/api/delay',{node='A /?#',url='https://test.example/204?a=1&b=2',timeout=5000})
assert(status==200 and result.latency['A /?#']==42)
assert(calls[#calls].url:find('url=https%3A%2F%2Ftest.example%2F204%3Fa%3D1%26b%3D2&timeout=5000',1,true))
for _,timeout in ipairs({0,5001,1.5,'5000'}) do assert(n.handle('/api/delay',{node='A',url='https://test.example',timeout=timeout})==400) end
assert(n.handle('/api/delay',{node='A',url='file:///private',timeout=5000})==400)
assert(n.handle('/api/mode',{mode='rule',endpoint='/private'})==400)
values.delay.delay=0;assert(n.handle('/api/delay',{node='A',url='https://test.example',timeout=5000})==503)
p.fetch=function() return nil,'remote_auth_failed' end
status,result=n.handle('/api/proxies');assert(status==503 and result.error.code=='remote_auth_failed')
`,['core','nodes']));
test('node API authenticates before bounded JSON reads and preserves zero-body legacy routes',()=>run(`
local core=require('core');local reads=0;local decoded={mode='rule'}
package.preload.platform=function() return {core=core,decode=function() return decoded end} end
package.preload.operations=function() return {} end
package.preload.nodes=function() return {handle=function(path,data) assert(data==decoded);return 200,data end} end
local api=require('api');local c={auth={mode='none'}}
local env={REQUEST_METHOD='POST',PATH_INFO='/api/mode',CONTENT_TYPE='application/json',CONTENT_LENGTH='15',read_body=function(n) reads=reads+1;assert(n==15);return '{"mode":"rule"}' end}
assert(api.handle(c,env)==200 and reads==1)
for _,length in ipairs({'8193','-1','1.5','bad','0'}) do env.CONTENT_LENGTH=length;assert(api.handle(c,env)==400) end
assert(reads==1);env.CONTENT_LENGTH='15';env.HTTP_TRANSFER_ENCODING='chunked';assert(api.handle(c,env)==400 and reads==1)
env.HTTP_TRANSFER_ENCODING=nil;env.CONTENT_TYPE='application/json-bogus';assert(api.handle(c,env)==400 and reads==1)
env.CONTENT_TYPE='application/json';env.PATH_INFO='/api/start';assert(api.handle(c,env)==400 and reads==1)
package.loaded.jwt={authorize=function() return false,403,'scope' end};c.auth.mode='jwt';env.PATH_INFO='/api/delay'
assert(api.handle(c,env)==403 and reads==1)
`,['core','api']));
test('nixio permissions use octal strings for runtime, atomic files and locks',()=>run(`
local directories={}; local modes={}
local function mode(value) assert(type(value)=='string' and value:match('^0[0-7][0-7][0-7]$'),'nixio requires an octal permission string') end
package.preload['nixio.fs']=function() return {
 stat=function(path) return directories[path] end,
 mkdir=function(path,value) mode(value); directories[path]={}; modes[path]=value; return true end,
 chmod=function(path,value) mode(value); modes[path]=value; return true end,
 rename=function() return true end, unlink=function() return true end,
 rmdir=function() return true end
} end
package.preload.nixio=function() return {getpid=function() return 42 end} end
package.preload['luci.jsonc']=function() return {stringify=function(s) return '"'..s..'"' end} end
io.open=function() return {write=function() return true end,close=function() return true end} end
local p=require('platform')
p.init()
assert(modes[p.root]=='0700')
p.atomic('/private/config.json',{enabled=true})
assert(modes['/private/config.json.42.tmp']=='0600')
assert(p.lock('control',{operation_id='example'}))
assert(modes[p.root..'/control.lock']=='0700')
assert(modes[p.root..'/control.lock/owner.json.42.tmp']=='0600')
`,['core','platform']));
test('quota exact bytes, zero/unlimited, overflow, malformed/conflicting fields',()=>run(`
local q=require('core')
local v=assert(q.quota('upload=5368709120; download=10737418240; total=536870912000; expire=1798675200'))
assert(v.upload==5368709120 and v.download==10737418240 and v.total==536870912000 and not v.used and not v.quota_type)
v=assert(q.quota('UPLOAD=0;download=0;total=0;expire=0'))
assert(v.total==0 and v.expire==0 and v.quota_type==nil)
assert(q.quota('upload=0;download=0;total=0').expire==nil)
v=assert(q.quota('upload=11;download=9;total=10')); assert(v.upload==11 and v.download==9 and not v.remaining)
v=assert(q.quota('upload=9007199254740990;download=1;total=9007199254740991')); assert(v.upload==9007199254740990 and not v.used)
for _,h in ipairs({'','upload=0;download=0','upload=-1;download=0;total=1','upload=1e2;download=0;total=1','upload=1.5;download=0;total=1','upload=1;upload=2;download=0;total=1','upload=9007199254740992;download=0;total=1','upload=0;download=0;total=1;expire=no'}) do assert(not q.quota(h),h) end
assert(q.quota('upload=1;upload=01;download=0;total=1'))
assert(q.quota('upload=9007199254740991;download=1;total=1'))
`));
test('final response headers and safe redirect origin policy',()=>run(`
local c=require('core')
local status,h=c.headers('HTTP/1.1 302 Found\\r\\nSubscription-Userinfo: bogus\\r\\nLocation: /next\\r\\n\\r\\nHTTP/2 200\\r\\nSUBSCRIPTION-USERINFO: upload=1;download=2;total=4\\r\\n\\r\\n')
assert(status==200 and h['subscription-userinfo']=='upload=1;download=2;total=4' and not h.location)
assert(not c.headers('HTTP/2 200\\nSubscription-Userinfo: a\\nSubscription-Userinfo: b\\n'))
assert(c.headers('HTTP/2 200\\nSet-Cookie: a\\nSet-Cookie: b\\nVary: Accept\\nVary: User-Agent\\n')==200)
status,h=c.headers('HTTP/2 200\\nSubscription-Userinfo: upload=1;download=2;total=3\\n\\nSubscription-Userinfo: upload=99;download=99;total=99\\n')
assert(status==200 and h['subscription-userinfo']=='upload=1;download=2;total=3')
local target,same=c.redirect('https://host.test/a/b','/new'); assert(target=='https://host.test/new' and same)
target,same=c.redirect('https://host.test/a','https://other.test/b'); assert(target and not same)
assert(not c.redirect('https://host.test/a','http://host.test/b'))
assert(not c.url('https://user:secret@host.test/a'))
assert(not c.url('https://host.test/a\\nHeader: bad'))
assert(not c.redirect('https://host.test/a','file:///etc/passwd'))
`));
test('cache retains valid values on errors and first failure uses null',()=>run(`
local c=require('core'); local null={}; local source={id='main',name='Main'}
local failed=c.cached(source,nil,100,nil,'fetch_failed',null)
assert(not failed.available and failed.stale and failed.upload==null and failed.used==nil and failed.updated_at==null and failed.expire==null)
local valid=c.cached(source,nil,101,assert(c.quota('upload=1;download=2;total=10')),nil,null)
assert(valid.available and not valid.stale and valid.download==2 and valid.used==nil and valid.updated_at==101 and valid.last_error==null)
local stale=c.cached(source,valid,102,nil,'fetch_failed',null)
assert(stale.available and stale.stale and stale.download==2 and stale.used==nil and stale.updated_at==101 and stale.last_attempt_at==102 and stale.last_error.code=='fetch_failed')
`));
const apiMock=`
local c=require('core'); local null={}; local stored={}; local locks={}; local counter=0
local config={auth={mode='none'},primary_subscription_id='main'}
local actual={enabled=true,openclash_running=true}
local p={core=c,null=null,root='/runtime',id=function() counter=counter+1; return string.rep('a',31)..counter end,
 lock_exists=function(k) return locks[k]~=nil end, lock=function(k,v) if locks[k] then return false end;locks[k]=v; return true end,
 unlock=function(k) locks[k]=nil end,owner=function(k) return locks[k] end,status=function() return actual end,
 save_operation=function(op) stored[op.operation_id]=op end,operation=function(id) return stored[id] end,
 readjson=function() return {checked_at=os.time()} end}
package.loaded.platform=p
local records={{id='main',available=false,stale=true,used=null}}
package.loaded.subscriptions={all=function() return {available=false,subscriptions=records} end}
local api=require('api')
local function req(method,path,token,length)
 return api.handle(config,{REQUEST_METHOD=method,PATH_INFO=path,HTTP_AUTHORIZATION=token and 'Bearer '..token,CONTENT_LENGTH=length})
end
`;
test('no-auth API permits queries and control and retains canonical PATH_INFO',()=>run(apiMock+`
local code=req('GET','/api/health'); assert(code==200)
code=req('GET','/api/health'); assert(code==200)
code=req('POST','/api/start'); assert(code==200)
code=req('GET','/api/health','irrelevant-header'); assert(code==200)
code=req('GET','/status'); assert(code==404)
code=req('GET','/api/nope'); assert(code==404)
code=req('GET','/api/start'); assert(code==405)
code=req('POST','/api/start',nil,'2'); assert(code==400)
code=req('GET','/api/quota'); assert(code==200)
config.primary_subscription_id='absent'; code=req('GET','/api/quota'); assert(code==200)
`,['core','operations','api']));
test('both quota routes return complete collections for zero, one and many records',()=>run(apiMock+`
for count=0,2 do
 records={};for i=1,count do records[i]={id='source'..i,available=false} end
 for _,route in ipairs({'/api/quota','/api/quota/all'}) do
  local code,q=req('GET',route);assert(code==200 and q.subscriptions==records and #q.subscriptions==count)
 end
end
`,['core','operations','api']));
test('API operation200/202 include top-level state,id,time; locks independent',()=>run(apiMock+`
local code,op=req('POST','/api/start')
assert(code==200 and op.state=='succeeded' and type(op.checked_at)=='number' and #op.operation_id==32)
code,op=req('POST','/api/stop')
assert(code==202 and op.state=='pending' and type(op.checked_at)=='number' and #op.operation_id==32)
local id=op.operation_id
code,op=req('POST','/api/stop'); assert(code==202 and op.operation_id==id)
code=req('POST','/api/start'); assert(code==409)
code,op=req('POST','/api/quota/refresh'); assert(code==202 and op.state=='pending')
code,op=req('GET','/api/operations/'..id); assert(code==200 and op.operation_id==id and op.state=='pending')
`,['core','operations','api']));
test('private config template and isolated web root',()=>{
 const c=JSON.parse(fs.readFileSync('router/files/etc/openclash-ha-bridge/config.json','utf8'));
 assert.ok(!('subscriptions' in c) && !('auto_discover' in c) && !('primary_subscription_id' in c)); assert.equal(c.port,8088);
 assert.deepEqual(fs.readdirSync(path.join(root,'www')),['cgi-bin']);
 assert.deepEqual(fs.readdirSync(path.join(root,'www/cgi-bin')),['api']);
});
test('configuration migrates removed credentials and rejects invalid modes and headers',()=>run(`
local core=require('core')
local function config() return {listen_address='192.168.1.1',port=8088,read_token=string.rep('r',32),write_token=string.rep('w',32),primary_subscription_id='main',subscriptions={{id='main',name='Main',url='https://example.test/sub'}}} end
assert(core.config(config()))
local c=config(); c.auth={mode='legacy'}; assert(core.config(c)); assert(c.auth.mode=='none' and not c.read_token and not c.write_token)
c=config(); assert(core.config(c)); assert(c.auth.mode=='none' and not c.read_token and not c.write_token)
c=config(); c.auth={mode='invalid'}; assert(not core.config(c))
c=config(); c.auth='none'; assert(not core.config(c))
c=config();c.mihomo='invalid stale snapshot';c.unknown={keep=true};assert(core.config(c));assert(c.mihomo==nil and c.unknown.keep)
c=config(); c.listen_address='0.0.0.0'; assert(not core.config(c))
c=config(); c.subscriptions[1].headers='bad'; assert(not core.sources(c.subscriptions))
c=config(); c.subscriptions[1].headers={Authorization='a\\r\\nInjected: value'}; assert(not core.sources(c.subscriptions))
c=config(); c.subscriptions[2]=c.subscriptions[1]; assert(not core.sources(c.subscriptions))
c=config(); c.auto_discover=false;assert(core.config(c));assert(c.subscriptions==nil and c.auto_discover==nil and c.primary_subscription_id==nil)
`));
test('discovered source validator preserves limits and rejects unsafe source headers and URLs',()=>run(`
local core=require('core')
local function source() return {id='stable',name='Provider',url='https://example.test/sub',headers={['User-Agent']='Clash'}} end
assert(core.sources({source()}))
for _,url in ipairs({'https://user:secret@example.test','file:///etc/passwd','https://example.test/#fragment'}) do
 local s=source();s.url=url;assert(not core.sources({s}))
end
local s=source();s.headers={['Bad Header']='value'};assert(not core.sources({s}))
local list={};for i=1,65 do local item=source();item.id='id'..i;list[i]=item end
assert(not core.sources(list));list[65]=nil;assert(core.sources(list))
list.extra=source();assert(not core.sources(list))
`));
const platformMock=`
local files={}; local chmod={}; local runs={}; local responses={}
package.preload['nixio.fs']=function() return {stat=function() return {} end,chmod=function(path,mode) chmod[path]=mode;return true end,unlink=function(path) files[path]=nil;return true end,rename=function(a,b) files[b]=files[a];files[a]=nil;return true end,readlink=function() end} end
package.preload.nixio=function() return {getpid=function() return 12 end} end
package.preload['luci.jsonc']=function() return {parse=function() return nil end,stringify=function(v) return string.format('%q',v) end} end
io.open=function(path,mode)
 if mode=='wb' then return {write=function(_,s) files[path]=s;return true end,close=function() return true end} end
 if files[path] then return {read=function(_,limit) return files[path]:sub(1,limit) end,close=function() return true end} end
end
local p=require('platform')
p.run=function(args,seconds,output,limit)
 local config=files[p.root..'/curl-12.conf']
 runs[#runs+1]={config=config,args=args,seconds=seconds,limit=limit}
 local response=table.remove(responses,1)
 files[p.root..'/curl-12.headers']=response.headers
 files[p.root..'/curl-12.body']=response.body or ''
 return response.good~=false
end
`;
test('status probes read current OpenClash controller UCI every time and never use snapshots',()=>run(platformMock+`
local port,secret='9090','FIRST'
local reads,unloads,fetches=0,0,0
p.uci=function() reads=reads+1;return {get=function(_,package,section,key)
 assert(package=='openclash' and section=='config')
 if key=='cn_port' then return port elseif key=='dashboard_password' then return secret end
end,unload=function(_,package) assert(package=='openclash');unloads=unloads+1 end} end
p.enabled=function() return true end;p.running=function() return true end;p.owner=function() end
p.decode=function() return {version='test'} end
p.fetch=function(url,headers,budget,headers_only)
 fetches=fetches+1;assert(url=='http://127.0.0.1:'..tonumber(port)..'/version' and budget==1 and headers_only==false)
 assert(headers.Authorization==(secret~='' and 'Bearer '..secret or nil));return {},nil,'version'
end
local c={mihomo={url='http://stale',secret='STALE'}}
assert(p.status(c,true).mihomo_available)
port,secret='9092','SECOND';assert(p.status(c,true).mihomo_available)
port,secret='1','';assert(p.status(c,true).mihomo_available)
port='65535';assert(p.status(c,true).mihomo_available)
assert(reads==4 and unloads==4 and fetches==4)
for _,value in ipairs({'0','65536','-1','1.5','8e3','9090;bad',''}) do
 port=value;local s=p.status(c,true);assert(not s.mihomo_available and s.error.code=='controller_config_invalid')
end
port='9090';secret=42;assert(p.status(c,true).error.code=='controller_config_invalid')
secret='bad\\nsecret';assert(p.status(c,true).error.code=='controller_config_invalid')
secret=nil;assert(p.status(c,true).error.code=='controller_config_missing')
secret='';port=nil;assert(p.status(c,true).error.code=='controller_config_missing')
assert(fetches==4 and reads==unloads)
p.status(c,false);assert(reads==unloads and fetches==4)
`,['core','platform']));
test('status honors explicit controller mocks and reports controller auth rejection',()=>run(platformMock+`
p.enabled=function() return true end;p.running=function() return true end;p.owner=function() end
local calls=0
p.controller=function() calls=calls+1;return {url='http://127.0.0.1:9090',headers={Authorization='Bearer current'}} end
p.fetch=function(url,headers) assert(headers.Authorization=='Bearer current');return nil,'remote_auth_failed' end
local s=p.status({},true);assert(calls==1 and not s.mihomo_available and s.error.code=='remote_auth_failed')
`,['core','platform']));
test('transport bounds GET and strips private headers on cross-origin redirect',()=>run(platformMock+`
responses={{headers='HTTP/2 302\\nLocation: https://other.test/new\\n\\n'},{headers='HTTP/2 200\\nSubscription-Userinfo: upload=1;download=2;total=10\\n\\n'}}
local h,e=p.fetch('https://first.test/sub',{Authorization='Bearer secret',Cookie='session=private',['X-Private']='secret',['User-Agent']='Clash'},25,true)
assert(h and not e and #runs==2)
assert(runs[1].config:find('Authorization: Bearer secret',1,true))
assert(not runs[2].config:find('secret',1,true) and not runs[2].config:find('private',1,true))
assert(runs[2].config:find('User-Agent: Clash',1,true))
assert(runs[1].config:find('request = "GET"',1,true) and runs[1].config:find('max-filesize = 2097152',1,true))
assert(runs[1].seconds<=21 and runs[1].args[2]=='--disable')
assert(next(files)==nil)
`,['core','platform']));
test('fixed controller transport writes JSON through private curl config and rejects redirects',()=>run(platformMock+`
responses={{headers='HTTP/2 204\\n\\n'}}
local h,e=p.fetch('http://127.0.0.1:9090/proxies/G',{Authorization='Bearer secret'},3,false,'PUT','{"name":"A"}')
assert(h and not e and runs[1].config:find('request = "PUT"',1,true))
assert(runs[1].config:find('Content-Type: application/json',1,true) and runs[1].config:find('data = ',1,true))
assert(#runs[1].args==4 and not runs[1].args[4]:find('secret',1,true) and next(files)==nil)
responses={{headers='HTTP/2 302\\nLocation: /other\\n\\n'}}
h,e=p.fetch('http://127.0.0.1:9090/proxies',{},3,false,'GET')
assert(not h and e=='unsafe_redirect' and next(files)==nil)
`,['core','platform']));
test('transport preserves same-origin auth and fails explicitly on auth/transfer errors',()=>run(platformMock+`
responses={{headers='HTTP/2 302\\nLocation: /next\\n\\n'},{headers='HTTP/2 401\\n\\n'}}
local h,e=p.fetch('https://first.test/sub',{Authorization='Bearer secret'},25,true)
assert(not h and e=='remote_auth_failed' and runs[2].config:find('Authorization: Bearer secret',1,true))
responses={{headers='HTTP/2 200\\nSubscription-Userinfo: upload=1;download=2;total=3\\n\\n',good=false}}
h,e=p.fetch('https://first.test/sub',{},25,true);assert(not h and e=='fetch_failed')
assert(next(files)==nil)
`,['core','platform']));
test('serializer retains JSON null and full exact-byte precision',()=>run(platformMock+`
assert(p.encode(9007199254740991)=='9007199254740991')
assert(p.encode({used=p.null})=='{"used":null}')
assert(p.encode({0,1,p.null})=='[0,1,null]')
`,['core','platform']));
test('control persists intention only on change and verifies actual state',()=>run(apiMock+`
local writes,commits,commands=0,0,0; local enabled=false; local running=false
p.uci=function() return {set=function() writes=writes+1;enabled=true;return true end,commit=function() commits=commits+1;return true end,unload=function() end} end
p.enabled=function() return enabled end;p.running=function() return running end
p.run=function(args,budget) commands=commands+1;assert(budget<=140);running=true;return true end
p.nixio={nanosleep=function() end}
local operations=require('operations')
assert(operations.control({action='start',operation_id='one'},config,os.time()+175))
assert(writes==1 and commits==1 and commands==1)
assert(operations.control({action='start',operation_id='two'},config,os.time()+175))
assert(writes==1 and commits==1 and commands==1)
p.run=function() enabled=false;return true end
running=false
local ok,e=operations.control({action='start',operation_id='three'},config,os.time()+175)
assert(not ok and e=='external_configuration_change')
`,['core','operations','api']));
test('queue watchdog fails interrupted/timed-out work and releases atomic lock',()=>run(apiMock+`
local operations=require('operations')
p.owner=function(k) return locks[k] end
p.run=function(args,budget) assert(budget==180 and args[3]=='job');return false end
local code,op=operations.submit('stop',config);assert(code==202)
operations.tick('control',config,false)
assert(op.state=='failed' and op.error.code=='operation_timeout' and not locks.control)
code,op=operations.submit('stop',config);op.state='running'
operations.tick('control',config,true)
assert(op.state=='failed' and op.error.code=='worker_interrupted' and not locks.control)
`,['core','operations','api']));
test('lifecycle commands keep watchdog without inherited file-size limits and verify nonzero exit',()=>run(apiMock+`
local enabled=true;local running=true;local now=100
os.time=function() return now end
p.enabled=function() return enabled end
p.running=function() return running end
p.uci=function() return {set=function(_,_,_,_,v) enabled=v=='1';return true end,commit=function() return true end,unload=function() end} end
p.nixio={nanosleep=function() now=now+1 end}
p.run=function(args,budget,output,limit)
 assert(args[1]=='/etc/init.d/openclash' and args[2]=='stop' and limit==false and budget<=140)
 running=false;return false,1
end
local op={action='stop',operation_id='test'}
local success,e=require('operations').control(op,{},200)
assert(success and not e and op.command_exit_code==1 and op.command_warning.code=='service_command_nonzero')
running=true
p.run=function() return false,127 end
success,e=require('operations').control({action='stop',operation_id='missing'}, {},200)
assert(not success and e=='service_command_failed')
`,['core','operations','api']));
test('quota read is network-free, has explicit nulls, and marks12h cache stale',()=>run(`
local core=require('core'); local null={}
local calls=0
package.loaded.platform={core=core,null=null,root='/runtime',readjson=function() return {subscriptions={{id='old',name='Old',available=true,stale=false,used=5,updated_at=os.time()-43200}}} end,atomic=function(_,cache) assert(cache.subscriptions[1].used==nil) end,fetch=function() calls=calls+1;error('must not fetch') end}
package.loaded.platform.uci=function() return {get=function() return nil end,unload=function() end} end
local subscriptions=require('subscriptions')
local result=subscriptions.all({subscriptions={{id='new',name='New'}}})
assert(result.available and #result.subscriptions==1 and calls==0)
assert(result.subscriptions[1].stale and result.subscriptions[1].expire==null)
assert(result.subscriptions[1].used==nil and result.subscriptions[1].quota_type==nil)
`,['core','subscriptions']));
test('refresh retains every source in partial atomic snapshots and failed values stay stale',()=>run(`
local core=require('core');local null={};local captures={};local attempts=0
local old={id='a',name='A',available=true,stale=false,upload=1,download=2,used=3,total=10,remaining=7,remaining_percent=70,updated_at=10}
package.loaded.platform={core=core,null=null,root='/runtime',readjson=function() return {subscriptions={old}} end,
 atomic=function(path,value) for _,r in ipairs(value.subscriptions) do assert(r.used==nil and r.remaining==nil and r.remaining_percent==nil and r.quota_type==nil) end;if #value.subscriptions==2 then captures[#captures+1]=true end end,
 fetch=function() attempts=attempts+1;if attempts==1 then return nil,'fetch_failed' end;return {['subscription-userinfo']='upload=0;download=0;total=0'} end,
 uci=function() return {get=function() return nil end,unload=function() end} end}
local subscriptions=require('subscriptions')
subscriptions.sources=function() return {{id='a',name='A',url='https://a.test'},{id='b',name='B',url='https://b.test'}} end
local ok,e=subscriptions.refresh({},os.time()+100)
assert(not ok and e=='refresh_failed' and attempts==2 and #captures==4)
`,['core','subscriptions']));
test('configuration provenance includes inline names only for the current unique source',()=>run(`
local core=require('core');local path='/etc/openclash/config/Main.yaml';local count=0
package.loaded.platform={core=core,null={},root='/runtime',
 readjson=function() return {subscriptions={{id='a',name='Main',config_file='Main.yaml'}}} end,
 uci=function() return {get=function() return path end,unload=function() end} end,
 fs={access=function() return true end},
 capture=function(args) count=count+1;assert(args[3]==path and args[4]=='--nodes');return 'names' end,
 decode=function() return {'Node A'} end}
local subscriptions=require('subscriptions')
local result=subscriptions.all({})
assert(result.config_sources[1]=='a' and result.config_nodes[1]=='Node A' and count==1)
path='/etc/openclash/config/Other.yaml'
result=subscriptions.all({})
assert(#result.config_sources==0 and #result.config_nodes==0 and count==1)
`,['core','subscriptions']));
test('UCI discovery keeps stable private registry IDs across URL token changes',()=>run(`
local core=require('core'); local registry;local saves=0;local url='https://example.test/sub?token=one';local sid='cfg123'
local c={listen_address='192.168.1.1',port=8088,auth={mode='none'},primary_subscription_id='main',auto_discover=true,subscriptions={},mihomo={url='http://127.0.0.1:9090',secret=''}}
package.loaded.platform={core=core,id=function() return string.rep('f',32) end,
 readjson=function() return registry end,atomic=function(_,v) registry=v;saves=saves+1 end,
 fs={access=function() return registry~=nil end},
 uci=function() return {get=function() return '/etc/openclash/config/Main.yaml' end,unload=function() end,
 foreach=function(_,package,section,callback)
  if section=='config_subscribe' then callback({name='Main',sub_ua='SourceAgent',sub_headers={'Authorization: Bearer token'}}) end
  if section=='subscribe_info' then callback({name='Main',url={url},['.type']='subscribe_info',['.name']=sid}) end
 end} end}
local subscriptions=require('subscriptions')
local a,e=subscriptions.sources(c);assert(not e and #a==1 and a[1].id=='auto_'..string.rep('f',32))
assert(a[1].headers.Authorization=='Bearer token' and a[1].headers['User-Agent']=='SourceAgent')
assert(a[1].config_file=='Main.yaml')
url='https://example.test/sub?token=two';sid='cfg456'
local b=subscriptions.sources(c);assert(b[1].id==a[1].id and b[1].url~=a[1].url and saves==1)
for key in pairs(registry) do assert(not key:find('token',1,true)) end
`,['core','subscriptions']));
test('discovery errors retain raw last-success cache stale and never revive manual sources',()=>run(`
local core=require('core');local null={};local stored
local old={id='auto_old',name='Old',available=true,upload=1,download=2,total=10,updated_at=123}
package.loaded.platform={core=core,null=null,root='/runtime',
 readjson=function() return {subscriptions={old}} end,
 atomic=function(_,value) stored=value end,
 uci=function() return {get=function() return nil end,unload=function() end} end,
 fetch=function() error('manual source must not be fetched') end}
local s=require('subscriptions')
local config={auto_discover=false,subscriptions={{id='manual',url='https://manual.test'}}}
local found,warning=s.sources(config);assert(#found==0 and warning=='discovery_config_missing')
local ok=s.refresh(config,os.time()+100);assert(not ok)
assert(#stored.subscriptions==1 and stored.discovery_error.code=='discovery_config_missing')
local record=stored.subscriptions[1]
assert(record.id=='auto_old' and record.upload==1 and record.download==2 and record.total==10)
assert(record.available and record.stale and record.updated_at==123 and record.used==nil and record.quota_type==nil)
`,['core','subscriptions']));
test('runtime status trusts procd-owned core PIDs and handles small-flash path',()=>run(platformMock+`
local service={openclash={instances={openclash={running=true,pid=123}}}}
local exe='/tmp/etc/openclash/core/clash_meta'
p.capture=function() return 'ubus data' end;p.decode=function() return service end
p.fs.readlink=function(path) if path=='/proc/123/exe' then return exe end end
p.fs.dir=function() local done=false;return function() if not done then done=true;return '123' end end end
assert(p.running()==true)
exe='/usr/bin/mihomo';assert(p.running()==false)
service={};assert(p.running()==false)
p.capture=function() return nil end
local running,e=p.running();assert(running==nil and e=='ubus_unavailable')
`,['core','platform']));
test('JWT subprocess verification bounds execution, enforces RSA key strength, and always cleans private request files',()=>run(platformMock+`
local dirs={};local removed={};local commands={};local bits=2048;local fail=false
p.id=function() return 'unique' end
p.fs.mkdir=function(path,mode) assert(mode=='0700');dirs[path]=true;return true end
p.fs.rmdir=function(path) dirs[path]=nil;return true end
p.fs.unlink=function(path) removed[path]=true;files[path]=nil;return true end
files['/etc/public.pem']='-----BEGIN PUBLIC KEY-----\\npublic\\n-----END PUBLIC KEY-----'
p.run=function(args,budget,output,limit)
 assert(budget==2 and limit==32)
 commands[#commands+1]=args
 if fail then error('sensitive subprocess failure') end
 if output then files[output]='Public-Key: ('..bits..' bit)' end
 return true
end
assert(p.verify_jwt('/etc/public.pem','header.claims',string.rep('s',256)))
assert(#commands==2 and commands[1][1]=='openssl' and commands[1][2]=='rsa')
assert(commands[2][2]=='dgst' and commands[2][3]=='-sha256' and commands[2][4]=='-verify' and commands[2][6]=='-signature')
assert(next(dirs)==nil and removed[p.root..'/jwt-12-unique/signature'])
bits=1024;commands={};assert(not p.verify_jwt('/etc/public.pem','x','y'));assert(#commands==1 and next(dirs)==nil)
bits=2048;fail=true;assert(not p.verify_jwt('/etc/public.pem','x','y'));assert(next(dirs)==nil)
fail=false;files['/etc/public.pem']='-----BEGIN PRIVATE KEY-----';commands={}
assert(not p.verify_jwt('/etc/public.pem','x','y'));assert(#commands==0 and next(dirs)==nil)
`,['core','platform']));
test('status reports owner transitions even before operation record publication and clears terminal transitions',()=>run(platformMock+`
p.enabled=function() return false end;p.running=function() return false end
local owner={action='start',state='pending',operation_id=string.rep('a',32),created_at=100,started_at=101}
local op
p.owner=function() return owner end;p.operation=function() return op end
local state=p.status({},false)
assert(state.service_state=='starting' and state.operation_id==owner.operation_id and state.started_at==101)
owner.action='stop';state=p.status({},false);assert(state.service_state=='stopping')
op={state='succeeded'};state=p.status({},false)
assert(state.service_state=='stopped' and state.operation_id==p.null and state.started_at==p.null)
`,['core','platform']));
