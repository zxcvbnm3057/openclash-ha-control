# Configuration

## Router private configuration

The installed JSON configuration is `/etc/openclash-ha-bridge/config.json`, owned by root with mode 600. Use the supplied template's exact field names. Do not put this file in Git, the uhttpd document root or HA dashboard YAML. Configure the LAN bind address and choose `auth.mode: none` (default, unauthenticated queries and control) or `jwt` ([pairing](JWT.md)). Restart the Bridge after changes.

Release 0.2.0-8 removes fixed credentials. Missing auth or the old `legacy` mode migrates explicitly to `{"mode":"none"}` on configuration load; `read_token` and `write_token` are removed. Package post-install, the source installer and LuCI save persist the migration. Existing JWT settings are retained and never downgraded automatically. LuCI prevents disabling an existing JWT configuration; a deliberate local edit to `none` permits unauthenticated control.

Bridge reads `openclash.config.cn_port` and `openclash.config.dashboard_password` from UCI on every controller probe and requests the loopback `/version` endpoint. Changes apply on the next probe automatically; no controller settings or duplicate secrets are stored in Bridge configuration. The port must be decimal 1–65535; the secret must be a string without control characters (empty is allowed). Missing values report `controller_config_missing`; invalid values report `controller_config_invalid`. Release 0.2.0-10 removes old `mihomo` snapshots during configuration normalization; package upgrade and LuCI save persist the cleanup. A controller being reachable is not proof that a proxy path is healthy.

Example shape (replace every placeholder before starting):

```json
{
  "listen_address": "192.168.1.1",
  "port": 8088,
  "auth": {"mode": "none"}
}
```

The listener accepts an explicit IPv4 LAN address. LuCI suggests the detected LAN address for the default placeholder. Sources always follow OpenClash UCI metadata, current proxy-providers YAML (requires Ruby YAML support), then OpenClash config_subscribe metadata. Request headers follow those sources. Generated stable IDs persist in a private registry; fix ambiguous source names in OpenClash.

The router is an OpenClash adapter: subscriptions come exclusively from current OpenClash UCI/YAML discovery. It retains bounded fetching, raw header parsing, stable private source IDs, caching, stale state and sanitized errors. Home Assistant owns subscription selection, quota calculations, zero/unlimited policy and display. Both `/quota` and `/quota/all` return HTTP 200 with the same full collection envelope, including an empty collection. No router subscription selection or manual subscription configuration exists. Legacy subscriptions, auto_discover and primary_subscription_id fields are stripped during migration; they are no longer settings. Upgrade/install and LuCI save persist normalization. Old quota caches lose all derived fields on read and refresh.

Zero/missing totals remain unknown unless the source explicitly defines unlimited service. Missing expiration is unknown. Cached records retain last success time after failed refresh, and stale data must not trigger quota warnings.

The pure HA helper has focused unittest source in `tests/quota_unittest.py` for exact bytes, zero/null, overflow, overdraw and selection. Repository Node checks parse Python with Lezer and check integration wiring; they do not execute Python or Home Assistant. Native HA and router acceptance remain deployment checks.

## HA secrets and package

Merge [the example secrets](../homeassistant/secrets.example.yaml) into your own private `secrets.yaml`; keep the literal `{{ endpoint }}` placeholder in the command URL. This REST package is for `auth.mode: none` only and sends no authentication headers. For JWT use the custom integration and `openclash-jwt.yaml` wrappers instead.

Enable packages in your existing configuration:

```yaml
homeassistant:
  packages: !include_dir_named packages
```

Copy [the package](../homeassistant/packages/openclash.yaml) into the packages directory. It includes REST sensors, template entities, persistent notification helpers, control scripts and automations. Validate the full HA configuration before restarting. Entity IDs may differ if the entity registry already contains conflicting names: check actual IDs and update references consistently.

The no-auth YAML package consumes the collection and selects only when exactly one record exists; otherwise quota stays unknown. For multiple sources, use the custom integration subscription ID field at setup or its options after setup. An explicit ID must match exactly; no fallback occurs for a missing ID. Blank selects only a sole record in HA. Options also offer zero-total-as-unlimited, to be enabled only when the provider explicitly defines that policy. Changing options refreshes quota without changing entity IDs. Keep per-subscription entities and notification markers separate.

## Dashboard

Copy the entire `homeassistant/lovelace` directory, including helper modules, to `/config/www/openclash-ha-control`. Register the two card entry modules as resources, then use actual IDs from Clash Controller and the package:

```yaml
type: custom:proxy-node-card
entity: select.REPLACE_WITH_GROUP_ENTITY
group_name: REPLACE_WITH_EXACT_MIHOMO_GROUP_NAME
device_id: REPLACE_WITH_CLASH_CONTROLLER_DEVICE_ID
```

```yaml
type: custom:openclash-control-card
running_entity: binary_sensor.openclash_running
api_entity: binary_sensor.mihomo_available
start_script: script.openclash_start
stop_script: script.openclash_stop
history_hours: 24
service_state_entity: sensor.REPLACE_WITH_SERVICE_STATE_ENTITY
quota_entities:
  Used: sensor.openclash_quota_used
  Remaining: sensor.openclash_quota_remaining
  Remaining percent: sensor.openclash_quota_remaining_percent
```

Check the card modules' configuration validation for the final required keys. A nested selected group is displayed as a group, not labeled as the final egress node. Automatic groups are read-only. Node tests are bounded, independently associated with node names, and do not use whole-group tests that may clear fixed choices.

Use Clash Controller's mode select in a standard tile or entities card. Its actual options determine supported spelling; do not assume `Rule` versus `rule`:

```yaml
type: entities
entities:
  - entity: select.REPLACE_WITH_MODE_ENTITY
```

The control card reports running/API state separately and does not infer proxy health from connection counts. History gaps represent unavailable observations. If Recorder data is absent, the card shows an explicit history error instead of inventing uptime.

`service_state_entity` is optional for the no-auth REST package; when using the JWT integration configure its service-state sensor so backend `starting`/`stopping` is visible and both control buttons remain disabled even if another client initiated the operation. JWT pairing and migration instructions are in [JWT setup](JWT.md).
