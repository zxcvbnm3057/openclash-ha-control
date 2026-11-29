# Installation

The supported deployment path is the [router IPK/LuCI guide](IPK.md), then [Home Assistant through HACS](HA_INSTALLATION.md). The HA guide also covers the manual HA archive, bundled cards, direct integration control services and built-in node/mode management.

For existing installations, disable the old REST YAML package and duplicate scripts before enabling integration entities. Router IPK upgrade preserves private configuration; inspect migration backups and `.opkg-new` files before removing them. Old source-copy installers and SSH bootstrap/cleanup scripts are no longer maintained. Use opkg for router installation/removal and LuCI for JWT pairing, not those scripts.

See [configuration](CONFIGURATION.md), [JWT pairing/testing](JWT.md) and [API](API.md). Start/stop acceptance tools deliberately change OpenClash state and are not part of offline builds.
