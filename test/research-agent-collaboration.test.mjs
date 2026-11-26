import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import test from 'node:test';
import { ResearchEngine } from '../src/research-engine.mjs';
import { normalizeResearchTimeWindow, resolveChatScheduleWindow } from '../src/research-schedule.mjs';
import { canonical, hashPayload } from '../src/runtime-helpers.mjs';

async function fixture(t, options = {}) {
  const engine = await new ResearchEngine({ persist: false, ...options }).init();
  t.after(() => engine.close());
  const { workspaceId } = await engine.create();
  return { engine, workspaceId, workspace: engine.get(workspaceId) };
}

const nativeClient = {
  run({ signal }) {
    if (signal.aborted) return { status: 'completed' };
    return new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 'completed' }), { once: true }));
  }
};

test('owner-relative weeks use Shanghai dates, and invalid or unbounded input is rejected', () => {
  const now = new Date('2026-11-22T16:01:00Z');
  assert.deepEqual(normalizeResearchTimeWindow({ relativeWeek: 'this_week' }, { now }), {
    startDate: '2026-11-23', endDate: '2026-11-29', timeZone: 'Asia/Shanghai'
  });
  assert.deepEqual(normalizeResearchTimeWindow({ relativeWeek: 'next_week' }, { now }), {
    startDate: '2026-11-30', endDate: '2026-12-06', timeZone: 'Asia/Shanghai'
  });
  for (const value of [
    { relativeWeek: 'today' }, { relativeWeek: 'this_week', startDate: '2026-11-23' },
    { startDate: '2026-02-30', endDate: '2026-03-02' }, { startDate: '2026-11-29', endDate: '2026-11-23' },
    { startDate: '2026-11-01', endDate: '2026-12-02' }
  ]) assert.throws(() => normalizeResearchTimeWindow(value, { now }), { code: 'RESEARCH_TIME_WINDOW' });
});

test('an undated chat request uses the rolling Shanghai window even if the agent proposes this week', () => {
  const now = new Date('2026-11-25T16:01:00Z');
  const ownerText = 'Find a 30-minute slot that works for both of us and arrange a research discussion with Bob.';
  const expected = { startDate: '2026-11-26', endDate: '2026-12-09', timeZone: 'Asia/Shanghai' };
  assert.deepEqual(resolveChatScheduleWindow(ownerText, { relativeWeek: 'this_week' }, { now }), expected);
  assert.deepEqual(resolveChatScheduleWindow(ownerText, { startDate: '2026-11-23', endDate: '2026-11-29' }, { now }), expected);
  assert.deepEqual(resolveChatScheduleWindow(ownerText, undefined, { now }), expected);
});

test('chat schedules retain the calendar dates actually specified by the owner', () => {
  const now = new Date('2026-11-26T13:44:00Z');
  const window = (startDate, endDate) => ({ startDate, endDate, timeZone: 'Asia/Shanghai' });
  const cases = [
    ['请和 Bob 在本周找一个 30 分钟的空档。', { relativeWeek: 'next_week' }, window('2026-11-23', '2026-11-29')],
    ['Find 30 minutes with Bob this week.', undefined, window('2026-11-23', '2026-11-29')],
    ['Not this week. Schedule for next week.', { relativeWeek: 'this_week' }, window('2026-11-30', '2026-12-06')],
    ['不要本周，下周找一个空档。', { relativeWeek: 'this_week' }, window('2026-11-30', '2026-12-06')],
    ['Find time this week or next week.', undefined, window('2026-11-23', '2026-12-06')],
    ['安排在2026-12-03。', { relativeWeek: 'this_week' }, window('2026-12-03', '2026-12-03')],
    ['Find time between 2026-12-02 and 2026-12-04.', undefined, window('2026-12-02', '2026-12-04')],
    ['Find a slot next Thursday.', { startDate: '2026-12-03', endDate: '2026-12-03' }, window('2026-12-03', '2026-12-03')],
  ];
  for (const [ownerText, proposal, expected] of cases) {
    assert.deepEqual(resolveChatScheduleWindow(ownerText, proposal, { now }), expected, ownerText);
  }
  for (const ownerText of ['Try next Thursday.', 'Find time within three days.', '这周末找个空档。']) {
    assert.throws(() => resolveChatScheduleWindow(ownerText, { relativeWeek: 'this_week' }, { now }),
      { code: 'RESEARCH_TIME_WINDOW' }, ownerText);
  }
});

