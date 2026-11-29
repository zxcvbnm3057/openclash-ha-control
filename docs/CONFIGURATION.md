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

Follow [HA installation](HA_INSTALLATION.md) for HACS, integration setup and dashboard examples. Authentication must match the router; changing HA authentication mode requires removing/re-adding the entry. Subscription selection and zero-total policy can be changed in integration options:

- Configure `main_group` and JSON `plan_mapping` in HA integration options. Each quota ID maps to a Mihomo group and/or provider.
- Usage follows the main Selector's observed current group, or a direct node with explicit provider membership. Unknown/ambiguous mappings are unavailable; the legacy subscription ID never overrides actual routing.
- Null values remain unknown. Zero total is unknown unless the provider explicitly defines unlimited service and the option is enabled.
- Failed refreshes retain cached last-success values with stale metadata; stale data must not drive fresh-data alerts.

The control card calls `openclash_ha_control.start` and `openclash_ha_control.stop` directly in both auth modes. A sole loaded integration entry is selected automatically; with multiple entries set `entry_id` in the card configuration or service data. Remove old REST entities/scripts to avoid registry collisions; preserve any locally referenced alert helpers until deliberately migrating them. Built-in integration entities work without custom cards.

Cards use actual HA entity IDs and optional integration `entry_id`, never router credentials. Both modules and `card-common.js` ship inside the integration. Configure the control card's service-state entity to show backend transitions across clients. This integration supplies node groups, mode/delay services and a subscription-plan select that changes the main Selector and confirms routing. Automatic groups are read-only; nested groups are not assumed to be the final egress node. Quota subscription IDs are not inferred to match Mihomo groups: explicitly map them and configure card `group_name` as the main Selector. Missing Recorder data is a history error, not invented uptime.
