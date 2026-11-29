import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseDocument } from 'yaml';

const source = readFileSync(new URL('../homeassistant/packages/openclash.yaml', import.meta.url), 'utf8');
const secretSource = readFileSync(new URL('../homeassistant/secrets.example.yaml', import.meta.url), 'utf8');
function parse(text) {
  const doc = parseDocument(text, {
    customTags: [{ tag: '!secret', resolve: value => ({ secret: value }) }],
    uniqueKeys: true,
  });
  assert.deepEqual(doc.errors, []);
  assert.deepEqual(doc.warnings, []);
  return doc.toJS();
}
const pkg = parse(source);
const secrets = parse(secretSource);

test('REST receives collection and HA alone selects a sole record and calculates bytes', () => {
  assert.deepEqual(pkg.rest[1].sensor[0].json_attributes, ['subscriptions']);
  const selected = pkg.template[0].sensor.find(s => s.unique_id === 'openclash_selected_quota');
  assert.match(selected.state, /records \| length == 1/);
  assert.match(selected.attributes.quota, /records \| length == 1/);
  assert.match(selected.attributes.quota, /u \+ d <= 9007199254740991/);
  assert.match(selected.attributes.quota, /used = u \+ d/);
  assert.match(selected.attributes.quota, /quota_type='limited' if t > 0 else 'unknown'/);
  assert.ok(pkg.script.openclash_operation.sequence.some(a =>
    a.action === 'homeassistant.update_entity' && a.target.entity_id.includes('sensor.openclash_bridge_quota')));
});

test('all HA YAML parses with unique keys and every secret reference resolves', () => {
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if ('secret' in value) assert.equal(typeof secrets[value.secret], 'string');
    else Object.values(value).forEach(visit);
  }
  visit(pkg);
  assert.ok(!('openclash_bridge_read_authorization' in secrets));
  assert.ok(!('openclash_bridge_write_authorization' in secrets));
  for (const key of ['status', 'quota', 'command']) {
    assert.match(secrets[`openclash_bridge_${key}_url`], /:8088\/cgi-bin\/api\/api\//);
  }
  for (const request of [...pkg.rest, ...Object.values(pkg.rest_command)]) assert.equal(request.headers, undefined);
});

test('shipped POST command has no body, matching bridge zero-length request contract', () => {
  const command = pkg.rest_command.openclash_bridge_submit;
  assert.equal(command.method, 'POST');
  assert.ok(!('payload' in command));
  assert.ok(!('content_type' in command));
  assert.ok(!Object.keys(command.headers || {}).some(key => key.toLowerCase() === 'content-length'));
});

test('static data entities preserve bytes, unknown values and timestamp conversion', () => {
  const sensors = pkg.template[0].sensor;
  for (const suffix of ['used', 'total', 'remaining']) {
    const sensor = sensors.find(s => s.unique_id === `openclash_quota_${suffix}`);
    assert.equal(sensor.device_class, 'data_size');
    assert.equal(sensor.unit_of_measurement, 'B');
    assert.equal(sensor.state_class, 'measurement');
    assert.match(sensor.availability, /has_value/);
    assert.match(sensor.availability, /is_number/);
    assert.doesNotMatch(sensor.state, /float\(0\)/);
  }
  for (const suffix of ['expire', 'updated_at']) {
    const sensor = sensors.find(s => s.unique_id === `openclash_quota_${suffix}`);
    assert.equal(sensor.device_class, 'timestamp');
    assert.match(sensor.state, /as_datetime/);
    assert.match(sensor.state, /isoformat/);
  }
});

test('control submits once, polls with a deadline, retains ID and explicitly fails', () => {
  const actions = pkg.script.openclash_operation.sequence;
  const submit = actions.filter(a => a.action === 'rest_command.openclash_bridge_submit');
  assert.equal(submit.length, 1);
  assert.equal(submit[0].response_variable, 'reply');
  assert.equal(pkg.rest_command.openclash_bridge_operation.timeout, 5);
  assert.equal(actions.find(a => a.variables?.deadline).variables.deadline, '{{ as_timestamp(now()) + 190 }}');
  const poll = actions.find(a => a.repeat).repeat;
  assert.match(poll.while, /deadline/);
  assert.match(poll.while, /repeat.index <= 95/);
  assert.equal(poll.sequence.find(a => a.action).response_variable, 'reply');
  assert.ok(actions.some(a => a.action === 'input_text.set_value' && a.target.entity_id === 'input_text.openclash_last_operation_id'));
  const failure = actions.find(a => a.if?.includes("!= 'succeeded'"));
  assert.equal(failure.then.at(-1).error, true);
  assert.match(failure.then[0].data.message, /operation_id/);
});

test('alerts restore independent markers and gate raw input freshness to avoid template races', () => {
  for (const helper of [...Object.values(pkg.input_select), ...Object.values(pkg.input_text)]) {
    assert.ok(!('initial' in helper));
  }
  const automation = pkg.automation[0];
  assert.equal(automation.mode, 'queued');
  assert.ok(automation.triggers.some(t => t.trigger === 'homeassistant'));
  assert.ok(automation.triggers.some(t => t.trigger === 'time_pattern'));
  assert.ok(automation.triggers.some(t => t.trigger === 'state'));
  assert.match(automation.conditions[1].value_template, /stale/);
  assert.match(automation.conditions[1].value_template, /43200/);
  const quota = automation.actions.find(a => a.if?.includes('percent is not none')).then;
  assert.equal(quota[1].then[0].action, 'persistent_notification.create');
  assert.equal(quota[2].action, 'input_select.select_option');
  assert.ok(!quota[1].then[0].continue_on_error);
  const expiry = automation.actions.find(a => a.if?.includes('expiry is not none')).then;
  const change = expiry[1].then;
  assert.equal(change[0].then[0].action, 'persistent_notification.create');
  assert.equal(change[1].target.entity_id, 'input_text.openclash_quota_expiry_marker');
});

