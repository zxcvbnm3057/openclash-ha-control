# Configuration

## Router

Use **Services > OpenClash HA Bridge** in LuCI. The private configuration is `/etc/openclash-ha-bridge/config.json` (root, mode 600):

```json
{
  "listen_address": "192.168.1.1",
  "port": 8088,
  "auth": {"mode": "none"}
}
```

Choose an explicit reachable LAN IPv4 address. `none` permits unauthenticated queries and control. To use JWT, paste HA's public RSA PEM and enable JWT; never copy its private key. Unchecking JWT preserves the public key; re-enabling reuses it. Save and restart only Bridge. See [pairing](JWT.md).

Old fixed credentials normalize to `none` and are removed. Existing JWT configuration remains JWT unless explicitly changed. Upgrade and LuCI save persist normalization, including removal of obsolete controller snapshots and manual subscription fields.

Bridge reads `openclash.config.cn_port` and `openclash.config.dashboard_password` on every controller probe. The port must be decimal 1–65535; the password must be a string without control characters (empty is allowed). No duplicate controller credentials are configured in Bridge. Missing/invalid settings and controller authentication failures are separate errors; see [API](API.md).

Subscription discovery follows current OpenClash UCI metadata, proxy-provider YAML (optional Ruby YAML support), then config_subscribe metadata. Configure sources in OpenClash, not Bridge. Stable IDs persist privately; resolve ambiguous source names in OpenClash. Router collection retains raw byte/expiry values and freshness/error metadata, never selection or quota calculations.

## Home Assistant and cards

Follow [HA installation](HA_INSTALLATION.md) for HACS, integration setup and dashboard examples. Authentication must match the router; changing HA authentication mode requires removing/re-adding the entry. Main Selector and zero-total policy can be changed in integration options:

- Leave `main_group` empty for automatic detection: global mode uses GLOBAL; rule mode uses the unique root Selector excluding GLOBAL. If multiple roots exist, specify the main Selector in options. No subscription ID or plan mapping is required.
- Inline `proxies` can be attributed without a Mihomo provider: Bridge returns `config_sources` (source IDs tied to the current OpenClash configuration) and `config_nodes` (only inline node names, never credentials). HA uses this relation only for a node listed in that configuration and exactly one configuration subscription source. This explicit configuration relation takes precedence over provider membership, including duplicate membership in Mihomo's synthetic providers. Switching configurations removes the previous relation on the next quota poll. After upgrading Bridge, refresh quota once to populate configuration provenance in the cache. This requires OpenClash's Ruby YAML runtime.
- Subscription source names match provider names exactly first, then uniquely after Unicode/case normalization, trimming and removal of `.yaml`/`.yml`. If this fails, optional `source_mapping` is a JSON object such as `{"Provider name":"auto_source_id"}`, used only when automatic name matching cannot resolve a source. Service-state attributes expose `attribution_error`, `providers` and `subscription_sources` (names/IDs only). Missing or ambiguous node provider membership still requires correcting the OpenClash provider configuration; no unrelated source is guessed.
- HA follows observed Selector/URLTest/Fallback members to a node, requires exactly one Mihomo provider containing it, and exactly one OpenClash quota source with that provider's exact name. Missing/ambiguous provenance, cycles, LoadBalance groups and discovery failures make quota unavailable, even with a sole quota record. There is no fallback.
- Null values remain unknown. Zero total is unknown unless the provider explicitly defines unlimited service and the option is enabled.
- Failed refreshes retain cached last-success values with stale metadata; stale data must not drive fresh-data alerts.

The control card calls `openclash_ha_control.start` and `openclash_ha_control.stop` directly in both auth modes. A sole loaded integration entry is selected automatically; with multiple entries set `entry_id` in the card configuration or service data. Built-in integration entities work without custom cards.

Cards use actual HA entity IDs and optional integration `entry_id`, never router credentials. Both modules and `card-common.js` ship inside the integration and are installed by HACS. Configure the control card's service-state entity to show backend transitions across clients. Node tiles always show the configured main group's members; quota attribution never filters or redirects them. Configure card `group_name` as the main Selector. Automatic groups are read-only. Missing Recorder data is a history error, not invented uptime.
