import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
test('Windows control acceptance preserves stop/probe/start/probe ordering and restore guard', async () => {
  const source = await readFile(new URL('../scripts/test-router-control.mjs', import.meta.url), 'utf8');
  const sequence = source.slice(source.indexOf('let restored = false;'));
  assert.ok(sequence.indexOf('await setRunning(false)') < sequence.indexOf("await probe('OpenClash stopped')"));
  assert.ok(sequence.indexOf("await probe('OpenClash stopped')") < sequence.indexOf('await setRunning(true)'));
  assert.ok(sequence.indexOf('await setRunning(true)') < sequence.indexOf("await probe('OpenClash running')"));
  assert.match(sequence, /finally\s*\{/);
  assert.match(sequence, /if \(!restored\)/);
  assert.match(source, /duplicate\.operation_id !== op\.operation_id/);
  assert.match(source, /status\.service_state !== \(wanted \? 'running' : 'stopped'\)/);
});
