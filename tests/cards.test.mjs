import test from 'node:test';
import assert from 'node:assert/strict';
import { TimeoutError, apiGet, responseService, withTimeout } from '../homeassistant/lovelace/card-common.js';
import { LatencyBatch, ProxyNodeCard, groupDetail, latencyResult, proxyConfig, selectAndConfirm, sortedMembers } from '../homeassistant/lovelace/proxy-node-card.js';
import { OpenClashControlCard, confirmRunning, controlConfig, controlStatus, historySegments, runControl } from '../homeassistant/lovelace/openclash-control-card.js';

const proxy = { entity: 'select.proxy', group_name: 'HK / 节点?#', device_id: 'device', mode_entity: 'select.mode', request_timeout: 1000 };
const control = { running_entity: 'binary_sensor.running', api_entity: 'binary_sensor.api', start_script: 'script.start', stop_script: 'script.stop', operation_timeout: 1000 };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('configuration rejects missing/wrong entities and unsafe or invalid options', () => {
  assert.throws(() => proxyConfig({}), /entity/);
  assert.throws(() => proxyConfig({ ...proxy, group_name: '' }), /group_name/);
  assert.throws(() => proxyConfig({ ...proxy, test_url: 'javascript:alert(1)' }), /HTTP/);
  assert.throws(() => proxyConfig({ ...proxy, timeout: 0 }), /timeout/);
  assert.throws(() => proxyConfig({ ...proxy, request_timeout: 100 }), /request_timeout/);
  assert.equal(proxyConfig({ ...proxy, request_timeout: undefined }).timeout, 5000);
  assert.throws(() => controlConfig({ ...control, start_script: 'rest_command.start' }), /script/);
  assert.throws(() => controlConfig({ ...control, history_hours: 0 }), /history_hours/);
  assert.throws(() => controlConfig({ ...control, quota_entities: [] }), /quota_entities/);
  assert.equal(controlConfig(control).history_hours, 24);
  for (const service_state_entity of [null, '', 'binary_sensor.service', 42]) {
    assert.throws(() => controlConfig({ ...control, service_state_entity }), /service_state_entity/);
  }
  assert.equal(controlConfig({ ...control, service_state_entity: 'sensor.service' }).service_state_entity, 'sensor.service');
});

test('HA response service uses authenticated websocket response envelope and exact API fields', async () => {
  const calls = [];
  const hass = { callWS: async message => { calls.push(message); return { context: {}, response: { response: { type: 'Selector', now: 'A', all: ['A'] } } }; } };
  const result = await apiGet(hass, proxy, `proxies/${encodeURIComponent(proxy.group_name)}`);
  assert.equal(result.now, 'A');
  assert.deepEqual(calls[0], {
    type: 'call_service', domain: 'clash_controller', service: 'api_call_service',
    service_data: { device_id: 'device', api_endpoint: 'proxies/HK%20%2F%20%E8%8A%82%E7%82%B9%3F%23', api_method: 'GET' }, return_response: true,
  });
  await assert.rejects(responseService({ callWS: async () => ({}) }, 'get_latency_service', {}), /Missing HA/);
  await assert.rejects(apiGet({ callWS: async () => ({ response: { response: 'invalid' } }) }, proxy, 'configs'), /Invalid Clash/);
});

test('group detection fails closed and automatic strategies are read-only', () => {
  for (const type of ['URLTest', 'Fallback', 'LoadBalance', 'Unknown']) assert.equal(groupDetail({ type, now: 'A', all: ['A'] }).writable, false);
  assert.deepEqual(groupDetail({ type: 'Selector', now: 'nested', all: ['nested', 'A', 'A'] }), { type: 'Selector', current: 'nested', members: ['nested', 'A'], writable: true });
  assert.throws(() => groupDetail({ all: ['A'], now: 'A' }), /Invalid/);
});

