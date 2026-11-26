import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoServer } from '../src/server.mjs';
import { researchAudienceState } from '../src/research-audience.mjs';

async function fixture(t, options = {}) {
  const app = await createDemoServer({ port: 0, host: '127.0.0.1', adminPin: 'research-http-test-pin', persist: false, minimaxApiKey: '', ...options });
  await app.listen(); t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  async function call(route, token, data, extraHeaders = {}) {
    const response = await fetch(base + route, { method: data === undefined ? 'GET' : 'POST', headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...extraHeaders,
    }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, data: await response.json() };
  }
  return { app, call };
}
const approvalInput = (request, decision = 'allow', fields) => ({ decision, expectedRevision: request.revision, expectedPayloadHash: request.payloadHash, ...(fields ? { fields } : {}) });

test('only the live Hermes turn can admit a scoped collaboration from ordinary chat', async t => {
  const keys = { Alice: 'explorer-alice-http-fixture-token', Bob: 'explorer-bob-http-fixture-token' };
  let started;
  const explorer = new Promise(resolve => { started = resolve; });
  const { app, call } = await fixture(t, {
    openControls: true, researchChatAgentCredentials: keys,
    researchNative: { async run() { return { status: 'completed' }; } },
    researchChatNative: { async run(context) {
      started(context);
      await new Promise(resolve => context.signal.addEventListener('abort', resolve, { once: true }));
      return 'Stopped';
    } }
  });
  const owner = (await call('/api/experience/workspaces', null, {})).data;
  const path = `/api/research/workspaces/${owner.workspaceId}`;
  const command = 'Ask Bob to find a one-hour discussion this week. Owner-only note: do not share my draft.';
  const origin = { kind: 'agent', role: 'Alice', requestId: 'forged' };
  assert.equal((await call(`${path}/tasks`, owner.token, { type: 'schedule', origin })).status, 422);
  assert.equal((await call(`${path}/chat`, owner.token, { text: command, locale: 'en', requestId: 'owner-message' })).status, 202);
  const run = await explorer;
  assert.match(run.instructions, /agent-collaboration/);
  const callback = '/api/research/chat-agent-tools';
  const payload = { sessionId: run.sessionId, runId: 'run_chat_admission_fixture', name: 'collaboration_request',
    arguments: { recipient: 'Bob', outcome: 'shared_time', objective: 'Find one common hour', durationMinutes: 60,
      timeWindow: { startDate: '2026-11-23', endDate: '2026-11-29' } } };
  assert.equal((await call(callback, owner.token, payload)).status, 401);
  assert.equal((await call(callback, keys.Bob, payload)).data.error.code, 'CHAT_AGENT_SCOPE');
  assert.equal((await call(callback, keys.Alice, payload)).data.error.code, 'CHAT_RUN_NOT_READY');
  run.onAdmitted(payload.runId);
  const calendar = { ...payload, name: 'skill_action', arguments: { skill: 'coordinate-calendar', action: 'read-calendar' } };
  assert.equal((await call(callback, keys.Bob, calendar)).data.error.code, 'CHAT_AGENT_SCOPE');
  assert.equal((await call(callback, keys.Alice, { ...calendar, arguments: { ...calendar.arguments, owner: 'Bob' } })).status, 422);
  assert.equal((await call(callback, keys.Alice, { ...calendar, arguments: { ...calendar.arguments, action: 'find-overlap' } })).status, 403);
  const localCalendar = await call(callback, keys.Alice, calendar);
  assert.equal(localCalendar.status, 200);
  assert.equal(localCalendar.data.owner, 'Alice');
  assert.equal(localCalendar.data.source, 'demo_workspace_calendar');
  assert.deepEqual(localCalendar.data.entries, app.collaboration.get(owner.workspaceId).profiles.Alice.calendar
    .map(({ day, time, status }) => ({ day, time, status })));
  const workspace = app.collaboration.get(owner.workspaceId);
  const ledger = app.collaboration.ledger(workspace, 'Alice');
  const review = ledger.request({ taskId: 'old-task', projectId: workspace.projectId, action: 'peer.send', resourceId: 'draft:example',
    resourceVersion: '1', resourceClass: 'private', recipient: 'Bob', purpose: 'academic_coordination',
    fields: ['summary'], values: { summary: 'PRIVATE_APPROVAL_EXACT_PAYLOAD' } });
  const { grant } = ledger.decide(review.id, approvalInput(review));
  const before = ledger.list();
  const readPermissions = { ...payload, name: 'owner_authorization_list', arguments: {} };
  assert.match(run.instructions, /owner_authorization_list/);
  assert.equal((await call(callback, owner.token, readPermissions)).status, 401);
  assert.equal((await call(callback, keys.Bob, readPermissions)).data.error.code, 'CHAT_AGENT_SCOPE');
  assert.equal((await call(callback, keys.Alice, { ...readPermissions, arguments: { owner: 'Bob' } })).status, 422);
  const permissions = await call(callback, keys.Alice, readPermissions);
  assert.equal(permissions.status, 200);
  assert.equal(permissions.data.owner, 'Alice');
  assert.equal(permissions.data.source, 'owner_authorization_ledger');
  assert.deepEqual(permissions.data.grants.find(item => item.id === grant.id)?.intent.fields, ['summary']);
  assert.doesNotMatch(JSON.stringify(permissions.data), /PRIVATE_APPROVAL_EXACT_PAYLOAD|standing:Bob/);
  assert.deepEqual(ledger.list(), before);
  assert.equal(app.collaboration.get(owner.workspaceId).tasks.length, 0);
  assert.equal((await call(callback, keys.Alice, { ...payload, runId: 'run_stale' })).data.error.code, 'CHAT_AGENT_SCOPE');
  assert.equal((await call(callback, keys.Alice, { ...payload, arguments: { ...payload.arguments, sender: 'Bob' } })).status, 422);
  const admitted = await call(callback, keys.Alice, payload);
  assert.equal(admitted.status, 200);
  assert.equal(admitted.data.durationMinutes, 60);
  assert.equal(admitted.data.timeWindow.startDate, '2026-11-23');
  assert.equal((await call(callback, keys.Alice, payload)).data.taskId, admitted.data.taskId);
  const child = { ...payload, sessionId: '20261126_164400_fixture' };
  assert.equal((await call(callback, keys.Alice, child)).data.error.code, 'CHAT_RUN_NOT_READY');
  run.onObserved({ runId: payload.runId, sessionId: child.sessionId });
  assert.equal((await call(callback, keys.Alice, child)).data.taskId, admitted.data.taskId);
  assert.equal((await call(callback, keys.Alice, { ...payload, sessionId: 'different_session' })).data.error.code, 'CHAT_AGENT_SCOPE');
  assert.equal((await call(callback, keys.Alice, { ...payload, arguments: { ...payload.arguments, durationMinutes: 90 } })).status, 409);
  const state = (await call(`${path}/audience`, owner.token)).data;
  assert.equal(state.tasks.length, 1);
  assert.deepEqual(state.tasks[0].origin, { kind: 'agent', role: 'Alice' });
  const bobView = app.collaboration.view(app.collaboration.get(owner.workspaceId), 'Bob');
  const received = bobView.activity.find(event => event.name === 'collaboration_request' && event.direction === 'incoming');
  assert.equal(received.from, 'Alice');
  assert(!JSON.stringify(bobView).includes('Owner-only note'));
  await call(`${path}/end`, owner.token, {});
  assert.equal((await call(callback, keys.Alice, payload)).data.error.code, 'CHAT_AGENT_SCOPE');
});

