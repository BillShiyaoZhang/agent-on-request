import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoServer } from '../src/server.mjs';
import { researchAudienceState } from '../src/research-audience.mjs';
import { normalizeResearchTimeWindow, resolveChatScheduleWindow } from '../src/research-schedule.mjs';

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
  const stopped = Promise.withResolvers();
  const { app, call } = await fixture(t, {
    openControls: true, researchChatAgentCredentials: keys, codexLunaAvailable: true,
    researchNative: { async run() { return { status: 'completed' }; } },
    researchChatNative: { async run(context) {
      started(context);
      await new Promise(resolve => context.signal.addEventListener('abort', resolve, { once: true }));
      return 'Stopped';
    }, async stop() { stopped.resolve(); } }
  });
  const owner = (await call('/api/experience/workspaces', null, {})).data;
  const path = `/api/research/workspaces/${owner.workspaceId}`;
  const independent = (await call('/api/experience/workspaces', null, {})).data;
  const bob = await app.collaboration.claimOwner(owner.workspaceId, 'Bob');
  assert.deepEqual((await call('/api/research/catalog')).data.models.map(({ id, available }) => [id, available]),
    [['minimax', true], ['codex-luna', true]]);
  assert.equal((await call(`${path}/audience`, owner.token)).data.model, 'minimax');
  assert.equal((await call(`${path}/model`, bob.token, { model: 'codex-luna' })).status, 403);
  assert.equal((await call(`${path}/model`, owner.token, { model: 'codex-luna' })).data.model, 'codex-luna');
  assert.equal((await call(`/api/research/workspaces/${independent.workspaceId}/audience`, independent.token)).data.model, 'minimax');
  const command = 'Ask Bob to find a one-hour discussion this week. Owner-only note: do not share my draft.';
  const origin = { kind: 'agent', role: 'Alice', requestId: 'forged' };
  assert.equal((await call(`${path}/tasks`, owner.token, { type: 'schedule', origin })).status, 422);
  assert.equal((await call(`${path}/chat`, owner.token, { text: command, locale: 'en', requestId: 'owner-message' })).status, 202);
  const run = await explorer;
  assert.equal(run.modelId, 'codex-luna');
  assert.equal((await call(`${path}/model`, owner.token, { model: 'minimax' })).data.error.code, 'RESEARCH_MODEL_BUSY');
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
  const status = { ...payload, name: 'collaboration_status', arguments: {} };
  const child = { ...status, sessionId: '20261126_164400_fixture' };
  assert.equal((await call(callback, keys.Alice, child)).data.error.code, 'CHAT_RUN_NOT_READY');
  run.onObserved({ runId: payload.runId, sessionId: child.sessionId });
  assert.deepEqual((await call(callback, keys.Alice, child)).data, { task: null });
  assert.equal((await call(callback, keys.Alice, { ...child, arguments: { owner: 'Bob' } })).status, 422);
  assert.equal((await call(callback, keys.Alice, { ...status, sessionId: 'different_session' })).data.error.code, 'CHAT_AGENT_SCOPE');
  const admitted = await call(callback, keys.Alice, { ...payload, sessionId: child.sessionId });
  assert.equal(admitted.status, 200);
  assert.equal(admitted.data.durationMinutes, 60);
  await stopped.promise;
  assert.equal((await call(callback, keys.Alice, payload)).data.error.code, 'CHAT_AGENT_SCOPE');
  const chat = (await call(`${path}/chat`, owner.token)).data;
  assert.equal(chat.status, 'idle');
  const now = Date.parse(chat.messages.find(message => message.id === 'owner-message:user').at);
  assert.deepEqual(admitted.data.timeWindow, normalizeResearchTimeWindow({ relativeWeek: 'this_week' }, { now }));
  assert.equal(chat.messages.at(-1).phase, 'accepted');
  assert.equal(chat.messages.at(-1).taskId, admitted.data.taskId);
  const state = (await call(`${path}/audience`, owner.token)).data;
  assert.equal(state.tasks.length, 1);
  assert.deepEqual(state.tasks[0].origin, { kind: 'agent', role: 'Alice' });
  assert.equal(state.tasks[0].modelId, 'codex-luna');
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
  const chat = (await call(`${path}/chat`, owner.token)).data;
  assert.equal(chat.status, 'idle');
  assert.equal(chat.messages.at(-1).taskId, admitted.data.taskId);
  const workspace = app.collaboration.get(owner.workspaceId);
  assert.equal(workspace.tasks.length, 1);
  assert.equal(workspace.tasks[0].type, 'capability_inquiry');
  assert.doesNotMatch(JSON.stringify(app.collaboration.view(workspace, 'Bob')), /OWNER_ONLY|MODEL_ONLY/);
  assert.equal((await call(`${path}/end`, owner.token, {})).status, 200);
});

