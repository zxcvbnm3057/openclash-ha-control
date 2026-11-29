# Home Assistant installation (0.4.1)

Use `dist/openclash-ha-control-ha-0.4.1.tar.gz` and its SHA-256 sidecar with router IPK 0.3.0-2. No local Python environment is required to build or install this package. From this project, `npm run build:ha` uses Node.js and native `tar`; `npm run check` and `npm test` validate sources without running Python. Build staging stays inside the project and is removed after building.

## Install

### Recommended: HACS custom repository

Add `https://github.com/zxcvbnm3057/openclash-ha-control` to HACS custom repositories with category **Integration**, download **OpenClash HA Control**, and restart HA. Add the integration under Devices & services using the configuration steps below. No release archive extraction is needed for the backend integration.

HACS manages `custom_components/openclash_ha_control`, including all bundled JavaScript in its `frontend` directory. Storage dashboards register the two card resources automatically when available. Install the router IPK separately. Built-in selects and the OpenClash switch work without custom cards.

### Alternative: manual archive

1. Back up HA configuration. Extract the archive into HA's configuration directory (usually `/config`), merging directories rather than replacing existing configuration. It contains `custom_components/openclash_ha_control` (including all three JavaScript files) and this guide. No router installer or credentials are included.
2. Disable old REST packages and duplicate scripts before enabling this integration. The control card uses integration services directly in both authentication modes; no HA YAML package configuration is needed.
3. Validate HA configuration and restart HA. Under **Settings → Devices & services → Add integration**, choose **OpenClash HA Control**. Supply the full Bridge API base URL, for example `http://192.168.1.1:8088/cgi-bin/api/api`.
4. Explicitly choose `none` or `jwt` to match the existing router configuration. `none` checks health without an Authorization header, generating or storing no key. `jwt` displays a public PEM for manual pairing; save only that public key on the router using your existing administration process and enable JWT before confirming. HA stores its private key only after successful confirmation. Existing JWT entries remain compatible. To change authentication mode, remove and re-add the integration. Removal deletes a stored key only when a key reference exists.
5. Leave `main_group` empty for automatic detection. Global mode uses GLOBAL; rule mode uses the unique root Selector excluding GLOBAL. If detection is ambiguous, the log requests a manual `main_group` override in integration options. Direct mode has no automatic subscription attribution. Quota follows the detected group's observed current node, unique Mihomo provider membership and exact OpenClash source name. Configure zero-total/unlimited policy only if the provider explicitly defines it.

HA manages its own Python runtime; do not install Python on the workstation for these steps. HTTP is supported on a trusted LAN and HTTPS validates certificates.

## Dashboard

Storage dashboards register resources automatically. If registration is unavailable, including YAML resource mode, add these **JavaScript modules**, then reload the dashboard:

- `/openclash_ha_control/openclash-control-card.js?v=0.4.1`
- `/openclash_ha_control/proxy-node-card.js?v=0.4.1`

Remove old `/local/openclash-ha-control/` resources to avoid loading duplicate custom elements. For a fresh single integration entry, the control card uses these exact entity IDs:

```yaml
type: custom:openclash-control-card
running_entity: binary_sensor.openclash_ha_running
api_entity: binary_sensor.openclash_ha_api
service_state_entity: sensor.openclash_ha_service_state
# entry_id: required only when more than one OpenClash integration is loaded
quota_entities:
  Used: sensor.openclash_ha_quota_used
  Total: sensor.openclash_ha_quota_total
  Remaining: sensor.openclash_ha_quota_remaining
  Remaining percent: sensor.openclash_ha_quota_remaining_percent
  Expiry: sensor.openclash_ha_quota_expire
```

Other entities are `switch.openclash_ha_openclash`, `binary_sensor.openclash_ha_quota_stale`, `sensor.openclash_ha_quota_upload`, `sensor.openclash_ha_quota_download`, and `sensor.openclash_ha_quota_updated_at`. Refresh uses `openclash_ha_control.refresh`. Registry collisions or renamed entities require using the actual IDs shown in HA. For multiple integration entries, add the intended `entry_id` to the card configuration or service data and use the corresponding entity IDs. With a sole loaded entry, omit `entry_id`.