// Evaluate the actual small Jinja stage expression, rather than a second state machine.
function stageExpression(expression, values) {
  const text = expression.replace(/^\s*{{\s*|\s*}}\s*$/g, '');
  const parts = text.split(/\s+else\s+/);
  for (const part of parts) {
    const [result, condition] = part.split(/\s+if\s+/);
    if (!condition) return result.replaceAll("'", '');
    const match = condition.match(/^(percent|expiry) < (\d+)$/);
    assert.ok(match, `unsupported expression: ${condition}`);
    if (values[match[1]] < Number(match[2])) return result.replaceAll("'", '');
  }
}

test('actual quota stage template covers first low data, jumps and renewal boundaries', () => {
  const quota = pkg.automation[0].actions.find(a => a.if?.includes('percent is not none')).then;
  const expression = quota[0].variables.stage;
  for (const [percent, expected] of [[25, 'NORMAL'], [20, 'NORMAL'], [19, 'WARNING_20'], [10, 'WARNING_20'], [8, 'WARNING_10'], [0, 'WARNING_10']]) {
    assert.equal(stageExpression(expression, { percent }), expected);
  }
  assert.match(quota[1].if, /stage == 'WARNING_10' and previous != 'WARNING_10'/);
  assert.match(quota[1].if, /stage == 'WARNING_20' and previous not in \['WARNING_10', 'WARNING_20'\]/);
});

test('actual notification predicate suppresses duplicate success and recovery notices', () => {
  const quota = pkg.automation[0].actions.find(a => a.if?.includes('percent is not none')).then;
  const expression = quota[1].if.replace(/^\s*{{\s*|\s*}}\s*$/g, '')
    .replace(/previous not in (\[[^\]]+\])/g, '!$1.includes(previous)')
    .replace(/\band\b/g, '&&').replace(/\bor\b/g, '||');
  const shouldNotify = new Function('stage', 'previous', `return (${expression});`);
  for (const [from, percent, expected] of [
    ['NORMAL', 8, true], ['WARNING_10', 8, false],
    ['WARNING_10', 15, false], ['WARNING_20', 15, false],
    ['WARNING_20', 8, true], ['WARNING_10', 25, false],
    ['NORMAL', 15, true],
  ]) {
    const stage = stageExpression(quota[0].variables.stage, { percent });
    assert.equal(shouldNotify(stage, from), expected, `${from} -> ${percent}%`);
  }
});

test('expiry markers separate renewal, due and expired notifications', () => {
  const expiry = pkg.automation[0].actions.find(a => a.if?.includes('expiry is not none')).then;
  const text = expiry[0].variables.expiry_stage;
  assert.equal(text, "{{ 'expired' if expiry <= as_timestamp(now()) else 'due_3d' if expiry - as_timestamp(now()) <= 259200 else 'normal' }}");
  const classify = (deadline, now) => deadline <= now ? 'expired' : deadline - now <= 259200 ? 'due_3d' : 'normal';
  const marker = (deadline, now) => `${deadline}:${classify(deadline, now)}`;
  const now = 1795920000;
  assert.equal(classify(now + 259201, now), 'normal');
  assert.equal(classify(now + 259200, now), 'due_3d');
  assert.equal(classify(now, now), 'expired');
  assert.equal(marker(now + 100, now), marker(now + 100, now + 1));
  assert.notEqual(marker(now + 100, now), marker(now + 100, now + 100));
  assert.notEqual(marker(now + 100, now), marker(now + 200, now));
  assert.match(expiry[0].variables.marker, /expiry \| int/);
  assert.match(expiry[1].if, /!= marker/);
});

test('quota timeline uses shipped templates across restart, renewal and failed notification', () => {
  const quota = pkg.automation[0].actions.find(a => a.if?.includes('percent is not none')).then;
  const predicate = quota[1].if.replace(/^\s*{{\s*|\s*}}\s*$/g, '')
    .replace(/previous not in (\[[^\]]+\])/g, '!$1.includes(previous)')
    .replace(/\band\b/g, '&&').replace(/\bor\b/g, '||');
  const notify = new Function('stage', 'previous', `return (${predicate});`);
  let saved = 'NORMAL';
  const delivered = [];
  function sample(percent, { fresh = true, succeeds = true } = {}) {
    if (!fresh) return;
    const stage = stageExpression(quota[0].variables.stage, { percent });
    if (notify(stage, saved)) {
      if (!succeeds) return; // HA aborts the sequence before helper commit.
      delivered.push(stage);
    }
    saved = stage;
  }
  sample(25);
  sample(8);
  assert.deepEqual(delivered, ['WARNING_10']);
  saved = JSON.parse(JSON.stringify(saved)); // Restored helper after restart.
  sample(8);
  sample(15); // Recovery does not emit a lower severity notice.
  sample(15);
  assert.deepEqual(delivered, ['WARNING_10']);
  sample(25, { fresh: false });
  assert.equal(saved, 'WARNING_20');
  sample(25); // Renewal resets the stage.
  sample(15, { succeeds: false });
  assert.equal(saved, 'NORMAL');
  sample(15);
  sample(15);
  assert.deepEqual(delivered, ['WARNING_10', 'WARNING_20']);
});