test('chat acknowledges a schedule, continues the same task and publishes its verified result to the original turn', async t => {
  const keys = { Alice: 'explorer-alice-schedule-chat-fixture', Bob: 'explorer-bob-schedule-chat-fixture' };
  const explorer = Promise.withResolvers();
  let explorerRuns = 0;
  const { app, call } = await fixture(t, {
    researchChatAgentCredentials: keys,
    researchNative: { async run({ signal }) {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { status: 'completed' };
    } },
    researchChatNative: { async run(run) {
      explorerRuns++;
      run.onAdmitted('run_schedule_chat_fixture');
      explorer.resolve(run);
      if (!run.signal.aborted) await new Promise(resolve => run.signal.addEventListener('abort', resolve, { once: true }));
      return 'This is not a verified collaboration result';
    } }
  });
  const { workspaceId, token } = (await call('/api/experience/workspaces', null, {})).data;
  const path = `/api/research/workspaces/${workspaceId}`;
  const send = (text, requestId) => call(`${path}/chat`, token, { text, requestId, locale: 'zh' });
  const ownerRequest = 'Find a 30-minute slot that works for both of us and arrange a research discussion with Bob.';
  assert.equal((await send(ownerRequest, 'initial-schedule')).status, 202);
  const run = await explorer.promise;
  const start = await call('/api/research/chat-agent-tools', keys.Alice, {
    sessionId: run.sessionId, runId: 'run_schedule_chat_fixture', name: 'collaboration_request',
    arguments: { recipient: 'Bob', objective: 'Find a common 30-minute interval this week', outcome: 'shared_time', durationMinutes: 30,
      timeWindow: { relativeWeek: 'this_week' } },
  });
  assert.equal(start.status, 200);
  const taskId = start.data.taskId;
  const chat = async () => (await call(`${path}/chat`, token)).data;
  const accepted = await chat();
  assert.equal(accepted.status, 'idle');
  assert.equal(accepted.messages.at(-1).taskId, taskId);
  assert.equal(accepted.messages.at(-1).phase, 'accepted');
  assert.ok(accepted.messages.at(-1).initialRequestId);
  const now = Date.parse(accepted.messages.find(message => message.id === 'initial-schedule:user').at);
  assert.deepEqual(start.data.timeWindow, resolveChatScheduleWindow(ownerRequest, undefined, { now }));
  assert.ok(start.data.timeWindow.endDate > normalizeResearchTimeWindow({ relativeWeek: 'this_week' }, { now }).endDate);

  const followup = await send('继续', 'continue-schedule');
  assert.equal(followup.status, 202);
  assert.equal(followup.data.status, 'idle');
  assert.equal(followup.data.messages.at(-1).phase, 'progress');
  assert.equal(followup.data.messages.at(-1).taskId, taskId);
  assert.equal((await send('继续', 'continue-schedule')).data.messages.length, followup.data.messages.length);
  assert.equal(explorerRuns, 1);
  const workspace = app.collaboration.get(workspaceId);
  assert.equal(workspace.tasks.length, 1);

  const tool = (role, name, args) => app.collaboration.tool(workspaceId, taskId, role, name, args);
  for (const role of ['Alice', 'Bob']) await tool(role, 'peer_send', { resourceId: 'availability', fields: ['slots'] });
  const { resultContract } = await tool('Alice', 'task_status', {});
  const [candidate] = resultContract.candidates;
  assert.ok(candidate.date);
  await tool('Alice', 'task_checkpoint', { status: 'complete', candidate });
  const final = await chat();
  const result = final.messages.find(message => message.phase === 'result');
  assert.equal(result.taskId, taskId);
  assert.equal(result.requestId, 'initial-schedule');
  assert.equal(result.result.outcome, 'common_time_found');
  assert.deepEqual(result.result.meeting, candidate);
  assert.deepEqual(result.result.receipts, workspace.tasks[0].result.receipts);
  assert.equal(final.error, undefined);
  assert.deepEqual((await chat()).messages, final.messages);
  const queried = await send('继续', 'continue-after-result');
  assert.equal(queried.data.messages.at(-1).taskId, taskId);
  assert.equal(queried.data.messages.at(-1).phase, 'result');
  await call(`${path}/end`, token, {});
});

