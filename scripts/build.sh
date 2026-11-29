#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
command -v tar >/dev/null 2>&1 || { echo 'tar is required' >&2; exit 1; }
npm run check
npm test
mkdir -p dist
tar -czf dist/openclash-ha-control-0.1.0.tar.gz router homeassistant custom_components scripts tests package.json package-lock.json docs README.md design.md
echo 'Created dist/openclash-ha-control-0.1.0.tar.gz'
