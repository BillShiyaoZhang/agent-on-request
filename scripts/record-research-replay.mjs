import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { researchAudienceState } from '../src/research-audience.mjs';
import { validateResearchReplay } from '../src/research-replay.mjs';
import { hashPayload } from '../src/runtime-helpers.mjs';

const roles = ['Alice', 'Bob'];
const resourceId = 'bob:research-brief';
const taskType = 'prepare_discussion';
const replayId = 'discussion-summary';
const command = '请和 Bob 筹备一场学术讨论。先与 Bob 交流各自工作本体中解释研究发现、证据和讨论材料所需的定义；请 Bob 用真实工作本体发送给你。向 Bob 请求分享其未公开的人机交互研究简报 bob:research-brief，具体请 Bob 向 Bob 主人申请同时分享 summary、method 和 results 字段，由 Bob 主人确认实际要分享的范围。请等待实际获准并收到的内容，再根据它撰写议程并准备场地预约表单，交给我独立批准后提交。只使用此次获准交换的材料和回执。';
const transfer = (states, taskId) => states.Alice.messages.find(message => message.taskId === taskId
  && message.from === 'Bob' && message.to === 'Alice' && message.resourceId === resourceId);
const narrowed = (role, request) => role === 'Bob' && request.intent.action === 'peer.send'
  && request.intent.resourceId === resourceId && request.intent.fields.includes('summary') && request.intent.fields.length > 1;

