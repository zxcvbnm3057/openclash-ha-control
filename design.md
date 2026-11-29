# Current architecture

Authoritative baseline: Home Assistant integration **0.4.1**, router IPK **0.3.0-1**. Package versions are recorded in the integration manifest and `router/ipk/control.json` respectively.

## Responsibilities

- **Router Bridge** adapts OpenClash: persistent start/stop intent, observed runtime state, asynchronous operations, live controller probes and raw subscription collection. LuCI configures only the Bridge listener and authentication, and controls only the Bridge service.
- **Home Assistant integration** owns transport, operation polling, entities, automatic subscription attribution and quota calculations. HACS installs only `custom_components/openclash_ha_control`.
- **Nodes** use fixed Bridge routes for proxy reads, Selector writes, mode and single-node delay. Each request reads current OpenClash controller credentials on the router. HA creates group selects, mode select and current-member/latency sensors, and caps concurrent delay calls at four. Node polling errors preserve service status and make active quota unavailable.
- **Dashboard** has two cards plus `card-common.js`, canonically shipped in the integration's `frontend` directory and installed by HACS. Cards call `openclash_ha_control` services with optional `entry_id` (required with multiple entries). Control buttons wait for service completion and fresh runtime readback; local work and backend starting/stopping states disable both controls. Static paths use HA's `async_register_static_paths`; Lovelace storage resources are registered when available, with manual module URLs otherwise.

## Authentication

Only `none` and `jwt` are supported. Fresh installation defaults to `none`, including unauthenticated control; use only on a trusted, isolated LAN. JWT uses HA-generated RSA keys and short-lived RS256 requests. HA stores the private key; LuCI accepts only the public key. Disabling JWT and saving preserves the installed public key, so re-enabling can reuse it. Restart Bridge after changing its settings. HA authentication mode changes require removing and re-adding the entry. HTTP does not provide encryption.

## Collection and controller

Sources follow current OpenClash UCI/YAML discovery, not manually configured Bridge subscriptions. Router work is bounded fetching, raw header validation, private stable IDs, caching, stale metadata and sanitized errors. `/quota` and `/quota/all` return the same complete collection, including an empty collection. Reads never fetch sources.

HA follows the main Selector's observed current member through nested Selector/URLTest/Fallback groups to a node. Exactly one provider from fixed `/providers/proxies` and exactly one OpenClash source with that provider's exact name are required. Unknown or ambiguous provenance, cycles, LoadBalance and discovery errors make quota unavailable; even a sole record is never a fallback. No manual subscription selector or plan mapping exists. Card node tiles always control the main group and never filter by subscription. HA computes used/remaining/percentage, validates integer bounds and treats null as unknown. Zero total is unknown unless explicitly configured as unlimited. Failed refreshes retain cached records but mark quota unavailable until a fresh fetch recovers.

Every controller probe reads the current OpenClash UCI port and password and probes loopback `/version`. Missing/invalid settings and remote authentication failures remain distinct from Bridge authentication. Controller reachability is not proof of working proxy traffic.

## Control and distribution

Start/stop persist intent and queue bounded work. Clients poll operation IDs and verify final runtime state. Duplicate in-flight actions reuse the operation; opposing actions conflict. Repeating an achieved action succeeds without restart. A disconnected request does not cancel accepted work. Native OpenClash shutdown can affect DNS and sessions.

The IPK contains router/LuCI source, hooks and conffile metadata. The HA archive contains integration, cards and installation guide. Node builders are the supported build path; obsolete shell deployment and REST YAML transport are removed. Existing installations must disable old REST packages before enabling the integration.

## Validation boundaries

`npm run check`, `npm test`, `npm run build:ipk` and `npm run build:ha` validate portable syntax/contracts and archive contents without Python. Fengari is not a native router runtime. Python unittest sources remain for an existing HA environment. LuCI/opkg installation, HA runtime, reboot persistence and firewall/DNS behavior require deliberate device acceptance; offline checks do not claim those results.

See [HA installation](docs/HA_INSTALLATION.md), [router installation](docs/IPK.md), [configuration](docs/CONFIGURATION.md), [API](docs/API.md) and [JWT/testing](docs/JWT.md).
