import {
  HTMLElementBase, apiGet, available, boundedNumber, button, cardStyle, element,
  entityId, errorText, registerCard, responseService, withTimeout,
} from './card-common.js';

// Required YAML keys: entity (group select), group_name (exact API name).
// Optional: mode_entity, title, test_url, timeout (Mihomo ms), request_timeout (HA ms).
export function proxyConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('Proxy card configuration is required.');
  entityId(config.entity, 'select', 'entity');
  for (const key of ['group_name']) {
    if (typeof config[key] !== 'string' || !config[key].trim()) throw new Error(`${key} is required.`);
  }
  if (config.entry_id !== undefined && (typeof config.entry_id !== 'string' || !config.entry_id.trim())) throw new Error('entry_id must be a nonempty string.');
  if (config.mode_entity !== undefined) entityId(config.mode_entity, 'select', 'mode_entity');
  if (config.remaining_percent_entity !== undefined) entityId(config.remaining_percent_entity, 'sensor', 'remaining_percent_entity');
  if (config.status_entity !== undefined) entityId(config.status_entity, 'sensor', 'status_entity');
  for (const key of ['remaining_entity', 'total_entity']) {
    if (config[key] !== undefined) entityId(config[key], 'sensor', key);
  }
  if (config.expanded !== undefined && typeof config.expanded !== 'boolean') throw new Error('expanded must be a boolean.');
  const testUrl = config.test_url ?? 'https://www.gstatic.com/generate_204';
  let parsed;
  try { parsed = new URL(testUrl); } catch { throw new Error('test_url must be an HTTP(S) URL.'); }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('test_url must be an HTTP(S) URL without credentials.');
  const timeout = boundedNumber(config.timeout, 5000, 1, 5000, 'timeout');
  if (!Number.isInteger(timeout)) throw new Error('timeout must be an integer.');
  return { ...config, remaining_entity: config.remaining_entity || 'sensor.openclash_ha_quota_remaining',
    total_entity: config.total_entity || 'sensor.openclash_ha_quota_total',
    remaining_percent_entity: config.remaining_percent_entity || 'sensor.openclash_ha_quota_remaining_percent', status_entity: config.status_entity || 'sensor.openclash_ha_service_state', test_url: testUrl, timeout,
    request_timeout: boundedNumber(config.request_timeout, 12000, timeout + 1000, 120000, 'request_timeout') };
}

export function groupDetail(value) {
  if (!value || typeof value.type !== 'string' || !Array.isArray(value.all)
    || !value.all.every(name => typeof name === 'string') || typeof value.now !== 'string') {
    throw new Error('Invalid proxy group response (type, all and now required).');
  }
  return { type: value.type, members: [...new Set(value.all)], current: value.now, writable: value.type === 'Selector' };
}

export function latencyResult(response, name, now = Date.now()) {
  const value = response?.latency?.[name];
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? { status: 'success', delay: value, measuredAt: now }
    : { status: 'error', measuredAt: now, error: 'Unavailable: missing or invalid latency.' };
}

export function latencyColor(status, delay) {
  if (status === 'timeout' || status === 'error') return 'latency-error';
  if (typeof delay === 'number' && Number.isFinite(delay) && delay > 0) return delay <= 300 ? 'latency-good' : 'latency-warning';
  return '';
}

export function quotaGiB(state) {
  const factors = { B: 1 / 1073741824, kB: 1000 / 1073741824, MB: 1000000 / 1073741824,
    GB: 1000000000 / 1073741824, TB: 1000000000000 / 1073741824,
    KiB: 1 / 1048576, MiB: 1 / 1024, GiB: 1, TiB: 1024 };
  const value = available(state) && String(state.state).trim() !== '' ? Number(state.state) : NaN;
  const factor = factors[state?.attributes?.unit_of_measurement];
  return Number.isFinite(value) && value >= 0 && factor !== undefined ? `${(value * factor).toFixed(2)} GiB` : '不可用';
}

export function sortedMembers(members, current, results = new Map()) {
  return members.map((name, index) => ({ name, index })).sort((a, b) => {
    if (a.name === current) return b.name === current ? 0 : -1;
    if (b.name === current) return 1;
    const delay = name => results.get(name)?.status === 'success' ? results.get(name).delay : Infinity;
    return (delay(a.name) - delay(b.name)) || a.index - b.index;
  }).map(item => item.name);
}

export async function nodeDetail(hass, config) {
  return groupDetail(await apiGet(hass, config, `proxies/${encodeURIComponent(config.group_name)}`));
}

