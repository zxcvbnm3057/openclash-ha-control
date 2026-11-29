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
  if (config.subscription_entity !== undefined) entityId(config.subscription_entity, 'select', 'subscription_entity');
  if (config.remaining_percent_entity !== undefined) entityId(config.remaining_percent_entity, 'sensor', 'remaining_percent_entity');
  const testUrl = config.test_url ?? 'https://www.gstatic.com/generate_204';
  let parsed;
  try { parsed = new URL(testUrl); } catch { throw new Error('test_url must be an HTTP(S) URL.'); }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('test_url must be an HTTP(S) URL without credentials.');
  const timeout = boundedNumber(config.timeout, 5000, 1, 5000, 'timeout');
  if (!Number.isInteger(timeout)) throw new Error('timeout must be an integer.');
  return { ...config, test_url: testUrl, timeout,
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

export function sortedMembers(members, current, results = new Map()) {
  return members.map((name, index) => ({ name, index })).sort((a, b) => {
    if (a.name === current) return b.name === current ? 0 : -1;
    if (b.name === current) return 1;
    const delay = name => results.get(name)?.status === 'success' ? results.get(name).delay : Infinity;
    return (delay(a.name) - delay(b.name)) || a.index - b.index;
  }).map(item => item.name);
}

export async function planDetail(hass, config) {
  const main = groupDetail(await apiGet(hass, config, `proxies/${encodeURIComponent(config.group_name)}`));
  const plan = hass.states?.[config.subscription_entity];
  const mapping = plan?.attributes?.plan_mapping;
  if (!config.subscription_entity) return { detail: main, group: config.group_name };
  if (!mapping || !available(plan)) throw new Error('Active subscription mapping is unavailable.');
  const item = mapping[plan.state];
  if (!item) throw new Error('Active subscription mapping is unavailable.');
  if (item.group === main.current) {
    return { detail: groupDetail(await apiGet(hass, config, `proxies/${encodeURIComponent(item.group)}`)), group: item.group };
  }
  if (item.provider) {
    const providers = await apiGet(hass, config, 'providers/proxies');
    const members = new Set((providers.providers?.[item.provider]?.proxies || []).map(node => node.name));
    if (!members.has(main.current)) throw new Error('Main Selector no longer uses the displayed plan. Refresh Home Assistant.');
    return { detail: { ...main, members: main.members.filter(name => members.has(name)) }, group: config.group_name };
  }
  throw new Error('Main Selector no longer uses the displayed plan. Refresh Home Assistant.');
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
    this.detail = null; this.actualMode = null; this.error = ''; this.busy = false; this.loading = false;
    this.render();
    if (this.expanded && this._hass) void this.refresh();
  }
  set hass(value) {
    const previous = this._hass?.states?.[this.config?.subscription_entity]?.state;
    this._hass = value; this.render();
    const current = value.states?.[this.config?.subscription_entity]?.state;
    if (this.expanded && previous !== current) {
      this.epoch++; this.batch.invalidate(); this.loading = false;
      void this.refresh(true);
    }
  }
  getCardSize() { return this.expanded ? 6 : 2; }
  disconnectedCallback() { this.expanded = false; this.epoch++; this.batch.invalidate(); }
  async toggle() {
    this.expanded = !this.expanded; this.epoch++; this.batch.invalidate(); this.loading = false;
    this.render();
    if (this.expanded) await this.refresh();
  }
  async refresh(manual = false) {
    if (this.loading || !this.expanded || !this._hass) return;
    const epoch = this.epoch, config = this.config, hass = this._hass;
    this.loading = true; this.error = ''; this.detail = null; this.render();
    try {
      const resolved = await planDetail(hass, config);
      const detail = resolved.detail;
      if (epoch !== this.epoch) return;
      this.detail = detail;
      this.nodeGroup = resolved.group;
      if (config.mode_entity) {
        try {
          const response = await apiGet(hass, config, 'configs');
          if (typeof response.mode !== 'string') throw new Error('Missing API mode.');
          if (epoch === this.epoch) this.actualMode = response.mode;
        } catch (error) { if (epoch === this.epoch) { this.actualMode = null; this.error = `Mode: ${errorText(error)}`; } }
      }
      if (epoch !== this.epoch) return;
      void this.batch.run(detail.members, name => responseService(hass, 'get_latency_service', {
        ...(config.entry_id ? { entry_id: config.entry_id } : {}), node: name, url: config.test_url, timeout: config.timeout,
      }, config.request_timeout), manual);
    } catch (error) { if (epoch === this.epoch) this.error = errorText(error); }
    finally { if (epoch === this.epoch) { this.loading = false; this.render(); } }
  }
  async choose(option, mode = false) {
    if (this.busy || !this.expanded || (!mode && (!this.detail?.writable || !this.detail.members.includes(option)))) return;
    if (mode && !this._hass.states[this.config.mode_entity]?.attributes?.options?.includes(option)) return;
    const epoch = this.epoch, config = this.config, actionToken = ++this.actionToken;
    this.busy = true; this.error = ''; this.render();
    try {
      // Re-check group type immediately before writing, including after external config reloads.
      if (!mode) {
        const resolved = await planDetail(this._hass, config);
        const current = resolved.detail;
        if (epoch !== this.epoch) return;
        if (!current.writable || !current.members.includes(option)) throw new Error('Group is read-only or the member was removed.');
        this.nodeGroup = resolved.group;
      }
      const group = this.nodeGroup || config.group_name;
      let entity = config.entity;
      if (!mode && group !== config.group_name) {
        const entry = config.entry_id || this._hass.states[config.entity]?.attributes?.entry_id;
        const candidates = Object.entries(this._hass.states).filter(([id, state]) => id.startsWith('select.')
          && state.attributes?.group_name === group && (!entry || state.attributes.entry_id === entry));
        if (candidates.length !== 1) throw new Error('Mapped group Selector entity is unavailable or ambiguous.');
        entity = candidates[0][0];
      }
      const detail = await selectAndConfirm(this._hass, mode ? config : { ...config, entity, group_name: group }, option, mode);
      if (epoch !== this.epoch) return;
      if (mode) this.actualMode = detail.mode;
      else this.detail = groupDetail(detail);
    } catch (error) { if (epoch === this.epoch) this.error = errorText(error); }
    finally { if (actionToken === this.actionToken) { this.busy = false; this.render(); } }
  }
  async choosePlan(option) {
    if (this.busy) return;
    const config = this.config;
    this.busy = true; this.error = ''; this.render();
    try {
      await withTimeout(this._hass.callService('select', 'select_option', {
        entity_id: config.subscription_entity, option,
      }), config.request_timeout);
      if (config === this.config && this.expanded) await this.refresh(true);
    } catch (error) { if (config === this.config) this.error = errorText(error); }
    finally { if (config === this.config) { this.busy = false; this.render(); } }
  }
  render() {
    if (!this.config || !this.shadowRoot) return;
    const root = this.shadowRoot; root.replaceChildren(element('style', cardStyle));
    const card = element('ha-card'); root.append(card);
    const state = this._hass?.states?.[this.config.entity];
    const percent = this._hass?.states?.[this.config.remaining_percent_entity];
    const number = available(percent) && String(percent.state).trim() !== '' ? Number(percent.state) : NaN;
    const summary = this.config.remaining_percent_entity
      ? `Remaining percent: ${Number.isFinite(number) ? `${number.toFixed(2)} %` : 'Unavailable'}`
      : this.config.title || 'Proxy nodes';
    card.append(button(`${summary} ${this.expanded ? '▴' : '▾'}`, () => this.toggle()));
    card.firstChild.className = 'toggle'; card.firstChild.setAttribute('aria-expanded', this.expanded);
    card.append(element('p', available(state) ? (this.detail?.current || state.state) : 'Unavailable'));
    card.append(element('p', 'Selected group member; may be another group.', { class: 'muted' }));
    if (!this.expanded) return;
    if (this.config.subscription_entity) {
      const state = this._hass?.states?.[this.config.subscription_entity];
      card.append(element('p', 'Subscription plan'));
      const plans = element('select', undefined, { 'aria-label': 'Subscription plan' });
      plans.append(element('option', 'Choose subscription', { value: '', disabled: '' }));
      for (const id of state?.attributes?.options || []) {
        const item = state.attributes.subscriptions?.find(item => item.id === id);
        plans.append(element('option', item?.name || id, { value: id }));
      }
      plans.value = state?.state || ''; plans.disabled = this.busy || !state || !(state.attributes?.options?.length);
      plans.addEventListener('change', () => this.choosePlan(plans.value)); card.append(plans);
    }
    if (this.error) card.append(element('p', this.error, { class: 'error', role: 'alert' }));
    card.append(button(this.loading ? 'Loading…' : this.batch.pending ? 'Testing…' : 'Retest / refresh', () => this.refresh(true), this.loading || !!this.batch.pending || this.busy));
    if (this.detail && !this.detail.writable) card.append(element('p', `${this.detail.type}: read-only. Individual member tests do not pin a node.`));
    if (this.busy) card.append(element('p', 'Applying selection and checking API…', { role: 'status' }));
    const nodes = element('div', undefined, { class: 'nodes node-grid' }); card.append(nodes);
    for (const name of sortedMembers(this.detail?.members || [], this.detail?.current, this.batch.results)) {
      const result = this.batch.results.get(name);
      const label = result?.status === 'success' ? `${result.delay} ms` : ({ pending: 'Testing…', timeout: 'Timeout', error: 'Unavailable' }[result?.status] || 'Not measured');
      const row = button(`${name} — ${label}`, () => this.choose(name), this.busy || !this.detail.writable || !available(state));
      row.className = `row${name === this.detail.current ? ' selected' : ''}`;
      row.setAttribute('aria-pressed', String(name === this.detail.current));
      if (result?.measuredAt) row.title = `${new Date(result.measuredAt).toLocaleString()}${result.error ? `: ${result.error}` : ''}`;
      nodes.append(row);
    }
    if (this.config.mode_entity) {
      const mode = this._hass?.states?.[this.config.mode_entity];
      card.append(element('p', `Mode (API): ${this.actualMode ?? 'Not confirmed'}`));
      const select = element('select', undefined, { 'aria-label': 'Proxy mode' });
      select.append(element('option', 'Choose mode', { value: '', disabled: '' }));
      for (const name of mode?.attributes?.options || []) select.append(element('option', name, { value: name }));
      select.value = this.actualMode ?? ''; select.disabled = this.busy || !available(mode);
      select.addEventListener('change', () => this.choose(select.value, true)); card.append(select);
    }
  }
}

registerCard('proxy-node-card', ProxyNodeCard, 'Clash group members, bounded latency tests and API-confirmed selection.');
