local p=require('platform')
local operations=require('operations')
local M={}
function M.handle(c,env)
  local method=env.REQUEST_METHOD or ''
  local token=(env.HTTP_AUTHORIZATION or ''):match('^Bearer ([^%s]+)$')
  local authenticated,status,reason
  if c.auth and c.auth.mode=='jwt' then authenticated,status,reason=require('jwt').authorize(c.auth,method,token,p)
  else authenticated,status=p.core.authorize(c,method,token) end
  if not authenticated then return status,{error=p.core.error(status==403 and 'forbidden' or 'unauthorized'),auth_reason=reason or p.null,checked_at=os.time()} end
  local path=env.PATH_INFO or ''
  local routes={['/api/health']='GET',['/api/status']='GET',['/api/quota']='GET',['/api/quota/all']='GET',['/api/start']='POST',['/api/stop']='POST',['/api/quota/refresh']='POST'}
  local operation=path:match('^/api/operations/([a-f0-9]+)$')
  local allowed=operation and 'GET' or routes[path]
  if not allowed then return 404,{error=p.core.error('not_found')} end
  if allowed~=method then return 405,{error=p.core.error('method_not_allowed')} end
  local length=tonumber(env.CONTENT_LENGTH or '0')
  if not length or length~=0 or (env.HTTP_TRANSFER_ENCODING and env.HTTP_TRANSFER_ENCODING~='') then return 400,{error=p.core.error('body_not_supported')} end
  if path=='/api/health' then
    local now=os.time()
    for _,kind in ipairs({'control','refresh'}) do
      local heartbeat=p.readjson(p.root..'/'..kind..'.heartbeat.json')
      if not heartbeat or type(heartbeat.checked_at)~='number' or now-heartbeat.checked_at>200 then return 503,{error=p.core.error('worker_unavailable')} end
    end
    return 200,{available=true,checked_at=now}
  end
  if path=='/api/status' then return 200,p.status(c,true) end
  if operation then
    local op=p.operation(operation); if not op then return 404,{error=p.core.error('operation_not_found')} end
    return 200,op
  end
  if method=='POST' then
    local kind=path=='/api/quota/refresh' and 'refresh' or 'control'
    local heartbeat=p.readjson(p.root..'/'..kind..'.heartbeat.json')
    if not heartbeat or type(heartbeat.checked_at)~='number' or os.time()-heartbeat.checked_at>200 then return 503,{error=p.core.error('worker_unavailable')} end
    return operations.submit(path=='/api/quota/refresh' and 'refresh' or path:match('/([^/]+)$'),c)
  end
  local all=require('subscriptions').all(c)
  return 200,all
end
return M
