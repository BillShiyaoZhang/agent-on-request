import test from 'node:test';
import assert from 'node:assert/strict';
import { ResearchEngine } from '../src/research-engine.mjs';
import { researchProfile } from '../src/research-profiles.mjs';

const agentTokens = { Alice: 'native-alice-service-token-1234567890', Bob: 'native-bob-service-token-1234567890' };
async function drained(engine) {
  const deadline = Date.now() + 4000;
  while (engine.running.size) {
    assert(Date.now() < deadline, 'Native test runs must settle');
    await Promise.allSettled([...engine.running]);
    await new Promise(resolve => setImmediate(resolve));
  }
}
async function harness(t, execute) {
  let engine;
  const calls = [];
  const nativeClient = {
    async check() { return { ready: true }; },
    async reconcile() { return { settled: true }; },
    async run(context) {
      const assignment = engine.agentContext(agentTokens[context.role]);
      const call = async (name, args = {}) => {
        calls.push({ role: context.role, assignmentId: assignment.assignmentId, name, args });
        return engine.agentTool(agentTokens[context.role], { assignmentId: assignment.assignmentId, name, arguments: args });
      };
      await execute({ ...context, assignment, call, engine });
      return { runId: `run_${assignment.assignmentId}`, status: 'completed', output: 'Any success claimed here must be verified from service records.' };
    },
  };
  engine = new ResearchEngine({ directory: '', persist: false, nativeClient, agentTokens });
  await engine.init(); t.after(() => engine.close());
  const created = await engine.create();
  return { engine, created, calls };
}

test('both native roles invoke scoped tools and scheduling completes from their actual received availability', async t => {
  const assignments = [];
  const sent = new Set();
  let chosen;
  const { engine, created, calls } = await harness(t, async ({ role, assignment, call, engine, instructions }) => {
    assignments.push(assignment);
    await assert.rejects(engine.agentTool(agentTokens[role], { assignmentId: `${assignment.assignmentId}-stale`, name: 'task_status', arguments: {} }),
      { code: 'RESEARCH_STALE_RUN' });
    const context = await call('task_status');
    assert.match(instructions, /Choose relevant workspace skills and tools/);
    const peer = role === 'Alice' ? 'Bob' : 'Alice';
    assert.ok(instructions.includes(`You are ${role}, the assistant for your workspace owner (owner:${role}).`));
    assert.ok(instructions.includes(`${peer} is the paired assistant for the peer workspace owner (owner:${peer}).`));
    assert.match(instructions, /The initiating agent for this task is Alice\./);
    assert.equal(context.participants.self.id, role);
    assert.equal(context.participants.peer.id, peer);
    assert.equal(context.ownerInput, undefined, 'A platform-generated default is not an owner message');
    assert.deepEqual(context.skillActions.map(({ skillId, actionId, context }) => ({ skillId, actionId, context })),
      [{ skillId: 'coordinate-calendar', actionId: 'find-overlap', context: 'schedule' }]);
    if (!sent.has(role)) {
      await assert.rejects(call('skill_action', { skill: 'coordinate-calendar', action: 'find-overlap', input: { slots: {} } }),
        { code: 'RESEARCH_SKILL_INPUT' });
      await assert.rejects(call('skill_action', { skill: 'coordinate-calendar', action: 'read-week' }), { code: 'RESEARCH_SKILL_SCOPE' });
      assert.equal((await call('skill_action', { skill: 'coordinate-calendar', action: 'find-overlap' })).status, 'waiting_evidence');
      await call('ontology_describe');
      await call('knowledge_search', { type: 'ResearchQuestion' });
      const authorization = await call('authorization_check', { action: 'peer.send', resourceId: 'availability' });
      assert.equal(authorization.status, 'allowed');
      await call('peer_send', { resourceId: 'availability' });
      sent.add(role);
    }
    if (role !== 'Alice') return;
    const { result } = await call('skill_action', { skill: 'coordinate-calendar', action: 'find-overlap' });
    if (!result) return;
    const ready = await call('task_status');
    assert.equal(ready.task.result, null, 'Two deliveries supply evidence but do not select a result.');
    assert.equal(ready.availability.own.from, 'Alice');
    assert.equal(ready.availability.peer.from, 'Bob');
    assert.deepEqual(ready.resultContract.candidates, result.candidates);
    assert.deepEqual(ready.resultContract.receipts, [ready.availability.own.receipt.operationId, ready.availability.peer.receipt.operationId]);
    assert(result.candidates.length > 1);
    chosen = result.candidates.at(-1);
    assert.notDeepEqual(chosen, result.candidates[0]);
    await assert.rejects(call('task_checkpoint', { status: 'complete', candidate: null }), { code: 'RESEARCH_RESULT_CANDIDATE' });
    await assert.rejects(call('task_checkpoint', { status: 'complete', candidate: { day: chosen.day, time: '00:00–00:30' } }),
      { code: 'RESEARCH_RESULT_CANDIDATE' });
    await assert.rejects(call('task_checkpoint', { status: 'complete', candidate: { ...chosen, artifactId: 'artifact:agenda' } }),
      { code: 'RESEARCH_RESULT_CANDIDATE' });
    await call('task_checkpoint', { status: 'complete', candidate: chosen, summary: 'I chose the later shared time.' });
  });
  await engine.start(created.workspaceId, { type: 'schedule', mode: 'native', command: null });
  await drained(engine);
  const workspace = engine.get(created.workspaceId); const task = workspace.tasks[0];
  const command = workspace.activity.find(event => event.taskId === task.id && event.name === 'owner_command');
  assert.equal(command.source, 'platform');
  assert.equal(command.from, 'controller');
  assert.equal(task.status, 'completed');
  assert.equal(task.result.outcome, 'common_time_found');
  assert.deepEqual(task.result.meeting, chosen);
  assert.deepEqual(new Set(calls.map(call => call.role)), new Set(['Alice', 'Bob']));
  assert.equal(workspace.messages.filter(message => message.taskId === task.id).length, 2);
  assert.equal(task.result.receipts.length, 2);
  assert(task.result.receipts.every(id => workspace.messages.some(message => message.id === id && message.receipt.status === 'received')));
  assert(workspace.activity.some(event => event.taskId === task.id && event.name === 'skill_action' && event.status === 'completed'
    && event.details?.result?.result?.candidates?.some(candidate => candidate.time === task.result.meeting.time)
    && event.details.result.receipts.every(id => task.result.receipts.includes(id))));
  for (const assignment of assignments) {
    await assert.rejects(engine.agentTool(agentTokens[assignment.role], { assignmentId: assignment.assignmentId, name: 'task_status' }),
      { code: 'RESEARCH_ASSIGNMENT' });
  }
});