test('Bob’s active owner conversation searches its own bounded graph and only signed received evidence', async t => {
  const keys = { Alice: 'explorer-alice-http-knowledge-token', Bob: 'explorer-bob-http-knowledge-token' };
  const waiting = Object.fromEntries(['Alice', 'Bob'].map(role => [role, Promise.withResolvers()]));
  const { app, call } = await fixture(t, {
    researchChatAgentCredentials: keys,
    researchNative: { async run() { return { status: 'completed' }; } },
    researchChatNative: { async run(context) {
      const runId = `run_knowledge_${context.role}`;
      context.onAdmitted(runId);
      waiting[context.role].resolve({ ...context, runId });
      if (!context.signal.aborted) await new Promise(resolve => context.signal.addEventListener('abort', resolve, { once: true }));
      return 'Stopped';
    } }
  });
  const { workspaceId, token: alice } = (await call('/api/experience/workspaces', null, {})).data;
  const path = `/api/research/workspaces/${workspaceId}`;
  const operator = (await call('/api/admin/login', null, { pin: 'research-http-test-pin' })).data.token;
  const bob = (await call(`/api/experience/workspaces/${workspaceId}/bob`, operator, {})).data.token;
  assert.equal((await call(`${path}/tasks`, alice, { type: 'schedule' })).status, 201);
  const workspace = app.collaboration.get(workspaceId);
  const delivered = workspace.messages.find(message => message.to === 'Bob');
  assert(delivered?.signature && delivered.receipt?.signature);
  const falseId = 'op:fake-delivery';
  workspace.messages.push({ ...delivered, id: falseId, receipt: { ...delivered.receipt, operationId: falseId } });
  assert.equal((await call(`${path}/chat`, bob, { text: 'What do we know?' })).status, 202);
  assert.equal((await call(`${path}/chat`, alice, { text: 'Help with my work.' })).status, 202);
  const privateRun = await waiting.Bob.promise, peerRun = await waiting.Alice.promise;
  assert.match(privateRun.instructions, /owner_knowledge_search/);
  assert.doesNotMatch(privateRun.instructions, /knowledge:|received:|bob:observation"/);
  assert.doesNotMatch(peerRun.instructions, /owner_knowledge_search|bob:trip-suzhou|Suzhou work trip/);
  assert.match(privateRun.instructions, /You are Bob, the assistant for your workspace owner \(owner:Bob\)\./);
  assert.match(privateRun.instructions, /Alice is the paired assistant for the peer workspace owner \(owner:Alice\)\./);
  assert.match(peerRun.instructions, /You are Alice, the assistant for your workspace owner \(owner:Alice\)\./);
  assert.match(peerRun.instructions, /Bob is the paired assistant for the peer workspace owner \(owner:Bob\)\./);
  assert.match(peerRun.instructions, /authenticated incoming user message from owner:Alice addressed to Alice/);
  const received = JSON.parse(peerRun.instructions.split('\n').find(line => line.startsWith('received: ')).slice('received: '.length));
  assert.ok(received.length > 0);
  assert.ok(received.every(message => message.source === 'agent' && message.direction === 'incoming' && message.from === 'Bob' && message.to === 'Alice'));
  assert.equal((await call(`${path}/audience`, keys.Alice)).status, 401);
  assert.equal((await call(`${path}/audience`, keys.Bob)).status, 401);
  const callback = '/api/research/chat-agent-tools';
  const search = ({ runId, sessionId }, args) => ({ runId, sessionId, name: 'owner_knowledge_search', arguments: args });
  const exact = { ids: ['bob:observation'], hops: 0 };
  assert.equal((await call(callback, bob, search(privateRun, exact))).status, 401);
  assert.equal((await call(callback, keys.Alice, search(privateRun, exact))).data.error.code, 'CHAT_AGENT_SCOPE');
  assert.equal((await call(callback, keys.Alice, search(peerRun, exact))).data.error.code, 'CHAT_KNOWLEDGE_SCOPE');
  for (const invalid of ([{}, { query: ' ' }, { ids: ['bob:self', 'bob:self'] }, { ...exact, role: 'Alice' }, { ...exact, workspaceId: 'other' },
    { ...exact, hops: 3 }, { ...exact, limit: 25 }, { query: 'a'.repeat(201) }])) {
    assert.equal((await call(callback, keys.Bob, search(privateRun, invalid))).data.error.code, 'CHAT_KNOWLEDGE_INPUT');
  }
  const hit = (await call(callback, keys.Bob, search(privateRun, exact))).data;
  assert.equal(hit.owner, 'Bob');
  assert.deepEqual(hit.matchedIds, exact.ids);
  assert.equal(hit.nodes[0].id, exact.ids[0]);
  assert.ok(hit.nodes[0].source);
  assert.deepEqual(hit.edges, []);
  const linked = (await call(callback, keys.Bob, search(privateRun, { ...exact, hops: 2, limit: 2 }))).data;
  assert.equal(linked.nodes.length, 2);
  assert.ok(linked.edges.length);
  assert.equal(linked.truncated, true);
  const evidence = (await call(callback, keys.Bob, search(privateRun, { ids: [delivered.id, falseId, 'alice:claim'], hops: 0 }))).data;
  assert.deepEqual(evidence.matchedIds, [delivered.id]);
  assert.deepEqual(evidence.nodes[0].properties, delivered.payload);
  assert.equal(evidence.nodes[0].source.operationId, delivered.id);
  assert.deepEqual(Object.keys(evidence).sort(), ['edges', 'matchedIds', 'nodes', 'ontologyVersion', 'owner', 'truncated']);
  const large = { ...hit.nodes[0], id: 'bob:large-test-record', properties: { observation: '证'.repeat(8000) } };
  workspace.profiles.Bob.knowledge.nodes.push(large);
  const bounded = (await call(callback, keys.Bob, search(privateRun, { ids: [large.id], hops: 0 }))).data;
  assert.deepEqual(bounded.matchedIds, [large.id]);
  assert.equal(bounded.nodes[0].propertiesOmitted, true);
  assert.equal(bounded.nodes[0].source, large.source);
  assert.equal(bounded.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) < 24 * 1024);
  workspace.profiles.Bob.knowledge.nodes.pop();
  assert.equal(workspace.tasks.length, 1);
  await call(`${path}/end`, alice, {});
  assert.equal((await call(callback, keys.Bob, search(privateRun, exact))).data.error.code, 'CHAT_AGENT_SCOPE');
});

