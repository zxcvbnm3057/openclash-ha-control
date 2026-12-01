local M = {}
local i18n = require('luci.i18n')
local translate = i18n.translate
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
  if type(c) ~= 'table' then return nil, translate('Cannot read config.json; check installation and permissions.') end
  local public=p.read(keyfile,16384)
  return {listen_address=c.listen_address, port=c.port, public_key=M.pem(public) and public or '', jwt=type(c.auth)=='table' and c.auth.mode=='jwt', bootstrap=not c.listener_configured and c.listen_address=='192.168.1.1'}
end

function M.status()
  local initialized = pcall(p.init)
  local bridge_ok, bridge = pcall(function()
    assert(initialized)
    local raw = p.capture({'ubus','call','service','list','{"name":"openclash-ha-bridge"}'}, 2)
    local services = raw and p.decode(raw)
    assert(type(services) == 'table')
    local item = services['openclash-ha-bridge']
    if item then assert(type(item.instances) == 'table') end
    local http = item and item.instances.http
    if http then assert(type(http.running) == 'boolean') end
    return http and http.running == true
  end)

  local openclash_ok, s = pcall(function()
    assert(initialized)
    return p.status(nil, true)
  end)
  local unknown = translate('Status unavailable')
  local openclash = unknown
  if openclash_ok then
    if s.service_state == 'starting' then openclash = translate('OpenClash is starting')
    elseif s.service_state == 'stopping' then openclash = translate('OpenClash is stopping')
    elseif s.openclash_running == true then openclash = translate('OpenClash is running')
    elseif s.openclash_running == false then openclash = translate('OpenClash is stopped') end
    openclash = i18n.translatef('%s, %s', openclash,
      s.mihomo_available and translate('Mihomo detected') or translate('Mihomo not detected'))
  end

  local config_ok, c = pcall(p.config)
  return {
    bridge = bridge_ok and (bridge and translate('Bridge is running') or translate('Bridge is stopped')) or unknown,
    openclash = openclash,
    auth = config_ok and (c.auth and c.auth.mode == 'jwt' and 'JWT' or translate('No authentication')) or unknown
  }
end

function M.save(address, port, jwt, pem)
  if not fs.stat(directory) and not fs.mkdir(directory, '0700') then return nil, translate('Cannot create configuration directory.') end
  if not fs.chmod(directory, '0700') then return nil, translate('Cannot secure configuration directory.') end
  if not fs.mkdir(lock, '0700') then return nil, translate('Settings are busy; retry. If interrupted, remove /etc/openclash-ha-bridge/.luci.lock after checking no save is running.') end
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
    return nil, i18n.translatef('Settings were not saved: %s. Check values, filesystem permissions and openssl-util; retry.', code)
  end
  if not cleaned then return nil, translate('Settings saved, but lock cleanup failed; check directory permissions before retrying.') end
  return true, translate('Settings saved. Stop and start the Bridge to apply.')
end

function M.command(action)
  if action ~= 'start' and action ~= 'stop' then return nil, translate('Invalid Bridge action.') end
  local ok, good = pcall(function()
    p.init()
    if action=='start' then p.config() end
    return p.run({'/etc/init.d/openclash-ha-bridge',action}, 15, nil, false)
  end)
  if not ok or not good then return nil, translate('Bridge command failed or timed out. Check saved settings, procd and router logs.') end
  if action == 'start' then return true, translate('Bridge start command completed.') end
  return true, translate('Bridge stop command completed.')
end
return M