test('ordinary chat admits a typed capability inquiry with an authenticated sender and no forwarded owner text', async t => {
  const keys = { Alice: 'alice-explorer-inquiry-fixture-token', Bob: 'bob-explorer-inquiry-fixture-token' };
  const { promise: ready, resolve: started } = Promise.withResolvers();
  const { app, call } = await fixture(t, {
    researchChatAgentCredentials: keys,
    researchNative: { async run({ signal }) {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { status: 'completed' };
    } },
    researchChatNative: { async run(run) {
      run.onAdmitted('run_capability_fixture');
      started(run);
      await new Promise(resolve => run.signal.addEventListener('abort', resolve, { once: true }));
      return 'Stopped';
    } }
  });
  const owner = (await call('/api/experience/workspaces', null, {})).data;
  const path = `/api/research/workspaces/${owner.workspaceId}`;
  assert.equal((await call(`${path}/chat`, owner.token, { text: '问下 Bob 它能配合你什么事情。私有备注 OWNER_ONLY。', locale: 'zh' })).status, 202);
  const run = await ready;
  assert.match(run.instructions, /Use collaboration_request to contact the paired agent/);
  assert.match(run.instructions, /capabilities only if the capability catalog itself is the requested result/);
  const callback = '/api/research/chat-agent-tools';
  const inquiry = { sessionId: run.sessionId, runId: 'run_capability_fixture', name: 'collaboration_request',
    arguments: { recipient: 'Bob', objective: 'Ask for capabilities. MODEL_ONLY.', outcome: 'capabilities' } };
  assert.equal((await call(callback, owner.token, inquiry)).status, 401);
  assert.equal((await call(callback, keys.Bob, inquiry)).status, 409);
  assert.equal((await call(callback, keys.Alice, { ...inquiry, arguments: { ...inquiry.arguments, durationMinutes: 30 } })).status, 422);
  assert.equal((await call(callback, keys.Alice, { ...inquiry, arguments: { ...inquiry.arguments, topic: 'availability' } })).status, 422);
  const admitted = await call(callback, keys.Alice, inquiry);
  assert.equal(admitted.status, 200);
  assert.equal(admitted.data.replyIn, 'owner_conversation');
  assert.equal((await call(callback, keys.Alice, inquiry)).data.taskId, admitted.data.taskId);
  const legacy = { ...inquiry, name: 'peer_inquiry', arguments: { recipient: 'Bob', topic: 'capabilities' } };
  assert.equal((await call(callback, keys.Alice, legacy)).data.taskId, admitted.data.taskId);
  const workspace = app.collaboration.get(owner.workspaceId);
  assert.equal(workspace.tasks.length, 1);
  assert.equal(workspace.tasks[0].type, 'capability_inquiry');
  assert.doesNotMatch(JSON.stringify(app.collaboration.view(workspace, 'Bob')), /OWNER_ONLY|MODEL_ONLY/);
  assert.equal((await call(`${path}/end`, owner.token, {})).status, 200);
});

