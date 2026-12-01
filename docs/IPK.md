# Router IPK / LuCI installation

Current package: `luci-app-openclash-ha-bridge_0.3.0-7_all.ipk`. Architecture `all` contains interpreted source, not CPU-specific binaries. Target feeds must supply the dependencies in `router/ipk/control.json`: OpenClash, luci-compat, Lua/UCI/nixio/JSON, curl/CA bundle, uhttpd, procd/ubus, timeout and OpenSSL. Ruby YAML supports provider discovery and inline-node source attribution; sources are never manually configured in Bridge. Do not bypass missing dependencies with force flags.

## Install and configure

Upload the IPK through iStore manual installation, or copy it to the router and run `opkg install` with its actual path (refresh package feeds with `opkg update` if necessary). Verify the SHA-256 sidecar before transfer/install.

Open **Services > OpenClash HA Bridge** (refresh/re-login if cached). Set the LAN IPv4 listener and port. A fresh installation leaves Bridge stopped. **Start** enables Bridge on subsequent boots; **Stop** keeps it stopped across reboots. Leave JWT disabled for unauthenticated queries/control, or [pair HA's public PEM](JWT.md) and enable JWT. Save and stop/start only Bridge to apply changes. Disabling JWT preserves the public key; re-enabling can reuse it. Never paste the private key. Installation and Bridge buttons do not change OpenClash's persistent enable intent or start/stop OpenClash.

Keep the listener private to a trusted LAN and verify IPv4/IPv6 WAN blocking. HTTP + JWT does not encrypt transport.

The firmware's `/etc/rc.common` must support `service_started` and `service_stopped`. These hooks persist the boot setting using OpenWrt's service enable and disable commands.

## Upgrade and remove

Install newer IPKs through the same page. Existing running Bridge installations preserve private configuration and restart Bridge if it was running. The default config is an opkg conffile; migration also creates a private `config.ipk-backup.json`. Inspect `.opkg-new` files rather than overwriting working configuration. For same-version reinstallation opkg may need `--force-reinstall`; do not routinely use `--force-overwrite`.

Legacy fixed credentials migrate to `none`; existing JWT settings remain JWT. Obsolete manual subscriptions and controller snapshots are stripped. Current discovery and controller probes use live OpenClash settings; HA owns automatic subscription attribution and quota calculations. See [configuration](CONFIGURATION.md) and [API](API.md).

Remove with `opkg remove luci-app-openclash-ha-bridge`. Only Bridge is stopped/disabled. Modified conffiles follow opkg preservation rules; generated public keys, discovery IDs and private backups remain for deliberate administrator cleanup. Do not use obsolete source-copy installer/cleanup scripts.

## Build and verification

```sh
npm ci
npm run build:ipk
```

Outputs and SHA-256 sidecars are in `dist/`. The builder normalizes LuCI templates to LF even on Windows; `npm run format:router` is an optional LF normalization step for router source. The Node builder emits the OpenWrt gzip/tar IPK format with debian-binary, control.tar.gz and data.tar.gz, parent-first directory entries, explicit root ownership and executable/private modes. Tests inspect payload, hooks, dependencies, checksums and conffiles. Native opkg installation, LuCI forms and reboot behavior require device acceptance; this unsigned local package is not automatically published.

`router/istore/openclash-ha-bridge.json` is draft application metadata. Manual installation is not official iStore catalog publication; that requires a separate app-meta/feed process. The LuCI service menu works without iStore.

References: [OpenWrt ipkg-build](https://github.com/openwrt/openwrt/blob/openwrt-24.10/scripts/ipkg-build), [iStore API](https://github.com/istoreos/istore/blob/main/luci/luci-app-store/API.md).
