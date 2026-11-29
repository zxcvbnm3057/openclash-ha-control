local core=require('core')
local fs=require('nixio.fs')
local nixio=require('nixio')
local ok,json=pcall(require,'luci.jsonc')
if not ok then json=require('cjson') end
local M={root='/var/run/openclash-ha-bridge', config_path='/etc/openclash-ha-bridge/config.json'}
M.null={}
function M.decode(s)
  local success,v=pcall(json.parse or json.decode,s)
  if success then return v end
end
function M.encode(v)
  if v==M.null or v==nil or (json.null~=nil and v==json.null) then return 'null' end
  if type(v)=='number' then
    if v~=v or v==math.huge or v==-math.huge then error('invalid_number') end
    return string.format('%.17g',v)
  end
  if type(v)=='string' then return (json.stringify or json.encode)(v) end
  if type(v)=='boolean' then return v and 'true' or 'false' end
  if type(v)~='table' then error('invalid_json_type') end
  local array=true; local count=0
  for k in pairs(v) do count=count+1; if type(k)~='number' or k%1~=0 or k<1 then array=false end end
  if array and count~=#v then array=false end
  local out={}
  if array then for _,item in ipairs(v) do out[#out+1]=M.encode(item) end
  else for k,item in pairs(v) do out[#out+1]=M.encode(tostring(k))..':'..M.encode(item) end end
  return (array and '[' or '{')..table.concat(out,',')..(array and ']' or '}')
end
function M.read(path,limit)
  local f=io.open(path,'rb'); if not f then return nil end
  local s=f:read((limit or 262144)+1); f:close()
  if not s or #s>(limit or 262144) then return nil end
  return s
end
function M.readjson(path) local s=M.read(path); return s and M.decode(s) end
function M.quote(s) return "'" .. tostring(s):gsub("'", "'\\''") .. "'" end
function M.init()
  if not fs.stat(M.root) and not fs.mkdir(M.root,'0700') then error('runtime_directory_failed') end
  if not fs.chmod(M.root,'0700') then error('runtime_permissions_failed') end
end
function M.atomic(path,v)
  local temp=path..'.'..tostring(nixio.getpid())..'.tmp'
  local f=io.open(temp,'wb'); if not f then error('write_failed') end
  if not fs.chmod(temp,'0600') then f:close(); fs.unlink(temp); error('runtime_permissions_failed') end
  local good=f:write(M.encode(v)); local closed=f:close()
  if not good or not closed or not fs.rename(temp,path) then fs.unlink(temp); error('atomic_write_failed') end
end
function M.config()
  local c,err=core.config(M.readjson(M.config_path))
  if not c then error(err) end
  return c
end
function M.id()
  local f=io.open('/dev/urandom','rb'); if not f then error('random_unavailable') end
  local s=f:read(16); f:close(); if not s or #s~=16 then error('random_unavailable') end
  return (s:gsub('.',function(c) return string.format('%02x',c:byte()) end))
end
function M.run(args,seconds,output,limit)
  local parts={}; for _,a in ipairs(args) do parts[#parts+1]=M.quote(a) end
  local dest=output and M.quote(output) or '/dev/null'
  local file_limit=limit==false and '' or ('ulimit -f '..tostring(limit or 128)..'; ')
  local command='umask 077; '..file_limit..'exec timeout -s KILL '..tostring(seconds)..' '..table.concat(parts,' ')..' >'..dest..' 2>/dev/null'
  local rc,_,code=os.execute(command)
  return rc==0 or rc==true, type(rc)=='number' and math.floor(rc/256) or code
end
function M.capture(args,seconds)
  local path=M.root..'/capture-'..nixio.getpid()
  local good=M.run(args,seconds or 2,path)
  local s=M.read(path,65536); fs.unlink(path)
  if good then return s end
end
function M.verify_jwt(key_path,message,signature)
  local dir=M.root..'/jwt-'..nixio.getpid()..'-'..M.id()
  if not fs.mkdir(dir,'0700') then return false,'jwt_runtime_directory_failed' end
  local function write(name,data)
    local f=io.open(dir..'/'..name,'wb'); if not f then error('jwt_io') end
    local good=f:write(data); local closed=f:close()
    if not good or not closed then error('jwt_io') end
  end
  local ok,verified=pcall(function()
    local key=M.read(key_path,16384)
    if not key or not key:match('^%s*%-%-%-%-%-BEGIN PUBLIC KEY%-%-%-%-%-') and not key:match('^%s*%-%-%-%-%-BEGIN RSA PUBLIC KEY%-%-%-%-%-') then return false end
    write('public.pem',key); write('message',message); write('signature',signature)
    if not M.run({'openssl','rsa','-pubin','-in',dir..'/public.pem','-text','-noout'},2,dir..'/key-info',32) then return false end
    local info=M.read(dir..'/key-info',16384)
    local bits=info and tonumber(info:match('Public%-Key:%s*%((%d+) bit%)'))
    if not bits or bits<2048 then return false end
    return M.run({'openssl','dgst','-sha256','-verify',dir..'/public.pem','-signature',dir..'/signature','-sigopt','rsa_padding_mode:pkcs1',dir..'/message'},2,nil,32)
  end)
  for _,name in ipairs({'public.pem','message','signature','key-info'}) do fs.unlink(dir..'/'..name) end
  fs.rmdir(dir)
  return ok and verified==true, not ok and 'jwt_verifier_error' or (verified~=true and 'jwt_signature_rejected' or nil)
end
local function config_escape(s) return '"'..s:gsub('\\','\\\\'):gsub('"','\\"')..'"' end
function M.fetch(url,headers,budget,headers_only,method,payload)
  local fixed_method=method~=nil
  method=method or 'GET'
  if method~='GET' and method~='PUT' and method~='PATCH' then return nil,'invalid_method' end
  if not core.url(url) then return nil,'invalid_url' end
  local started=os.time(); local current=url; local active=headers or {}
  local stem=M.root..'/curl-'..nixio.getpid()
  local cfg,hdr,body=stem..'.conf',stem..'.headers',stem..'.body'
  local function clean() fs.unlink(cfg); fs.unlink(hdr); fs.unlink(body) end
  for redirect=0,3 do
    local remaining=math.min(20,budget-(os.time()-started))
    if remaining<1 then clean(); return nil,'fetch_timeout' end
    local f=io.open(cfg,'wb'); if not f then clean(); return nil,'fetch_config_failed' end
    if not fs.chmod(cfg,'0600') then f:close(); clean(); return nil,'fetch_permissions_failed' end
    local lines={'url = '..config_escape(current),'silent','request = '..config_escape(method),'connect-timeout = 5','max-time = '..remaining,'max-filesize = 2097152','proto = "=http,https"','dump-header = '..config_escape(hdr),'output = '..config_escape(body)}
    if payload then
      lines[#lines+1]='header = "Content-Type: application/json"'
      lines[#lines+1]='data = '..config_escape(payload)
    end
    for k,v in pairs(active) do lines[#lines+1]='header = '..config_escape(k..': '..v) end
    f:write(table.concat(lines,'\n')..'\n'); f:close()
    local good,exit=M.run({'curl','--disable','--config',cfg},remaining+1,nil,4096)
    local raw=M.read(hdr,65536)
    local status,h,e=core.headers(raw or '')
    -- Curl may stop after the bounded body even though usable headers arrived.
    -- Such a transfer is deliberately treated as a failure, never as fresh data.
    if not good then
      clean()
      local codes={[6]='remote_dns_failed',[7]='remote_connection_failed',[28]='fetch_timeout',[60]='remote_tls_failed',[137]='fetch_timeout'}
      return nil,codes[exit] or 'fetch_failed'
    end
    if not status then clean(); return nil,e end
    if status>=200 and status<300 then
      local payload=headers_only and nil or M.read(body,2097152)
      clean(); return h,nil,payload
    end
    if status==301 or status==302 or status==303 or status==307 or status==308 then
      if fixed_method then clean(); return nil,'unsafe_redirect' end
      if redirect==3 then clean(); return nil,'redirect_limit' end
      local target,same=core.redirect(current,h.location)
      if not target then clean(); return nil,'unsafe_redirect' end
      if not same then
        local public={}
        for k,v in pairs(active) do if k:lower()=='user-agent' or k:lower()=='accept' then public[k]=v end end
        active=public
      end
      current=target
    else clean(); return nil, (status==401 or status==403) and 'remote_auth_failed' or 'remote_http_error' end
  end
  clean(); return nil,'redirect_limit'
end
function M.lock(kind,record)
  local dir=M.root..'/'..kind..'.lock'
  if not fs.mkdir(dir,'0700') then return false end
  local success=pcall(M.atomic,dir..'/owner.json',record)
  if not success then fs.rmdir(dir); error('lock_write_failed') end
  return true
end
function M.unlock(kind)
  fs.unlink(M.root..'/'..kind..'.lock/owner.json')
  if not fs.rmdir(M.root..'/'..kind..'.lock') then error('unlock_failed') end
end
function M.owner(kind) return M.readjson(M.root..'/'..kind..'.lock/owner.json') end
function M.lock_exists(kind) return fs.stat(M.root..'/'..kind..'.lock')~=nil end
function M.operation(id)
  if type(id)~='string' or not id:match('^[a-f0-9]+$') or #id~=32 then return nil end
  return M.readjson(M.root..'/op-'..id..'.json')
end
function M.save_operation(op) M.atomic(M.root..'/op-'..op.operation_id..'.json',op) end
function M.uci() return require('uci').cursor() end
function M.controller()
  local u=M.uci()
  local port=u:get('openclash','config','cn_port')
  local secret=u:get('openclash','config','dashboard_password')
  u:unload('openclash')
  if port==nil or secret==nil then return nil,'controller_config_missing' end
  local number=core.integer(port)
  if not number or number<1 or number>65535 or type(secret)~='string' or secret:find('[%c]') then return nil,'controller_config_invalid' end
  local headers={}
  if secret~='' then headers.Authorization='Bearer '..secret end
  return {url='http://127.0.0.1:'..number,headers=headers}
end
function M.enabled()
  local u=M.uci(); local v=u:get('openclash','config','enable'); u:unload('openclash')
  if v~='0' and v~='1' then return nil,'uci_enable_invalid' end
  return v=='1'
end
local function core_process(pid)
  if type(pid)~='number' or pid<1 or pid%1~=0 then return false end
  local exe=fs.readlink('/proc/'..pid..'/exe')
  return exe and (exe:match('^/etc/openclash/core/clash') or exe:match('^/etc/openclash/clash') or exe:match('^/tmp/etc/openclash/core/clash'))~=nil or false
end
function M.running()
  local raw=M.capture({'ubus','call','service','list','{"name":"openclash"}'},1)
  local service=raw and M.decode(raw)
  if type(service)~='table' then return nil,'ubus_unavailable' end
  local item=service.openclash
  if not item then return false end
  if type(item.instances)~='table' then return nil,'ubus_instances_invalid' end
  for _,instance in pairs(item.instances) do
    if instance.running==true and core_process(instance.pid) then return true end
  end
  -- Some OpenClash releases supervise the shell wrapper, whose core is a child.
  local parents={}
  for _,i in pairs(item.instances) do if i.running==true and type(i.pid)=='number' then parents[i.pid]=true end end
  local processes={}
  local iter=fs.dir('/proc')
  if not iter then return nil,'proc_unavailable' end
  for entry in iter do
    local pid=tonumber(entry)
    if pid then
      local stat=M.read('/proc/'..entry..'/stat',8192)
      local ppid=stat and tonumber(stat:match('^%d+ %(.+%) %S (%d+)'))
      if ppid then processes[pid]=ppid end
    end
  end
  for pid in pairs(processes) do
    if core_process(pid) then
      local ancestor=pid
      for _=1,64 do
        if parents[ancestor] then return true end
        ancestor=processes[ancestor]; if not ancestor then break end
      end
    end
  end
  return false
end
function M.status(c,probe)
  local enabled,ue=M.enabled(); local running,re=M.running()
  local state=running==nil and 'unknown' or (running and 'running' or 'stopped')
  if enabled~=nil and running~=nil and enabled~=running then state='error' end
  local owner=M.owner('control'); local op=owner and M.operation(owner.operation_id)
  local active=op or owner
  if active and (active.state=='pending' or active.state=='running') then state=active.action=='start' and 'starting' or 'stopping'
  else active=nil end
  local available,me=false,nil
  if probe then
    local controller,err=M.controller()
    me=err
    if controller then
      local _,fetch_error,body=M.fetch(controller.url..'/version',controller.headers,1,false)
      local version=body and M.decode(body)
      available=not fetch_error and type(version)=='table' and type(version.version)=='string'
      me=fetch_error or (not available and 'mihomo_invalid_response' or nil)
    end
  end
  return {enabled=enabled==nil and M.null or enabled,openclash_running=running==nil and M.null or running,mihomo_available=available,service_state=state,operation_id=active and active.operation_id or M.null,started_at=active and (active.started_at or active.created_at) or M.null,checked_at=os.time(),error=(ue or re or me) and core.error(ue or re or me) or M.null}
end
M.fs=fs; M.nixio=nixio; M.core=core
return M
