#!/bin/sh
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run as root on the router.' >&2; exit 1; }
[ -f /etc/openwrt_release ] || { echo 'This installer requires OpenWrt/ImmortalWrt.' >&2; exit 1; }
cd "$(dirname "$0")"
if ! command -v timeout >/dev/null 2>&1; then
  echo 'Missing dependency: timeout. Install with: opkg update && opkg install coreutils-timeout' >&2
  exit 1
fi
for tool in lua curl uhttpd ubus uci timeout tar; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing dependency: $tool" >&2; exit 1; }
done
lua -e 'require("luci.jsonc"); require("uci"); require("nixio"); require("nixio.fs")' || {
  echo 'Missing Lua modules. Install the LuCI Lua compatibility/runtime dependencies for your OpenClash version.' >&2
  exit 1
}
[ -x /etc/init.d/openclash ] || { echo 'OpenClash is not installed.' >&2; exit 1; }
/etc/init.d/openclash enabled || {
  echo 'Enable the OpenClash boot entry first: /etc/init.d/openclash enable' >&2
  echo 'This does not change openclash.config.enable; it permits persisted enable intent to survive reboot.' >&2
  exit 1
}
[ -f /etc/ssl/certs/ca-certificates.crt ] || { echo 'Install ca-bundle before using TLS subscription sources.' >&2; exit 1; }
code=/usr/lib/openclash-ha-bridge
service=/etc/init.d/openclash-ha-bridge
private=/etc/openclash-ha-bridge
umask 077
mkdir -p "$private"
backup="$private/backup-$(date +%Y%m%d%H%M%S)-$$"
mkdir "$backup"
if [ -d "$code" ]; then cp -Rp "$code" "$backup/code"; fi
if [ -f "$service" ]; then cp -p "$service" "$backup/service"; fi
if [ -f "$private/config.json" ]; then cp -p "$private/config.json" "$backup/config.json"; fi
was_running=0
if [ -x "$service" ] && "$service" running >/dev/null 2>&1; then
  was_running=1
  "$service" stop
fi
rollback() {
  echo "Installation failed; restoring previous code from $backup" >&2
  if [ -f "$backup/config.json" ]; then cp -p "$backup/config.json" "$private/config.json"; fi
  if [ -d "$backup/code" ]; then
    rm -rf /usr/lib/openclash-ha-bridge
    cp -Rp "$backup/code" "$code"
  else
    rm -rf /usr/lib/openclash-ha-bridge
  fi
  if [ -f "$backup/service" ]; then
    cp -p "$backup/service" "$service"
    if [ "$was_running" = 1 ]; then "$service" start || echo 'Previous service could not restart; inspect logread.' >&2; fi
  else
    rm -f /etc/init.d/openclash-ha-bridge
  fi
}
trap 'rollback' EXIT
mkdir -p /usr/lib
cp -R files/usr/lib/openclash-ha-bridge /usr/lib/
cp files/etc/init.d/openclash-ha-bridge "$service"
chmod 755 "$service"
find "$code" -type d -exec chmod 755 {} \;
find "$code" -type f -exec chmod 644 {} \;
find "$code" -type f -name '*.sh' -exec chmod 755 {} \;
chmod 755 "$code/www/cgi-bin/api"
if [ ! -f "$private/config.json" ]; then
  cp files/etc/openclash-ha-bridge/config.json "$private/config.json"
fi
cp files/etc/openclash-ha-bridge/config.schema.json "$private/config.schema.json"
chmod 700 "$private"
chmod 600 "$private/config.json"
lua -e 'package.path="/usr/lib/openclash-ha-bridge/?.lua;"..package.path; local p=require("platform"); local c=assert(p.readjson(p.config_path),"configuration_unreadable"); p.core.migrate(c); p.atomic(p.config_path,c)'
if [ "$was_running" = 1 ]; then
  "$service" start
  ready=0
  for attempt in 1 2 3 4 5; do
    sleep 1
    if lua -e '
      package.path="/usr/lib/openclash-ha-bridge/?.lua;"..package.path
      local p=require("platform"); local c=p.config()
      if c.auth and c.auth.mode=="jwt" then
        local _,err=p.fetch("http://"..c.listen_address..":"..c.port.."/cgi-bin/api/api/health",{},3,false)
        if err~="remote_auth_failed" then os.exit(1) end
        for _,kind in ipairs({"control","refresh"}) do
          local heartbeat=p.readjson(p.root.."/"..kind..".heartbeat.json")
          if not heartbeat or os.time()-heartbeat.checked_at>200 then os.exit(1) end
        end
        os.exit(0)
      end
      local h,err,body=p.fetch("http://"..c.listen_address..":"..c.port.."/cgi-bin/api/api/health",{},3,false)
      local result=body and p.decode(body)
      if err or not h or type(result)~="table" or result.available~=true then os.exit(1) end
    '; then ready=1; break; fi
  done
  [ "$ready" = 1 ] || { echo 'Upgraded service failed readiness check.' >&2; exit 1; }
fi
trap - EXIT
echo "Installed. Recovery backup: $backup"
echo "Review $private/config.json, then enable/start the service. Existing configuration is retained."
