import {
  HTMLElementBase, available, binaryValue, boundedNumber, button, cardStyle,
  element, entityId, errorText, registerCard, withTimeout,
} from './card-common.js';

// Required YAML keys: running_entity, api_entity.
// Optional: entry_id, connections_entity, title, history_hours (default 24), operation_timeout (ms).
// Optional service_state_entity: sensor with running/stopped/starting/stopping/error/unknown
// states and optional operation_id attribute. Backend transitions disable both controls.
// Optional quota_entities maps labels to sensor IDs; quota_precision defaults to 2.
export function controlConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('Control card configuration is required.');
  for (const key of ['running_entity', 'api_entity']) entityId(config[key], 'binary_sensor', key);
  if (config.entry_id !== undefined && (typeof config.entry_id !== 'string' || !config.entry_id.trim())) throw new Error('entry_id must be a nonempty string.');
  if (config.connections_entity !== undefined) entityId(config.connections_entity, 'sensor', 'connections_entity');
  if (config.service_state_entity !== undefined) entityId(config.service_state_entity, 'sensor', 'service_state_entity');
  if (config.quota_entities !== undefined && (!config.quota_entities || typeof config.quota_entities !== 'object' || Array.isArray(config.quota_entities))) throw new Error('quota_entities must map labels to sensor IDs.');
  for (const [label, id] of Object.entries(config.quota_entities || {})) entityId(id, 'sensor', `quota_entities.${label}`);
  const quotaPrecision = boundedNumber(config.quota_precision, 2, 0, 6, 'quota_precision');
  if (!Number.isInteger(quotaPrecision)) throw new Error('quota_precision must be an integer.');
  return { ...config,
    quota_precision: quotaPrecision,
    history_hours: boundedNumber(config.history_hours, 24, 1, 744, 'history_hours'),
    operation_timeout: boundedNumber(config.operation_timeout, 210000, 1000, 600000, 'operation_timeout') };
}

export function formatQuota(state, precision = 2) {
  if (!available(state)) return 'Unavailable';
  const unit = state.attributes?.unit_of_measurement || '';
  const sizes = { B: 1, kB: 1000, KB: 1000, MB: 1000 ** 2, GB: 1000 ** 3, TB: 1000 ** 4,
    KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 };
  if (unit === '%' || Object.hasOwn(sizes, unit)) {
    const value = String(state.state).trim() === '' ? NaN : Number(state.state);
    if (!Number.isFinite(value) || value < 0) return 'Unavailable';
    return unit === '%' ? `${value.toFixed(precision)} %`
      : `${(value * sizes[unit] / 1024 ** 3).toFixed(precision)} GiB`;
  }
  return `${state.state}${unit ? ` ${unit}` : ''}`;
}

export function controlStatus(hass, config) {
  const running = binaryValue(hass?.states?.[config.running_entity]?.state);
  const api = binaryValue(hass?.states?.[config.api_entity]?.state);
  const connection = hass?.states?.[config.connections_entity];
  const raw = available(connection) && String(connection.state).trim() !== '' ? Number(connection.state) : NaN;
  const service = hass?.states?.[config.service_state_entity];
  const serviceState = ['running', 'stopped', 'starting', 'stopping', 'error', 'unknown'].includes(service?.state) ? service.state : null;
  const operationId = service?.attributes?.operation_id;
  return { running, api, connections: Number.isFinite(raw) && raw >= 0 ? raw : null,
    serviceState, transitioning: serviceState === 'starting' || serviceState === 'stopping',
    operationId: serviceState && (typeof operationId === 'string' || (typeof operationId === 'number' && Number.isFinite(operationId))) ? operationId : null };
}

export function historySegments(response, entity, start, end) {
  if (!Array.isArray(response) || !response.every(Array.isArray)) throw new Error('Invalid history response.');
  const records = response.flat().filter(row => row && (!row.entity_id || row.entity_id === entity))
    .map(row => ({ time: Date.parse(row.last_changed || row.last_updated), value: binaryValue(row.state) }))
    .filter(row => Number.isFinite(row.time) && row.time <= end).sort((a, b) => a.time - b.time);
  const segments = [];
  let cursor = start, value = null;
  for (const record of records) {
    if (record.time < start) { value = record.value; continue; }
    if (record.time > cursor) segments.push({ start: cursor, end: record.time, value });
    cursor = record.time; value = record.value;
  }
  if (cursor < end) segments.push({ start: cursor, end, value });
  return segments;
}

