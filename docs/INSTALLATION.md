# Installation and acceptance

## Router-only interactive test from Windows

From the project directory, run `powershell -NoProfile -File .\scripts\deploy-router.ps1` (defaults to root@192.168.137.1:22). `-NoProfile` avoids unrelated Conda/PowerShell startup hooks. SSH/scp prompt locally for your password; never send it to chat. Verify a new SSH host fingerprint independently before accepting it.

If preflight reports missing `timeout`, install the process watchdog on ImmortalWrt 24.10 with `opkg update && opkg install coreutils-timeout`, then rerun deployment. The Bridge requires this dependency to bound background jobs; it does not remove the timeout requirement or install packages automatically.

The helper verifies archive checksums locally and remotely, uploads to a unique private staging directory, installs the Bridge, and initializes the no-auth listener. Controller settings are read directly from OpenClash UCI on each probe; no secret is copied. Old fixed credentials and controller snapshots are removed and old auth migrates to `none`; existing JWT authentication is preserved. It starts only the Bridge, not OpenClash, and does not enable Bridge boot autostart or install HA configuration. Initial subscription refresh uses the configured sources and may contact subscription servers. Credentials and URLs are omitted from test output.

In none mode the test checks unauthenticated HTTP and control authorization without submitting start/stop, runtime/core status, and fresh subscription cache. JWT configurations are retained and require a paired JWT client for HTTP testing. A missing dependency, disabled OpenClash boot entry, failed discovery or missing quota header stops with an error. No dependency or OpenClash policy is changed automatically. Share the redacted STATUS/CORE/QUOTA and error output for follow-up. The Bridge remains running; stop it with `/etc/init.d/openclash-ha-bridge stop` if desired.

## Router

Copy the complete `router` directory to the router over your existing trusted administration channel. Run from that directory:

```sh
sh install.sh
```

Installation must run as root on OpenWrt/ImmortalWrt. It does not install packages automatically or start an unconfigured listener. Missing dependencies are reported. The private configuration is retained on upgrades. A previous installation is backed up for recovery.

The installer requires the OpenClash boot entry to be enabled (`/etc/init.d/openclash enable`) so the persistent `openclash.config.enable` setting controls reboot behavior. This boot entry does not itself turn on a disabled OpenClash configuration. Initial installation leaves the Bridge stopped until its private configuration is valid; upgrades of a running Bridge perform an authenticated readiness check and restore the previous code on failure.

Configure the LAN bind address, `auth.mode` (`none` or `jwt`), Mihomo URL/secret and subscription records as described in [configuration](CONFIGURATION.md). Use private permissions, then enable and start:

```sh
/etc/init.d/openclash-ha-bridge enable
/etc/init.d/openclash-ha-bridge start
```

Verify health from HA's network. In none mode queries and control need no credentials. In JWT mode verify missing/invalid credentials fail and read JWTs cannot submit POST. Ensure the port is not forwarded or reachable from WAN, including IPv6. Binding a LAN address alone does not replace firewall policy.

## Home Assistant

For the HA-generated public-key pairing flow and HTTP JWT transport, follow [JWT setup](JWT.md) instead of installing the no-auth REST transport package below. Do not run both transports against a JWT-only router.

1. Install Clash Controller from its upstream repository and configure the router Mihomo controller address and secret. Confirm actual core `/version`, group type and supported services.
2. Copy the supplied HA package into your packages directory and merge example secrets into HA's private secrets file. Enable packages if not already configured. Do not overwrite an existing secrets file.
3. Review the package's entity names and scripts; run HA's configuration validation and restart HA.
4. Verify status, quota, start/stop and asynchronous operation results in developer tools. Check actual runtime state after each operation.
5. Copy the entire Lovelace directory, including its shared helper module, into `/config/www/openclash-ha-control/`. Add `/local/openclash-ha-control/proxy-node-card.js` and `/local/openclash-ha-control/openclash-control-card.js` as JavaScript module dashboard resources. Configure cards using the exact entity and device IDs from HA.

Automations are part of the supplied package; do not import a second copy. For multiple subscriptions, create independent quota entity/helper/automation mappings; do not sum records from different packages.

## Required device acceptance

- Start from persisted disabled state; verify enabled intent and the actual OpenClash instance. Stop, reboot, verify still disabled. Start, reboot, verify restored.
- Verify Bridge remains reachable while the Mihomo API is stopped; confirm Clash Controller recovers afterward.
- Verify DNS and firewall restoration after shutdown, without changing unrelated services manually.
- Check manual group switching and actual state readback, special characters in names, node-specific test errors and automatic-group read-only behavior.
- Compare real quota with the provider/OpenClash at the same sampling time; test failed refresh with preserved stale cache.
- Verify HA unavailable history gaps and fresh-only warnings, including initial low quota, reset, renewal and independent expiration warnings.
- Access HA remotely over HTTPS; ensure no card requests router HTTP endpoints directly.

These checks require your device and subscriptions. Passing the offline repository checks does not imply these acceptance checks passed.

## Upgrade and uninstall

Run the new distribution's installer; it preserves private configuration and backs up the prior installation. Validate health and operations after upgrading. Keep the backup until device acceptance succeeds.

```sh
sh uninstall.sh
```

Uninstall removes only the Bridge service and code, retaining private configuration for deliberate recovery. Remove HA package/resources separately after reviewing references in dashboards and automations. Uninstall does not change OpenClash's persisted enable state.