test('scope applies to authenticated availability sent to the peer as well as the hour-long result', async t => {
  const { engine, workspaceId, workspace } = await fixture(t);
  await assert.rejects(engine.start(workspaceId, { type: 'schedule', durationMinutes: 0 }), { code: 'RESEARCH_DURATION' });
  const state = await engine.start(workspaceId, { type: 'schedule', durationMinutes: 60,
    timeWindow: { startDate: '2099-11-26', endDate: '2099-11-26' } });
  const task = state.tasks.at(-1);
  assert.deepEqual(task.result.meeting, { day: 'Thu', date: '2099-11-26', time: '15:00–16:00' });
  assert.deepEqual(task.timeWindow, { startDate: '2099-11-26', endDate: '2099-11-26', timeZone: 'Asia/Shanghai' });
  for (const message of workspace.messages.filter(item => item.taskId === task.id)) {
    assert.deepEqual(message.payload.slots, [{ day: 'Thu', date: '2099-11-26', time: '15:00–16:00', status: 'Free' }]);
    assert.equal(message.receipt.payloadHash, hashPayload(message.payload));
  }
  const another = await engine.start(workspaceId, { type: 'schedule', durationMinutes: 60,
    timeWindow: { startDate: '2020-11-26', endDate: '2020-11-26' } });
  assert.equal(another.tasks.at(-1).result.outcome, 'no_common_time');
});

test('agent admission has an authenticated peer receipt, retries idempotently, and keeps owner text private', async t => {
  const transported = [];
  const peerTransport = { async transfer(role, value) { transported.push({ role, value }); return value; } };
  const { engine, workspaceId, workspace } = await fixture(t, { nativeClient, peerTransport });
  const input = { type: 'schedule', mode: 'native', command: 'OWNER-ONLY-MESSAGE', objective: 'MODEL-ONLY-OBJECTIVE', durationMinutes: 60,
    timeWindow: { startDate: '2026-11-23', endDate: '2026-11-29' },
    origin: { kind: 'agent', role: 'Alice', requestId: 'turn-one' } };
  const results = await Promise.all([engine.start(workspaceId, input), engine.start(workspaceId, input)]);
  const task = results[0].tasks.at(-1);
  assert.equal(results[1].tasks.at(-1).id, task.id);
  assert.equal(task.origin.requestId, 'turn-one');
  assert.equal(workspace.tasks.length, 1);
  assert.equal(transported.length, 2);
  assert.deepEqual(transported.map(record => record.role), ['Alice', 'Bob']);
  for (const { role, value: { signature, ...message } } of transported) {
    assert(verify(null, Buffer.from(canonical(message)), workspace.keys[role].public, Buffer.from(signature, 'base64')));
  }
  assert(!JSON.stringify(transported).includes('OWNER-ONLY'));
  assert(!JSON.stringify(transported).includes('MODEL-ONLY'));
  const peer = await engine.tool(workspaceId, task.id, 'Bob', 'task_status');
  assert.deepEqual(peer.task.origin, { kind: 'agent', role: 'Alice' });
  assert.deepEqual(peer.requests.map(({ source, kind, from, to, durationMinutes }) => ({ source, kind, from, to, durationMinutes })),
    [{ source: 'agent', kind: 'collaboration_request', from: 'Alice', to: 'Bob', durationMinutes: 60 }]);
  assert(!JSON.stringify(peer).includes('OWNER-ONLY'));
  assert(!JSON.stringify(peer).includes('MODEL-ONLY'));
  await assert.rejects(engine.start(workspaceId, { ...input, durationMinutes: 90 }), { code: 'RESEARCH_START_CONFLICT' });
  await assert.rejects(engine.start(workspaceId, { ...input, origin: { ...input.origin, role: 'Bob' } }), { code: 'RESEARCH_ORIGIN' });
});

