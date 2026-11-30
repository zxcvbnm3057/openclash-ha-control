# Bridge API

Use `http://ROUTER_LAN_IP:8088/cgi-bin/api` as the base URL. For example, the health endpoint is `http://ROUTER_LAN_IP:8088/cgi-bin/api/health`.

Bridge runs its own `uhttpd` instance with an isolated document root; it does not register `/cgi-bin/api` in LuCI or the system web root. The same path on another port is independent. If another service already binds the Bridge LAN address and port (including a wildcard bind), choose a free port in Bridge settings, restart Bridge, and use that port in HA. If deploying behind a shared reverse proxy, assign Bridge its own host or a unique external path.

Authentication is selected by `auth.mode`, which is either `none` or `jwt`. In `none` mode all endpoints, including health, queries and control POSTs, work without an Authorization header. In `jwt` mode every endpoint requires a valid short-lived RS256 JWT: `read` scope permits queries; `control` also permits operations. Fixed read/write credentials are no longer supported.

For asymmetric JWT authentication see [JWT setup](JWT.md). JWT mode verifies the HA public key and never falls back to unauthenticated access or static credentials. HTTP is retained by explicit deployment choice and does not encrypt traffic.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Bridge health |
| GET | `/status` | Persisted intent, service runtime and Mihomo availability |
| POST | `/start` | Persist enable=true and start OpenClash |
| POST | `/stop` | Persist enable=false and stop OpenClash |
| GET | `/quota` | Full subscription collection (alias of `/quota/all`) |
| GET | `/quota/all` | Independent subscription records |
| POST | `/quota/refresh` | Queue quota refresh |
| GET | `/operations/ID` | Poll a submitted operation |

POST operations return HTTP 202 with `operation_id` and `state`. Poll until `succeeded` or `failed`; a disconnected HTTP client does not cancel accepted work. Repeating the same in-flight action returns the same operation ID with 202; an opposing in-flight control returns 409. Repeating an already-achieved action returns immediate 200 success without restarting the service. Never retry a timed-out start/stop blindly: query its operation and current status first.

During accepted control, `/status` reports `service_state=starting` or `stopping`, `operation_id`, and `started_at`, independently of the current process-running boolean. A stopped process during startup is still a transition, not final failure. Clients should display the transition and disable opposing controls until completion. Final state is confirmed from persisted intent plus actual runtime state.

Control results include `command_exit_code` and `command_duration` when a lifecycle command ran. A nonzero exit is retained as `command_warning`, and actual state is still checked within the operation deadline; it is never silently converted to success. Missing/unexecutable commands fail immediately. Lifecycle workers retain process timeouts but do not inherit output file-size limits that could constrain OpenClash's own log/history/cache files.

Start, stop and quota refresh requests have no request body. Idempotent HTTP 200 responses still contain an operation ID, state and check time. Terminal operation records are retained for approximately 24 hours in volatile runtime storage; router reboot clears that storage. After reboot, query actual status rather than treating a missing operation as a success.

## Node routes (router 0.3.0-1)

| Method | Path | Payload / result |
| --- | --- | --- |
| GET | `/proxies` | `{proxies: {...}}`, full node/group list with type, all, now and history |
| GET | `/configs` | `{mode: rule/global/direct}` only; no controller secrets |
| GET | `/providers/proxies` | Provider names and proxy name/type membership only; no subscription URLs or credentials |
| POST | `/select` | JSON `{group, name}`; Selector only, existing member required, PUT then GET readback |
| POST | `/mode` | JSON `{mode}`; rule/global/direct only, PATCH then GET readback |
| POST | `/delay` | JSON `{node, url, timeout}`; HTTP(S) test URL, timeout integer 1–5000 ms; `{latency: {node: ms}}` |

Only the three node POST routes read stdin: `Content-Type: application/json`, explicit length 2–8192 bytes, no transfer encoding or unknown fields. Other routes retain zero-body semantics. All POSTs require control scope. Names are bounded and URL-encoded; no arbitrary upstream endpoint or method can be supplied. The router reads current OpenClash controller credentials for each upstream request and never returns them. Mutations reject redirects. Delay may take seven seconds upstream; HA transport allows ten seconds and CGI fifteen. Node failures return sanitized 503 errors, without changing the independent service worker state. URLs are explicit administrator-selected HTTP(S) test destinations, validated by the same core URL guard as subscription requests.

Errors are JSON containing `error.code` and `error.message`; clients must check HTTP status and operation state. Authentication errors use 401/403, unknown routes/operations 404, unsupported methods 405, busy workers 409, and internal/dependency errors 500/503.

Raw quota values are exact bytes and Unix seconds. `null` is unknown, never zero. `updated_at` is the last successful sample; `last_attempt_at` and `last_error` describe the latest attempt. Cached data can remain `available=true` while `stale=true`; dashboards can show warnings using those values if they label them as cached.

The router is an OpenClash adapter: subscriptions come exclusively from current OpenClash UCI/YAML discovery. It retains bounded fetching, raw header parsing, stable private source IDs, caching, stale state and sanitized errors. Home Assistant owns automatic node-to-source attribution, quota calculations, zero/unlimited policy and display. Both `/quota` and `/quota/all` return HTTP 200 with the same full collection envelope, including an empty collection. No router subscription selection or manual subscription configuration exists.

Example (both endpoints):

```json
{"available":true,"subscriptions":[{"id":"auto_stable","name":"Provider","upload":1,"download":2,"total":10,"expire":null,"available":true,"stale":false,"updated_at":1795920000,"last_attempt_at":1795920000,"last_error":null}],"discovery_error":null}
```

Records contain raw upload/download/total/expire and cache metadata only, never used/remaining/remaining_percent/quota_type. Missing expiry is null; zero is preserved raw. Each parsed field must be a nonnegative integer no greater than 9007199254740991. HA validates the sum separately, clamps remaining at zero, and treats zero total as unknown unless explicitly configured as unlimited in HA. Reads never fetch subscriptions.

`GET /status` reads the current OpenClash UCI controller port and password on every probe, with no Bridge credential copy. Missing or invalid settings report `controller_config_missing` or `controller_config_invalid`. `remote_auth_failed` indicates a controller HTTP 401/403. Bridge JWT negative tests expecting HTTP 401 (invalid credentials), 403 (insufficient scope), and route tests expecting 405 (wrong method) are successful rejection checks, not interface bugs.

Control commands follow LuCI enable/disable intent and persist it across reboot. OpenClash may restore firewall rules and restart dnsmasq during its native shutdown. The Bridge does not promise uninterrupted DNS or proxy sessions during control operations.

HTTP is intended for a trusted LAN. Use HTTPS or a trusted tunnel on untrusted networks. Explicitly test that IPv4 and IPv6 WAN access is blocked.
