# OpenClash HA Control

Home Assistant cards and router Bridge for OpenClash. Node selection and latency tests use the existing Clash Controller integration; service control and subscription quota use an independent router service.

The browser communicates only with Home Assistant. Router credentials remain on the router and in HA secrets.

The optional [JWT integration setup](docs/JWT.md) uses HA-generated RSA signing keys, displays the public key for manual router pairing, and signs short-lived requests. The selected HTTP + JWT mode authenticates requests without encrypting their transport. Bridge authentication supports only `none` and `jwt`. Fresh installations default to `none`, allowing queries and control without credentials. Release 0.2.0-8 migrates old fixed-token configurations to `none` and removes their credentials; existing JWT configurations remain JWT. The REST YAML package is no-auth only.

Release 0.2.0-10: The router is an OpenClash adapter: subscriptions come exclusively from current OpenClash UCI/YAML discovery. It retains bounded fetching, raw header parsing, stable private source IDs, caching, stale state and sanitized errors. Home Assistant owns subscription selection, quota calculations, zero/unlimited policy and display. Both `/quota` and `/quota/all` return HTTP 200 with the same full collection envelope, including an empty collection. No router subscription selection or manual subscription configuration exists. Controller probes read live OpenClash UCI settings. Authentication and command idempotence are unchanged.

## Requirements

- ImmortalWrt/OpenWrt with OpenClash, procd, ubus, uhttpd, Lua 5.1 and LuCI JSON/UCI/nixio modules; curl with TLS certificates.
- HA Core 2026.11.3 (design target), and a compatible Clash Controller integration. The inspected integration snapshot is 0.3.1 and requires HA >=2026.10.0.
- A LAN address reachable from HA, and a working authenticated Mihomo API.

The supplied `v1.277.1` core version has not been matched to an official Mihomo release. Read `/version` on the actual device before claiming compatibility.

## Installation

### Home Assistant through HACS

1. In HACS open **Custom repositories**, add `https://github.com/zxcvbnm3057/openclash-ha-control`, and select **Integration**.
2. Download **OpenClash HA Control** and restart Home Assistant.
3. Under **Settings > Devices & services > Add integration**, select **OpenClash HA Control** and enter the Bridge API URL and authentication mode.

HACS installs the single integration under `custom_components/openclash_ha_control`. It does not install the router IPK, dashboard resources or YAML package outside that directory. For optional cards and control wrappers, follow [HA installation](docs/HA_INSTALLATION.md). Clash Controller remains a separate integration for nodes, modes and latency tests.

The GitHub repository must be public. Without GitHub releases HACS downloads the default branch; when publishing a release, match its tag to the integration manifest version. Adding a custom repository does not submit it to the default HACS catalog.

For an architecture-independent router package with a LuCI configuration page, see [IPK/iStore installation](docs/IPK.md). Build it with `npm run build:ipk` and upload the resulting IPK through iStore manual installation. Official store listing is not included.

See [installation](docs/INSTALLATION.md), [configuration](docs/CONFIGURATION.md), and [API](docs/API.md). Read [the design](design.md) for the behavior and acceptance criteria.

Install the router component, configure private credentials and subscription sources, install Clash Controller, then deploy the HA package and two JavaScript resources. Start with HA developer tools before adding dashboard cards.

## Development

```sh
npm ci
npm run check
npm test
```

The checks run on Node 18+. Fengari checks Lua syntax and isolated logic; it does not emulate OpenWrt, uhttpd, procd, or a HA server. Router installation, reboot persistence, firewall isolation, DNS recovery, and real subscription fetching must be verified on the target device. No real credentials or synthetic-success device results are included.

```sh
npm run build
```

This creates a source distribution after validation. No deployment or publishing occurs automatically.
