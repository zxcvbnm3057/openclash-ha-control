# OpenClash HA Control

Home Assistant integration **0.4.1**, router Bridge/LuCI IPK **0.3.0-2**, and two bundled dashboard cards. Bridge adapts OpenClash and Mihomo; HA owns service control, subscription quota, node selectors, mode and bounded latency tests. Browsers communicate only with HA. No separate node integration is required.

## Install

1. Install the [router IPK](docs/IPK.md), configure its LAN listener and choose `none` or `jwt`. Restart Bridge to apply settings. No-auth permits control without credentials; restrict access to a trusted LAN. HTTP + JWT authenticates but does not encrypt traffic.
2. In HACS **Custom repositories**, add `https://github.com/zxcvbnm3057/openclash-ha-control` as **Integration**. Download **OpenClash HA Control**, restart HA, then add it under **Settings > Devices & services**. See [HA installation](docs/HA_INSTALLATION.md) for configuration and manual archive installation.
3. HACS includes both cards inside the integration. Storage dashboards register resources automatically; YAML dashboards use the module URLs in the guide. The control card calls integration start/stop services directly. Router installation remains separate.

## Dashboard alerts (Mushroom)

在仪表盘添加“手动”卡片，粘贴以下完整 YAML。需要安装 Mushroom，并使用支持数值条件 `value_template` 的 HA 前端（如条件编辑器中显示“值模板”的版本）。直接使用现有传感器，无需辅助实体、自动化或修改 `configuration.yaml`。替换为实际实体 ID，包括模板内的引用。

余量低于 20% 显示黄色、低于 10% 显示红色；到期不足三天显示黄色、已过期显示红色。正常时隐藏，两个告警可以同时显示。数据过期、不可用或日期无效时不显示对应告警。数值条件严格小于阈值，恰好三天时不显示。

```yaml
type: vertical-stack
cards:
  - type: conditional
    conditions:
      - condition: state
        entity_id: binary_sensor.openclash_ha_quota_stale
        state: "off"
      - condition: numeric_state
        entity_id: sensor.openclash_ha_quota_remaining_percent
        below: 20
    card:
      type: custom:mushroom-template-card
      entity: sensor.openclash_ha_quota_remaining_percent
      primary: >-
        {{ 'OpenClash 套餐余量严重不足' if states(entity) | float(100) < 10 else 'OpenClash 套餐余量不足' }}
      secondary: >-
        剩余 {{ '%.2f' | format(states(entity) | float(0)) }}%
      icon: mdi:database-alert
      color: "{{ 'red' if states(entity) | float(100) < 10 else 'amber' }}"
      tap_action:
        action: none
  - type: conditional
    conditions:
      - condition: state
        entity_id: binary_sensor.openclash_ha_quota_stale
        state: "off"
      - condition: numeric_state
        entity_id: sensor.openclash_ha_quota_expire
        below: 3
        value_template: >-
          {% set expiry = as_timestamp(state.state, none) %}
          {{ (expiry - as_timestamp(now())) / 86400 if expiry is not none else none }}
    card:
      type: custom:mushroom-template-card
      entity: sensor.openclash_ha_quota_expire
      primary: >-
        {% set expiry = as_timestamp(states(entity), none) %}
        {{ 'OpenClash 套餐已过期' if expiry is not none and expiry <= as_timestamp(now()) else 'OpenClash 套餐即将到期' }}
      secondary: >-
        {% set expiry = as_timestamp(states(entity), none) %}
        {{ '到期时间：' ~ (expiry | timestamp_custom('%Y-%m-%d %H:%M', true)) if expiry is not none else '到期时间不可用' }}
      icon: mdi:calendar-alert
      color: >-
        {% set expiry = as_timestamp(states(entity), none) %}
        {{ 'red' if expiry is not none and expiry <= as_timestamp(now()) else 'amber' }}
      tap_action:
        action: more-info
```

`value_template` 将到期日期转换为剩余天数，`below: 3` 决定是否显示；日期无效时返回 `none`，不满足数值条件。新版 Mushroom 使用 `color`，旧版使用 `icon_color`，按安装版本替换。退出仪表盘编辑模式后检查隐藏效果，编辑时条件卡片会始终显示。此方案只显示仪表盘告警，不发送通知。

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