test('latencies reject zero, nonnumeric, missing and nonfinite values; stable current-first sorting', () => {
  for (const value of [0, -1, null, undefined, '42', Infinity, NaN]) assert.equal(latencyResult({ latency: { A: value } }, 'A').status, 'error');
  assert.deepEqual(latencyResult({ latency: { A: 42 } }, 'A', 12), { status: 'success', delay: 42, measuredAt: 12 });
  const results = new Map([['A', { status: 'success', delay: 40 }], ['B', { status: 'success', delay: 10 }]]);
  const members = ['bad', 'A', 'B', 'current', 'bad2'];
  assert.deepEqual(sortedMembers(members, 'current', results), ['current', 'B', 'A', 'bad', 'bad2']);
  assert.deepEqual(members, ['bad', 'A', 'B', 'current', 'bad2']);
});

test('latency batches cap concurrency at four, deduplicate unfinished work and enforce automatic cooldown', async () => {
  let active = 0, peak = 0, time = 0, calls = 0;
  const gates = [];
  const batch = new LatencyBatch(() => {}, () => time);
  const names = Array.from({ length: 9 }, (_, index) => String(index));
  const measure = async name => {
    calls++; active++; peak = Math.max(peak, active);
    const gate = deferred(); gates.push(gate); await gate.promise; active--;
    return { latency: { [name]: 5 } };
  };
  const pending = batch.run(names, measure);
  assert.equal(batch.run(names, measure, true), pending);
  assert.equal(calls, 4);
  while (batch.pending) {
    for (const gate of gates.splice(0)) gate.resolve();
    await new Promise(resolve => setImmediate(resolve));
  }
  await pending;
  assert.equal(peak, 4); assert.equal(calls, 9);
  assert.equal(batch.results.size, 9);
  assert.equal(await batch.run(names, measure), false);
  time = 60000;
  assert.equal(await batch.run(['new'], async name => ({ latency: { [name]: 7 } })), true);
  assert.equal(batch.results.get('new').delay, 7);
});

test('invalidated batch ignores late results and starts no queued old members', async () => {
  const gate = deferred(); let calls = 0;
  const batch = new LatencyBatch();
  const pending = batch.run(['A', 'B', 'C', 'D', 'E'], async name => { calls++; await gate.promise; return { latency: { [name]: 22 } }; });
  batch.invalidate();
  assert.equal(batch.run(['new'], async () => ({}), true), pending);
  gate.resolve(); await pending;
  assert.equal(calls, 4); assert.equal(batch.results.size, 0);
  await batch.run(['new'], async () => ({ latency: { new: 11 } }), true);
  assert.deepEqual([...batch.results.keys()], ['new']);
});

test('timeout and per-member errors settle independently without fabricated delay', async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 5), TimeoutError);
  const batch = new LatencyBatch();
  await batch.run(['timeout', 'error', 'ok'], async name => {
    if (name === 'timeout') throw new TimeoutError();
    if (name === 'error') throw new Error('Forbidden');
    return { latency: { ok: 55 } };
  });
  assert.equal(batch.results.get('timeout').status, 'timeout');
  assert.equal(batch.results.get('error').status, 'error');
  assert.equal(batch.results.get('ok').delay, 55);
  assert.equal(batch.pending, null);
});

test('node and mode switching read actual API state after select service, rejecting optimistic mismatches', async () => {
  const calls = [];
  const hass = {
    callService: async (...args) => { calls.push(['select', ...args]); },
    callWS: async message => { calls.push(['read', message]); return { response: { response: { now: 'A', mode: 'rule' } } }; },
  };
  await selectAndConfirm(hass, proxy, 'A');
  assert.deepEqual(calls[0], ['select', 'select', 'select_option', { entity_id: 'select.proxy', option: 'A' }]);
  assert.equal(calls[1][1].service_data.api_endpoint, `proxies/${encodeURIComponent(proxy.group_name)}`);
  await assert.rejects(selectAndConfirm(hass, proxy, 'B'), /readback/);
  await selectAndConfirm(hass, proxy, 'rule', true);
  assert.equal(calls.at(-1)[1].service_data.api_endpoint, 'configs');
  await assert.rejects(selectAndConfirm(hass, proxy, 'Rule', true), /readback/);
});

