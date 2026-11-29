#!/bin/sh
set -eu
umask 077
# Usage: sh enable-jwt.sh /private/path/copied-ha-public.pem
[ "$(id -u)" = 0 ] || { echo 'Run as root.' >&2; exit 1; }
[ "$#" = 1 ] && [ -f "$1" ] || { echo 'Provide the HA public PEM filename.' >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || {
  echo 'Missing OpenSSL CLI. Install with: opkg update && opkg install openssl-util' >&2
  exit 1
}
lua - "$1" <<'LUA'
package.path='/usr/lib/openclash-ha-bridge/?.lua;'..package.path
local p=require('platform')
p.init()
local pem=assert(p.read(arg[1],16384),'public_key_unreadable')
assert(pem:match('^%-%-%-%-%-BEGIN PUBLIC KEY%-%-%-%-%-'),'public_spki_pem_required')
assert(not pem:find('PRIVATE KEY',1,true),'public_key_only')
local key='/etc/openclash-ha-bridge/ha-public.pem'
local pending=key..'.pending'
local f=assert(io.open(pending,'wb'),'public_key_write_failed')
assert(f:write(pem)); assert(f:close())
assert(p.fs.chmod(pending,'0600'),'public_key_permissions_failed')
local info=p.capture({'openssl','rsa','-pubin','-in',pending,'-text','-noout'},2)
local bits=info and tonumber(info:match('Public%-Key:%s*%((%d+) bit%)'))
assert(bits and bits>=2048,'rsa_public_key_invalid')
local c=p.config()
local backup='/etc/openclash-ha-bridge/config.pre-jwt-'..os.time()..'.json'
p.atomic(backup,c)
c.auth={mode='jwt',public_key_file=key,issuer='openclash-ha-control',audience='openclash-ha-bridge'}
assert(p.core.config(c),'jwt_configuration_invalid')
assert(p.fs.rename(pending,key),'public_key_install_failed')
p.atomic(p.config_path,c)
print('JWT-only authentication configured; all requests require signed JWTs.')
print('Private recovery config: '..backup)
LUA
/etc/init.d/openclash-ha-bridge restart
echo 'Return to HA setup and confirm the public-key step. No OpenClash control command was executed.'
