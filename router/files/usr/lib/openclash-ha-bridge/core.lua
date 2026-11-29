local M = {}
local MAX = 9007199254740991
M.MAX = MAX
function M.error(code, message) return {code=code, message=message or code} end
function M.integer(value)
  if type(value) ~= 'string' or not value:match('^%d+$') then return nil end
  local n = tonumber(value)
  if not n or n > MAX or n < 0 or n % 1 ~= 0 then return nil end
  -- Compare decimal text as Lua doubles round MAX+1 before comparisons.
  local s = value:gsub('^0+', ''); if s == '' then s = '0' end
  if #s > 16 or (#s == 16 and s > '9007199254740991') then return nil end
  return n
end
function M.quota(header)
  if type(header) ~= 'string' or header == '' then return nil, 'missing_userinfo' end
  local values, seen = {}, {}
  for part in (header .. ';'):gmatch('(.-);') do
    if part:match('%S') then
      local k, v = part:match('^%s*([%w_]+)%s*=%s*(.-)%s*$')
      if not k then return nil, 'invalid_userinfo' end
      k = k:lower()
      if k == 'upload' or k == 'download' or k == 'total' or k == 'expire' then
        local n = M.integer(v)
        if not n then return nil, 'invalid_' .. k end
        if seen[k] and values[k] ~= n then return nil, 'conflicting_' .. k end
        values[k], seen[k] = n, true
      end
    end
  end
  if not seen.upload or not seen.download or not seen.total then return nil, 'missing_fields' end
  return values
end
function M.headers(raw)
  local status, headers
  local ended=false
  for line in (raw .. '\n'):gmatch('(.-)\n') do
    line = line:gsub('\r$', '')
    local n = line:match('^HTTP/%S+%s+(%d%d%d)')
    if n then status, headers, ended = tonumber(n), {}, false
    elseif headers and line == '' then ended=true
    elseif headers and not ended then
      local k, v = line:match('^([^:%s]+):%s*(.-)%s*$')
      if k then
        k = k:lower()
        if (k=='subscription-userinfo' or k=='location') and headers[k] and headers[k] ~= v then return nil, nil, 'conflicting_headers' end
        headers[k] = v
      end
    end
  end
  if not status then return nil, nil, 'invalid_response' end
  return status, headers
end
function M.url(url)
  if type(url) ~= 'string' or url:find('[%c%s\\]') or url:find('#', 1, true) then return nil end
  local scheme, authority, path = url:match('^(https?)://([^/]+)(.*)$')
  if not scheme or authority:find('@', 1, true) or authority:find('?', 1, true) then return nil end
  if not authority:match('^[%w%.%-]+:%d+$') and not authority:match('^[%w%.%-]+$') and not authority:match('^%[[%x:]+%]:?%d*$') then return nil end
  local origin = scheme .. '://' .. authority:lower()
  origin = origin:gsub(scheme == 'https' and ':443$' or ':80$', '')
  return {scheme=scheme, origin=origin, authority=authority, path=path == '' and '/' or path}
end
function M.redirect(url, location)
  local base = M.url(url)
  if not base or not location then return nil end
  local target = location
  if location:match('^[%a][%w+%.%-]*:') and not location:match('^https?://') then return nil end
  if location:sub(1,2) == '//' then target = base.scheme .. ':' .. location
  elseif location:sub(1,1) == '/' then target = base.scheme .. '://' .. base.authority .. location
  elseif not location:match('^https?://') then
    target = base.scheme .. '://' .. base.authority .. base.path:gsub('[^/]*$', '') .. location
  end
  local parsed = M.url(target)
  if not parsed or (base.scheme == 'https' and parsed.scheme ~= 'https') then return nil end
  return target, parsed.origin == base.origin
end
function M.migrate(c)
  if type(c) ~= 'table' then return c end
  if c.auth == nil or (type(c.auth)=='table' and c.auth.mode=='legacy') then c.auth={mode='none'} end
  c.read_token, c.write_token = nil, nil
  c.mihomo = nil
  c.subscriptions, c.auto_discover, c.primary_subscription_id = nil, nil, nil
  return c
end
function M.config(c)
  if type(c) ~= 'table' then return nil, 'config_invalid' end
  M.migrate(c)
  local auth=c.auth
  if type(auth)~='table' or (auth.mode~='jwt' and auth.mode~='none') then return nil,'config_auth' end
  if auth and auth.mode=='jwt' then
    if type(auth.public_key_file)~='string' or not auth.public_key_file:match('^/[%w%._/%-]+$') or #auth.public_key_file>512 or auth.public_key_file:find('/../',1,true) then return nil,'config_auth' end
    if auth.issuer~='openclash-ha-control' or auth.audience~='openclash-ha-bridge' then return nil,'config_auth' end
  end
  if type(c.listen_address) ~= 'string' or not c.listen_address:match('^%d+%.%d+%.%d+%.%d+$') or c.listen_address == '0.0.0.0' then return nil, 'config_listen' end
  local first = tonumber(c.listen_address:match('^(%d+)'))
  for octet in c.listen_address:gmatch('%d+') do if tonumber(octet)>255 then return nil,'config_listen' end end
  if first==0 or first>=224 then return nil,'config_listen' end
  if type(c.port) ~= 'number' or c.port%1~=0 or c.port<1024 or c.port>65535 then return nil, 'config_port' end
  return c
end
function M.sources(sources)
  if type(sources)~='table' then return nil,'config_subscriptions' end
  for k in pairs(sources) do if type(k)~='number' or k%1~=0 or k<1 or k>#sources then return nil,'config_subscriptions' end end
  if #sources>64 then return nil,'config_subscription_limit' end
  local ids={}
  for _, s in ipairs(sources) do
    if type(s)~='table' or type(s.id)~='string' or not s.id:match('^[%w_%-]+$') or #s.id>64 or ids[s.id] or not M.url(s.url) or type(s.name)~='string' then return nil,'config_subscription' end
    ids[s.id]=true
    if s.headers~=nil and type(s.headers)~='table' then return nil,'config_headers' end
    for k,v in pairs(s.headers or {}) do if type(k)~='string' or not k:match('^[%w%-]+$') or type(v)~='string' or v:find('[%c]') then return nil,'config_headers' end end
  end
  return sources
end
function M.authorize(c, method, token)
  if type(c.auth)=='table' and c.auth.mode=='none' then return true end
  return false, 401
end
function M.cached(source, old, now, values, err, null)
  local out={id=source.id,name=source.name}
  out.config_file=source.config_file
  for _,k in ipairs({'upload','download','total','expire','updated_at'}) do
    out[k]=(values and values[k]) or (not values and old and old[k]) or null
  end
  out.available=values~=nil or (old and old.available==true) or false
  out.last_attempt_at=now; out.last_error=err and M.error(err) or null
  out.updated_at=values and now or (old and old.updated_at) or null
  out.stale=err~=nil or not out.available
  return out
end
return M
