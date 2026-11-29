# HTTP + asymmetric JWT setup

JWT authenticates requests; HTTP still carries requests and responses without encryption. This is the explicitly selected trusted-LAN deployment. A captured bearer token can be replayed until expiration (60 seconds plus five seconds clock tolerance). Keep router and HA clocks synchronized. Do not expose the port to WAN.

The HA integration generates an RSA signing key pair. HA keeps its private key in private HA storage; the configuration flow displays only the public PEM. This is a JWT signing key pair, not a CA certificate. The router never needs the private key and does not issue tokens.

## Setup order

1. Upgrade the Bridge using the existing deployment script. Old fixed-token configurations migrate to `none`, permitting unauthenticated queries and control until JWT is enabled. Existing JWT configurations remain unchanged.
2. Copy `custom_components/openclash_ha_control` into HA's `/config/custom_components/`, restart HA, and add **OpenClash HA Control** under Devices & services. Enter the Bridge base URL, for example `http://192.168.137.1:8088/cgi-bin/api/api`.
   HA always requests the full `/quota/all` collection. The optional subscription ID must match exactly. Blank selects only when exactly one record exists; otherwise quota is unavailable and a log message requests selection. Change the ID after setup in integration options. Options also allow treating zero total as unlimited when the provider explicitly defines that policy. All calculations and selection happen in HA; LuCI has no subscription settings.
3. In the public-key step, copy the displayed entire PEM into a file on your computer. Copy that public file to the router using your existing SSH channel. Public keys are not secret; never copy the HA private key.
4. On the router install `openssl-util` if the OpenSSL command is absent, then run `sh /path/to/unpacked/router/enable-jwt.sh /path/to/copied-public.pem`. This validates the RSA public key, backs up private configuration, selects JWT-only authentication and restarts only the Bridge.
5. Return to HA and complete the confirmation step. HA verifies connectivity using freshly signed JWTs. Legacy static credentials are rejected once JWT mode is selected.

Before using integration entities, disable the no-auth REST package's entities and scripts to avoid duplicate IDs and unauthenticated requests. The JWT integration replaces Bridge transport and entities; Clash Controller still owns node/mode management. Use the integration's script wrappers for the control card, and configure its `service_state_entity` so starting/stopping remains visible across browsers. Preserve any old alert helpers until migrating their references.

Copy `homeassistant/packages/openclash-jwt.yaml` as the replacement control wrappers. A single configured integration is selected automatically; for multiple router entries specify the intended `entry_id` in each wrapper. Card example:

```yaml
type: custom:openclash-control-card
running_entity: binary_sensor.openclash_ha_running
api_entity: binary_sensor.openclash_ha_api
service_state_entity: sensor.openclash_ha_service_state
start_script: script.openclash_start
stop_script: script.openclash_stop
quota_entities:
  Used: sensor.openclash_ha_quota_used
  Remaining: sensor.openclash_ha_quota_remaining
```

## Protocol

- Header: `alg=RS256`, `typ=JWT`; no alternate algorithm accepted.
- Claims: issuer `openclash-ha-control`, audience `openclash-ha-bridge`, integer `iat`, `nbf`, `exp`, lifetime at most 60 seconds.
- `scope=read` allows queries; `scope=control` also allows fixed control operations.
- RSA public key must be at least 2048 bits. Verification uses bounded OpenSSL subprocesses; raw JWTs and source credentials are never logged.
- JWT mode has no fallback to static tokens. The private pre-migration config backup permits deliberate local recovery.

The router's auth object is:

```json
{
  "mode": "jwt",
  "public_key_file": "/etc/openclash-ha-bridge/ha-public.pem",
  "issuer": "openclash-ha-control",
  "audience": "openclash-ha-bridge"
}
```

Install the public key before changing auth mode. Retain the pre-migration backup privately; to recover, restore that known backup locally and restart only the Bridge. Removing a JWT configuration does not revoke tokens already accepted by another service; this Bridge checks the configured public key for every request. Replacing the public key rejects future uses of tokens signed by the old key.

## Windows stop/start acceptance

For query/authentication/refresh testing without SSH or HA, run `node .\scripts\test-bridge-api.mjs` in the project terminal. It generates an ephemeral RSA identity in memory and prints only the public PEM. Paste that PEM in LuCI, enable JWT-only, save and stop/start Bridge, then press Enter in the same terminal. The script checks missing/invalid/expired/wrong-audience/wrong-key tokens, read/control scopes, query routes and quota-refresh operation completion. It does not submit authorized OpenClash start/stop. Keep the process open while pairing; on exit the private key is lost. Replace the temporary router public key with HA's public key before normal HA operation.

For a router using `auth.mode: none`, run from the project directory:

```powershell
node .\scripts\test-router-control.mjs
```

It uses unauthenticated HTTP without SSH or credential retrieval. It requires initially running/enabled OpenClash, submits stop, prints transition and final status, probes Windows ICMP and HTTPS to Google, submits start, waits, probes again, and checks duplicate-operation semantics. Failure triggers an attempt to restore the original running state. If restoration reports a conflict or failure, inspect the retained operation and LuCI before retrying. To test queries and quota refresh without start/stop, use `node .\scripts\test-bridge-api.mjs --none`; the default invocation retains the temporary JWT identity pairing flow.

For JWT mode the tool can instead use `BRIDGE_PRIVATE_KEY` pointing to a separately paired local test key. Do not export HA's private key for testing. ICMP does not establish HTTP/SOCKS proxy health; the HTTPS probe exercises the Windows machine's routing and DNS at that time, and is recorded as an observation rather than a guaranteed expected success.
