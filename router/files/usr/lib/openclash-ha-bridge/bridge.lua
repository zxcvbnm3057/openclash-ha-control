package.path='/usr/lib/openclash-ha-bridge/?.lua;'..package.path
local p=require('platform')
local function main()
  p.init()
  local c=p.config()
  local mode=arg[1]
  if mode=='validate' then
    if not p.fs.access('/usr/bin/timeout') and not p.fs.access('/bin/timeout') then error('timeout_missing') end
    if c.auth and c.auth.mode=='jwt' then
      if not p.fs.access('/usr/bin/openssl') and not p.fs.access('/bin/openssl') then error('jwt_openssl_missing') end
      local info=p.capture({'openssl','rsa','-pubin','-in',c.auth.public_key_file,'-text','-noout'},2)
      local bits=info and tonumber(info:match('Public%-Key:%s*%((%d+) bit%)'))
      if not bits or bits<2048 then error('jwt_public_key_invalid') end
    end
    io.write(c.listen_address..'\n'..c.port..'\n'); return
  end
  if mode=='cgi' then
    local env={}
    for _,k in ipairs({'REQUEST_METHOD','HTTP_AUTHORIZATION','PATH_INFO','CONTENT_LENGTH','CONTENT_TYPE','HTTP_TRANSFER_ENCODING'}) do env[k]=os.getenv(k) end
    env.read_body=function(length) return io.read(length) end
    local status,data=require('api').handle(c,env)
    local labels={[200]='OK',[202]='Accepted',[400]='Bad Request',[401]='Unauthorized',[403]='Forbidden',[404]='Not Found',[405]='Method Not Allowed',[409]='Conflict',[500]='Internal Server Error',[503]='Service Unavailable'}
    io.write('Status: '..status..' '..labels[status]..'\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n')
    if status==401 then io.write('WWW-Authenticate: Bearer\r\n') end
    io.write('\r\n'..p.encode(data)..'\n'); return
  end
  if mode=='job' then require('operations').job(arg[2],arg[3],c); return end
  if mode~='worker' or (arg[2]~='control' and arg[2]~='refresh') then error('invalid_mode') end
  local kind=arg[2]; local operations=require('operations')
  operations.tick(kind,c,true)
  local next_refresh=0; local last_cleanup=0
  if kind=='refresh' then
    local cache=p.readjson(p.root..'/quota.json')
    for _,s in ipairs(cache and cache.subscriptions or {}) do
      if type(s.last_attempt_at)=='number' then next_refresh=math.max(next_refresh,s.last_attempt_at+21600) end
    end
  end
  while true do
    c=p.config()
    p.atomic(p.root..'/'..kind..'.heartbeat.json',{checked_at=os.time()})
    if kind=='refresh' and os.time()>=next_refresh then
      if not p.lock_exists('refresh') then operations.submit('refresh',c); next_refresh=os.time()+21600 end
    end
    operations.tick(kind,c,false)
    if os.time()-last_cleanup>3600 then
      last_cleanup=os.time()
      for name in p.fs.dir(p.root) do
        if name:match('^op%-%x+%.json$') then
          local op=p.readjson(p.root..'/'..name)
          if op and (op.state=='succeeded' or op.state=='failed') and os.time()-op.checked_at>86400 then p.fs.unlink(p.root..'/'..name) end
        end
      end
    end
    p.nixio.nanosleep(1)
  end
end
local safe_errors={}
safe_errors.jwt_openssl_missing=true
safe_errors.jwt_public_key_invalid=true
safe_errors.config_auth=true
for _,code in ipairs({'config_invalid','config_listen','config_port','config_primary','config_discovery','config_subscriptions','config_subscription_limit','config_subscription','config_headers','runtime_directory_failed','runtime_permissions_failed','write_failed','atomic_write_failed','random_unavailable','lock_write_failed','unlock_failed','source_registry_invalid','timeout_missing','invalid_mode','invalid_operation'}) do safe_errors[code]=true end
local ok,err=pcall(main)
if not ok then
  local code=tostring(err):match('([%w_]+)$')
  if not safe_errors[code] then code='runtime_failure' end
  if arg[1]=='cgi' then
    io.write('Status: 500 Internal Server Error\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n{"error":{"code":"'..code..'","message":"Bridge operation failed"}}\n')
  else io.stderr:write('openclash-ha-bridge: '..code..'\n') end
  os.exit(1)
end