test('unknown status stays unknown; zero connections is valid and does not imply health', () => {
  const backend = { serviceState: null, transitioning: false, operationId: null };
  assert.deepEqual(controlStatus({ states: {} }, control), { running: null, api: null, connections: null, ...backend });
  const states = { 'binary_sensor.running': { state: 'off' }, 'binary_sensor.api': { state: 'on' }, 'sensor.connections': { state: '0' } };
  assert.deepEqual(controlStatus({ states }, { ...control, connections_entity: 'sensor.connections' }), { running: 0, api: 1, connections: 0, ...backend });
  states['binary_sensor.running'].state = 'unavailable'; states['sensor.connections'].state = 'unknown';
  assert.deepEqual(controlStatus({ states }, { ...control, connections_entity: 'sensor.connections' }), { running: null, api: 1, connections: null, ...backend });
});

test('backend service state handles missing, null, unavailable and invalid values without inventing transitions', () => {
  const config = { ...control, service_state_entity: 'sensor.service' };
  assert.equal(controlStatus(null, config).serviceState, null);
  for (const state of [undefined, null, '', 'unavailable', 'invalid', 'unknown', 'error', 'running', 'stopped']) {
    const status = controlStatus({ states: { 'sensor.service': { state, attributes: { operation_id: null } } } }, config);
    assert.equal(status.transitioning, false);
    assert.equal(status.serviceState, ['unknown', 'error', 'running', 'stopped'].includes(state) ? state : null);
    assert.equal(status.operationId, null);
  }
});

