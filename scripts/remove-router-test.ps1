param(
  [string]$Router = '192.168.137.1',
  [string]$User = 'root',
  [int]$Port = 22
)
$ErrorActionPreference = 'Stop'
if ($Router -notmatch '^[a-zA-Z0-9.-]+$' -or $User -notmatch '^[a-zA-Z0-9_-]+$' -or $Port -lt 1 -or $Port -gt 65535) {
  throw 'Invalid SSH host, user or port.'
}
$command = @'
set -eu
[ "$(id -u)" = 0 ] || exit 1
if opkg status luci-app-openclash-ha-bridge 2>/dev/null | grep -q '^Status: .* installed'; then
  echo 'An IPK installation exists. Refusing test-file cleanup; remove the package with opkg first.' >&2
  exit 1
fi
before="$(uci -q get openclash.config.enable)"
if [ -x /etc/init.d/openclash-ha-bridge ]; then
  /etc/init.d/openclash-ha-bridge stop
  /etc/init.d/openclash-ha-bridge disable
fi
rm -f /etc/init.d/openclash-ha-bridge
rm -rf /usr/lib/openclash-ha-bridge
rm -rf /etc/openclash-ha-bridge
rm -rf /var/run/openclash-ha-bridge
for candidate in /tmp/openclash-ha-test-*; do
  [ -e "$candidate" ] || [ -L "$candidate" ] || continue
  name="${candidate##*/}"
  suffix="${name#openclash-ha-test-}"
  [ "${#suffix}" = 32 ] || continue
  case "$suffix" in *[!0-9a-f]*) continue;; esac
  if [ -L "$candidate" ]; then
    echo "Refusing unexpected symlink: $candidate" >&2
    exit 1
  fi
  resolved="$(readlink -f "$candidate")"
  [ "$resolved" = "$candidate" ] && [ -d "$resolved/router" ] && [ -f "$resolved/package.tar.gz" ] || {
    echo "Refusing unexpected staging content: $candidate" >&2
    exit 1
  }
  echo "Removing verified test staging: $resolved"
  ls -ld "$resolved" "$resolved/router" "$resolved/package.tar.gz"
  rm -rf "$resolved"
done
[ "$(uci -q get openclash.config.enable)" = "$before" ] || {
  echo 'ERROR: OpenClash enable value changed; inspect LuCI.' >&2
  exit 1
}
for remaining in /etc/init.d/openclash-ha-bridge /usr/lib/openclash-ha-bridge /etc/openclash-ha-bridge /var/run/openclash-ha-bridge; do
  [ ! -e "$remaining" ] || { echo "Cleanup incomplete: $remaining" >&2; exit 1; }
done
echo 'PASS test Bridge code, private credentials, backups and staging removed.'
echo 'OpenClash persisted enable value unchanged; no OpenClash control command executed.'
'@
$command = $command.Replace("`r`n", "`n")
& ssh -p $Port "${User}@${Router}" $command
if ($LASTEXITCODE -ne 0) { throw 'Cleanup failed or stopped on an unexpected path; inspect output before retrying.' }
