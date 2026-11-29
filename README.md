# OpenClash HA Control

Home Assistant integration **0.4.1**, router Bridge/LuCI IPK **0.3.0-1**, and two bundled dashboard cards. Bridge adapts OpenClash and Mihomo; HA owns service control, subscription quota, node selectors, mode and bounded latency tests. Browsers communicate only with HA. No separate node integration is required.

## Install

1. Install the [router IPK](docs/IPK.md), configure its LAN listener and choose `none` or `jwt`. Restart Bridge to apply settings. No-auth permits control without credentials; restrict access to a trusted LAN. HTTP + JWT authenticates but does not encrypt traffic.
2. In HACS **Custom repositories**, add `https://github.com/zxcvbnm3057/openclash-ha-control` as **Integration**. Download **OpenClash HA Control**, restart HA, then add it under **Settings > Devices & services**. See [HA installation](docs/HA_INSTALLATION.md) for configuration and manual archive installation.
3. HACS includes both cards inside the integration. Storage dashboards register resources automatically; YAML dashboards use the module URLs in the guide. The control card calls integration start/stop services directly. Router installation remains separate.

Disable any old REST YAML package before using the integration. No manual shell deployment or REST transport package is maintained.

## Documentation

- [Configuration](docs/CONFIGURATION.md) and [API contract](docs/API.md)
- [JWT pairing and explicit live-test tools](docs/JWT.md)
- [Current architecture and validation boundaries](design.md)

Requires OpenClash/OpenWrt with the IPK dependencies, and HA 2026.11.3 as the design target. Keep Bridge off IPv4/IPv6 WAN interfaces.

## Development

Node.js 18+ and native `tar` are required; no workstation Python is needed.

```sh
npm ci
npm run check
npm test
npm run build:ipk
npm run build:ha
```

`npm run build` validates and creates an optional source archive. Outputs and checksums go to ignored `dist/`; dependencies and build staging are also ignored. Portable tests do not replace native HA/router acceptance. No build deploys or publishes automatically. HACS requires a public repository; without releases it uses the default branch. Release tags should match the integration manifest version; custom-repository installation is not submission to the default HACS catalog.