export async function confirmRunning(hass, entity, start, timeout = 15000, interval = 500) {
  const deadline = Date.now() + timeout;
  let lastError;
  do {
    try {
      const state = await withTimeout(hass.callApi('GET', `states/${encodeURIComponent(entity)}`), Math.max(1, deadline - Date.now()));
      if (binaryValue(state?.state) === Number(start)) return state;
      lastError = 'Refreshed running state does not confirm the requested result.';
    } catch (error) { lastError = errorText(error); }
    if (Date.now() >= deadline) break;
    await new Promise(resolve => setTimeout(resolve, Math.min(interval, deadline - Date.now())));
  } while (Date.now() < deadline);
  throw new Error(`Service finished; ${lastError}`);
}

export async function runControl(hass, config, start) {
  await withTimeout(hass.callService('openclash_ha_control', start ? 'start' : 'stop',
    config.entry_id === undefined ? {} : { entry_id: config.entry_id }), config.operation_timeout);
  await withTimeout(hass.callService('homeassistant', 'update_entity', {
    entity_id: [config.running_entity, config.api_entity],
  }), 15000);
  if (typeof hass.callApi !== 'function') throw new Error('Service finished; fresh state cannot be confirmed without the HA API.');
  return confirmRunning(hass, config.running_entity, start);
}