test('a failed opening acknowledgment never wakes the peer and retries the same signed request', async t => {
  const openings = [];
  let acknowledged = false;
  const peerTransport = { async transfer(role, value) {
    if (value.kind === 'collaboration_request') openings.push({ role, value });
    else if (!acknowledged) { acknowledged = true; throw new Error('Acknowledgment unavailable'); }
    return value;
  } };
  const { engine, workspace, workspaceId } = await fixture(t, { nativeClient, peerTransport });
  const input = { type: 'select_presentation', mode: 'native', command: 'Find a presentation with Alice.',
    origin: { kind: 'agent', role: 'Bob', requestId: 'bob-turn' } };
  await assert.rejects(engine.start(workspaceId, input, 'Bob'), /Acknowledgment unavailable/);
  assert.equal(workspace.tasks[0].status, 'paused');
  assert.equal(engine.assignments.size, 0);
  const retried = await engine.start(workspaceId, input, 'Bob');
  assert.equal(retried.tasks.length, 1);
  assert.deepEqual(openings[0], openings[1]);
  const { requests } = await engine.tool(workspaceId, retried.tasks[0].id, 'Alice', 'task_status');
  assert.deepEqual(requests.map(({ source, kind, from, to }) => ({ source, kind, from, to })),
    [{ source: 'agent', kind: 'collaboration_request', from: 'Bob', to: 'Alice' }]);
});

test('open-ended collaboration starts privately and opens its peer request only after exact owner approval', async t => {
  const { engine, workspaceId, workspace } = await fixture(t, { nativeClient });
  const state = await engine.start(workspaceId, { type: 'general', mode: 'native', command: 'PRIVATE-OWNER-TEXT',
    objective: 'PRIVATE-AGENT-CONTEXT', origin: { kind: 'agent', role: 'Alice', requestId: 'private-turn' } });
  const id = state.tasks.at(-1).id;
  const status = role => engine.tool(workspaceId, id, role, 'task_status');
  assert.deepEqual((await status('Bob')).requests, []);
  assert.deepEqual(engine.view(workspace, 'Bob').tasks, []);
  assert.equal(engine.assignments.has('Bob'), false);
  await assert.rejects(engine.tool(workspaceId, id, 'Alice', 'peer_request', { kind: 'research_material' }), { code: 'RESEARCH_COLLABORATION_DRAFT' });
  const draft = await engine.tool(workspaceId, id, 'Alice', 'artifact_prepare', {
    kind: 'brief', title: 'Draft request', fields: { request: 'Compare methods for a small study.', note: 'PRIVATE-NOTE' }
  });
  const projection = { resourceId: draft.id, fields: ['request', 'note'] };
  await assert.rejects(engine.tool(workspaceId, id, 'Alice', 'peer_send', projection), { code: 'AUTHORIZATION_REQUIRED' });
  const approval = await engine.tool(workspaceId, id, 'Alice', 'authorization_request', projection);
  assert.equal(approval.status, 'pending');
  assert.deepEqual(engine.view(workspace, 'Bob').activity, []);
  await engine.decide(workspaceId, 'Alice', approval.id, { decision: 'allow', fields: ['request'],
    expectedRevision: approval.revision, expectedPayloadHash: approval.payloadHash });
  const delivery = await engine.tool(workspaceId, id, 'Alice', 'peer_send', { resourceId: draft.id, fields: ['request'] });
  const peer = await status('Bob');
  assert(!Object.hasOwn(peer, 'conference') && !Object.hasOwn(peer, 'ownCalendar') && !Object.hasOwn(peer, 'ownReportAnnotations'));
  const evidence = await engine.tool(workspaceId, id, 'Bob', 'knowledge_search');
  assert.deepEqual(evidence.calendar, []);
  assert.deepEqual(evidence.reportAnnotations, []);
  assert.equal(engine.view(workspace, 'Bob').tasks[0].id, id);
  assert.equal(peer.requests[0].kind, 'collaboration_request');
  assert.equal(peer.requests[0].source, 'agent');
  assert.equal(peer.requests[0].messageId, delivery.operationId);
  assert.deepEqual(peer.received[0].payload, { request: 'Compare methods for a small study.' });
  assert(!JSON.stringify(peer).includes('PRIVATE-'));
  await assert.rejects(engine.tool(workspaceId, id, 'Alice', 'peer_request', { kind: 'availability' }), { code: 'RESEARCH_COLLABORATION_SCOPE' });
  await assert.rejects(engine.tool(workspaceId, id, 'Bob', 'peer_send', { resourceId: 'working-ontology' }), { code: 'RESEARCH_COLLABORATION_SCOPE' });
  await assert.rejects(engine.tool(workspaceId, id, 'Bob', 'peer_send', { resourceId: 'bob:research-brief' }), { code: 'AUTHORIZATION_REQUIRED' });
  const reply = await engine.tool(workspaceId, id, 'Bob', 'peer_send', { resourceId: 'bob:public-intro' });
  await engine.tool(workspaceId, id, 'Alice', 'task_checkpoint', { status: 'complete', summary: 'Reviewed the received reply.' });
  assert.deepEqual(workspace.tasks.at(-1).result, { outcome: 'collaboration_completed', receipts: [delivery.operationId, reply.operationId] });
});