// Invalidation stops queued work and ignores late results; it cannot cancel HA backend calls.
export class LatencyBatch {
  constructor(notify = () => {}, clock = Date.now) {
    this.notify = notify; this.clock = clock; this.generation = 0;
    this.results = new Map(); this.lastStarted = -Infinity; this.pending = null;
  }
  invalidate() { this.generation++; this.results = new Map(); }
  run(names, measure, manual = false) {
    if (this.pending) return this.pending;
    if (!manual && this.clock() - this.lastStarted < 60000) return Promise.resolve(false);
    const generation = this.generation;
    this.lastStarted = this.clock();
    this.results = new Map(names.map(name => [name, { status: 'pending' }]));
    let next = 0;
    const worker = async () => {
      while (generation === this.generation && next < names.length) {
        const name = names[next++];
        let result;
        try { result = latencyResult(await measure(name), name, this.clock()); }
        catch (error) { result = { status: /timeout|timed out/i.test(errorText(error)) ? 'timeout' : 'error', error: errorText(error), measuredAt: this.clock() }; }
        if (generation === this.generation) { this.results.set(name, result); this.notify(); }
      }
    };
    this.pending = Promise.all(Array.from({ length: Math.min(4, names.length) }, worker))
      .then(() => true).finally(() => { this.pending = null; this.notify(); });
    this.notify();
    return this.pending;
  }
}

export async function selectAndConfirm(hass, config, option, mode = false) {
  await withTimeout(hass.callService('select', 'select_option', {
    entity_id: mode ? config.mode_entity : config.entity, option,
  }), config.request_timeout);
  const detail = await apiGet(hass, config, mode ? 'configs' : `proxies/${encodeURIComponent(config.group_name)}`);
  if ((mode ? detail.mode : detail.now) !== option) throw new Error('API readback does not match the requested selection.');
  return detail;
}

