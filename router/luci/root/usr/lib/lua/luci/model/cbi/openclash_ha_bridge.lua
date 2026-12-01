local ui = require('luci.model.openclash_ha_bridge')
local translate = require('luci.i18n').translate
local settings, problem = ui.settings()
settings = settings or {}
local m = SimpleForm('openclash_ha_bridge', translate('OpenClash HA Bridge'), translate('Configure the Bridge listener and authentication, and manage the Bridge service.'))
m.submit = false
m.reset = false
local s = m:section(SimpleSection)
local status = s:option(DummyValue, '_status', translate('Status'))
status.template = 'openclash_ha_bridge/status'
local address = s:option(Value, 'listen_address', translate('LAN listen IPv4 address'))
address.default = settings.listen_address or ui.lan() or ''
if settings.bootstrap then address.default = ui.lan() or settings.listen_address end
address.rmempty = false
local port = s:option(Value, 'port', translate('Listen port (1024–65535)'))
port.default = tostring(settings.port or 8088)
port.rmempty = false
local jwt = s:option(Flag, 'jwt', translate('Enable JWT-only authentication'))
jwt.default = settings.jwt and '1' or '0'
jwt.rmempty = false
jwt.optional = false
jwt.description = translate('When disabled, queries and control require no authentication. Disabling JWT retains the saved public key; enable it again to resume verification.')
local key = s:option(TextValue, 'public_key', translate('HA RSA public PEM (at least 2048 bits)'))
key.rows = 8
key.default = settings.public_key or ''
key.forcewrite = true
key.rmempty = true
key.optional = true
key.description = translate('Maximum 16 KiB. Public key only; never paste a private key. Leave blank to retain the installed key. No key is required for no authentication.')
function key.cfgvalue() return settings.public_key or '' end
local controls = s:option(DummyValue, '_controls')
controls.template = 'openclash_ha_bridge/controls'
if problem then m.errmessage = problem end
function m.handle(self, state, data)
  if state == FORM_VALID then
    local ok, message = ui.save(data.listen_address, data.port, ui.checked(data.jwt), data.public_key)
    if ok then self.message=message else self.errmessage=message end
  end
  return true
end
return m