test('native schedule offers link to the matching request and current status exposes the latest verified delivery', async t => {
  const { engine, created } = await harness(t, async () => {});
  const id = created.workspaceId;
  const command = 'Find a 30-minute slot with Bob. Private note: OWNER-ONLY.';
  await engine.start(id, { type: 'schedule', mode: 'native', command, origin: { kind: 'agent', role: 'Alice', requestId: 'schedule-status-test' },
    timeWindow: { relativeWeek: 'next_week' }, durationMinutes: 30 });
  await drained(engine);
  const workspace = engine.get(id);
  const [task] = workspace.tasks;
  const call = (role, name, args) => engine.tool(id, task.id, role, name, args);
  const firstBobStatus = await call('Bob', 'task_status');
  assert.deepEqual(firstBobStatus.requests, [{ ...task.requests[0], direction: 'incoming' }]);
  assert.deepEqual(firstBobStatus.participants.self, { id: 'Bob', source: 'agent', ownerId: 'owner:Bob' });
  assert.deepEqual(firstBobStatus.participants.peer, { id: 'Alice', source: 'agent', ownerId: 'owner:Alice' });
  assert.equal(firstBobStatus.ownerInput, undefined);
  assert.doesNotMatch(JSON.stringify(firstBobStatus), /OWNER-ONLY/);
  const firstOffer = await call('Bob', 'peer_send', { resourceId: 'availability' });
  await assert.rejects(call('Alice', 'peer_request', { kind: 'availability', source: 'user', direction: 'incoming' }), { code: 'PEER_REQUEST' });
  const request = await call('Alice', 'peer_request', { kind: 'availability' });
  assert.equal(request.source, 'agent');
  assert.equal(request.direction, 'outgoing');
  workspace.profiles.Bob.calendar = [{ day: 'Fri', time: '15:00–17:00', status: 'Free' }];
  const latestOffer = await call('Bob', 'peer_send', { resourceId: 'availability' });
  const status = await call('Alice', 'task_status');
  const commandEvent = workspace.activity.find(event => event.name === 'owner_command');
  assert.deepEqual(status.ownerInput, { id: commandEvent.id, taskId: task.id, text: command, at: commandEvent.at,
    source: 'user', from: 'owner:Alice', to: 'Alice', direction: 'incoming' });
  assert.deepEqual(status.participants.self, { id: 'Alice', source: 'agent', ownerId: 'owner:Alice' });
  assert.deepEqual(status.participants.peer, { id: 'Bob', source: 'agent', ownerId: 'owner:Bob' });
  assert.equal(status.task.ownerGoal, command);
  assert.deepEqual(status.task.requests, task.requests.map(message => ({ ...message, direction: 'outgoing' })));
  assert.deepEqual(status.requests, []);
  assert.equal(status.availability.own, null);
  assert.equal(status.availability.peer.replyTo, request.id);
  assert.equal(status.availability.peer.receipt.operationId, latestOffer.operationId);
  assert.equal(status.availability.peer.slots[0].day, 'Fri');
  const storedMessage = workspace.messages.find(message => message.id === latestOffer.operationId);
  assert.deepEqual(status.received, [{ ...storedMessage, direction: 'incoming' }]);
  const { id: messageId, taskId, source, from, to, direction } = status.availability.peer;
  assert.deepEqual({ messageId, taskId, source, from, to, direction }, {
    messageId: latestOffer.operationId, taskId: task.id, source: 'agent', from: 'Bob', to: 'Alice', direction: 'incoming',
  });
  assert.equal(status.resultContract.evidenceReady, false);
  const { messages } = await call('Alice', 'receipt_inspect');
  assert.deepEqual(messages.map(message => [message.id, message.replyTo]), [
    [firstOffer.operationId, task.initialRequestId], [latestOffer.operationId, request.id],
  ]);
  assert(messages.every(message => message.source === 'agent' && message.direction === 'incoming'));
  const own = await call('Bob', 'receipt_inspect', { operationId: latestOffer.operationId });
  assert.deepEqual(own.messages, [{ ...storedMessage, direction: 'outgoing' }]);
  assert(workspace.messages.every(message => !Object.hasOwn(message, 'direction') && message.signature && message.receipt.signature));
  assert(task.requests.every(message => !Object.hasOwn(message, 'direction')));
});

