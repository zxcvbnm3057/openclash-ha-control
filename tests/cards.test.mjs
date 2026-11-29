import test from 'node:test';
import assert from 'node:assert/strict';
import { TimeoutError, apiGet, responseService, withTimeout } from '../custom_components/openclash_ha_control/frontend/card-common.js';
import { LatencyBatch, ProxyNodeCard, groupDetail, latencyColor, latencyResult, nodeDetail, proxyConfig, quotaGiB, selectAndConfirm, sortedMembers } from '../custom_components/openclash_ha_control/frontend/proxy-node-card.js';

const proxy = { entity: 'select.proxy', group_name: 'HK / 节点?#', entry_id: 'entry', mode_entity: 'select.mode', request_timeout: 1000 };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('node tiles always use all main Selector members regardless of legacy plan configuration', async () => {
  const config = { ...proxy, group_name: 'Main', subscription_entity: 'select.plan' };
  const plan = { state: 'a', attributes: { plan_mapping: { a: { group: 'Plan A' }, b: { provider: 'Provider B' } } } };
  let current = 'Plan A';
  const hass = { states: { 'select.plan': plan }, callWS: async message => {
    const endpoint = message.service_data.api_endpoint;
    const value = endpoint === 'proxies/Main' ? { type: 'Selector', all: ['Plan A', 'B1', 'Other'], now: current }
      : endpoint === 'proxies/Plan%20A' ? { type: 'Selector', all: ['A1', 'A2'], now: 'A2' }
        : { providers: { 'Provider B': { proxies: [{ name: 'B1' }, { name: 'B2' }] } } };
    return { response: { response: value } };
  } };
  let detail = await nodeDetail(hass, config);
  assert.deepEqual(detail.members, ['Plan A', 'B1', 'Other']);
  assert.equal(detail.current, 'Plan A');
  current = 'B1';
  plan.state = 'unavailable';
  detail = await nodeDetail(hass, config);
  assert.deepEqual(detail.members, ['Plan A', 'B1', 'Other']);
  assert.equal(detail.current, 'B1');
});



test('configuration rejects missing/wrong entities and unsafe or invalid options', () => {
  assert.throws(() => proxyConfig({}), /entity/);
  assert.throws(() => proxyConfig({ ...proxy, group_name: '' }), /group_name/);
  assert.throws(() => proxyConfig({ ...proxy, expanded: 'true' }), /expanded/);
  assert.throws(() => proxyConfig({ ...proxy, test_url: 'javascript:alert(1)' }), /HTTP/);
  assert.throws(() => proxyConfig({ ...proxy, timeout: 0 }), /timeout/);
  assert.throws(() => proxyConfig({ ...proxy, request_timeout: 100 }), /request_timeout/);
  assert.equal(proxyConfig({ ...proxy, request_timeout: undefined }).timeout, 5000);

});

