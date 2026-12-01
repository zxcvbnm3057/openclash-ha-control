# LuCI source

`npm run build:ipk` places `root` contents into the package data root with the Bridge service. Dependencies are authoritative in `router/ipk/control.json`; see [router installation](../../docs/IPK.md).

The administrator page is **Services > OpenClash HA Bridge**. Save a LAN IPv4 address and port, and select no authentication or JWT. Paste only HA's RSA public PEM. Blank PEM retains the installed key; disabling JWT also preserves it. Stop and start Bridge to apply settings. Start also enables autostart, and Stop disables it. Status refreshes automatically without reloading unsaved settings. The controls never start or stop OpenClash.

Translations use LuCI's gettext layout under `po/`. The IPK build compiles the Simplified Chinese PO to an LMO catalog; LuCI selects it when the interface language is set to Simplified Chinese.

Settings and control POSTs retain native LuCI session/CSRF validation. Configuration is validated before atomic replacement. OpenSSL checks public keys, limited to 16 KiB. Private directories/locks use 0700 and files use 0600. Inspect interrupted-save locks before deliberately removing them.

Subscriptions and controller credentials follow live OpenClash settings; there are no manual Bridge source or selection fields. HA selects records and calculates quota.

`node --test tests/luci.test.mjs` uses Fengari with mocked router services; native LuCI/procd behavior still requires router acceptance.