test('a native schedule with only an expired common interval closes after the second verified offer', async t => {
  const sent = Promise.withResolvers();
  const abortReasons = new Map();
  let firstStatus;
  const { engine, created, calls } = await harness(t, async ({ role, signal, input, instructions, call }) => {
    try {
      if (role === 'Bob') await sent.promise;
      assert.doesNotMatch(input, /Untrusted planner scope/);
      assert.match(instructions, /effective task\.timeWindow/);
      assert.doesNotMatch(instructions, /Current verified candidates: \[\]\. Choose/);
      await call('peer_send', { resourceId: 'availability' });
      if (role === 'Alice') firstStatus = await call('task_status');
    } finally {
      if (role === 'Alice') sent.resolve();
    }
    if (!signal.aborted) await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Expected the platform to stop the native run')), 1000);
      signal.addEventListener('abort', () => { clearTimeout(timeout); resolve(); }, { once: true });
    });
    abortReasons.set(role, signal.reason);
  });
  await engine.start(created.workspaceId, { type: 'schedule', mode: 'native', durationMinutes: 30,
    command: 'Find a shared 30-minute interval between January 6 and January 12, 2020.',
    origin: { kind: 'agent', role: 'Alice', requestId: 'expired-schedule' }, objective: 'Untrusted planner scope',
    timeWindow: { startDate: '2020-01-06', endDate: '2020-01-12' } });
  await drained(engine);

  const w = engine.get(created.workspaceId);
  const [task] = w.tasks;
  assert.equal(firstStatus.task.status, 'running');
  assert.equal(firstStatus.resultContract.evidenceReady, false);
  assert.deepEqual(task.result, { outcome: 'no_common_time', meeting: null, receipts: w.messages.map(message => message.id) });
  assert(task.result.receipts.length === 2 && w.messages.every(message => message.receipt.status === 'received'));
  assert.equal(task.status, 'completed');
  assert.equal(task.error, null);
  assert.deepEqual(task.wakeRoles, { Alice: false, Bob: false });
  assert.deepEqual([...abortReasons].sort(), [['Alice', 'verified_task_finished'], ['Bob', 'verified_task_finished']]);
  assert(!calls.some(call => call.name === 'task_checkpoint'));
  const verified = w.activity.filter(event => event.kind === 'result' && event.taskId === task.id);
  assert.deepEqual(verified.map(event => [event.role, event.details]), [['Alice', task.result], ['Bob', task.result]]);
});

