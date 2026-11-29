#!/bin/sh
set -eu
cd "$(dirname "$0")"
address="${1:-192.168.137.1}"
case "$address" in *[!0-9.]*|'') echo 'An explicit LAN IPv4 address is required.' >&2; exit 1;; esac
umask 077
if ! command -v timeout >/dev/null 2>&1; then
  echo 'Missing dependency: timeout. Bridge requires a real process watchdog.' >&2
  echo 'On ImmortalWrt 24.10 install it with: opkg update && opkg install coreutils-timeout' >&2
  echo 'Then rerun the deployment command. No packages or services changed.' >&2
  exit 1
fi
for tool in lua curl uhttpd ubus uci timeout; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing dependency: $tool; no packages installed automatically." >&2; exit 1; }
done
lua -e 'require("luci.jsonc"); require("uci"); require("nixio"); require("nixio.fs")'
# Installing does not alter OpenClash boot policy during a read-only test.
if ! /etc/init.d/openclash enabled; then
  echo 'OpenClash boot entry is disabled. Installer requires it enabled; no change made.' >&2
  exit 1
fi
sh install.sh
lua - "$address" <<'LUA'
package.path='/usr/lib/openclash-ha-bridge/?.lua;'..package.path
local p=require('platform')
p.init()
local c=p.readjson(p.config_path)
assert(type(c)=='table','configuration_unreadable')
p.core.migrate(c)
if c.auth.mode=='none' and not c.listener_configured and c.listen_address=='192.168.1.1' then
  c.listen_address=arg[1]
  c.listener_configured=true
  assert(p.core.config(c),'configuration_invalid')
  p.atomic(p.config_path,c)
  print('No-auth Bridge listener configured; controller settings are read automatically on each probe.')
else
  assert(p.core.config(c),'existing_configuration_invalid')
  print('Existing private configuration preserved.')
end
p.atomic(p.config_path,c)
LUA
/etc/init.d/openclash-ha-bridge start
if lua -e 'package.path="/usr/lib/openclash-ha-bridge/?.lua;"..package.path;local c=require("platform").config();os.exit(c.auth and c.auth.mode=="jwt" and 0 or 1)'; then
  echo 'JWT mode preserved. Use the HA setup flow or a client with the paired private key to test authenticated HTTP.'
  exit 0
fi
lua test-router.lua
echo 'Bridge left running for inspection; boot autostart was not enabled by this test.'