test('HA updates show external transitions and disable both controls regardless of binary runtime', async () => {
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: tag => ({
    tag, children: [], attributes: {}, textContent: '',
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener() {},
  }) };
  try {
    let calls = 0;
    const card = Object.assign(Object.create(OpenClashControlCard.prototype), {
      config: { ...control, service_state_entity: 'sensor.service' }, expanded: true, busy: false,
      shadowRoot: document.createElement('shadow'), renderHistory() {},
    });
    const states = { 'script.start': { state: 'off' }, 'script.stop': { state: 'off' } };
    for (const state of ['starting', 'stopping']) {
      for (const runtime of ['on', 'off', 'unavailable']) {
        states[control.running_entity] = { state: runtime };
        states['sensor.service'] = { state, attributes: { operation_id: 'external-123' } };
        card.hass = { states, callService: async () => { calls++; } };
        const nodes = card.shadowRoot.children[1].children;
        assert.ok(nodes.some(node => node.textContent === `Service: ${state === 'starting' ? 'Starting' : 'Stopping'}` && node.attributes.role === 'status'));
        assert.ok(nodes.some(node => node.textContent === 'Operation: external-123'));
        const controls = nodes.filter(node => ['Start OpenClash', 'Stop OpenClash'].includes(node.textContent));
        assert.equal(controls.length, 2);
        assert.ok(controls.every(node => node.disabled));
        await card.operate(true); await card.operate(false);
        assert.equal(calls, 0);
      }
    }
    states['sensor.service'] = { state: 'stopped' };
    states[control.running_entity] = { state: 'off' };
    card.hass = { states };
    let nodes = card.shadowRoot.children[1].children;
    assert.equal(nodes.find(node => node.textContent === 'Start OpenClash').disabled, false);
    card.expanded = false;
    states['sensor.service'] = { state: 'starting' };
    card.hass = { states };
    assert.ok(card.shadowRoot.children[1].children.some(node => node.textContent === 'Service: Starting'));
    card.config = control;
    card.hass = { states };
    nodes = card.shadowRoot.children[1].children;
    assert.ok(nodes.some(node => node.textContent === 'Service: Stopped'));
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

test('Recorder timeline retains unknown gaps, initial state and bounded timestamps', () => {
  const row = (time, state) => ({ entity_id: control.running_entity, last_changed: new Date(time).toISOString(), state });
  const result = historySegments([[row(0, 'on'), row(200, 'unavailable'), row(400, 'off'), row(900, 'on')]], control.running_entity, 100, 800);
  assert.deepEqual(result, [{ start: 100, end: 200, value: 1 }, { start: 200, end: 400, value: null }, { start: 400, end: 800, value: 0 }]);
  assert.deepEqual(historySegments([], control.running_entity, 100, 800), [{ start: 100, end: 800, value: null }]);
  assert.deepEqual(historySegments([[row(300, 'off')]], control.running_entity, 100, 800), [{ start: 100, end: 300, value: null }, { start: 300, end: 800, value: 0 }]);
  assert.throws(() => historySegments({}, control.running_entity, 100, 800), /Invalid history/);
});

test('control waits for script service, refreshes entities and confirms fresh HA state', async () => {
  const calls = [];
  let readback = 'on';
  const hass = {
    callService: async (...args) => { calls.push(args); },
    callApi: async (...args) => { calls.push(args); return { state: readback }; },
  };
  await runControl(hass, control, true);
  assert.deepEqual(calls, [['script', 'start', {}], ['homeassistant', 'update_entity', { entity_id: [control.running_entity, control.api_entity] }], ['GET', 'states/binary_sensor.running']]);
  readback = 'unavailable';
  await assert.rejects(confirmRunning(hass, control.running_entity, false, 10, 1), /does not confirm/);
  await assert.rejects(runControl({ callService: async () => { throw new Error('Script failed'); } }, control, true), /Script failed/);
  await assert.rejects(runControl({ callService: async () => {} }, control, true), /cannot be confirmed/);
});

test('control confirmation tolerates template propagation and transient API errors', async () => {
  let calls = 0;
  const hass = { callApi: async () => {
    calls++;
    if (calls === 1) throw new Error('Transient failure');
    return { state: calls < 3 ? 'off' : 'on' };
  } };
  assert.equal((await confirmRunning(hass, control.running_entity, true, 1000, 1)).state, 'on');
  assert.equal(calls, 3);
  assert.equal(controlConfig({ ...control, operation_timeout: undefined }).operation_timeout, 210000);
});

function proxyHarness(hass) {
  return Object.assign(Object.create(ProxyNodeCard.prototype), {
    config: proxy, expanded: true, epoch: 0, actionToken: 0, busy: false, loading: false,
    detail: groupDetail({ type: 'Selector', all: ['A', 'B'], now: 'A' }),
    _hass: hass, batch: new LatencyBatch(), render() {},
  });
}

test('card refuses writes when API preflight discovers an automatic group', async () => {
  let writes = 0;
  const card = proxyHarness({
    callService: async () => { writes++; },
    callWS: async () => ({ response: { response: { type: 'URLTest', all: ['A', 'B'], now: 'A' } } }),
  });
  await card.choose('B');
  assert.equal(writes, 0); assert.match(card.error, /read-only/); assert.equal(card.busy, false);
  card.detail.writable = false;
  await card.choose('A');
  assert.equal(writes, 0);
});

test('closing during group detail load prevents stale rendering and latency requests', async () => {
  const gate = deferred(); let calls = 0;
  const card = proxyHarness({ callWS: async () => { calls++; return gate.promise; } });
  const pending = card.refresh();
  card.expanded = false; card.epoch++; card.batch.invalidate();
  gate.resolve({ response: { response: { type: 'Selector', all: ['old'], now: 'old' } } });
  await pending;
  assert.equal(card.detail, null); assert.equal(calls, 1); assert.equal(card.batch.results.size, 0);
});

test('reconfiguration prevents old selection completion from clearing new operation state', async () => {
  const gate = deferred();
  const card = proxyHarness({ callWS: () => gate.promise });
  const pending = card.choose('B');
  card.epoch++; card.actionToken++; card.busy = true;
  gate.resolve({ response: { response: { type: 'Selector', all: ['A', 'B'], now: 'A' } } });
  await pending;
  assert.equal(card.busy, true); assert.equal(card.detail.current, 'A');
});
