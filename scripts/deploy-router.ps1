param(
  [string]$Router = '192.168.137.1',
  [string]$User = 'root',
  [int]$Port = 22
)
$ErrorActionPreference = 'Stop'
if ($Router -notmatch '^[a-zA-Z0-9.-]+$' -or $User -notmatch '^[a-zA-Z0-9_-]+$' -or $Port -lt 1 -or $Port -gt 65535) {
  throw 'Invalid SSH host, user or port.'
}
$project = Split-Path -Parent $PSScriptRoot
$archive = Join-Path $project 'dist\openclash-ha-control-0.1.0.tar.gz'
$checksum = "$archive.sha256"
if (!(Test-Path $archive) -or !(Test-Path $checksum)) { throw 'Run npm run build first.' }
$expected = ((Get-Content $checksum -Raw).Trim() -split '\s+')[0]
if ((Get-FileHash $archive -Algorithm SHA256).Hash -ne $expected) { throw 'Archive checksum mismatch.' }
$remote = '/tmp/openclash-ha-test-' + [Guid]::NewGuid().ToString('N')
$destination = "${User}@${Router}"
Write-Host 'SSH may ask for host identity verification and your password. Verify the fingerprint independently.'
& ssh -p $Port $destination "umask 077; mkdir '$remote'"
if ($LASTEXITCODE -ne 0) { throw 'SSH preparation failed.' }
& scp -O -P $Port $archive "${destination}:$remote/package.tar.gz"
if ($LASTEXITCODE -ne 0) { throw "Upload failed. Staging directory: $remote" }
$command = "set -eu; cd '$remote'; echo '$expected  package.tar.gz' | sha256sum -c -; tar -xzf package.tar.gz; sh router/test-deploy.sh '$Router'"
& ssh -t -p $Port $destination $command
if ($LASTEXITCODE -ne 0) { throw "Router test reported failure. Staging retained at $remote; share only the redacted test output." }
Write-Host "Router-only test finished. Staging retained at $remote. No HA deployment or OpenClash start/stop was performed."
