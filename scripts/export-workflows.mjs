import { writeFileSync } from "node:fs";

const common = `
const crypto = require('crypto');
function sign(operation, fields, key) {
  if (!key) throw new Error('Missing n8n signing secret');
  const timestamp = Date.now();
  const payload = JSON.stringify({ operation, ...fields });
  const signature = crypto.createHmac('sha256', key).update(timestamp + '.' + payload).digest('hex');
  return { timestamp, payload, signature };
}
`;
const verifyAndAck = common + `
const value = $input.first().json.body;
if (!value || typeof value.payload !== 'string' || value.payload.length > 16384 ||
    !Number.isSafeInteger(value.timestamp) || Math.abs(Date.now() - value.timestamp) > 300000 ||
    typeof value.signature !== 'string' || !/^[a-f0-9]{64}$/.test(value.signature)) throw new Error('Invalid notification envelope');
const outbound = $env.N8N_OUTBOUND_SECRET;
if (!outbound) throw new Error('Missing notification signing configuration');
const expected = crypto.createHmac('sha256', outbound).update(value.timestamp + '.' + value.payload).digest();
if (!crypto.timingSafeEqual(expected, Buffer.from(value.signature, 'hex'))) throw new Error('Invalid notification signature');
const event = JSON.parse(value.payload);
if (event.operation !== 'notify-request' || typeof event.eventId !== 'string' ||
    typeof event.recipient !== 'string' || !['pending','approved','declined','cancelled','returned'].includes(event.status))
  throw new Error('Invalid notification payload');
// The signed write-back is the mock delivery log. It records at most one delivery per event.
return [{ json: sign('request-ack', { eventId: event.eventId }, $env.N8N_INBOUND_SECRET) }];
`;
const signOverdue = common + `return [{ json: sign('overdue', {}, $env.N8N_INBOUND_SECRET) }];`;
const signReminders = common + `
const rows = $input.first().json.loans;
if (!Array.isArray(rows)) throw new Error('Invalid overdue response');
return rows.map(({loanId, day}) => ({
  json: sign('reminder-ack', { loanId, day }, $env.N8N_INBOUND_SECRET),
}));
`;
const node = (id, name, type, version, x, parameters) => ({
  id, name, type: 'n8n-nodes-base.' + type, typeVersion: version, position: [x, 0], parameters,
});
const code = (id, name, x, jsCode) => node(id, name, 'code', 2, x, { jsCode });
const post = (id, name, x, path) => ({
  ...node(id, name, 'httpRequest', 4.2, x, {
    method: 'POST', url: "={{ $env.CONVEX_SITE_URL.replace(/\\/$/, '') + '/automation/" + path + "' }}",
    sendBody: true, specifyBody: 'json', jsonBody: '={{ $json }}', options: { timeout: 8000 },
  }),
  retryOnFail: true, maxTries: 3, waitBetweenTries: 1200,
});
function exportFlow(file, name, nodes, manualTarget) {
  const connections = Object.fromEntries(nodes.slice(0, -1).map((current, index) => [
    current.name, { main: [[{ node: nodes[index+1].name, type: 'main', index: 0 }]] },
  ]));
  if (manualTarget) {
    const manual = node('manual', 'Run on demand', 'manualTrigger', 1, 0, {});
    manual.position[1] = 180;
    nodes.push(manual);
    connections[manual.name] = { main: [[{ node: manualTarget, type: 'main', index: 0 }]] };
  }
  writeFileSync(new URL('../n8n/' + file + '.json', import.meta.url), JSON.stringify({
    id: file === 'request-notification' ? 'LendLoopRequest1' : 'LendLoopOverdue1', name, nodes, connections, active: false,
    settings: { executionOrder: 'v1', timezone: 'UTC', saveDataErrorExecution: 'all',
      saveDataSuccessExecution: 'none', saveManualExecutions: false, saveExecutionProgress: false },
  }, null, 2) + '\n');
}
exportFlow('request-notification', 'LendLoop | Request notifications', [
  { ...node('webhook', 'Request event', 'webhook', 2, 0, {
    httpMethod: 'POST', path: 'lendloop-request', responseMode: 'lastNode', options: {},
  }), webhookId: 'de93aca9-a725-47cc-ac70-df6bf66db2ff' },
  code('verify', 'Verify event and sign receipt', 240, verifyAndAck),
  post('receipt', 'Record mock notification', 480, 'request-ack'),
]);
exportFlow('overdue-reminders', 'LendLoop | Overdue reminders', [
  node('schedule', 'Daily at 08:00 UTC', 'scheduleTrigger', 1.2, 0, {
    rule: { interval: [{ field: 'days', daysInterval: 1, triggerAtHour: 8, triggerAtMinute: 0 }] },
  }),
  code('sign', 'Sign overdue lookup', 240, signOverdue),
  post('fetch', 'Fetch overdue loans', 480, 'overdue'),
  code('reminders', 'Sign one reminder per loan', 720, signReminders),
  post('writeback', 'Record mock reminder', 960, 'reminder-ack'),
], 'Sign overdue lookup');
