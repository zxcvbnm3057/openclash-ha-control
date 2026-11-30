# Home Assistant installation (0.4.5)

Install router Bridge 0.3.0-3 using the [IPK guide](IPK.md). In HACS custom repositories, add `https://github.com/zxcvbnm3057/openclash-ha-control` as **Integration**, download and restart HA. Alternatively, extract `dist/openclash-ha-control-ha-0.4.5.tar.gz` into HA's configuration directory and restart HA.

Add **OpenClash HA Control** under Settings → Devices & services. Enter the Bridge URL (for example `http://192.168.137.1:8088/cgi-bin/api`) and select `none` or `jwt` to match the router. JWT setup displays the public PEM for pairing in LuCI; the private key stays in HA. Leave `main_group` empty for automatic detection. Configure it only when detection is ambiguous. Quota follows the observed node and its configuration/provider source; see [configuration](CONFIGURATION.md).

When upgrading from a Bridge URL ending in `/cgi-bin/api/api`, upgrade the router package and re-add the integration with `/cgi-bin/api`. For JWT, pair the public key displayed by the new setup flow.

## Dashboard resources

HACS includes the node card and shared JavaScript. Storage dashboards register the node module automatically. For YAML resources, add this module and reload the browser:

`/openclash_ha_control/proxy-node-card.js?v=0.4.5`

Use actual entity IDs from HA. Group select IDs contain stable hashes; find the intended Selector entity on the integration device. For multiple routers, specify `entry_id` and the corresponding `status_entity`, mode and quota entities.

## OpenClash switch

The native switch waits for confirmed runtime state and is unavailable during starting/stopping, preventing repeated clicks. The following stack replaces the switch with a progress message during transitions; normal states retain the native tile. Install Mushroom for the progress message. The status message reflects backend operation state, including operations started outside this browser.

```yaml
  type: vertical-stack
  cards:
    - type: conditional
      conditions:
        - condition: state
          entity: sensor.openclash_ha_service_state
          state_not:
            - starting
            - stopping
      card:
        type: tile
        entity: switch.openclash_ha_openclash
        name: OpenClash
    - type: conditional
      conditions:
        - condition: state
          entity: sensor.openclash_ha_service_state
          state:
            - starting
            - stopping
      card:
        type: custom:mushroom-template-card
        entity: sensor.openclash_ha_service_state
        primary: OpenClash
        secondary: "{{ '正在启动，请稍候…' if is_state(entity, 'starting') else '正在停止，请稍候…' }}"
        icon: mdi:progress-clock
        color: amber
        tap_action:
          action: none
        icon_tap_action:
          action: none
```

This uses a progress icon and explicit loading text; it does not inject an animation into HA's native tile. Exit dashboard editing to test conditional visibility. Older Mushroom versions use `icon_color` instead of `color`.

## Native quota tile with node popup

Install **Browser Mod** through HACS, add its integration and reload the browser. This tile keeps native HA styling. Both the tile body and icon open the popup on the clicked browser. Replace the select entity and exact group name in this example:

```yaml
type: tile
entity: sensor.openclash_ha_quota_remaining_percent
name: Remaining percent
icon: mdi:chart-donut
tap_action: &openclash_popup
  action: fire-dom-event
  browser_mod:
    service: browser_mod.popup
    data:
      title: OpenClash
      content:
        type: vertical-stack
        cards:
          - type: grid
            columns: 2
            square: false
            cards:
              - type: tile
                entity: sensor.openclash_ha_quota_remaining_percent
                name: Remaining percent
                tap_action:
                  action: none
                icon_tap_action:
                  action: none
              - type: entities
                show_header_toggle: false
                entities:
                  - entity: sensor.openclash_ha_quota_remaining
                    name: 剩余
                    tap_action:
                      action: none
                  - entity: sensor.openclash_ha_quota_total
                    name: 总量
                    tap_action:
                      action: none
          - type: markdown
            content: >-
              **当前套餐：** {{ state_attr('sensor.openclash_ha_quota_remaining_percent', 'name') or '尚未确定' }}
          - type: custom:proxy-node-card
            entity: select.replace_with_actual_group_entity
            group_name: AKY-JAPAN
            status_entity: sensor.openclash_ha_service_state
icon_tap_action: *openclash_popup
```

The popup keeps the node list expanded. Its parent grid has two equal six-column sections: the native Remaining percent tile and a native entities card showing remaining and total on separate rows. Both use HA's entity display formatting, including the unit and precision configured for each sensor; no template rounds or formats the readings. The next row shows the current subscription, followed by the node card. The node card itself contains no duplicate quota or subscription header. Providers are node collections, including Mihomo-generated collections such as `default`. The dropdown changes only the group/provider view, limited to members selectable in the configured main group. Selecting a node changes routing and confirms readback; quota then follows observed routing. No mode dropdown, separate subscription selector or history graph is displayed.

Node data and existing latency history are cached by HA's regular backend polling. Opening a popup makes no router request and starts no automatic tests. Click **测速** to test visible members with at most four concurrent requests. Missing measurements show 未测速; zero/failed latency is never displayed as a successful measurement. Cache unavailability disables node selection. The service-state sensor exposes `nodes_available`, `proxies`, `provider_nodes`, `attribution_error` and subscription source names/IDs; no controller credentials belong in dashboard YAML.

The node card can also be used directly with the same configuration outside Browser Mod. If omitted, `remaining_percent_entity` defaults to `sensor.openclash_ha_quota_remaining_percent`; renamed entities must be specified. A stale group select ID is resolved only if exactly one available Selector has the requested group name and entry. Clicking nodes writes that entity and verifies actual selection. Automatic groups are read-only. Configure `entry_id` when multiple integrations are loaded. Measurement updates retain list order and scroll position. Latencies up to and including 300 ms are green, greater values yellow, and timeouts/errors red. Quota sensors default to GiB and two decimal places; existing HA display preferences take precedence. [Dashboard alert examples](../README.md#dashboard-alerts-mushroom) remain independently editable.

## Verification

When OpenClash reports stopped or the Bridge is temporarily unavailable, HA retains the last successfully attributed quota in its private Store. Quota attributes expose `cached: true` and `stale: true`; percentage and expiry sensors remain readable from that cache, and dashboard alerts do not suppress cached values. The original update timestamp remains unchanged. A fresh successful attribution after restarting OpenClash replaces the cached state. The cache does not guess a subscription if none was previously resolved.

After installation, verify node switching, quota attribution and service transitions in HA. Offline validation parses Python and runs Node/Lua tests; Python behavior tests require an existing HA environment and are not run by Node checks. Native HA rendering and Browser Mod popups require device validation. Builds do not deploy automatically.