export class OpenClashControlCard extends HTMLElementBase {
  constructor() { super(); this.attachShadow({ mode: 'open' }); this.expanded = false; this.epoch = 0; }
  setConfig(value) {
    this.config = controlConfig(value); this.epoch++; this.hours = this.config.history_hours;
    this.segments = null; this.error = ''; this.historyError = ''; this.busy = false; this.historyLoading = false;
    this.render(); if (this.expanded && this._hass) void this.loadHistory();
  }
  set hass(value) { this._hass = value; this.render(); }
  getCardSize() { return this.expanded ? 6 : 2; }
  disconnectedCallback() { this.epoch++; this.expanded = false; this.historyLoading = false; }
  toggle() { this.expanded = !this.expanded; this.epoch++; this.historyLoading = false; this.render(); if (this.expanded) void this.loadHistory(); }
  moreInfo() { this.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId: this.config.running_entity }, bubbles: true, composed: true })); }
  async loadHistory() {
    const epoch = ++this.epoch, config = this.config;
    this.historyLoading = true; this.historyError = ''; this.segments = null; this.render();
    try {
      if (typeof this._hass?.callApi !== 'function') throw new Error('HA history API is unavailable.');
      const end = Date.now(), start = end - this.hours * 3600000;
      const path = `history/period/${encodeURIComponent(new Date(start).toISOString())}?filter_entity_id=${encodeURIComponent(config.running_entity)}&end_time=${encodeURIComponent(new Date(end).toISOString())}`;
      const response = await withTimeout(this._hass.callApi('GET', path), 15000);
      const segments = historySegments(response, config.running_entity, start, end);
      if (epoch !== this.epoch) return;
      if (!segments.some(segment => segment.value !== null)) throw new Error('No recorded binary history in this range. Check Recorder inclusion and retention.');
      this.segments = segments; this.historyStart = start; this.historyEnd = end;
    } catch (error) { if (epoch === this.epoch) this.historyError = errorText(error); }
    finally { if (epoch === this.epoch) { this.historyLoading = false; this.render(); } }
  }
  async operate(start) {
    if (this.busy || controlStatus(this._hass, this.config).transitioning) return;
    const config = this.config;
    this.busy = true; this.error = ''; this.message = 'Executing service; waiting for refreshed state…'; this.render();
    try {
      await runControl(this._hass, config, start);
      if (config !== this.config) return;
      this.message = 'Requested running state confirmed. API availability is reported separately.';
      if (this.expanded) void this.loadHistory();
    } catch (error) { if (config === this.config) { this.error = errorText(error); this.message = ''; } }
    finally { if (config === this.config) { this.busy = false; this.render(); } }
  }
  renderHistory(card) {
    card.append(element('h3', 'Service running history'));
    const range = element('select', undefined, { 'aria-label': 'History hours' });
    for (const hours of [...new Set([this.config.history_hours, 24, 72, 168, 720])].sort((a, b) => a - b)) range.append(element('option', `${hours} hours`, { value: hours }));
    range.value = String(this.hours); range.addEventListener('change', () => { this.hours = Number(range.value); void this.loadHistory(); }); card.append(range);
    card.append(button('Refresh history', () => this.loadHistory(), this.historyLoading));
    if (this.historyLoading) card.append(element('p', 'Loading history…', { role: 'status' }));
    if (this.historyError) card.append(element('p', `History unavailable: ${this.historyError}`, { class: 'muted' }));
    if (this.segments) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 600 100'); svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Service running: upper line on, lower line off. Unknown and unavailable are gaps.');
      for (const segment of this.segments) {
        if (segment.value === null) continue;
        const line = document.createElementNS(ns, 'line');
        const x = time => 5 + 590 * (time - this.historyStart) / (this.historyEnd - this.historyStart);
        for (const [key, value] of Object.entries({ x1: x(segment.start), x2: x(segment.end), y1: segment.value ? 20 : 75, y2: segment.value ? 20 : 75, stroke: 'var(--primary-color,#03a9f4)', 'stroke-width': 4 })) line.setAttribute(key, value);
        const title = document.createElementNS(ns, 'title'); title.textContent = `${new Date(segment.start).toLocaleString()} – ${new Date(segment.end).toLocaleString()}: ${segment.value ? 'Running' : 'Stopped'}`; line.append(title); svg.append(line);
      }
      card.append(svg, element('p', `${new Date(this.historyStart).toLocaleString()} — ${new Date(this.historyEnd).toLocaleString()}`), element('p', 'Upper: running · Lower: stopped · Gaps: unknown/unavailable. Recorder retention limits longer ranges.', { class: 'muted' }));
    }
    card.append(button('Open HA more-info / history', () => this.moreInfo()));
  }
  render() {
    if (!this.config || !this.shadowRoot) return;
    this.shadowRoot.replaceChildren(element('style', cardStyle));
    const card = element('ha-card'); this.shadowRoot.append(card);
    const status = controlStatus(this._hass, this.config);
    const toggle = button(`${this.config.title || 'OpenClash'} ${this.expanded ? '▴' : '▾'}`, () => this.toggle());
    toggle.className = 'toggle'; toggle.setAttribute('aria-expanded', this.expanded); card.append(toggle);
    const serviceLabels = { running: 'Running', stopped: 'Stopped', starting: 'Starting', stopping: 'Stopping', error: 'Error' };
    const serviceLabel = this.config.service_state_entity
      ? serviceLabels[status.serviceState] || 'Unknown / unavailable'
      : status.running === null ? 'Unknown / unavailable' : status.running ? 'Running' : 'Stopped';
    card.append(element('p', `Service: ${serviceLabel}`, { role: 'status' }));
    if (status.transitioning && status.operationId !== null) card.append(element('p', `Operation: ${status.operationId}`));
    card.append(element('p', `Mihomo API: ${status.api === null ? 'Unknown / unavailable' : status.api ? 'Available' : 'Unavailable'}`));
    if (this.config.connections_entity) card.append(element('p', `Active connections: ${status.connections ?? 'Unavailable'} (not a proxy health check)`));
    if (!this.expanded) return;
    if (this.error) card.append(element('p', this.error, { class: 'error', role: 'alert' }));
    if (this.message) card.append(element('p', this.message, { role: 'status' }));
    for (const [label, id] of Object.entries(this.config.quota_entities || {})) {
      const state = this._hass?.states?.[id];
      card.append(element('p', `${label}: ${formatQuota(state, this.config.quota_precision)}`));
    }
    for (const [start, label] of [[true, 'Start OpenClash'], [false, 'Stop OpenClash']]) {
      card.append(button(label, () => this.operate(start), this.busy || status.transitioning || status.running === Number(start)));
    }
    this.renderHistory(card);
  }
}

registerCard('openclash-control-card', OpenClashControlCard, 'OpenClash service control, independent HA status and Recorder history.');
