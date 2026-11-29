import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createPrivateKey, randomUUID, sign } from 'node:crypto';

const host = process.env.BRIDGE_HOST || '192.168.137.1';
if (!/^[a-zA-Z0-9.-]+$/.test(host)) throw new Error('Invalid BRIDGE_HOST');
const base = `http://${host}:8088/cgi-bin/api/api`;
let outstanding;
const privateKey = process.env.BRIDGE_PRIVATE_KEY
  ? createPrivateKey(await readFile(process.env.BRIDGE_PRIVATE_KEY)) : null;
function authorization() {
  if (!privateKey) return null;
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const text = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: 'openclash-ha-control', aud: 'openclash-ha-bridge', iat: now, nbf: now, exp: now + 60, jti: randomUUID(), scope: 'control' })}`;
  return `Bearer ${text}.${sign('RSA-SHA256', Buffer.from(text), privateKey).toString('base64url')}`;
}
async function request(path, method = 'GET') {
  const credential = authorization();
  const response = await fetch(base + path, { method, headers: credential ? { Authorization: credential } : {}, signal: AbortSignal.timeout(6000) });
  const data = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${data.error?.code || ''}`);
  return data;
}
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function setRunning(wanted) {
  const path = wanted ? '/start' : '/stop';
  const op = await request(path, 'POST');
  outstanding = op;
  console.log(`${path}: ${op.state}, operation=${op.operation_id}`);
  const duplicate = await request(path, 'POST');
  if (['pending', 'running'].includes(duplicate.state) && duplicate.operation_id !== op.operation_id) throw new Error('Duplicate in-flight request created another operation');
  const deadline = Date.now() + 195000;
  while (Date.now() < deadline) {
    const status = await request('/status');
    console.log(`STATE ${status.service_state} enabled=${status.enabled} running=${status.openclash_running} api=${status.mihomo_available}`);
    const result = await request(`/operations/${op.operation_id}`);
    if (result.state === 'failed') throw new Error(`Operation failed: ${result.error?.code}; command_exit=${result.command_exit_code ?? 'unknown'}; command_seconds=${result.command_duration ?? 'unknown'}`);
    if (result.state === 'succeeded') {
      if (result.command_warning) console.log(`WARNING ${result.command_warning.code}; command_exit=${result.command_exit_code}; actual state will be verified`);
      if (status.openclash_running !== wanted || status.enabled !== wanted || status.service_state !== (wanted ? 'running' : 'stopped')) throw new Error('Operation succeeded but actual state does not match');
      const noop = await request(path, 'POST');
      if (noop.state !== 'succeeded') throw new Error('Idempotent completed request did not return success');
      console.log(`PASS confirmed ${status.service_state} and idempotent repeat`);
      outstanding = null;
      return;
    }
    await sleep(1500);
  }
  throw new Error(`Operation timeout; retained ID=${op.operation_id}`);
}
async function probe(label) {
  console.log(`--- Windows connectivity: ${label} ---`);
  await new Promise((resolve, reject) => {
    const child = spawn('ping', ['-n', '4', '-w', '2000', 'google.com'], { stdio: 'inherit' });
    child.on('error', reject); child.on('exit', code => { console.log(`ICMP exit=${code} (not a Mihomo proxy-health verdict)`); resolve(); });
  });
  try {
    const response = await fetch('https://www.google.com/generate_204', { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    console.log(`HTTP Google status=${response.status}, expected=204`);
  } catch (error) { console.log(`HTTP Google failed: ${error.cause?.code || error.name}`); }
}
const initial = await request('/status');
if (initial.enabled !== true || initial.openclash_running !== true || initial.service_state !== 'running') throw new Error('Test requires initially enabled/running OpenClash; no state change performed');
let restored = false;
try {
  await setRunning(false);
  await probe('OpenClash stopped');
  await setRunning(true);
  restored = true;
  await probe('OpenClash running');
} finally {
  if (!restored) {
    console.log('Attempting to restore original enabled/running state.');
    if (outstanding) {
      const deadline = Date.now() + 190000;
      while (Date.now() < deadline) {
        try {
          const result = await request(`/operations/${outstanding.operation_id}`);
          if (['succeeded', 'failed'].includes(result.state)) break;
        } catch (error) { console.error(`Waiting for outstanding operation: ${error.message}`); }
        await sleep(2000);
      }
    }
    try { await setRunning(true); }
    catch (error) { console.error(`RESTORE FAILED: ${error.message}. Check the outstanding operation and LuCI immediately.`); process.exitCode = 1; }
  }
}