test('audience projection keeps Bob authority and private facts behind the owner boundary, and uses verified receipts', async t => {
  const { app, call } = await fixture(t, { openControls: true });
  const created = await call('/api/experience/workspaces', null, {});
  assert.equal(created.status, 201);
  const { workspaceId, token: alice } = created.data;
  const root = `/api/research/workspaces/${workspaceId}`;
  const observer = `${root}/audience`;
  const claim = `/api/experience/workspaces/${workspaceId}/bob`;
  assert.equal((await call(observer)).status, 401);
  assert.equal((await call(claim, alice, {})).status, 401);
  assert.equal((await call(`/api/admin/research/workspaces/${workspaceId}/claim/Bob`, null, {})).status, 401);
  const operator = (await call('/api/admin/login', null, { pin: 'research-http-test-pin' })).data.token;
  const bob = (await call(claim, operator, {})).data.token;
  const bobOwner = (await call(observer, bob)).data;
  const aliceOwner = (await call(observer, alice)).data;
  const privateStudy = bobOwner.agents.Bob.knowledge.nodes.find(node => node.id === 'bob:observation');
  const projectedStudy = aliceOwner.agents.Bob.knowledge.nodes.find(node => node.id === privateStudy.id);
  assert.equal(projectedStudy.sample, true);
  assert.equal(projectedStudy.properties, undefined);
  assert.equal(projectedStudy.source, undefined);
  assert.equal(aliceOwner.ownerState.owner, 'Alice');
  assert.ok(bobOwner.agents.Bob.skills.some(skill => skill.id === 'synthesize-findings'));
  assert.ok(aliceOwner.agents.Alice.skills.some(skill => skill.id === 'semantic-review'));
  assert.ok(!aliceOwner.agents.Alice.skills.some(skill => skill.id === 'synthesize-findings'));
  assert.equal((await call(`${root}/tasks`, alice, { type: 'schedule' })).status, 201);
  const live = (await call(observer, alice)).data;
  const delivered = live.timeline.find(event => event.from === 'Bob' && event.receipt);
  assert.equal(delivered.receipt.status, 'received');
  assert.ok(live.agents.Alice.knowledge.nodes.some(node => node.id === delivered.graphNodeId && node.received));
  const w = app.collaboration.get(workspaceId);
  const ownerState = app.collaboration.view(w, 'Alice');
  ownerState.messages.find(message => message.id === delivered.graphNodeId).receipt.payloadHash = 'bad hash';
  const damaged = researchAudienceState(ownerState, app.collaboration.view(w, 'Bob'), { replay: true });
  assert.equal(damaged.ownerState, undefined);
  assert.ok(!damaged.agents.Alice.knowledge.nodes.some(node => node.id === delivered.graphNodeId));
  assert.ok(!damaged.timeline.some(event => event.graphNodeId === delivered.graphNodeId));
  assert.equal((await call(`${root}/end`, alice, {})).status, 200);
  assert.equal((await call(observer, alice)).status, 401);
  assert.equal((await call(observer, bob)).status, 401);
  assert.equal((await call(claim, operator, {})).status, 409);
});