test('capability inquiry sends one bounded request, publishes only configured descriptions, and closes on the verified reply', async t => {
  const transfers = [], roles = [];
  const { engine, workspaceId, workspace } = await fixture(t, {
    nativeClient: { run(args) { roles.push(args.role); assert(!args.input.includes('OWNER-ONLY')); return nativeClient.run(args); } },
    peerTransport: { async transfer(role, value) { transfers.push({ role, value }); return value; } }
  });
  const [published, hidden] = workspace.profiles.Bob.skills;
  const retired = ['plan-conference', 'prepare-discussion'];
  workspace.profiles.Bob.skills.push(...retired.map(id => ({ id, label: id, description: 'Previously installed' })));
  workspace.profiles.Bob.publishedSkillIds = [published.id, ...retired];
  assert.deepEqual(engine.view(workspace, 'Bob').profile.publishedSkillIds, [published.id]);
  assert.equal(engine.view(workspace, 'Bob').profile.skills.length, workspace.profiles.Bob.skills.length - retired.length);
  const input = { type: 'capability_inquiry', mode: 'native', command: 'OWNER-ONLY: What can Bob help with?',
    origin: { kind: 'agent', role: 'Alice', requestId: 'capability-question' } };
  const state = await engine.start(workspaceId, input);
  const task = state.tasks[0], opening = transfers[0].value;
  assert.equal(opening.kind, 'capability_inquiry');
  assert.equal(opening.payload.kind, 'capabilities');
  assert.equal(opening.id, task.initialRequestId);
  assert.equal(engine.assignments.has('Alice'), false);
  const scoped = await engine.tool(workspaceId, task.id, 'Bob', 'task_status');
  assert.deepEqual(Object.keys(scoped), ['task', 'requests', 'participants', 'pending', 'sourceResources']);
  assert.deepEqual(scoped.requests, [{ ...opening.payload, direction: 'incoming' }]);
  assert(!JSON.stringify(scoped).includes('OWNER-ONLY'));
  assert.equal(engine.ledger(workspace, 'Alice').pendingRequests().length, 0);
  for (const [role, action, args] of [
    ['Alice', 'peer_send', { resourceId: 'capabilities' }],
    ['Bob', 'peer_request', { kind: 'ontology' }],
    ['Bob', 'peer_send', { resourceId: 'availability' }],
    ['Bob', 'authorization_request', { resourceId: 'capabilities', action: 'reservation.submit' }],
    ['Bob', 'artifact_prepare', { kind: 'brief' }],
    ['Bob', 'knowledge_search', {}]
  ]) await assert.rejects(engine.tool(workspaceId, task.id, role, action, args), { code: 'RESEARCH_INQUIRY_SCOPE' });
  const check = await engine.tool(workspaceId, task.id, 'Bob', 'authorization_check', { action: 'peer.send', resourceId: 'capabilities', fields: ['skills'] });
  assert.equal(check.status, 'allowed');
  assert(!Object.hasOwn(check, 'intent'));
  await assert.rejects(engine.tool(workspaceId, task.id, 'Bob', 'task_checkpoint', { status: 'complete', summary: 'Invalid denial claim.' }),
    { code: 'RESEARCH_INQUIRY_REPLY_REQUIRED' });
  assert.equal(workspace.tasks[0].status, 'running');
  assert.equal(transfers.length, 2);
  const send = await engine.tool(workspaceId, task.id, 'Bob', 'peer_send', { resourceId: 'capabilities', fields: ['skills'] });
  const finished = engine.view(workspace, 'Alice').tasks[0];
  const { id, label, description } = published;
  assert.equal(finished.status, 'completed');
  assert.deepEqual(finished.result, { outcome: 'capabilities_received', from: 'Bob', skills: [{ id, label, description }], receipts: [send.operationId] });
  assert.deepEqual(roles, ['Bob']);
  assert.deepEqual(workspace.tasks[0].wakeRoles, { Alice: false, Bob: false });
  assert.equal(workspace.messages[0].replyTo, opening.id);
  assert.equal(transfers.length, 4);
  for (const { role, value: { signature, ...value } } of transfers) {
    assert(verify(null, Buffer.from(canonical(value)), workspace.keys[role].public, Buffer.from(signature, 'base64')));
  }
  assert(!JSON.stringify(transfers).includes('OWNER-ONLY'));
  assert(!JSON.stringify(transfers).includes(hidden.id));
  assert(retired.every(id => !JSON.stringify(transfers).includes(id)));
  assert(retired.every(id => workspace.profiles.Bob.publishedSkillIds.includes(id)));
  assert.equal(engine.view(workspace, 'Alice').activity.filter(event => event.kind === 'result').length, 1);
  assert.equal(engine.view(workspace, 'Bob').activity.filter(event => event.kind === 'result').length, 0);
  assert.equal((await engine.start(workspaceId, input)).tasks[0].id, task.id);
  assert.equal(transfers.length, 4);
  await assert.rejects(engine.tool(workspaceId, task.id, 'Bob', 'peer_send', { resourceId: 'capabilities' }), { code: 'RESEARCH_TASK_CLOSED' });
  assert.equal((await engine.end(workspaceId)).tasks[0].status, 'completed');
  assert.equal(transfers.length, 4);
});

