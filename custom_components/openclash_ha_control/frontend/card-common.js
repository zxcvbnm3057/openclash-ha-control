// Shared helpers deliberately have no browser or Home Assistant imports.
export class TimeoutError extends Error {
  constructor() { super('Request timed out; the backend operation may still be running.'); this.name = 'TimeoutError'; }
}

export function withTimeout(promise, milliseconds = 10000) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new TimeoutError()), milliseconds); }),
  ]).finally(() => clearTimeout(timer));
}

export function errorText(error) {
  return String(error?.message || error?.code || error || 'Unavailable');
}

export function entityId(value, domain, key) {
  if (typeof value !== 'string' || !new RegExp(`^${domain}\\.[a-z0-9_]+$`).test(value)) {
    throw new Error(`${key} must be a ${domain} entity ID.`);
  }
  return value;
}

export function boundedNumber(value, fallback, min, max, key) {
  const number = value ?? fallback;
  if (!Number.isFinite(number) || number < min || number > max) throw new Error(`${key} must be ${min}–${max}.`);
  return number;
}

export function available(entity) {
  return !!entity && !['unknown', 'unavailable', ''].includes(entity.state);
}

export function binaryValue(state) {
  if (state === 'on') return 1;
  if (state === 'off') return 0;
  return null;
}

export async function responseService(hass, service, data, timeout = 10000) {
  if (typeof hass?.callWS !== 'function') throw new Error('Home Assistant WebSocket is unavailable.');
  const result = await withTimeout(hass.callWS({
    type: 'call_service', domain: 'openclash_ha_control', service,
    service_data: data, return_response: true,
  }), timeout);
  if (!result || typeof result.response !== 'object' || !result.response) throw new Error('Missing HA service response.');
  return result.response;
}

export async function apiGet(hass, config, endpoint) {
  const result = await responseService(hass, 'api_call_service', {
    ...(config.entry_id ? { entry_id: config.entry_id } : {}), api_endpoint: endpoint, api_method: 'GET',
  }, config.request_timeout);
  if (!result.response || typeof result.response !== 'object' || Array.isArray(result.response)) {
    throw new Error('Invalid Clash API detail response.');
  }
  return result.response;
}

export function element(tag, text, attributes = {}) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

export function button(text, action, disabled = false) {
  const node = element('button', text, { type: 'button' });
  node.disabled = disabled;
  node.addEventListener('click', action);
  return node;
}

export const cardStyle = `
  :host { display:block; color:var(--primary-text-color); }
  ha-card { padding:16px; }
  h2 { margin:0; font-size:1.2rem; }
  p { overflow-wrap:anywhere; }
  button, select { font:inherit; color:inherit; background:var(--card-background-color,white);
    border:1px solid var(--divider-color,#888); border-radius:6px; padding:8px; cursor:pointer; }
  button:disabled { opacity:.55; cursor:default; }
  button:focus-visible, select:focus-visible { outline:2px solid var(--primary-color); }
  .toggle { width:100%; text-align:start; border:0; }
  .row { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:8px; }
  .row > :first-child { overflow-wrap:anywhere; min-width:0; }
  .error { color:var(--error-color,#b00020); }
  .muted { color:var(--secondary-text-color); }
  .nodes { max-height:28rem; overflow:auto; }
  .nodes button { width:100%; text-align:start; }
  .node-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
  .node-grid .row { margin-top:0; overflow-wrap:anywhere; }
  .node-grid .selected { color:var(--text-primary-color,#fff); background:var(--primary-color,#03a9f4); border-color:var(--primary-color,#03a9f4); }
  .selected { border-color:var(--primary-color); }
  .popup-header { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:16px; }
  .quota-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:16px; margin-bottom:16px; }
  .quota-grid > div { min-width:0; overflow-wrap:anywhere; }
  .quota-grid h2 { margin-top:6px; }
  .popup-header label { display:grid; gap:6px; color:var(--secondary-text-color); font-size:14px; }
  .popup-header select { max-width:100%; min-width:0; }
  .node-grid .row { flex-direction:column; align-items:flex-start; gap:8px; border-radius:12px; padding:12px; }
  .row small { font-size:12px; opacity:.8; }
  .row small.latency-good { color:var(--success-color,#168447); opacity:1; }
  .row small.latency-warning { color:var(--warning-color,#b77900); opacity:1; }
  .row small.latency-error { color:var(--error-color,#db4437); opacity:1; }
  .node-grid .selected { background:var(--secondary-background-color,#eef5fa); color:var(--primary-text-color); }
  svg { width:100%; height:100px; }
`;

export const HTMLElementBase = globalThis.HTMLElement || class {};

export function registerCard(name, constructor, description) {
  if (!globalThis.customElements) return;
  if (!customElements.get(name)) customElements.define(name, constructor);
  const cards = globalThis.customCards ||= [];
  if (!cards.some(card => card.type === name)) cards.push({ type: name, name, description });
}
