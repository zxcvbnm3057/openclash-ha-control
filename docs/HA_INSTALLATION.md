# Home Assistant installation (0.3.0)

Use `dist/openclash-ha-control-ha-0.3.0.tar.gz` and its SHA-256 sidecar. No local Python environment is required to build or install this package. From this project, `npm run build:ha` uses Node.js and native `tar`; `npm run check` and `npm test` validate sources without running Python. Build staging stays in a uniquely created project `.tmp/ha-build-*` directory and only that directory is removed.

## Install

### Recommended: HACS custom repository

Add `https://github.com/zxcvbnm3057/openclash-ha-control` to HACS custom repositories with category **Integration**, download **OpenClash HA Control**, and restart HA. Add the integration under Devices & services using the configuration steps below. No release archive extraction is needed for the backend integration.

HACS manages only `custom_components/openclash_ha_control`; the router IPK and optional `homeassistant/lovelace` JavaScript files and `homeassistant/packages/openclash-jwt.yaml` wrappers are separate. To use cards, copy all three JavaScript files into `/config/www/openclash-ha-control/` and the wrapper package into the packages directory as described below. Built-in entities and the OpenClash switch can be used without installing custom cards or wrappers.

### Alternative: manual archive

1. Back up HA configuration. Extract the archive into HA's configuration directory (usually `/config`), merging directories rather than replacing existing configuration. It contains `custom_components/openclash_ha_control`, `www/openclash-ha-control` (all three JavaScript files), `packages/openclash-ha-control.yaml`, and this guide. No router installer or credentials are included.
2. Disable the legacy `openclash.yaml` REST package and any duplicate scripts before enabling this integration. The shipped package wraps integration services for **both** authentication modes; its source is `homeassistant/packages/openclash-jwt.yaml`. Enable packages in `configuration.yaml`, merging with any existing `homeassistant` settings:

```yaml
homeassistant:
  packages: !include_dir_named packages
```

3. Validate HA configuration and restart HA. Under **Settings → Devices & services → Add integration**, choose **OpenClash HA Control**. Supply the full Bridge API base URL, for example `http://192.168.1.1:8088/cgi-bin/api/api`.
4. Explicitly choose `none` or `jwt` to match the existing router configuration. `none` checks health without an Authorization header, generating or storing no key. `jwt` displays a public PEM for manual pairing; save only that public key on the router using your existing administration process and enable JWT before confirming. HA stores its private key only after successful confirmation. Existing JWT entries remain compatible. To change authentication mode, remove and re-add the integration. Removal deletes a stored key only when a key reference exists.
5. Subscription ID selects an exact stable ID from `/quota/all`. Leave it blank only when the collection contains a single record. Multiple records require an explicit selection; no primary-source fallback is applied. Change selection and the explicit zero-total/unlimited policy in integration options.

HA manages its own Python runtime; do not install Python on the workstation for these steps. HTTP is supported on a trusted LAN and HTTPS validates certificates.

## Dashboard

Add these resources as **JavaScript modules**, then reload the dashboard:

- `/local/openclash-ha-control/openclash-control-card.js`
- `/local/openclash-ha-control/proxy-node-card.js`

Keep `card-common.js` beside both files. For a fresh single integration entry, the control card uses these exact entity IDs:

```yaml
type: custom:openclash-control-card
running_entity: binary_sensor.openclash_ha_running
api_entity: binary_sensor.openclash_ha_api
service_state_entity: sensor.openclash_ha_service_state
start_script: script.openclash_start
stop_script: script.openclash_stop
quota_entities:
  Used: sensor.openclash_ha_quota_used
  Total: sensor.openclash_ha_quota_total
  Remaining: sensor.openclash_ha_quota_remaining
  Remaining percent: sensor.openclash_ha_quota_remaining_percent
  Expiry: sensor.openclash_ha_quota_expire
```

Other entities are `switch.openclash_ha_openclash`, `binary_sensor.openclash_ha_quota_stale`, `sensor.openclash_ha_quota_upload`, `sensor.openclash_ha_quota_download`, and `sensor.openclash_ha_quota_updated_at`. Refresh uses `script.openclash_quota_refresh` or `openclash_ha_control.refresh`. Registry collisions or renamed entities require using the actual IDs shown in HA. For multiple integration entries, add the intended `entry_id` to each wrapper service call and use the corresponding entity IDs.

## Proxy nodes: separate Clash Controller integration

Install and configure **Clash Controller** separately with the Mihomo controller address and its secret in HA. This package controls the Bridge service/quota; node selectors, controller mode and delay-test services are supplied by Clash Controller. Never put the controller secret in dashboard YAML. Obtain the device ID and actual select entity IDs from HA; the IDs below are examples and must be replaced:

```yaml
type: custom:proxy-node-card
entity: select.replace_with_actual_group_entity
device_id: REPLACE_WITH_CLASH_CONTROLLER_DEVICE_ID
group_name: AKY-JAPAN
mode_entity: select.replace_with_actual_mode_entity
```

Use the exact API group name. `AKY-JAPAN` is a verified selector on the tested router; another existing user-defined group name is equally valid. `GLOBAL` is also a selector there. Automatic groups remain read-only in the card.

## Verification and limits

The supplied live-test baseline reports Bridge none-mode queries, collection and refresh passed; Mihomo version `alpha-smart`, mode `rule`, selectors `AKY-JAPAN`/`GLOBAL`, and a successful Canadian node delay of 283 ms. Special placeholder nodes returned the expected 503. These results are prior live observations, not a new HA installation test.

After installation, verify health/status, subscription selection and quota attributes in HA. Start/stop and reboot persistence require deliberate device acceptance; this development task performs no device writes. The control services wait for operation completion and verify runtime state. Offline Node tests parse Python and check contracts; Python unittest sources in `tests/ha-integration_unittest.py` require an existing HA environment and are not executed by Node checks.