test('an invalid availability receipt cannot settle a schedule and resuming reconciles intact receipts once', async t => {
  const { engine, created, calls } = await harness(t, async () => {});
  const id = created.workspaceId;
  await engine.start(id, { type: 'schedule', mode: 'native', durationMinutes: 30,
    timeWindow: { startDate: '2020-01-06', endDate: '2020-01-12' } });
  await drained(engine);
  const w = engine.get(id);
  const [task] = w.tasks;
  await engine.tool(id, task.id, 'Alice', 'peer_send', { resourceId: 'availability' });
  const receipt = w.messages[0].receipt;
  const signature = receipt.signature;
  receipt.signature = 'not-the-receiver-signature';
  await engine.tool(id, task.id, 'Bob', 'peer_send', { resourceId: 'availability' });
  assert.equal(task.status, 'paused');
  assert.equal(task.result, null);
  await assert.rejects(engine.tool(id, task.id, 'Alice', 'task_checkpoint', { status: 'complete', candidate: null }),
    { code: 'RESEARCH_RESULT_EVIDENCE' });

  receipt.signature = signature;
  await Promise.all([engine.resume(id, task.id, { onlyPaused: true }), engine.resume(id, task.id, { onlyPaused: true })]);
  assert.equal(task.status, 'completed');
  assert.equal(task.result.outcome, 'no_common_time');
  assert.equal(w.activity.filter(event => event.kind === 'result' && event.role === 'Alice').length, 1);
  assert.deepEqual(calls, []);
});

test('a scoped no-common-time result waits for an outstanding owner decision', async t => {
  const { engine, created } = await harness(t, async () => {});
  const id = created.workspaceId;
  await engine.start(id, { type: 'schedule', mode: 'native', durationMinutes: 30,
    timeWindow: { startDate: '2020-01-06', endDate: '2020-01-12' } });
  await drained(engine);
  const w = engine.get(id);
  const [task] = w.tasks;
  const candidate = await engine.tool(id, task.id, 'Alice', 'authorization_propose_policy', {
    effect: 'allow', actions: ['peer.send'], recipients: ['Bob'], purposes: ['academic_coordination'], resources: ['availability'],
  });
  for (const role of ['Alice', 'Bob']) await engine.tool(id, task.id, role, 'peer_send', { resourceId: 'availability' });
  assert.equal(task.status, 'needs_owner');
  assert.equal(task.result, null);
  await engine.decidePolicy(id, 'Alice', candidate.id, { decision: 'deny', expectedHash: candidate.hash });
  assert.equal(task.status, 'completed');
  assert.equal(task.result.outcome, 'no_common_time');
  assert.equal(task.result.receipts.length, 2);
});

test('concurrent chat continuation can resume a paused task only once', async t => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  let suspend = false;
  const { engine, created } = await harness(t, async () => { if (suspend) await wait; });
  const id = created.workspaceId;
  await engine.start(id, { type: 'schedule', mode: 'native' });
  await drained(engine);
  const workspace = engine.get(id);
  const [task] = workspace.tasks;
  assert.equal(task.status, 'paused');
  suspend = true;
  try {
    await Promise.all([engine.resume(id, task.id, { onlyPaused: true }), engine.resume(id, task.id, { onlyPaused: true })]);
    assert.equal(task.status, 'running');
    assert.equal(workspace.activity.filter(event => event.name === 'task_resume').length, 2, 'Each role receives only one resumed assignment.');
  } finally { release(); }
  await drained(engine);
});

test('an invented final model explanation cannot create a receipt or task outcome', async t => {
  const { engine, created } = await harness(t, async ({ call }) => {
    await call('task_status');
    // Model emits no send or reservation tool call, even though its final text may claim success.
  });
  await engine.start(created.workspaceId, { type: 'schedule', mode: 'native' });
  await drained(engine);
  const workspace = engine.get(created.workspaceId);
  assert.equal(workspace.tasks[0].result, null);
  assert.notEqual(workspace.tasks[0].status, 'completed');
  assert.equal(workspace.messages.length, 0);
  assert.equal(workspace.reservations.length, 0);
});

