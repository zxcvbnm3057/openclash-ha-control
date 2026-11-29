import { createInterface } from 'node:readline/promises';
import { temporaryIdentity } from './test-jwt.mjs';
const host = process.env.BRIDGE_HOST || '192.168.137.1';
if (!/^[a-zA-Z0-9.-]+$/.test(host)) throw new Error('Invalid BRIDGE_HOST');
const base = `http://${host}:8088/cgi-bin/api/api`;
const noauth = process.argv.includes('--none');
const identity = noauth ? null : temporaryIdentity();
if (!noauth) {
console.log('Temporary RSA identity generated in memory. Only the public key is printed:');
console.log(identity.publicPem);
console.log('Paste the complete PEM into LuCI, enable JWT-only, save, then stop/start Bridge.');
console.log('Keep this process open. After exit the private key is lost; pair HA public key afterward.');
const prompt = createInterface({ input: process.stdin, output: process.stdout });
try { await prompt.question('Press Enter AFTER router configuration is applied (Ctrl+C to cancel): '); }
finally { prompt.close(); }
}
async function call(path, expected, credential = 'read', method = 'GET') {
  const token = noauth ? null : credential === 'read' || credential === 'control' ? identity.token(credential) : credential;
  const r = await fetch(base + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(8000) });
  const data = await r.json();
  console.log(`${method} ${path}: HTTP ${r.status}`);
  if (!expected.includes(r.status)) throw new Error(`Unexpected HTTP ${r.status}; code=${data.error?.code || 'none'}; reason=${data.auth_reason || 'unspecified'}; router_time=${data.checked_at || 'unknown'}; local_time=${Math.floor(Date.now()/1000)}`);
  return data;
}
if (!noauth) {
await call('/health', [401], null);
await call('/health', [401], 'invalid-token');
await call('/health', [401], identity.token('read', { iat: Math.floor(Date.now()/1000)-120, nbf: Math.floor(Date.now()/1000)-120, exp: Math.floor(Date.now()/1000)-60 }));
await call('/health', [401], identity.token('read', { aud: 'wrong-audience' }));
await call('/health', [401], temporaryIdentity().token('read'));
}
await call('/health', [200]);
const before = await call('/status', [200]);
console.log('STATUS', JSON.stringify(before));
if (!noauth) for (const action of ['/start', '/stop', '/quota/refresh']) await call(action, [403], 'read', 'POST');
await call('/start', [405]);
await call('/missing', [404]);
await call('/operations/00000000000000000000000000000000', [404]);
const all = await call('/quota/all', [200]);
console.log('QUOTA', JSON.stringify({ discovery_error: all.discovery_error, subscriptions: (all.subscriptions || []).map(q => ({ id: q.id, available: q.available, stale: q.stale, updated_at: q.updated_at, last_error: q.last_error })) }));
const collection = await call('/quota', [200]);
if (!Array.isArray(collection.subscriptions) || !Array.isArray(all.subscriptions)) throw new Error('Quota API must return full subscription collections');
let op = await call('/quota/refresh', [200, 202], 'control', 'POST');
if (!/^[a-f0-9]{32}$/.test(op.operation_id || '')) throw new Error('Invalid operation ID');
const id = op.operation_id;
const deadline = Date.now() + 195000;
while (['pending', 'running'].includes(op.state) && Date.now() < deadline) {
  await new Promise(resolve => setTimeout(resolve, 2000));
  op = await call(`/operations/${id}`, [200]);
  console.log(`REFRESH ${op.state}`);
}
if (op.state !== 'succeeded') throw new Error(`Refresh failed or timed out: ${op.error?.code || op.state}; operation=${id}`);
const after = await call('/status', [200]);
if (after.enabled !== before.enabled) throw new Error('OpenClash persisted state changed during test');
console.log(`PASS Bridge ${noauth ? 'no-auth' : 'JWT'} API checks and quota refresh; no authorized OpenClash start/stop was submitted.`);
