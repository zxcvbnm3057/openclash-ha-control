local M = {}
function M.tr(text)
  return require('luci.model.openclash_ha_bridge_i18n').translate(text)
end
function M.checked(value) return value==true or value=='1' or value==1 end
package.path = '/usr/lib/openclash-ha-bridge/?.lua;' .. package.path
local p = require('platform')
local fs = require('nixio.fs')
local directory = '/etc/openclash-ha-bridge'
local keyfile = directory .. '/ha-public.pem'
local lock = directory .. '/.luci.lock'

local function write(path, text)
  local f = assert(io.open(path, 'wb'), 'file_write_failed')
  if not fs.chmod(path, '0600') then f:close(); error('file_permissions_failed') end
  local good = f:write(text)
  local closed = f:close()
  assert(good and closed, 'file_write_failed')
end

function M.pem(text)
  if type(text) ~= 'string' or #text > 16384 then return nil end
  local label, body, ending = text:match('^%s*%-%-%-%-%-BEGIN ([A-Z ]+)%-%-%-%-%-%s*([A-Za-z0-9+/=%s]+)%s*%-%-%-%-%-END ([A-Z ]+)%-%-%-%-%-%s*$')
  return (label == 'PUBLIC KEY' or label == 'RSA PUBLIC KEY') and label == ending and body:match('%S') ~= nil
end

function M.lan()
  local u = p.uci()
  local address = u:get('network', 'lan', 'ipaddr')
  u:unload('network')
  if type(address) == 'string' then return address:match('^(%d+%.%d+%.%d+%.%d+)') end
end

function M.settings()
  local c = p.readjson(p.config_path)
  if type(c) ~= 'table' then return nil, 'Cannot read config.json; check installation and permissions.' end
  local public=p.read(keyfile,16384)
  return {listen_address=c.listen_address, port=c.port, public_key=M.pem(public) and public or '', jwt=type(c.auth)=='table' and c.auth.mode=='jwt', bootstrap=not c.listener_configured and c.listen_address=='192.168.1.1'}
end

function M.status()
  local ok, result = pcall(function()
    p.init()
    local c = p.config()
    local s = p.status(c, true)
    local raw = p.capture({'ubus','call','service','list','{"name":"openclash-ha-bridge"}'}, 2)
    local services = raw and p.decode(raw)
    local bridge = 'stopped'
    if type(services) ~= 'table' then error('bridge_status_failed') end
    local item = services['openclash-ha-bridge']
    if item then
      if type(item.instances) ~= 'table' then error('bridge_status_failed') end
      local http = item.instances.http
      bridge = http and http.running == true and 'running' or 'stopped'
    end
    local message = 'Bridge: '..bridge..'; OpenClash: '..tostring(s.service_state)..'; Mihomo: '..(s.mihomo_available and 'available' or 'unavailable')
    local jwt=type(c.auth)=='table' and c.auth.mode=='jwt'
    message=message..'; '..M.tr('Authentication')..': '..(jwt and 'JWT (RS256)' or M.tr('No authentication'))
    if jwt then message=message..'; '..M.tr('Public key')..': '..M.tr(M.pem(p.read(c.auth.public_key_file,16384)) and 'Loaded' or 'Missing or invalid') end
    if type(s.error)=='table' and s.error~=p.null then
      local code = type(s.error.code)=='string' and s.error.code:match('^[%w_]+$') and s.error.code or 'probe_failed'
      message = message..'. '..code..': check OpenClash, Mihomo controller settings and router logs.'
    end
    return message
  end)
  if ok then return result end
  return 'Status unavailable. Save valid settings, then check ubus, OpenClash and router logs.'
end

function M.save(address, port, jwt, pem)
  if not fs.stat(directory) and not fs.mkdir(directory, '0700') then return nil, 'Cannot create configuration directory.' end
  if not fs.chmod(directory, '0700') then return nil, 'Cannot secure configuration directory.' end
  if not fs.mkdir(lock, '0700') then return nil, 'Settings are busy; retry. If interrupted, remove /etc/openclash-ha-bridge/.luci.lock after checking no save is running.' end
  local ok, result = pcall(function()
    p.init()
    local c = p.readjson(p.config_path)
    assert(type(c)=='table', 'config_read_failed')
    p.core.migrate(c)
    assert(type(address)=='string' and type(port)=='string' and port:match('^%d+$'), 'settings_invalid')
    c.listen_address, c.port = address, tonumber(port)
    c.listener_configured=true
    if not jwt then c.auth={mode='none'} end
    local install = type(pem)=='string' and pem:match('%S') ~= nil
    if install then
      assert(M.pem(pem), 'public_key_only_max_16k')
      write(lock..'/public.pem', pem)
    end
    if install or jwt then
      local source = install and lock..'/public.pem' or keyfile
      local existing = install and pem or p.read(source, 16384)
      assert(M.pem(existing), 'public_key_required')
      assert(fs.chmod(source, '0600'), 'public_key_permissions_failed')
      local info = p.capture({'openssl','rsa','-pubin','-in',source,'-text','-noout'}, 2)
      local bits = info and tonumber(info:match('Public%-Key:%s*%((%d+) bit%)'))
      assert(bits and bits>=2048, 'rsa_2048_required_check_openssl_util')
    end
    if jwt then
      assert(c.auth==nil or type(c.auth)=='table', 'config_auth')
      c.auth = c.auth or {}
      c.auth.mode, c.auth.public_key_file = 'jwt', keyfile
      c.auth.issuer, c.auth.audience = 'openclash-ha-control', 'openclash-ha-bridge'
    end
    local valid, err = p.core.config(c)
    assert(valid, err)
    local old = install and p.read(keyfile, 16384)
    if install then assert(fs.rename(lock..'/public.pem', keyfile), 'key_install_failed') end
    local saved = pcall(p.atomic, p.config_path, c)
    if not saved then
      if install then
        if old then write(lock..'/restore.pem', old); assert(fs.rename(lock..'/restore.pem', keyfile), 'key_restore_failed')
        else assert(fs.unlink(keyfile), 'key_restore_failed') end
      end
      error('config_write_failed')
    end
    return true
  end)
  fs.unlink(lock..'/public.pem')
  fs.unlink(lock..'/restore.pem')
  local cleaned = fs.rmdir(lock)
  if not ok then
    local code = tostring(result):match('([%w_]+)$') or 'save_failed'
    return nil, 'Settings were not saved: '..code..'. Check values, filesystem permissions and openssl-util; retry.'
  end
  if not cleaned then return nil, 'Settings saved, but lock cleanup failed; check directory permissions before retrying.' end
  return true, 'Settings saved. Stop and start the Bridge to apply. OpenClash was not changed.'
end

function M.command(action)
  if action ~= 'start' and action ~= 'stop' then return nil, 'Invalid Bridge action.' end
  local ok, good = pcall(function()
    p.init()
    if action=='start' then p.config() end
    return p.run({'/etc/init.d/openclash-ha-bridge',action}, 15, nil, false)
  end)
  if not ok or not good then return nil, 'Bridge command failed or timed out. Check saved settings, procd and router logs; refresh status before retrying.' end
  return true, 'Bridge '..action..' command completed. Refresh status to verify.'
end
return M