test('research HTTP separates owner authority, operator access, peer knowledge and exact approvals', async t => {
  const { app, call } = await fixture(t);
  const catalog = await call('/api/research/catalog');
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.data.tasks, ['schedule', 'select_presentation', 'prepare_discussion']);
  assert.equal(catalog.data.profiles.Alice.ontology.version, '2.0.0');
  assert.equal(catalog.data.profiles.Bob.skillCount, 7);
  assert.equal(catalog.data.profiles.Alice.ontology.modules, undefined);
  assert.equal(catalog.data.profiles.Bob.ontology.modules, undefined);
  assert.ok(!JSON.stringify(catalog.data).includes('bob:Finding'));
  const created = await call('/api/research/workspaces', null, {});
  assert.equal(created.status, 201);
  assert.equal(created.data.state.peer.ontology, null);
  assert.deepEqual(created.data.state.peer.skills, []);
  assert.ok(created.data.state.profile.ontology.modules.some(m => m.id === 'alice:semantics'));
  const id = created.data.workspaceId, alice = created.data.token, root = `/api/research/workspaces/${id}`;
  assert.equal((await call(root)).status, 401);
  const admin = (await call('/api/admin/login', null, { pin: 'research-http-test-pin' })).data.token;
  assert.equal((await call(root, admin)).status, 401);
  const claim = `/api/admin/research/workspaces/${id}/claim/Bob`;
  assert.equal((await call(claim, alice, {})).status, 401);
  const bob = (await call(claim, admin, {})).data.token;
  assert.ok(bob);
  assert.equal((await call(`${root}/tasks`, bob, { type: 'schedule' })).status, 403);
  assert.equal((await call(`${root}/tasks`, alice, { type: 'schedule' }, { Origin: 'https://outside.invalid' })).status, 403);
  const start = await call(`${root}/tasks`, alice, { type: 'prepare_discussion' });
  assert.equal(start.status, 201);
  const request = start.data.authorizations.requests.find(r => r.status === 'pending');
  assert.equal(request.intent.action, 'peer.send');
  const decisionURL = `${root}/decisions/${request.id}`;
  assert.equal((await call(decisionURL, admin, approvalInput(request))).status, 401);
  assert.equal((await call(decisionURL, bob, approvalInput(request))).status, 404);
  assert.equal((await call(decisionURL, alice, { ...approvalInput(request), expectedPayloadHash: 'changed' })).status, 409);
  const before = await call(root, bob);
  assert.equal(before.data.owner, 'Bob');
  assert.ok(!before.data.messages.some(m => m.resourceId === 'alice:research-brief'));
  assert.ok(!JSON.stringify(before.data).includes('0.82'));
  const approved = await call(decisionURL, alice, approvalInput(request, 'allow', ['summary']));
  assert.equal(approved.status, 200);
  const after = await call(root, bob);
  const received = after.data.messages.find(m => m.resourceId === 'alice:research-brief');
  assert.deepEqual(Object.keys(received.payload), ['summary']);
  assert.equal(received.receipt.status, 'received');
  assert.equal((await call(decisionURL, alice, approvalInput(request))).status, 409);
  const booking = approved.data.authorizations.requests.find(r => r.status === 'pending');
  assert.equal(booking.intent.action, 'reservation.submit');
  assert.equal((await call(`${root}/decisions/${booking.id}`, bob, approvalInput(booking))).status, 404);
  const denied = await call(`${root}/decisions/${booking.id}`, alice, approvalInput(booking, 'deny'));
  assert.equal(denied.status, 200);
  assert.equal(denied.data.tasks.at(-1).result.outcome, 'prepared_not_submitted');
  assert.equal(app.collaboration.get(id).reservations.length, 0);
  const aliceQuery = await call(`${root}/query`, alice, { ids: ['alice:claim'], hops: 2 });
  assert.ok(aliceQuery.data.nodes.some(n => n.id === 'alice:claim'));
  const bobQuery = await call(`${root}/query`, bob, { ids: ['alice:claim'], hops: 2 });
  assert.equal(bobQuery.data.nodes.length, 0);
  const other = await call('/api/research/workspaces', null, {});
  assert.equal((await call(`/api/research/workspaces/${other.data.workspaceId}`, alice)).status, 401);
});

