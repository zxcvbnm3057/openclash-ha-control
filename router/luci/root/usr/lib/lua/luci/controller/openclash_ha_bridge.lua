module('luci.controller.openclash_ha_bridge', package.seeall)

function index()
  local page = entry({'admin','services','openclash-ha-bridge'}, form('openclash_ha_bridge'), 'OpenClash HA Bridge', 60)
  page.dependent = false
  page.sysauth = 'root'
  local action = entry({'admin','services','openclash-ha-bridge','action'}, post('bridge_action'))
  action.leaf = true
  action.sysauth = 'root'
  local status = entry({'admin','services','openclash-ha-bridge','status'}, call('bridge_status'))
  status.leaf = true
  status.sysauth = 'root'
end

function bridge_status()
  local http = require('luci.http')
  http.header('Cache-Control', 'no-store')
  http.prepare_content('application/json')
  http.write_json(require('luci.model.openclash_ha_bridge').status())
end

function bridge_action()
  local http = require('luci.http')
  local ok, message = require('luci.model.openclash_ha_bridge').command(http.formvalue('action'))
  http.prepare_content('text/plain; charset=utf-8')
  if not ok then http.status(400, 'Bridge command failed') end
  http.write(message)
end
