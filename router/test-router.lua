package.path='/usr/lib/openclash-ha-bridge/?.lua;'..package.path
local p=require('platform')
p.init()
local c=p.config()
assert(c.auth.mode=='none','use_jwt_client_for_jwt_mode')
local base='http://'..c.listen_address..':'..c.port..'/cgi-bin/api/api'
local function request(path,token,method)
  local env={REQUEST_METHOD=method or 'GET',PATH_INFO='/api'..path,CONTENT_LENGTH='0'}
  if token then env.HTTP_AUTHORIZATION='Bearer '..token end
  -- HTTP path is tested separately below; this also checks dispatcher permission boundaries.
  return require('api').handle(c,env)
end
local ready=false
for _=1,15 do
  local _,err,body=p.fetch(base..'/health',{},3,false)
  local data=body and p.decode(body)
  if not err and type(data)=='table' and data.available==true then ready=true; break end
  p.nixio.nanosleep(1)
end
assert(ready,'unauthenticated_http_health_failed')
print('PASS unauthenticated HTTP health')
assert(p.core.authorize(c,'POST',nil),'unauthenticated_control_not_allowed')
print('PASS no-auth control authorization (no command executed)')
local before=p.enabled()
local _,snapshot=request('/status')
print('STATUS '..p.encode(snapshot))
local controller,ve=p.controller()
local body
if controller then local _; _,ve,body=p.fetch(controller.url..'/version',controller.headers,3,false) end
local version=body and p.decode(body)
print('CORE '..p.encode({available=not ve and type(version)=='table',version=type(version)=='table' and version.version or p.null,error=ve or p.null}))
-- Initial refresh is already queued by the worker. Wait without submitting control.
for _=1,190 do
  if not p.lock_exists('refresh') then break end
  p.nixio.nanosleep(1)
end
local _,all=request('/quota/all')
local summary={}
for _,q in ipairs(all.subscriptions or {}) do
  summary[#summary+1]={id=q.id,available=q.available,stale=q.stale,last_error=q.last_error,updated_at=q.updated_at}
end
print('QUOTA '..p.encode({subscriptions=summary,discovery_error=all.discovery_error}))
assert(p.enabled()==before,'openclash_enable_changed_during_test')
local code,collection=request('/quota')
assert(code==200 and type(collection.subscriptions)=='table','quota_collection_required')
assert(#summary>0,'no_subscription_discovered; check OpenClash UCI/YAML sources')
local fresh=false
for _,q in ipairs(summary) do if q.available==true and q.stale==false then fresh=true end end
assert(fresh,'no_fresh_quota; inspect redacted QUOTA errors')
print('PASS fresh quota available; OpenClash persisted enable state unchanged')