test('a failed peer run leaves the initiator free to confirm already delivered evidence', async t => {
  const { engine, created } = await harness(t, async ({ role, workspaceId, call, engine }) => {
    await call('peer_send', { resourceId: 'availability' });
    if (role === 'Bob') throw new Error('Peer failed after delivery');
    const workspace = engine.get(workspaceId);
    const failed = () => workspace.activity.some(event => event.role === 'Bob' && event.name === 'native_run' && event.status === 'failed');
    for (let retry = 0; retry < 100 && !failed(); retry++) await new Promise(resolve => setImmediate(resolve));
    assert(failed());
    assert.equal((await call('task_status')).task.status, 'running');
    await call('task_checkpoint', { status: 'complete', candidate: { day: 'Thu', time: '15:30–16:00' } });
  });
  await engine.start(created.workspaceId, { type: 'schedule', mode: 'native' });
  await drained(engine);
  const [task] = engine.get(created.workspaceId).tasks;
  assert.equal(task.status, 'completed');
  assert.equal(task.error, null);
  assert.equal(task.result.meeting.time, '15:30–16:00');
});

test('an owner permission question completes after a formal read without creating a draft or disclosure', async t => {
  const { engine, created } = await harness(t, async ({ role, call }) => {
    assert.equal(role, 'Alice');
    const answer = { status: 'complete', readOnly: true, summary: 'The current standard policy covers bounded availability.' };
    await assert.rejects(call('task_checkpoint', answer), { code: 'RESEARCH_RESULT_EVIDENCE' });
    const current = await call('authorization_list');
    assert(current.policies.length > 0);
    await call('task_checkpoint', answer);
  });
  await engine.start(created.workspaceId, { type: 'research_work', mode: 'native', goal: 'Which permissions are in effect for my availability?' });
  await drained(engine);
  const workspace = engine.get(created.workspaceId);
  assert.equal(workspace.tasks[0].status, 'completed');
  assert.deepEqual(workspace.tasks[0].result, { outcome: 'authorization_reviewed', owner: 'Alice' });
  assert.equal(workspace.artifacts.length, 0);
  assert.equal(workspace.messages.length, 0);
  assert.equal(engine.ledger(workspace, 'Alice').pendingRequests().length, 0);
});