test('an inquiry runs alongside an unrelated approval and reports a verified decline using only the receiving owner', async t => {
  const token = 'bob-research-owner-scope-gateway-token';
  const { engine, workspaceId, workspace } = await fixture(t, { nativeClient, agentTokens: { Bob: token } });
  const older = (await engine.start(workspaceId, { type: 'general', mode: 'native', command: 'Draft a research request.',
    origin: { kind: 'agent', role: 'Alice', requestId: 'older' } })).tasks[0];
  const brief = await engine.tool(workspaceId, older.id, 'Alice', 'artifact_prepare', { kind: 'brief', title: 'Request', fields: { request: 'Suggest a study.' } });
  await engine.tool(workspaceId, older.id, 'Alice', 'authorization_request', { resourceId: brief.id });
  await engine.ownerPolicy(workspaceId, 'Bob', { effect: 'ask', actions: ['peer.send'], resources: ['capabilities'], recipients: ['Alice'], purposes: ['academic_coordination'] });
  const newer = (await engine.start(workspaceId, { type: 'capability_inquiry', mode: 'native', command: 'What can Bob help with?',
    origin: { kind: 'agent', role: 'Alice', requestId: 'later' } })).tasks.at(-1);
  const arguments_ = { resourceId: 'capabilities', fields: ['skills'] };
  const request = await engine.agentTool(token, { name: 'peer_send', assignmentId: engine.agentContext(token).assignmentId, arguments: arguments_ });
  assert.equal(request.status, 'pending');
  assert.equal(request.intent.action, 'peer.send');
  assert.equal(request.intent.recipient, 'Alice');
  assert.deepEqual(request.intent.fields, ['skills']);
  assert.equal(workspace.messages.length, 0);
  assert.equal(workspace.tasks.at(-1).checkpoints.Bob.requestId, request.id);
  assert(engine.view(workspace, 'Bob').activity.some(event => event.kind === 'approval' && event.name === 'authorization_request' && event.requestId === request.id));
  await assert.rejects(engine.resume(workspaceId, newer.id), { code: 'RESEARCH_OWNER_REQUIRED' });
  await assert.rejects(engine.tool(workspaceId, newer.id, 'Bob', 'task_checkpoint', { status: 'complete' }), { code: 'RESEARCH_OWNER_REQUIRED' });
  await assert.rejects(engine.decide(workspaceId, 'Alice', request.id, { decision: 'deny' }), { code: 'AUTHORIZATION_NOT_FOUND' });
  await engine.decide(workspaceId, 'Bob', request.id, { decision: 'deny', expectedRevision: request.revision, expectedPayloadHash: request.payloadHash });
  const [oldState, declined] = engine.view(workspace, 'Alice').tasks;
  assert.equal(oldState.status, 'needs_owner');
  assert.equal(declined.status, 'partial');
  assert.deepEqual(declined.result, { outcome: 'capability_inquiry_declined', from: 'Bob', receipts: [`decline:${newer.id}`] });
  const reply = declined.exchanges.at(-1);
  assert.equal(reply.payload.replyTo, newer.initialRequestId);
  assert.equal(reply.receipt.status, 'received');
  assert.equal(workspace.messages.length, 0);
});