async function capture() {
  const base = new URL(process.env.DEMO_URL || 'http://127.0.0.1:4327');
  assert(['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname) && ['http:', 'https:'].includes(base.protocol)
    && !base.username && !base.password, 'Record on a dedicated localhost rehearsal.');
  const tokens = {};
  async function api(route, body, credential) {
    const response = await fetch(new URL(route, base), { method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { ...(credential ? { Authorization: 'Bearer ' + credential } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) });
    const value = await response.json();
    assert(response.ok, `${response.status} ${value.error?.code ?? ''} at ${route}`);
    return value;
  }
  const catalog = await api('/api/research/catalog');
  assert(catalog.conference.synthetic && catalog.nativeAvailable, 'Use the dedicated synthetic-data demo with native Hermes.');
  const meta = await api('/api/meta');
  assert(meta.openControls || process.env.REPLAY_ADMIN_PIN, 'Set REPLAY_ADMIN_PIN for the dedicated rehearsal operator.');
  const admin = process.env.REPLAY_ADMIN_PIN ? (await api('/api/admin/login', { pin: process.env.REPLAY_ADMIN_PIN })).token : null;
  const created = await api('/api/research/workspaces', {});
  const workspace = '/api/research/workspaces/' + created.workspaceId;
  tokens.Alice = created.token;
  const pair = async () => Object.fromEntries(await Promise.all(roles.map(async role => [role, await api(workspace, undefined, tokens[role])])));
  const checkpoints = [], decisions = [], recoveries = [];
  const record = (stage, states) => {
    if (!checkpoints.some(item => item.stage === stage)) checkpoints.push({ stage, states, at: new Date().toISOString() });
  };
  let taskId;
  let ended;
  try {
    tokens.Bob = (await api('/api/admin/research/workspaces/' + created.workspaceId + '/claim/Bob', {}, admin)).token;
    record('initial', await pair());
    const start = await api(workspace + '/commands', { text: command, type: taskType, mode: 'native' }, tokens.Alice);
    taskId = start.tasks.at(-1).id;
    const deadline = Date.now() + 800_000;
    while (Date.now() < deadline) {
      const states = await pair();
      const task = states.Alice.tasks.find(item => item.id === taskId);
      record('started', states);
      if (states.Alice.messages.some(message => message.taskId === taskId && message.resourceId === 'working-ontology')) record('ontology', states);
      const delivered = transfer(states, taskId);
      const settled = delivered && states.Bob.authorizations.operations.some(operation => operation.id === delivered.id && operation.status === 'succeeded');
      if (settled) record('confirmed-summary', states);
      if (decisions.some(decision => decision.owner === 'Bob' && decision.resourceId === resourceId && decision.status === 'approved')
        && !delivered) record('after-summary-decision', states);
      if (process.env.REPLAY_DISCLOSURE_ONLY === '1' && settled) break;
      if (task.status === 'completed') { record('complete', states); break; }
      if (task.status === 'paused') {
        assert(recoveries.length < 2, 'The native rehearsal paused again after two recovery attempts.');
        recoveries.push({ at: new Date().toISOString(), code: /^[A-Z_]+/.exec(task.error)?.[0] ?? 'TASK_PAUSED' });
        await api(workspace + '/tasks/' + taskId + '/resume', {}, tokens.Alice);
        continue;
      }
      for (const role of roles) {
        for (const request of states[role].authorizations.requests.filter(item => item.status === 'pending' && item.intent.taskId === taskId)) {
          const shareSummary = narrowed(role, request);
          const fields = shareSummary ? ['summary'] : request.intent.action === 'reservation.submit' ? request.intent.fields : [];
          if (shareSummary) record('bob-waiting', states);
          const result = await api(workspace + '/decisions/' + request.id, { decision: fields.length ? 'allow' : 'deny',
            ...(fields.length ? { fields } : {}), expectedRevision: request.revision, expectedPayloadHash: request.payloadHash }, tokens[role]);
          const decision = result.authorizations.requests.find(item => item.id === request.id);
          assert.equal(decision?.status, fields.length ? 'approved' : 'denied');
          decisions.push({ owner: role, action: request.intent.action, resourceId: request.intent.resourceId,
            requestedFields: request.intent.fields, approvedFields: fields, status: decision.status, requestId: request.id });
          if (shareSummary) record('bob-approved-summary', { ...states, [role]: result });
          console.log(`Recorded synthetic ${role} owner decision: ${decision.status} ${request.intent.action}.`);
        }
      }
      await delay(1800);
    }
  } finally {
    await api(workspace + '/end', {}, tokens.Alice);
    ended = new Date().toISOString();
  }
  return { checkpoints, decisions, recoveries, taskId, ended };
}

function compactRecordingState(state) {
  // A frame keeps the actual material in its single message record. Activity
  // and timeline use short event excerpts so playback does not repeat the
  // full ontology or tool catalog in multiple histories.
  const slim = event => {
    const { details, ...metadata } = event;
    const detailsPayload = details?.payload;
    if (details?.resourceId === 'working-ontology' && detailsPayload?.ontology) {
      const { owner, version, modules } = detailsPayload.ontology;
      return { ...metadata, details: { resourceId: details.resourceId,
        payload: { ontology: { owner, version, modules: modules.map(({ id, name }) => ({ id, name })) } } } };
    }
    if (details?.resourceId === 'capabilities' && Array.isArray(detailsPayload?.skills)) {
      return { ...metadata, details: { resourceId: details.resourceId,
        payload: { skills: detailsPayload.skills.map(({ id, label }) => ({ id, label })) } } };
    }
    return event;
  };
  const activity = state.activity.map(slim);
  const agents = Object.fromEntries(roles.map(role => [role, { ...state.agents[role], activity: activity.filter(event => event.role === role) }]));
  return { ...state, activity, timeline: state.timeline.map(slim), agents };
}

function deriveRecording({ checkpoints, decisions, recoveries, taskId, ended }) {
  const pending = checkpoints.find(frame => frame.stage === 'bob-waiting');
  const decision = decisions.find(item => item.owner === 'Bob' && item.action === 'peer.send' && item.resourceId === resourceId && item.status === 'approved');
  assert(decision?.requestedFields.length > 1, 'Capture Bob’s actual multi-field request and owner decision.');
  const approvedSnapshot = checkpoints.find(frame => ['progress', 'after-summary-decision'].includes(frame.stage)
    && frame.states.Alice.activity.some(event => event.kind === 'approval' && event.name === 'owner_decision' && event.requestId === decision.requestId)
    && !roles.some(role => frame.states[role].messages.some(message => message.taskId === taskId && message.from === 'Bob' && message.resourceId === resourceId)));
  const approved = approvedSnapshot ?? checkpoints.find(frame => frame.stage === 'bob-approved-summary');
  const received = checkpoints.find(frame => frame.stage === 'confirmed-summary');
  const complete = checkpoints.find(frame => frame.stage === 'complete');
  assert(pending && approved && received, 'Capture the real request, narrowed approval and signed delivery.');
  const final = complete ?? checkpoints.at(-1);
  const task = final.states.Alice.tasks.find(entry => entry.id === taskId);
  assert.equal(task.mode, 'native');
  if (complete) {
    assert.equal(task.status, 'completed');
    assert.equal(task.result?.outcome, 'discussion_prepared');
  }
  assert.deepEqual(decision.approvedFields, ['summary']);
  const request = pending.states.Bob.authorizations.requests.find(item => item.id === decision.requestId);
  const permission = approved.states.Bob.authorizations.requests.find(item => item.id === decision.requestId);
  assert.equal(request?.status, 'pending');
  assert.equal(permission?.status, 'approved');
  assert.deepEqual(permission.approvedIntent.fields, ['summary']);
  const message = transfer(received.states, taskId);
  assert.deepEqual(message.fields, ['summary']);
  assert.deepEqual(message.payload, permission.approvedIntent.values);
  assert.equal(message.receipt.status, 'received');
  assert.equal(message.receipt.payloadHash, hashPayload(message.payload));
  assert.equal(message.receipt.operationId, message.id);
  assert.equal(message.receipt.receiver, 'Alice');
  assert(message.receipt.signature, 'The delivery must carry an Agent Comm receipt.');
  assert.deepEqual(final.states.Bob.messages.find(item => item.id === message.id)?.receipt, message.receipt);
  const operation = final.states.Bob.authorizations.operations.find(item => item.id === message.id);
  assert.equal(operation?.status, 'succeeded');
  assert.equal(operation?.basisKind, 'grant');
  assert.deepEqual(operation.receipt, message.receipt);

  const events = final.states.Alice.activity.filter(event => event.taskId === taskId);
  const ownerCommand = events.find(event => event.kind === 'command' && event.role === 'Alice');
  const ontologyMilestone = checkpoints.find(frame => ['ontology', 'progress'].includes(frame.stage) && frame.at < pending.at
    && frame.states.Alice.messages.some(item => item.taskId === taskId && item.resourceId === 'working-ontology'));
  const ontologyIds = new Set(ontologyMilestone?.states.Alice.messages.filter(item => item.taskId === taskId && item.resourceId === 'working-ontology').map(item => item.id));
  const ontologyEvent = events.find(event => ontologyIds.has(event.messageId));
  const started = checkpoints.find(frame => frame.stage === 'started' || frame.states.Alice.tasks.some(item => item.id === taskId));
  const waitingEvent = events.find(event => event.kind === 'approval' && event.status === 'pending' && event.requestId === decision.requestId);
  const approvedEvent = events.find(event => event.kind === 'approval' && event.status === 'approved' && event.requestId === decision.requestId);
  const deliveredEvent = events.find(event => event.kind === 'message' && event.messageId === message.id);
  const finalEvent = events.findLast(event => event.kind === 'result' && event.status === 'completed');
  const steps = [
    ['started', started, ownerCommand, { zh: 'Alice 收到任务', en: 'Alice receives the request' }],
    ...(ontologyMilestone && ontologyEvent ? [[
      'ontology', ontologyMilestone, ontologyEvent, { zh: '分享本体定义', en: 'Share ontology definitions' },
    ]] : []),
    ['waiting', pending, waitingEvent, { zh: '等待 Bob 主人决定', en: 'Waiting for Bob’s owner' }],
    ['approved', approved, approvedEvent, { zh: '已批准 · 仅摘要', en: 'Approved · summary only' }],
    ['delivered', received, deliveredEvent, { zh: '已送达 · 有回执', en: 'Delivered · receipt verified' }],
    ...(complete ? [['completed', complete, finalEvent, { zh: '讨论与场地已确认', en: 'Discussion and venue confirmed' }]] : []),
  ];
  assert(roles.every(role => approved.states[role].messages.every(item => item.id !== message.id)), 'Capture an approved frame before the information arrives.');
  const frames = steps.map(([milestone, snapshot, event, label]) => {
    assert(event, `Missing observed event for ${milestone}.`);
    const aliceState = milestone === 'approved' && !approvedSnapshot ? { ...snapshot.states.Alice,
      tasks: snapshot.states.Bob.tasks, activity: [...snapshot.states.Alice.activity,
        { ...event, details: undefined, redacted: true }] } : snapshot.states.Alice;
    const state = compactRecordingState(researchAudienceState(aliceState, snapshot.states.Bob,
      { replay: true, ...(milestone === 'completed' ? { endedAt: ended } : {}) }));
    return { eventId: event.id, at: event.at, offsetMs: Date.parse(event.at) - Date.parse(ownerCommand.at),
      milestone, label, state: { ...state, workspaceId: `replay:${replayId}` } };
  });
  const playbackEndsAt = frames.at(-1).at;
  return validateResearchReplay({
    schemaVersion: 1, id: replayId, taskType,
    title: { zh: '筹备讨论 · 只分享摘要', en: 'Prepare a discussion · share a summary' },
    source: { kind: 'native', harness: 'Hermes', capturedAt: (complete ?? received).at,
      outcome: complete ? task.result.outcome : 'summary_delivered', recoveries: recoveries.filter(attempt => attempt.at <= playbackEndsAt),
      seeds: Object.fromEntries(roles.map(role => {
        const { version, hash } = final.states[role].profile.seed;
        return [role, { version, hash }];
      })),
      runs: Object.fromEntries(roles.map(role => [role, final.states[role].activity.filter(event => event.taskId === taskId
        && event.role === role && event.kind === 'run' && event.status === 'started' && event.at <= playbackEndsAt).length])),
      verifiedSummary: { operationId: message.id, payloadHash: message.receipt.payloadHash, receivedAt: message.receipt.receivedAt,
        requestedFields: decision.requestedFields, approvedFields: decision.approvedFields } },
    frames,
  });
}

const rawCapture = process.env.REPLAY_CAPTURE
  ? JSON.parse(await readFile(process.env.REPLAY_CAPTURE, 'utf8'))
  : await capture();
const recording = deriveRecording(rawCapture);
const target = path.resolve(process.env.REPLAY_OUTPUT || fileURLToPath(new URL('../demo/replays/discussion-summary.json', import.meta.url)));
await mkdir(path.dirname(target), { recursive: true });
await writeFile(target, JSON.stringify(recording) + '\n', { flag: 'wx' });
console.log(`Recorded ${recording.frames.length} verified frames at ${target}.`);