export class ProxyNodeCard extends HTMLElementBase {
  static getStubConfig(hass) {
    const entity = Object.values(hass.states).find(state => state.entity_id.startsWith('select.') && state.attributes.group_name && state.attributes.type === 'Selector');
    return { entity: entity?.entity_id || 'select.replace_with_group', group_name: entity?.attributes.group_name || 'Group',
      ...(entity?.attributes.entry_id ? { entry_id: entity.attributes.entry_id } : {}) };
  }
  constructor() {
    super(); this.attachShadow({ mode: 'open' });
    this.expanded = false; this.epoch = 0; this.actionToken = 0; this.batch = new LatencyBatch(() => this.render());
  }
  setConfig(value) {
    this.config = proxyConfig(value); this.epoch++; this.actionToken++; this.batch.invalidate();
    this.expanded = true; this.view = '';
    this.detail = null; this.actualMode = null; this.error = ''; this.busy = false; this.loading = false;
    if (this._hass) this.readCache();
    this.render();
  }
  set hass(value) {
    this._hass = value; this.readCache(); this.render();
  }
  readCache() {
    if (!this.config) return;
    const state = this._hass?.states?.[this.config.status_entity];
    this.snapshot = available(state) && state.attributes?.nodes_available ? state.attributes : null;
    const group = this.snapshot?.proxies?.[this.config.group_name];
    this.detail = group ? groupDetail(group) : null;
    this.actualMode = this._hass?.states?.[this.config.mode_entity]?.state;
  }
  views() {
    const snapshot = this.snapshot;
    if (!snapshot) return [];
    const allowed = new Set(this.detail?.members || []);
    const groups = Object.entries(snapshot.proxies || {}).filter(([, node]) => Array.isArray(node.all))
      .map(([name, node]) => ({ key: `group:${name}`, name: `分组 · ${name}`, members: node.all.filter(n => allowed.has(n)) }));
    const providers = Object.entries(snapshot.provider_nodes || {}).map(([name, provider]) => ({
      key: `provider:${name}`, name: `Provider · ${name}`, members: (provider.proxies || []).map(n => n.name).filter(n => allowed.has(n)),
    }));
    return [...groups, ...providers].filter(view => view.members.length);
  }
  visibleMembers() {
    return this.views().find(view => view.key === this.view)?.members || this.detail?.members || [];
  }
  selectionConfig() {
    const states = this._hass?.states || {};
    const matches = Object.values(states).filter(state => state.entity_id?.startsWith('select.')
      && available(state)
      && state.attributes?.group_name === this.config.group_name
      && state.attributes?.type === 'Selector'
      && (!this.config.entry_id || state.attributes.entry_id === this.config.entry_id));
    const configured = states[this.config.entity];
    if (available(configured) && configured.attributes?.group_name === this.config.group_name
      && (!this.config.entry_id || configured.attributes.entry_id === this.config.entry_id)) return this.config;
    return matches.length === 1 ? { ...this.config, entity: matches[0].entity_id } : null;
  }
  getCardSize() { return this.expanded ? 6 : 2; }
  disconnectedCallback() { this.expanded = false; this.epoch++; this.batch.invalidate(); }
  async toggle() {
    this.expanded = true;
  }
  async refresh(manual = false) {
    if (this.loading || !this.expanded || !this._hass) return;
    const epoch = this.epoch, config = this.config, hass = this._hass;
    this.loading = true; this.error = ''; this.render();
    try {
      const detail = this.detail || await nodeDetail(hass, config);
      if (epoch !== this.epoch) return;
      this.detail = detail;
      if (epoch !== this.epoch) return;
      void this.batch.run(this.visibleMembers(), name => responseService(hass, 'get_latency_service', {
        ...(config.entry_id ? { entry_id: config.entry_id } : {}), node: name, url: config.test_url, timeout: config.timeout,
      }, config.request_timeout), manual);
    } catch (error) { if (epoch === this.epoch) this.error = errorText(error); }
    finally { if (epoch === this.epoch) { this.loading = false; this.render(); } }
  }
  async choose(option, mode = false) {
    if (this.busy || !this.expanded || (!mode && (!this.detail?.writable || !this.detail.members.includes(option)))) return;
    if (mode && !this._hass.states[this.config.mode_entity]?.attributes?.options?.includes(option)) return;
    const config = mode ? this.config : this.selectionConfig();
    if (!config) { this.error = '找不到唯一的分组控制实体，请检查 group_name 和 entry_id。'; this.render(); return; }
    const epoch = this.epoch, actionToken = ++this.actionToken;
    this.busy = true; this.error = ''; this.render();
    try {
      // Re-check group type immediately before writing, including after external config reloads.
      if (!mode) {
        const current = await nodeDetail(this._hass, config);
        if (epoch !== this.epoch) return;
        if (!current.writable || !current.members.includes(option)) throw new Error('Group is read-only or the member was removed.');
      }
      const detail = await selectAndConfirm(this._hass, config, option, mode);
      if (epoch !== this.epoch) return;
      if (mode) this.actualMode = detail.mode;
      else this.detail = groupDetail(detail);
    } catch (error) { if (epoch === this.epoch) this.error = errorText(error); }
    finally { if (actionToken === this.actionToken) { this.busy = false; this.render(); } }
  }
  render() {
    if (!this.config || !this.shadowRoot) return;
    const root = this.shadowRoot;
    const scrollTop = root.querySelector?.('.nodes')?.scrollTop || 0;
    root.replaceChildren(element('style', cardStyle));
    const card = element('ha-card'); root.append(card);
    const state = this._hass?.states?.[this.config.status_entity];
    const percent = this._hass?.states?.[this.config.remaining_percent_entity];
    const number = available(percent) && String(percent.state).trim() !== '' ? Number(percent.state) : NaN;
    const header = element('div', undefined, { class: 'quota-grid' }); card.append(header);
    const quota = element('div'); header.append(quota);
    quota.append(element('span', 'Remaining percent', { class: 'muted' }));
    quota.append(element('h2', Number.isFinite(number) ? `${number.toFixed(2)}%` : '不可用'));
    const amounts = element('div'); header.append(amounts);
    amounts.append(element('span', '剩余 / 总量', { class: 'muted' }));
    amounts.append(element('h2', `${quotaGiB(this._hass?.states?.[this.config.remaining_entity])} / ${quotaGiB(this._hass?.states?.[this.config.total_entity])}`));
    const toolbar = element('div', undefined, { class: 'popup-header' }); card.append(toolbar);
    const filter = element('select', undefined, { 'aria-label': '节点视图' });
    filter.append(element('option', `全部节点 · ${this.config.group_name}`, {value:''}));
    for (const view of this.views()) filter.append(element('option', view.name, {value:view.key}));
    filter.value = this.view || ''; filter.disabled = this.busy;
    filter.addEventListener('change', () => { this.view = filter.value; this.epoch++; this.batch.invalidate(); this.loading = false; this.render(); }); toolbar.append(filter);
    toolbar.append(button(this.batch.pending ? '测速中…' : '测速', () => this.refresh(true), this.loading || !!this.batch.pending || this.busy || !this.detail));
    card.append(element('p', `当前节点：${this.detail?.current || '节点缓存不可用'}`, {class:'muted'}));
    if (this.error) card.append(element('p', this.error, { class: 'error', role: 'alert' }));
    if (this.detail && !this.detail.writable) card.append(element('p', `${this.detail.type}: read-only. Individual member tests do not pin a node.`));
    if (this.busy) card.append(element('p', 'Applying selection and checking API…', { role: 'status' }));
    const nodes = element('div', undefined, { class: 'nodes node-grid' }); card.append(nodes);
    for (const name of this.visibleMembers()) {
      const history = this.snapshot?.proxies?.[name]?.history;
      const cached = Array.isArray(history) ? history.at(-1)?.delay : null;
      const result = this.batch.results.get(name);
      const label = result?.status === 'success' ? `${result.delay} ms` : result ? ({ pending: '测速中…', timeout: '超时', error: '不可用' }[result.status]) : typeof cached === 'number' && Number.isFinite(cached) && cached > 0 ? `${cached} ms` : '未测速';
      const row = button('', () => this.choose(name), this.busy || !this.detail.writable || !this.snapshot || !this.selectionConfig());
      const delay = result?.status === 'success' ? result.delay : result ? null : cached;
      row.append(element('span', name), element('small', label, { class: latencyColor(result?.status, delay) }));
      row.className = `row${name === this.detail.current ? ' selected' : ''}`;
      row.setAttribute('aria-pressed', String(name === this.detail.current));
      if (result?.measuredAt) row.title = `${new Date(result.measuredAt).toLocaleString()}${result.error ? `: ${result.error}` : ''}`;
      nodes.append(row);
    }
    nodes.scrollTop = scrollTop;
  }
}

registerCard('proxy-node-card', ProxyNodeCard, 'Clash group members, bounded latency tests and API-confirmed selection.');
