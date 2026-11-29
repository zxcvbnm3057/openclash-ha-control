#!/bin/sh
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run as root on the router.' >&2; exit 1; }
if [ -x /etc/init.d/openclash-ha-bridge ]; then
  /etc/init.d/openclash-ha-bridge stop
  /etc/init.d/openclash-ha-bridge disable
fi
rm -f /etc/init.d/openclash-ha-bridge
rm -rf /usr/lib/openclash-ha-bridge
echo 'Bridge removed. Private configuration and backups in /etc/openclash-ha-bridge are retained.'
echo 'OpenClash enable state, HA resources and HA configuration are unchanged.'
