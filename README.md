# OpenClash HA Control

Home Assistant integration **0.4.5**, router Bridge/LuCI IPK **0.3.0-3**, and a bundled node dashboard card. Bridge adapts OpenClash and Mihomo; HA owns service control, subscription quota, node selectors, mode and bounded latency tests. Browsers communicate only with HA. No separate node integration is required.

## Install

1. Install the [router IPK](docs/IPK.md), configure its LAN listener and choose `none` or `jwt`. Restart Bridge to apply settings. No-auth permits control without credentials; restrict access to a trusted LAN. HTTP + JWT authenticates but does not encrypt traffic.
2. In HACS **Custom repositories**, add `https://github.com/zxcvbnm3057/openclash-ha-control` as **Integration**. Download **OpenClash HA Control**, restart HA, then add it under **Settings > Devices & services**. See [HA installation](docs/HA_INSTALLATION.md) for configuration and manual archive installation.

## Dashboard alerts (Mushroom)


在仪表盘添加“手动”卡片，粘贴以下 YAML。需要安装 Mushroom。替换为实际实体 ID。

两张卡始终显示。余量低于 20% 标黄、低于 10% 标红；到期不足三天标黄、已过期标红。断连时使用最后一次套餐数据并标注缓存；无可用数据时明确显示未知，不按零处理。

```yaml
type: vertical-stack
cards:
  - type: custom:mushroom-template-card
    entity: sensor.openclash_ha_quota_remaining_percent
    primary: OpenClash 套餐余量
    secondary: >-
      {% set remaining = states(entity) | float(none) %}
      {{ '未知' if remaining is none else ('剩余 %.2f%%' | format(remaining)) }}
      {{ '（缓存）' if remaining is not none and state_attr(entity, 'stale') else '' }}
    icon: mdi:database-alert
    color: >-
      {% set remaining = states(entity) | float(none) %}
      {{ 'grey' if remaining is none else 'red' if remaining < 10 else 'amber' if remaining < 20 else 'green' }}
    tap_action:
      action: more-info
  - type: custom:mushroom-template-card
    entity: sensor.openclash_ha_quota_expire
    primary: OpenClash 套餐到期
    secondary: >-
      {% set expiry = as_timestamp(states(entity), none) %}
      {{ '到期时间未知' if expiry is none else (expiry | timestamp_custom('%Y-%m-%d %H:%M', true)) }}
      {{ '（缓存）' if expiry is not none and state_attr(entity, 'stale') else '' }}
    icon: mdi:calendar-alert
    color: >-
      {% set expiry = as_timestamp(states(entity), none) %}
      {% set remaining = expiry - as_timestamp(now()) if expiry is not none else none %}
      {{ 'grey' if remaining is none else 'red' if remaining <= 0 else 'amber' if remaining < 259200 else 'green' }}
    tap_action:
      action: more-info
```

已有仪表盘需要替换旧 YAML；集成不会覆盖用户卡片配置。此方案只显示仪表盘告警，不发送通知。

## Documentation

- [Configuration](docs/CONFIGURATION.md) and [API contract](docs/API.md)
- [JWT pairing and explicit live-test tools](docs/JWT.md)
- [Current architecture and validation boundaries](design.md)

Minimum supported versions are Home Assistant Core 2026.11.3, Supervisor 2026.11.0, Home Assistant OS 18.4, Frontend 20261028.8, OpenClash v0.47.156, and Clash Meta `alpha-smart-g2e80ed7`. The router requires the [IPK dependencies](docs/IPK.md). Keep Bridge off IPv4/IPv6 WAN interfaces.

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
