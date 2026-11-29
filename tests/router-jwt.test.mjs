import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {lua,lauxlib,lualib,to_luastring,to_jsstring}=require('fengari');
const root=path.resolve('router/files/usr/lib/openclash-ha-bridge');
const keys=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const now=1795900000;
const claims={iss:'openclash-ha-control',aud:'openclash-ha-bridge',iat:now,nbf:now,exp:now+60,scope:'control'};
function token(c=claims,h={alg:'RS256',typ:'JWT'},key=keys.privateKey){
 const text=v=>Buffer.from(typeof v==='string'?v:JSON.stringify(v)).toString('base64url');
 const message=text(h)+'.'+text(c);
 return message+'.'+crypto.sign('RSA-SHA256',Buffer.from(message),key).toString('base64url');
}
function runtime(){
 const L=lauxlib.luaL_newstate();lualib.luaL_openlibs(L);
 const execute=source=>{
  let rc=lauxlib.luaL_loadstring(L,to_luastring(source));
  if(rc===lua.LUA_OK)rc=lua.lua_pcall(L,0,0,0);
  assert.equal(rc,lua.LUA_OK,rc===lua.LUA_OK?'':to_jsstring(lua.lua_tostring(L,-1)));
 };
 const push=v=>{
  if(typeof v==='string')lua.lua_pushstring(L,to_luastring(v));
  else if(typeof v==='number')lua.lua_pushnumber(L,v);
  else if(typeof v==='boolean')lua.lua_pushboolean(L,v);
  else if(v&&typeof v==='object'){lua.lua_newtable(L);for(const [k,x] of Object.entries(v)){push(x);lua.lua_setfield(L,-2,to_luastring(k));}}
  else lua.lua_pushnil(L);
 };
 lua.lua_pushjsfunction(L,()=>{try{push(JSON.parse(to_jsstring(lua.lua_tostring(L,1))));}catch{lua.lua_pushnil(L);}return 1;});lua.lua_setglobal(L,to_luastring('decode'));
 let verifies=0;
 lua.lua_pushjsfunction(L,()=>{
  verifies++;
  const message=Buffer.from(lua.lua_tolstring(L,2));const signature=Buffer.from(lua.lua_tolstring(L,3));
  lua.lua_pushboolean(L,crypto.verify('RSA-SHA256',message,keys.publicKey,signature));return 1;
 });lua.lua_setglobal(L,to_luastring('verify'));
 for(const name of ['core','jwt','api'])execute(`package.preload[${JSON.stringify(name)}]=function(...)\n${fs.readFileSync(path.join(root,name+'.lua'),'utf8')}\nend`);
 execute(`os.time=function() return ${now} end
 p={core=require('core'),decode=decode,verify_jwt=verify}
 auth={mode='jwt',public_key_file='/etc/openclash-ha-bridge/ha-public.pem',issuer='openclash-ha-control',audience='openclash-ha-bridge'}
 function check(t,method,want)
  local ok,status=require('jwt').authorize(auth,method,t,p)
  assert((ok and 200 or status)==want,'unexpected authorization result')
 end`);
 return {execute,verifies:()=>verifies};
}
test('RS256 authenticates real RSA signatures and enforces scopes and five second clock skew',()=>{
 const r=runtime();
 for(const [c,method,want] of [[claims,'GET',200],[claims,'POST',200],[{...claims,scope:'read'},'GET',200],[{...claims,scope:'read'},'POST',403],[{...claims,iat:now+5,nbf:now+5,exp:now+65},'GET',200],[{...claims,iat:now-60,nbf:now-60,exp:now-4},'GET',200]])r.execute(`check(${JSON.stringify(token(c))},'${method}',${want})`);
});
test('JWT rejects malformed, forged and invalid claims without static-token fallback',()=>{
 const r=runtime();
 const invalid=[{iss:'other'},{aud:['openclash-ha-bridge']},{scope:'read control'},{scope:['control']},{scope:'write'},{iat:String(now)},{iat:now+.5},{iat:9007199254740992},{nbf:now+6},{exp:now+61},{exp:now-5},{exp:now},{iat:now+6},{nbf:now-1},{nbf:now+60},{iat:null},{nbf:null},{exp:null}];
 for(const change of invalid)r.execute(`check(${JSON.stringify(token({...claims,...change}))},'GET',401)`);
 for(const raw of [JSON.stringify(claims).replace('"iat":'+now,'"iat":1.7959e9'),JSON.stringify(claims).replace('"scope":"control"','"scope":"control","scope":"read"'),JSON.stringify(claims).replace('"iat":'+now,'"iat":01795900000')])r.execute(`check(${JSON.stringify(token(raw))},'GET',401)`);
 const wrong=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
 for(const t of [token(claims,undefined,wrong.privateKey),'r'.repeat(32),'x'.repeat(8193),token()+'.x',token().replace(/.$/,'='),'a.b.c',token(claims,{alg:'HS256',typ:'JWT'}),token(claims,{alg:'none',typ:'JWT'}),token(claims,{alg:'RS256',typ:'jwt'}),token(claims,{alg:'RS256',typ:'JWT',crit:'anything'})])r.execute(`check(${JSON.stringify(t)},'GET',401)`);
 r.execute(`assert(not require('core').authorize({auth=auth,write_token='static'},'POST','static'))`);
});
test('signature is checked before claims JSON is decoded; strict canonical base64url',()=>{
 const r=runtime();
 r.execute(`local j=require('jwt'); assert(j.base64url('Zg')=='f'); assert(not j.base64url('Zh')); assert(not j.base64url('Zg==')); assert(not j.base64url('A')); assert(not j.base64url('Zm8+'))
 local original=p.decode;p.decode=function(s) assert(not s:find('openclash%-ha%-control'));return original(s) end`);
 const wrong=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
 r.execute(`check(${JSON.stringify(token(claims,undefined,wrong.privateKey))},'GET',401)`);
 assert.equal(r.verifies(),1);
});
test('JWT configuration needs no static tokens and rejects invalid auth modes',()=>{
 const r=runtime();r.execute(`local c={listen_address='192.168.1.1',port=8088,auth=auth,primary_subscription_id='main',subscriptions={}}
 assert(p.core.config(c));auth.mode='unknown';assert(not p.core.config(c));auth.mode='jwt';auth.issuer='other';assert(not p.core.config(c));auth.issuer='openclash-ha-control';auth.public_key_file='/bad/../key';assert(not p.core.config(c))`);
});
test('migration preserves JWT settings, removes credentials and fails closed for unknown auth',()=>{
 const r=runtime();r.execute(`local core=require('core')
 local c={auth=auth,read_token='old-read',write_token='old-write',unknown={keep=true}}
 assert(core.migrate(c)==c and c.auth==auth and c.auth.mode=='jwt' and c.unknown.keep)
 assert(not c.read_token and not c.write_token and c.auth.public_key_file=='/etc/openclash-ha-bridge/ha-public.pem')
 core.migrate(c); assert(c.auth==auth)
 for _,mode in ipairs({'unknown','legacy'}) do
   assert(not core.authorize({auth={mode=mode},write_token='static'},'POST','static'))
 end
 assert(not core.authorize({},'GET',nil))
 for _,method in ipairs({'GET','POST'}) do assert(core.authorize({auth={mode='none'}},method,nil)) end`);
});
test('API routes JWT mode through verification and never authorizes legacy credentials',()=>{
 const r=runtime();
 r.execute(`package.loaded.platform=p
 package.loaded.operations={submit=function() return 202,{operation_id='test'} end}
 p.root='/runtime';p.readjson=function() return {checked_at=os.time()} end
 config={auth=auth,read_token=string.rep('r',32),write_token=string.rep('w',32)}
 function request(t,method,path,want)
  local status,body=require('api').handle(config,{HTTP_AUTHORIZATION='Bearer '..t,REQUEST_METHOD=method,PATH_INFO=path})
  assert(status==want)
  if want==401 then assert(body.error.code=='unauthorized' and body.error.message=='unauthorized') end
 end
 request(config.write_token,'POST','/api/start',401)`);
 r.execute(`request(${JSON.stringify(token())},'POST','/api/start',202)
 request(${JSON.stringify(token({...claims,scope:'read'}))},'POST','/api/start',403)
 request(${JSON.stringify(token({...claims,scope:'read'}))},'GET','/api/health',200)`);
});
test('native OpenSSL rsa inspection and dgst verification match router command arguments',t=>{
 const probe=spawnSync('openssl',['version'],{encoding:'utf8'});
 if(probe.error?.code==='ENOENT'){t.skip('OpenSSL unavailable');return;}
 const dir=path.resolve('.router-jwt-'+crypto.randomBytes(8).toString('hex'));fs.mkdirSync(dir);
 try{
  const message=token().split('.').slice(0,2).join('.');
  fs.writeFileSync(path.join(dir,'public.pem'),keys.publicKey.export({type:'spki',format:'pem'}));
  fs.writeFileSync(path.join(dir,'message'),message);fs.writeFileSync(path.join(dir,'signature'),crypto.sign('RSA-SHA256',Buffer.from(message),keys.privateKey));
  const info=spawnSync('openssl',['rsa','-pubin','-in',path.join(dir,'public.pem'),'-text','-noout'],{encoding:'utf8'});
  assert.equal(info.status,0,info.stderr);assert.match(info.stdout,/Public-Key:\s*\(2048 bit\)/);
  const args=['dgst','-sha256','-verify',path.join(dir,'public.pem'),'-signature',path.join(dir,'signature'),'-sigopt','rsa_padding_mode:pkcs1',path.join(dir,'message')];
  assert.equal(spawnSync('openssl',args).status,0);
  fs.appendFileSync(path.join(dir,'message'),'tampered');assert.notEqual(spawnSync('openssl',args).status,0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