test('native peers reject same-word alignment and accept task-scoped relations before selecting a report', async t => {
  let proposalReady;
  const aliceProposed = new Promise(resolve => { proposalReady = resolve; });
  let definitionsReady;
  const definitionsExchanged = new Promise(resolve => { definitionsReady = resolve; });
  const definitionsSent = new Set();
  const { engine, created, calls } = await harness(t, async ({ role, call }) => {
    let status = await call('task_status');
    if (status.task.status === 'completed') return;
    assert.equal(status.mappingCandidates, undefined);
    if (!definitionsSent.has(role)) {
      await call('peer_send', { resourceId: 'working-ontology' });
      definitionsSent.add(role);
      if (definitionsSent.size === 2) definitionsReady();
    }
    await definitionsExchanged;
    if (role === 'Bob') await aliceProposed;
    status = await call('task_status');
    if (status.task.status === 'completed') return;
    if (role === 'Alice') {
      const peerProposal = status.task.proposals.find(proposal => proposal.from === 'Bob' && proposal.status === 'proposed');
      if (peerProposal) await call('alignment_accept', { proposalId: peerProposal.id, decision: 'accept', reason: 'The actual received definitions support only the specified presentation and related-evidence conditions.' });
      const computed = await call('skill_action', { skill: 'semantic-review', action: 'choose-presentation' });
      if (computed.result?.ready) {
        const ready = await call('task_status');
        assert.equal(ready.task.result, null);
        assert.deepEqual(ready.resultContract.candidates.map(candidate => candidate.reportId), ['R1', 'R3']);
        assert.deepEqual(computed.result.candidates.map(candidate => candidate.reportId), ['R1', 'R3']);
        await assert.rejects(call('task_checkpoint', { status: 'complete', candidate: { reportId: 'unknown-report' } }), { code: 'RESEARCH_RESULT_CANDIDATE' });
        await call('task_checkpoint', { status: 'complete', candidate: computed.result.candidates[1] });
        return;
      }
      if (status.task.proposals.some(proposal => proposal.from === 'Alice')) return;
      await call('alignment_propose', { mappings: [{ id: 'same-label-hypothesis', source: 'alice:OntologyAlignmentTopic', target: 'bob:MentalModelAlignmentTopic', relation: 'exact', reason: 'A deliberately incomplete lexical hypothesis to be reviewed by the peer.' }] });
      proposalReady();
      await call('peer_send', { resourceId: 'report-interests' });
      return;
    }
    for (const proposal of status.task.proposals.filter(item => item.from === 'Alice' && item.status === 'proposed')) {
      const review = await call('alignment_accept', { proposalId: proposal.id, decision: 'reject', reason: 'The received source concerns ontology-term correspondences; my target concerns a person’s mental model of a system.' });
      assert.equal(review.status, 'rejected');
    }
    if (status.task.proposals.some(proposal => proposal.from === 'Bob')) return;
    await call('alignment_propose', { mappings: [
      { id: 'presentation-identity', source: 'bob:PresentationActivity', target: 'alice:ResearchTalk', relation: 'conditional', condition: 'One individual presentation identified by the same conference and report ID.', reason: 'Both actual definitions identify an individual research presentation.' },
      { id: 'understanding-and-evidence', source: 'bob:TransparencyTopic', target: 'alice:MappingProvenanceTopic', relation: 'related', reason: 'Recorded mapping evidence can contribute to understanding, without making the two concepts identical.' },
    ] });
    await call('peer_send', { resourceId: 'report-interests' });
  });
  const bob = engine.get(created.workspaceId).profiles.Bob;
  bob.reportAnnotations.find(record => record.reportId === 'R1').topicIds.push(bob.interests[0]);
  await engine.start(created.workspaceId, { type: 'select_presentation', mode: 'native' });
  await drained(engine);
  const workspace = engine.get(created.workspaceId); const task = workspace.tasks[0];
  assert.equal(task.status, 'completed');
  assert.equal(task.result.report.id, 'R3');
  assert(task.proposals.some(proposal => proposal.status === 'rejected'));
  assert(task.mappings.some(mapping => mapping.id === 'presentation-identity' && mapping.relation === 'conditional'));
  assert(task.proposals.some(proposal => proposal.status === 'accepted' && proposal.reviewedBy === 'Alice'));
  for (const role of ['Alice', 'Bob']) assert(workspace.messages.some(message => message.from === role && message.resourceId === 'working-ontology'));
  assert.equal(new Set(calls.filter(call => call.name === 'alignment_accept').map(call => call.role)).size, 2);
});

test('native task_status protects peer checkpoint summaries just like the owner view', async t => {
  const { engine, created } = await harness(t, async () => {});
  await engine.start(created.workspaceId, { type: 'prepare_discussion', mode: 'native' });
  await drained(engine);
  const workspace = engine.get(created.workspaceId); const task = workspace.tasks[0];
  task.checkpoints.Alice = { status: 'working', summary: 'ALICE-PRIVATE-CHECKPOINT-NOTE', at: new Date().toISOString() };
  const own = await engine.tool(workspace.id, task.id, 'Alice', 'task_status');
  const peer = await engine.tool(workspace.id, task.id, 'Bob', 'task_status');
  assert(JSON.stringify(own).includes('ALICE-PRIVATE-CHECKPOINT-NOTE'));
  assert(!JSON.stringify(peer).includes('ALICE-PRIVATE-CHECKPOINT-NOTE'));
  assert(!JSON.stringify(engine.view(workspace, 'Bob')).includes('ALICE-PRIVATE-CHECKPOINT-NOTE'));
});