test('a discussion plan completes from an authorized agenda receipt and keeps reservation tools outside its scope', async t => {
  const { engine, workspaceId, workspace } = await fixture(t, { nativeClient });
  const task = (await engine.start(workspaceId, { type: 'prepare_discussion', mode: 'native', command: 'Prepare an agenda with Bob.', requireReservation: false,
    origin: { kind: 'agent', role: 'Alice', requestId: 'plan' } })).tasks[0];
  const scoped = await engine.tool(workspaceId, task.id, 'Alice', 'task_status');
  assert(!Object.hasOwn(scoped, 'execution') && !Object.hasOwn(scoped, 'conference'));
  await assert.rejects(engine.tool(workspaceId, task.id, 'Alice', 'resource_search', {}), { code: 'RESEARCH_COLLABORATION_SCOPE' });
  await assert.rejects(engine.tool(workspaceId, task.id, 'Alice', 'artifact_prepare', { kind: 'reservation' }), { code: 'RESEARCH_COLLABORATION_SCOPE' });
  const source = await engine.tool(workspaceId, task.id, 'Bob', 'peer_send', { resourceId: 'bob:public-intro' });
  const agenda = await engine.tool(workspaceId, task.id, 'Alice', 'artifact_prepare', { kind: 'agenda', title: 'Agenda',
    fields: { agenda: 'Compare each research approach from Bob’s introduction.' }, sourceRefs: [source.operationId] });
  const approval = await engine.tool(workspaceId, task.id, 'Alice', 'authorization_request', { resourceId: agenda.id });
  await engine.decide(workspaceId, 'Alice', approval.id, { decision: 'allow', fields: ['agenda'],
    expectedRevision: approval.revision, expectedPayloadHash: approval.payloadHash });
  const delivery = await engine.tool(workspaceId, task.id, 'Alice', 'peer_send', { resourceId: agenda.id, fields: ['agenda'] });
  assert.equal(workspace.tasks[0].result, null);
  await assert.rejects(engine.tool(workspaceId, task.id, 'Bob', 'task_checkpoint', { status: 'complete', candidate: { artifactId: agenda.id } }),
    { code: 'RESEARCH_RESULT_OWNER' });
  await engine.tool(workspaceId, task.id, 'Alice', 'task_checkpoint', { status: 'complete', candidate: { artifactId: agenda.id } });
  assert.deepEqual(workspace.tasks[0].result, { outcome: 'discussion_plan_prepared',
    artifacts: [{ id: agenda.id, owner: 'Alice', version: agenda.version }], receipts: [source.operationId, delivery.operationId] });
  assert.equal(workspace.tasks[0].status, 'completed');
  assert.deepEqual(workspace.reservations, []);
});