test('HA response service uses authenticated websocket response envelope and exact API fields', async () => {
  const calls = [];
  const hass = { callWS: async message => { calls.push(message); return { context: {}, response: { response: { type: 'Selector', now: 'A', all: ['A'] } } }; } };
  const result = await apiGet(hass, proxy, `proxies/${encodeURIComponent(proxy.group_name)}`);
  assert.equal(result.now, 'A');
  assert.deepEqual(calls[0], {
    type: 'call_service', domain: 'openclash_ha_control', service: 'api_call_service',
    service_data: { entry_id: 'entry', api_endpoint: 'proxies/HK%20%2F%20%E8%8A%82%E7%82%B9%3F%23', api_method: 'GET' }, return_response: true,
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








function proxyHarness(hass) {
  hass.states ||= {};
  hass.states[proxy.entity] ||= { entity_id: proxy.entity, state: 'A', attributes: { group_name: proxy.group_name, type: 'Selector', entry_id: 'entry' } };
  return Object.assign(Object.create(ProxyNodeCard.prototype), {
    config: proxy, expanded: true, epoch: 0, actionToken: 0, busy: false, loading: false,
    detail: groupDetail({ type: 'Selector', all: ['A', 'B'], now: 'A' }),
    _hass: hass, batch: new LatencyBatch(), render() {},
  });
}

test('latency colors cover the exact 300 ms boundary and failures', () => {
  assert.equal(latencyColor('success', 299), 'latency-good');
  assert.equal(latencyColor('success', 300), 'latency-good');
  assert.equal(latencyColor('success', 301), 'latency-warning');
  assert.equal(latencyColor('timeout'), 'latency-error');
  assert.equal(latencyColor('error'), 'latency-error');
  assert.equal(latencyColor(undefined, 0), '');
});

test('quota amount display handles native bytes and HA-converted units without double conversion', () => {
  for (const [value, unit] of [['1610612736', 'B'], ['1536', 'MiB'], ['1.5', 'GiB'], ['1.610612736', 'GB']]) {
    assert.equal(quotaGiB({ state: value, attributes: { unit_of_measurement: unit } }), '1.50 GiB');
  }
  assert.equal(quotaGiB({ state: '0', attributes: { unit_of_measurement: 'B' } }), '0.00 GiB');
  assert.equal(quotaGiB({ state: 'unavailable' }), '不可用');
});

test('measurement renders preserve node order and list scroll position', () => {
  const previous = globalThis.document;
  const make = tag => ({ tag, children: [], attributes: {}, scrollTop: 0,
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener() {},
    querySelector(selector) {
      for (const child of this.children) {
        if (selector === '.nodes' && child.attributes.class === 'nodes node-grid') return child;
        const found = child.querySelector?.(selector);
        if (found) return found;
      }
      return null;
    },
  });
  globalThis.document = { createElement: make };
  try {
    const card = proxyHarness({ states: {} });
    card.shadowRoot = make('root');
    card.snapshot = { proxies: {}, provider_nodes: {} };
    card.render = ProxyNodeCard.prototype.render;
    card.render();
    const originalGrid = card.shadowRoot.querySelector('.nodes');
    const originalRow = originalGrid.children[1];
    originalGrid.scrollTop = 240;
    card.batch.results.set('B', { status: 'success', delay: 20 });
    card.render();
    const grid = card.shadowRoot.querySelector('.nodes');
    assert.equal(grid, originalGrid);
    assert.equal(grid.children[1], originalRow);
    assert.equal(grid.scrollTop, 240);
    assert.deepEqual(grid.children.map(row => row.children[0].textContent), ['A', 'B']);
    assert.equal(grid.children[1].children[1].attributes.class, 'latency-good');
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('popup defaults quota entity and resolves actual Selector instead of stale placeholder', async () => {
  assert.equal(proxyConfig({ ...proxy, request_timeout: undefined }).remaining_percent_entity, 'sensor.openclash_ha_quota_remaining_percent');
  const calls = [];
  const card = proxyHarness({ callService: async (...args) => calls.push(args),
    callWS: async () => ({ response: { response: { type: 'Selector', all: ['A', 'B'], now: calls.length ? 'B' : 'A' } } }),
  });
  const actual = card._hass.states[proxy.entity];
  delete card._hass.states[proxy.entity];
  actual.entity_id = 'select.actual';
  card._hass.states['select.actual'] = actual;
  await card.choose('B');
  assert.equal(calls[0][2].entity_id, 'select.actual');
  assert.equal(card.detail.current, 'B');
  assert.equal(card.busy, false);
});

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
  card.detail = null;
  const pending = card.refresh();
  card.expanded = false; card.epoch++; card.batch.invalidate();
  gate.resolve({ response: { response: { type: 'Selector', all: ['old'], now: 'old' } } });
  await pending;
  assert.equal(card.detail, null); assert.equal(calls, 1); assert.equal(card.batch.results.size, 0);
});

test('cached node snapshots render immediately and view filtering never writes routes', () => {
  let calls = 0;
  const card = proxyHarness({ states: {
    'sensor.status': { state: 'running', attributes: { nodes_available: true,
      proxies: { Main: { type: 'Selector', all: ['A', 'B'], now: 'B' },
        Region: { type: 'Selector', all: ['A', 'Outside'], now: 'A' } },
      provider_nodes: { Source: { proxies: [{ name: 'B' }, { name: 'Outside' }] } },
    } },
    'select.mode': { state: 'rule' },
  }, callWS: () => { calls++; }, callService: () => { calls++; } });
  card.config = { ...proxy, group_name: 'Main', status_entity: 'sensor.status' };
  card.readCache();
  assert.equal(card.detail.current, 'B');
  assert.equal(card.actualMode, 'rule');
  assert.deepEqual(card.visibleMembers(), ['A', 'B']);
  card.view = 'provider:Source';
  assert.deepEqual(card.visibleMembers(), ['B']);
  card.view = 'group:Region';
  assert.deepEqual(card.visibleMembers(), ['A']);
  assert.equal(calls, 0);
  card._hass.states['sensor.status'].attributes.nodes_available = false;
  card.readCache();
  assert.equal(card.detail, null);
  assert.deepEqual(card.visibleMembers(), []);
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