test('native disclosure pauses for a narrowed owner grant, resumes, then independently requests booking', async t => {
  const profile = researchProfile('Alice');
  const alicePublic = profile.materials.find(item => item.visibility === 'public');
  const alicePrivate = profile.materials.find(item => item.visibility !== 'public');
  const bobPublic = researchProfile('Bob').materials.find(item => item.visibility === 'public');
  const { engine, created, calls } = await harness(t, async ({ role, call }) => {
    const status = await call('task_status');
    if (status.task.status === 'completed') return;
    if (role === 'Bob') {
      if (!status.received.some(message => message.resourceId === alicePublic.id)) {
        await call('peer_request', { kind: 'research_material', recipient: 'Alice' });
      }
      try { await call('peer_send', { resourceId: bobPublic.id }); }
      catch (error) { if (error.code !== 'RESEARCH_TASK_CLOSED') throw error; }
      return;
    }
    // Repeating an already confirmed send reconciles the exact operation.
    await call('peer_send', { resourceId: alicePublic.id });
    const grants = await call('authorization_list');
    const request = grants.requests.find(item => item.intent.action === 'peer.send' && item.intent.resourceId === alicePrivate.id);
    if (!request || request.status === 'pending') {
      await call('authorization_request', { action: 'peer.send', resourceId: alicePrivate.id });
      await call('task_checkpoint', { status: 'needs_owner', summary: 'Prepared an exact research excerpt for owner review.' });
      return;
    }
    if (request.status === 'approved') {
      await call('peer_send', { resourceId: alicePrivate.id, fields: request.approvedIntent.fields });
    }
    const current = await call('task_status');
    let agenda = current.artifacts.find(item => item.kind === 'agenda');
    if (!agenda) agenda = await call('artifact_prepare', { kind: 'agenda', title: 'Joint semantics and HCI discussion',
      fields: { topic: 'Reviewable semantic collaboration', agenda: 'Mapping evidence and understandable human control' }, sourceRefs: [alicePublic.id, ...current.received.map(message => message.id)] });
    let form = current.artifacts.find(item => item.kind === 'reservation');
    if (!form) form = await call('artifact_prepare', { kind: 'reservation', title: 'Discussion venue draft',
      fields: { title: 'Joint research discussion', day: 'Thu', time: '15:00–15:30', attendees: '8', agenda: 'Semantics and HCI research exchange' }, sourceRefs: [alicePublic.id] });
    const check = await call('authorization_check', { action: 'reservation.submit', resourceId: form.id, venueId: 'room-a' });
    if (check.status !== 'allowed') {
      await call('authorization_request', { action: 'reservation.submit', resourceId: form.id, venueId: 'room-a' });
      await call('task_checkpoint', { status: 'needs_owner', summary: 'The final venue form is ready for owner approval.' });
      return;
    }
    const receipt = await call('reservation_submit', { resourceId: form.id, venueId: 'room-a' });
    assert.equal((await call('task_status')).task.result, null);
    await assert.rejects(call('task_checkpoint', { status: 'complete', candidate: { operationId: 'unverified' } }), { code: 'RESEARCH_RESULT_EVIDENCE' });
    await call('task_checkpoint', { status: 'complete', candidate: { operationId: receipt.operationId, artifactId: agenda.id } });
  });
  await engine.start(created.workspaceId, { type: 'prepare_discussion', mode: 'native' });
  await drained(engine);
  const workspace = engine.get(created.workspaceId); const task = workspace.tasks[0];
  assert.equal(task.status, 'needs_owner');
  const ledger = engine.ledger(workspace, 'Alice');
  const first = ledger.pendingRequests().find(item => item.intent.action === 'peer.send');
  assert(first);
  assert(!workspace.messages.some(message => message.resourceId === alicePrivate.id));
  await engine.decide(workspace.id, 'Alice', first.id, { decision: 'allow', fields: ['summary'], expectedRevision: first.revision, expectedPayloadHash: first.payloadHash });
  await drained(engine);
  const disclosed = workspace.messages.find(message => message.resourceId === alicePrivate.id);
  assert.deepEqual(disclosed.fields, ['summary']);
  assert.deepEqual(Object.keys(disclosed.payload), ['summary']);
  assert(!Object.hasOwn(disclosed.payload, 'results'));
  assert.equal(workspace.reservations.length, 0);
  const booking = ledger.pendingRequests().find(item => item.intent.action === 'reservation.submit');
  assert(booking);
  await engine.decide(workspace.id, 'Alice', booking.id, { decision: 'allow', expectedRevision: booking.revision, expectedPayloadHash: booking.payloadHash });
  await drained(engine);
  assert.equal(task.status, 'completed');
  assert.equal(task.result.outcome, 'discussion_prepared');
  assert.equal(workspace.reservations.length, 1);
  assert.equal(task.result.reservation.status, 'confirmed');
  assert(calls.filter(call => call.role === 'Alice' && call.name === 'authorization_request').length >= 2);
});
