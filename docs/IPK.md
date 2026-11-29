# iStore / IPK installation

The current package is `luci-app-openclash-ha-bridge_0.2.0-11_all.ipk`. `Architecture: all` is appropriate because it contains Lua, LuCI and configuration files, not compiled CPU-specific code. Its dependencies still need to exist in the target firmware's package feeds.

## Install

Release 0.2.0-11 permits disabling JWT through the authenticated LuCI form. Unchecking and saving selects no authentication without deleting or clearing the installed public key; re-enabling uses that key. Restart Bridge after changing authentication mode so workers and listener share the saved configuration.

In iStore select manual installation and upload the IPK. Alternatively copy it to the router and run:

```sh
opkg update
opkg install /tmp/luci-app-openclash-ha-bridge_0.2.0-11_all.ipk
```

Open **Services > OpenClash HA Bridge** in LuCI (refresh/re-login if the menu is cached). Configure the router's LAN address/port. Leave JWT disabled for unauthenticated queries and control, or paste the HA public PEM and explicitly enable JWT-only authentication. Save, then stop/start only the Bridge using the page controls. Do not paste an HA private key. OpenClash is not enabled, disabled, started or stopped by installing this package or operating these Bridge buttons.

Fresh installation leaves Bridge disabled/stopped until configured. Upgrading or migrating an existing running script installation preserves private configuration and restarts the Bridge if it was running. The packaged default config is an opkg conffile; a private configuration backup is also made before replacement to handle migration from manually copied files. Private pairing keys and discovery IDs are not part of the package payload.

Dependencies include OpenClash, luci-compat, Lua/UCI/nixio/JSON, curl/CA bundle, uhttpd, procd/ubus, coreutils-timeout and openssl-util. Ruby YAML remains optional for auto-discovering provider records; explicit subscription sources and UCI discovery do not require a new Ruby parser installation. Do not use `--force-depends` to hide missing dependencies.

## Upgrade / remove

Install a newer-version IPK through the same manual-install page. When installing the same version again, opkg may require `--force-reinstall`; do not use `--force-overwrite` routinely. Inspect `.opkg-new` config files rather than overwriting a private working configuration. Keep `/etc/openclash-ha-bridge/config.ipk-backup.json` private until migration is verified.

```sh
opkg remove luci-app-openclash-ha-bridge
```

Removal stops/disables only the Bridge. Modified conffiles follow opkg preservation behavior; locally generated keys, discovery IDs and backup files remain for deliberate administrator cleanup. Removing the package does not alter the OpenClash persistent enable setting.

## Build / verification

```sh
npm ci
npm run format:router
npm run build:ipk
```

The portable builder produces the gzip/tar IPK format used by OpenWrt 24.10's `scripts/ipkg-build` (debian-binary, control.tar.gz and data.tar.gz), with explicit root ownership and executable/private modes. Tests inspect nested payloads, dependencies, checksums and conffiles. This is an unsigned local package: native opkg installation and the LuCI page still require device acceptance.

Release 0.2.0-2 fixes missing directory entries in the initial IPK. Upgrade a partial 0.2.0-1 installation by uploading 0.2.0-2 directly; no uninstall is required. The corrected package creates each parent before its files and refuses post-install success when required payload files are absent.

Release 0.2.0-3 makes the public-key field optional in the CBI form when JWT is not selected, and adds locale-aware Chinese labels/help/buttons (English remains the fallback). JWT setup still requires a valid RSA public key. Some diagnostic strings retain stable English error codes for troubleshooting.

Release 0.2.0-4 dispatches SimpleForm through LuCI's `form()` action rather than `cbi()`. The latter adds an outer form around SimpleForm's own form, causing invalid nested forms and duplicate CSRF fields. CSRF validation remains enabled. After upgrade reload the settings page (or re-login after an expired session) before submitting; do not submit a stale pre-upgrade tab.

Release 0.2.0-5 accepts the native boolean returned by CBI checkboxes, avoiding false JWT downgrade rejection. JWT rejection includes a nonsecret reason and router time for diagnosing intermittent failures; unknown routes still require a valid token before returning 404.

Release 0.2.0-6 disables CBI's optional/default-value removal for the JWT flag. CBI normally removes a flag whose submitted value equals its default, which previously erased an already-enabled JWT choice before the SimpleForm save callback. Explicit enabled/disabled values now always reach the save handler.

Release 0.2.0-7 displays authentication mode and public-key load status and reloads the installed public PEM into the field. `remote_auth_failed` describes Mihomo authentication, not Bridge JWT verification; check current OpenClash controller settings.

Release 0.2.0-8 removes fixed read/write token authentication. Only `none` and `jwt` remain. Fresh configurations use `none`, allowing unauthenticated queries and control. Old missing/legacy auth migrates to explicit `none` and obsolete credentials are removed on load; post-install and LuCI save persist the migration. Existing JWT settings remain JWT with no fallback. LuCI labels the disabled-JWT state **No authentication**. The REST YAML package sends no auth headers and is for none mode only; use the custom integration for JWT.

Release 0.2.0-10: The router is an OpenClash adapter: subscriptions come exclusively from current OpenClash UCI/YAML discovery. It retains bounded fetching, raw header parsing, stable private source IDs, caching, stale state and sanitized errors. Home Assistant owns subscription selection, quota calculations, zero/unlimited policy and display. Both `/quota` and `/quota/all` return HTTP 200 with the same full collection envelope, including an empty collection. No router subscription selection or manual subscription configuration exists. Controller probes read live OpenClash UCI settings. Authentication and command idempotence are unchanged.

`router/istore/openclash-ha-bridge.json` supplies draft iStore application metadata and its LuCI entry. Manual installation does not mean the app has been published to the official iStore catalog, or that iStore will automatically import standalone metadata into its installed-app catalog. Official catalog integration uses a separate app-meta package/feed process, outside this delivery scope. The service menu works without iStore.

Upstream format references: [OpenWrt 24.10 ipkg-build](https://github.com/openwrt/openwrt/blob/openwrt-24.10/scripts/ipkg-build), [iStore API](https://github.com/istoreos/istore/blob/main/luci/luci-app-store/API.md).