The control card calls `openclash_ha_control.start` and `openclash_ha_control.stop`, waits for backend completion, refreshes status entities and confirms actual running state. Both buttons are disabled during local work or backend `starting`/`stopping` transitions. No auxiliary script entity availability is required.

Quota size sensors retain native bytes for calculations and suggest **GiB with two decimal places** in HA. Remaining percent suggests two decimal places too; existing HA entity unit/precision overrides still take precedence. The control card converts recognized size units to GiB (including states already converted by HA), shows percentages with two decimal places, and leaves timestamps unchanged. Optional card setting `quota_precision: 2` accepts integers from 0 to 6 and controls both size and percent formatting; it does not change sensor values or HA preferences.

## Proxy nodes

The integration discovers Selector groups and creates selects automatically, plus `select.openclash_ha_mode`. Every group also has current-member and selected-member latency sensors. Group IDs use stable hashes; find actual IDs under the integration's device. Removed groups become unavailable; newly discovered groups register without restarting. URLTest/Fallback/LoadBalance groups have sensors and remain read-only. Latency sensors show the most recent positive delay in Mihomo history; absent/failed measurements are unavailable, never zero. No controller credentials belong in HA or dashboard YAML.

```yaml
type: custom:proxy-node-card
entity: select.replace_with_actual_group_entity
group_name: Proxy # Main Selector; must match integration main_group
mode_entity: select.openclash_ha_mode
remaining_percent_entity: sensor.openclash_ha_quota_remaining_percent
# entry_id: required only when more than one OpenClash integration is loaded
```

Use the exact API group name. The card expands to list members, tests at most four concurrently, and checks selection readback. Test timeout is 1–5000 ms; HA requests allow ten seconds and router CGI allows fifteen. `get_latency_service` returns `{latency: {node: milliseconds}}`. `api_call_service` permits only GET `proxies`, `proxies/<URL-encoded name>`, sanitized `providers/proxies` and sanitized `configs`; it cannot forward arbitrary requests. Both services accept optional `entry_id`, resolved only when a sole integration is loaded. Delay uses control authorization; reads use read authorization.

With `remaining_percent_entity`, clicking the percentage expands this card itself. Two-column node tiles always show the main group's members, highlight its selected member, and display each latency test result. The retest button tests every listed member. There is no subscription dropdown. Selecting a tile writes only the configured group and verifies readback; HA then derives quota from the observed routing. This custom card does not change HA's standard sensor more-info dialog.

HA follows nested Selector, URLTest and Fallback `now` members to a concrete node. Fixed `/providers/proxies` supplies provider membership. Exactly one provider is required; source names match exactly first, then uniquely after case/Unicode normalization, trimming and removal of YAML suffixes. If names still cannot be matched, configure the optional `source_mapping` JSON in integration options, for example `{"Provider":"auto_source_id"}`. The service-state entity exposes provider names, source IDs/names and the specific attribution error even when quota sensors are unavailable. Unknown nodes, DIRECT/REJECT, cycles, LoadBalance, ambiguous provider membership and discovery errors make quota unavailable. A sole quota record is never a fallback. Missing provider responses clear attribution on the next poll. Node tiles remain usable when quota attribution is unavailable.

For Mushroom dashboard alerts, use the [README conditional-card example](../README.md#dashboard-alerts-mushroom).

## Verification and limits

After installation, verify health/status, main Selector changes and automatic quota attribution in HA. Start/stop and reboot persistence require deliberate device acceptance; this development task performs no device writes. The control services wait for operation completion and verify runtime state. Offline Node tests parse Python and check contracts; Python unittest sources in `tests/ha-integration_unittest.py` require an existing HA environment and are not executed by Node checks.