test('native gateway derives role from its credential and cannot sign owner decisions or change assignments', async t => {
  const keys = { Alice: 'alice-agent-key-for-http-fixture-12345', Bob: 'bob-agent-key-for-http-fixture-1234567' };
  const { app, call } = await fixture(t, { researchAgentTokens: keys });
  const created = (await call('/api/research/workspaces', null, {})).data;
  const state = (await call(`/api/research/workspaces/${created.workspaceId}/tasks`, created.token, { type: 'prepare_discussion' })).data;
  const taskId = state.tasks.at(-1).id;
  const assignment = { assignmentId: 'fixture-assignment', workspaceId: created.workspaceId, taskId, role: 'Alice', toolBudget: 10 };
  app.collaboration.assignments.set('Alice', assignment);
  assert.equal((await call('/api/research/agent-context', created.token)).status, 401);
  assert.equal((await call('/api/research/agent-context', keys.Alice)).data.role, 'Alice');
  assert.equal((await call('/api/research/agent-context', keys.Bob)).status, 409);
  assert.equal((await call('/api/research/agent-tools', keys.Alice, { assignmentId: 'stale', name: 'knowledge_search', arguments: {} })).status, 409);
  const own = await call('/api/research/agent-tools', keys.Alice, { assignmentId: assignment.assignmentId, name: 'knowledge_search', role: 'Bob', arguments: { role: 'Bob', ids: ['alice:claim'] } });
  assert.equal(own.status, 200);
  assert.equal(own.data.owner, 'Alice');
  assert.ok(own.data.nodes.some(n => n.id === 'alice:claim'));
  const request = state.authorizations.requests.find(r => r.status === 'pending');
  assert.equal((await call(`/api/research/workspaces/${created.workspaceId}/decisions/${request.id}`, keys.Alice, approvalInput(request))).status, 401);
  assert.equal((await call('/api/research/agent-tools', keys.Alice, { assignmentId: assignment.assignmentId, name: 'authorization_decide', arguments: { decision: 'allow', requestId: request.id } })).status, 404);
  assert.equal(app.collaboration.ledger(app.collaboration.get(created.workspaceId), 'Alice').pendingRequests().length, 1);
});

test('private research goals, candidate rule confirmation and ending identities preserve HTTP owner boundaries', async t => {
  const invocations = [];
  const { app, call } = await fixture(t, { researchNative: { run: async value => { invocations.push(value); return { status: 'completed' }; } } });
  const created = (await call('/api/research/workspaces', null, {})).data;
  const id = created.workspaceId, alice = created.token, root = `/api/research/workspaces/${id}`;
  const admin = (await call('/api/admin/login', null, { pin: 'research-http-test-pin' })).data.token;
  const bob = (await call(`/api/admin/research/workspaces/${id}/claim/Bob`, admin, {})).data.token;
  const started = await call(`${root}/research-task`, bob, { goal: 'PRIVATE-BOB-OWNER-GOAL: 以后允许向 Alice 分享我指定的研究简报，先请我确认规则。' });
  assert.equal(started.status, 201);
  const taskId = started.data.tasks.at(-1).id;
  assert.equal(started.data.owner, 'Bob');
  assert.ok(!JSON.stringify((await call(root, alice)).data).includes('PRIVATE-BOB-OWNER-GOAL'));
  assert.equal((await call(`${root}/tasks/${taskId}/resume`, alice, {})).status, 403);
  const w = app.collaboration.get(id), ledger = app.collaboration.ledger(w, 'Bob');
  const candidate = await app.collaboration.tool(id, taskId, 'Bob', 'authorization_propose_policy', { effect: 'allow', actions: ['peer.send'], resources: ['bob:research-brief'], recipients: ['Alice'], purposes: ['academic_coordination'] });
  const beforePolicies = ledger.list().policies.length;
  const route = `${root}/policy-candidates/${candidate.id}/decision`;
  assert.equal((await call(route, admin, { decision: 'allow', expectedHash: candidate.hash })).status, 401);
  assert.equal((await call(route, alice, { decision: 'allow', expectedHash: candidate.hash })).status, 409);
  assert.equal((await call(route, bob, { decision: 'allow', expectedHash: 'changed' })).status, 409);
  assert.equal(ledger.list().policies.length, beforePolicies);
  assert.equal((await call(route, bob, { decision: 'allow', expectedHash: candidate.hash })).status, 200);
  assert.equal(ledger.list().policies.length, beforePolicies + 1);
  assert.equal((await call(route, bob, { decision: 'allow', expectedHash: candidate.hash })).status, 409);
  assert.ok(invocations.length > 0);
  assert.ok(invocations.every(value => value.role === 'Bob'));
  assert.equal((await call(`${root}/end`, bob, {})).status, 403);
  assert.equal((await call(`${root}/end`, alice, {})).status, 200);
  assert.equal((await call(`${root}/tasks`, alice, { type: 'schedule' })).status, 409);
  assert.equal((await call(`${root}/research-task`, bob, { goal: 'A new goal after end.' })).status, 409);
  assert.equal((await call(`${root}/tasks/${taskId}/resume`, bob, {})).status, 409);
  assert.equal((await call(root, bob)).status, 200);
});
