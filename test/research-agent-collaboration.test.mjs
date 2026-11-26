import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import test from 'node:test';
import { ResearchEngine } from '../src/research-engine.mjs';
import { normalizeResearchTimeWindow } from '../src/research-schedule.mjs';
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
  assert.equal(engine.view(workspace, 'Bob').tasks[0].id, id);
  assert.equal(peer.requests[0].kind, 'collaboration_request');
  assert.equal(peer.requests[0].source, 'agent');
  assert.equal(peer.requests[0].messageId, delivery.operationId);
  assert.deepEqual(peer.received[0].payload, { request: 'Compare methods for a small study.' });
  assert(!JSON.stringify(peer).includes('PRIVATE-'));
  await assert.rejects(engine.tool(workspaceId, id, 'Bob', 'peer_send', { resourceId: 'bob:research-brief' }), { code: 'AUTHORIZATION_REQUIRED' });
  const reply = await engine.tool(workspaceId, id, 'Bob', 'peer_send', { resourceId: 'bob:public-intro' });
  await engine.tool(workspaceId, id, 'Alice', 'task_checkpoint', { status: 'complete', summary: 'Reviewed the received reply.' });
  assert.deepEqual(workspace.tasks.at(-1).result, { outcome: 'collaboration_completed', receipts: [delivery.operationId, reply.operationId] });
});