test('the exhibit displays Bob’s reviewed synthetic graph while owner access, agent knowledge and receipts remain scoped', async t => {
  const researchAgentTokens = { Alice: 'research-alice-http-audience-token', Bob: 'research-bob-http-audience-token' };
  const { app, call } = await fixture(t, { openControls: true, researchAgentTokens });
  const created = await call('/api/experience/workspaces', null, {});
  assert.equal(created.status, 201);
  const { workspaceId, token: alice } = created.data;
  const root = `/api/research/workspaces/${workspaceId}`;
  const observer = `${root}/audience`;
  const claim = `/api/experience/workspaces/${workspaceId}/bob`;
  assert.equal((await call(observer)).status, 401);
  assert.equal((await call(observer, researchAgentTokens.Alice)).status, 401);
  assert.equal((await call(observer, researchAgentTokens.Bob)).status, 401);
  assert.equal((await call(claim, alice, {})).status, 401);
  assert.equal((await call(claim, researchAgentTokens.Alice, {})).status, 401);
  assert.equal((await call(`/api/admin/research/workspaces/${workspaceId}/claim/Bob`, null, {})).status, 401);
  const w = app.collaboration.get(workspaceId);
  const revisedTrip = w.profiles.Bob.knowledge.nodes.find(node => node.id === 'bob:trip-suzhou');
  const reviewedGraph = structuredClone(w.profiles.Bob.knowledge);
  const reviewedTrip = structuredClone(revisedTrip);
  Object.assign(revisedTrip, { label: 'Runtime-only change', properties: { summary: 'BOB_RUNTIME_PRIVATE_DETAILS' },
    source: 'bob:runtime-only-source', version: '2' });
  const privateRecord = { ...revisedTrip, id: 'bob:runtime-only-fact', visibility: 'private' };
  w.profiles.Bob.knowledge.nodes.push(privateRecord);
  const operator = (await call('/api/admin/login', null, { pin: 'research-http-test-pin' })).data.token;
  const bob = (await call(claim, operator, {})).data.token;
  const bobOwner = (await call(observer, bob)).data;
  const aliceOwner = (await call(observer, alice)).data;
  const demoGraph = aliceOwner.agents.Bob.knowledge;
  assert.equal(demoGraph.scope, 'demo-full');
  assert.deepEqual(demoGraph.nodes.map(node => node.id).sort(), reviewedGraph.nodes.map(node => node.id).sort());
  assert.deepEqual(demoGraph.edges.map(edge => edge.id).sort(), reviewedGraph.edges.map(edge => edge.id).sort());
  const projectedTrip = demoGraph.nodes.find(node => node.id === reviewedTrip.id);
  assert.equal(projectedTrip.sample, true);
  assert.equal(projectedTrip.label, reviewedTrip.label);
  assert.deepEqual(projectedTrip.properties, reviewedTrip.properties);
  assert.equal(projectedTrip.source, reviewedTrip.source);
  assert.doesNotMatch(JSON.stringify(demoGraph), /BOB_RUNTIME_PRIVATE_DETAILS|bob:runtime-only-fact|bob:runtime-only-source/);
  const ownerGraph = bobOwner.agents.Bob.knowledge;
  assert.equal(ownerGraph.scope, 'owner');
  assert.deepEqual(ownerGraph.nodes.find(node => node.id === revisedTrip.id), revisedTrip);
  assert.deepEqual(ownerGraph.nodes.find(node => node.id === privateRecord.id), privateRecord);
  assert.equal(aliceOwner.ownerState.owner, 'Alice');
  const aliceWorkspace = await call(root, alice);
  assert.equal(aliceWorkspace.status, 200);
  assert.equal(aliceWorkspace.data.profile.role, 'Alice');
  assert.doesNotMatch(JSON.stringify(aliceWorkspace.data), /bob:trip-suzhou|bob:runtime-only-fact|BOB_RUNTIME_PRIVATE_DETAILS/);
  const query = await call(`${root}/query`, alice, { ids: [reviewedTrip.id, privateRecord.id], hops: 0 });
  assert.equal(query.status, 200);
  assert.equal(query.data.owner, 'Alice');
  assert.deepEqual(query.data.nodes, []);
  assert.ok(bobOwner.agents.Bob.skills.some(skill => skill.id === 'synthesize-findings'));
  assert.ok(aliceOwner.agents.Alice.skills.some(skill => skill.id === 'semantic-review'));
  assert.ok(!aliceOwner.agents.Alice.skills.some(skill => skill.id === 'synthesize-findings'));
  assert.equal((await call(`${root}/tasks`, alice, { type: 'schedule' })).status, 201);
  const live = (await call(observer, alice)).data;
  const delivered = live.timeline.find(event => event.from === 'Bob' && event.receipt);
  assert.equal(delivered.receipt.status, 'received');
  assert.ok(live.agents.Alice.knowledge.nodes.some(node => node.id === delivered.graphNodeId && node.received));
  const ownerState = app.collaboration.view(w, 'Alice');
  ownerState.messages.find(message => message.id === delivered.graphNodeId).receipt.payloadHash = 'bad hash';
  const damaged = researchAudienceState(ownerState, app.collaboration.view(w, 'Bob'), { replay: true });
  assert.equal(damaged.ownerState, undefined);
  assert.equal(damaged.agents.Bob.knowledge.scope, 'demo-and-received');
  assert.doesNotMatch(JSON.stringify(damaged.agents.Bob.knowledge), /bob:trip-suzhou|bob:runtime-only-fact/);
  const replayStudy = damaged.agents.Bob.knowledge.nodes.find(node => node.id === 'bob:observation');
  assert.equal(replayStudy.sample, true);
  assert.equal(replayStudy.properties, undefined);
  assert.equal(replayStudy.source, undefined);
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
  assert.equal(catalog.data.profiles.Bob.skillCount, 10);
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
