import test from 'node:test';
import assert from 'node:assert/strict';
import { describeActivity, describeAgentState, workspaceInventory } from '../public/research-conversation.js';
import { agentPanel, sharedFacilities, skillFacilities, strings, timeline } from '../public/experience-view.js';
import { researchConference, researchProfile, researchWorkspaceManifest } from '../src/research-profiles.mjs';
import { ResearchEngine } from '../src/research-engine.mjs';
import { researchAudienceState } from '../src/research-audience.mjs';
import { hashPayload } from '../src/runtime-helpers.mjs';

const currentTask = overrides => ({ id: 'task-current', type: 'prepare_discussion', status: 'running',
  checkpoints: {}, result: null, ...overrides });
const event = overrides => ({ id: 'event-current', taskId: 'task-current', role: 'Alice', kind: 'message',
  direction: 'outgoing', from: 'Alice', to: 'Bob', name: 'peer_send', status: 'received', sequence: 1,
  at: '2026-11-05T10:00:00.000Z', ...overrides });
const copy = result => `${result.title}\n${result.body}`;
const request = overrides => ({ id: 'request-current', status: 'pending', intent: {
  taskId: 'task-current', action: 'peer.send', recipient: 'Bob', resourceId: 'alice:research-brief',
  fields: ['summary'], ...overrides }, revision: 1 });
const pendingEvent = event({ kind: 'approval', name: 'authorization_request', direction: 'outgoing',
  from: 'Alice', to: 'owner:Alice', status: 'pending', requestId: 'request-current', details: request() });

test('the skills tab counts each rendered skill once, and tool counts stay separate', () => {
  const skills = researchProfile('Alice').skills.map(skill => ({ ...skill, enabled: skill.id !== 'semantic-review' }));
  const alice = { role: 'Alice', skills, capabilities: ['peer.send', 'authorization.check'], hermes: {
    skills: [...skills.map(({ id }) => ({ name: id })), { name: 'agent-collaboration' }, { name: 'workspace-evidence' }],
    toolsets: [{ name: 'agent-collaboration' }]
  } };
  const render = (agent, lang, replay = false) => agentPanel(agent, { owner: 'Alice', agents: { Alice: agent } },
    { tabs: { Alice: 'skills' }, replay }, strings(lang));
  const skillRows = html => html.match(/data-details="skill:Alice:[^"]+"/g) ?? [];
  for (const lang of ['zh', 'en']) {
    const html = render(alice, lang);
    const rows = skillRows(html);
    assert.equal(rows.length, 9);
    assert.equal(new Set(rows).size, 9);
    assert.match(html, /data-tab="skills"[^>]*>[^<]+ <small>9<\/small>/);
    assert.match(html, /data-details="skill:Alice:agent-collaboration"/);
    assert.match(html, /data-details="skill:Alice:workspace-evidence"/);
    assert.match(html, /已停用|Disabled/);
    assert.match(html, /find-overlap/);
    assert.match(html, /(?:Hermes 对话工具组|Hermes chat toolsets)<\/strong><span>1 /);
    assert.match(html, /(?:技能引用的工具|Tools referenced by skills)<\/strong><span>2 /);
    assert.doesNotMatch(html, /Hermes 日常能力|General Hermes capabilities|share-materials/);
  }
  const { hermes, ...offline } = alice;
  for (const html of [render(offline, 'en'), render(alice, 'en', true)]) {
    assert.equal(skillRows(html).length, 7);
    assert.match(html, /data-tab="skills"[^>]*>Skills <small>7<\/small>/);
    assert.doesNotMatch(html, /data-details="hermes:Alice"/);
  }
});

test('shared facilities list common skills, toolsets, and references once while retaining role details', () => {
  const profiles = {
    Alice: { module: 'alice:time', calendarLabel: researchProfile('Alice').skills.find(skill => skill.id === 'coordinate-calendar').label,
      toolsetDescription: 'Alice bridge', reference: 'alice.search' },
    Bob: { module: 'bob:time', calendarLabel: 'Coordinate academic calendars', toolsetDescription: 'Bob bridge', reference: 'bob.search' },
  };
  const agents = Object.fromEntries(Object.entries(profiles).map(([role, definition]) => [role, {
    role,
    skills: [{ id: 'coordinate-calendar', label: definition.calendarLabel, modules: [definition.module] }, { id: `${role}-only` },
      { id: 'optional', enabled: role === 'Alice' }],
    capabilities: ['peer.send', definition.reference],
    hermes: {
      skills: [{ name: 'coordinate-calendar' }, { name: 'workspace-evidence' }],
      toolsets: [{ name: 'collaboration-bridge', description: definition.toolsetDescription },
        { name: 'local-service', configured: role === 'Bob' }],
    },
  }]));
  const state = { owner: 'Bob', agents };
  const facilities = skillFacilities(state, false);
  const settings = { facilities, tabs: { Alice: 'skills', Bob: 'skills' } };
  for (const lang of ['zh', 'en']) {
    const i18n = strings(lang);
    const shared = sharedFacilities(facilities, i18n);
    assert.match(shared, /<h2[^>]*>(?:共享设施|Shared facilities)<\/h2>\s*<small>2 (?:项技能|skills)<\/small>/);
    assert.deepEqual(shared.match(/data-details="skill:shared:[^"]+"/g), [
      'data-details="skill:shared:coordinate-calendar"', 'data-details="skill:shared:workspace-evidence"',
    ]);
    assert.ok(shared.includes(`<summary><strong>${i18n.t('日历', 'Calendar')}</strong>`));
    assert.doesNotMatch(shared, /协调学术日程|Coordinate academic calendars/);
    assert.match(shared, /<strong>Alice<\/strong>[\s\S]*alice:time[\s\S]*<strong>Bob<\/strong>[\s\S]*bob:time/);
    assert.match(shared, /Hermes (?:对话工具组|chat toolsets)<\/strong><span>1 (?:组|group)<\/span>/);
    assert.match(shared, /Alice bridge[\s\S]*Bob bridge/);
    assert.match(shared, /(?:技能引用的工具|Tools referenced by skills)<\/strong><span>1 (?:项|tool)<\/span>/);
    assert.equal((shared.match(/peer\.send/g) ?? []).length, 1);
    assert.doesNotMatch(shared, /local-service|optional|alice\.search|bob\.search/);
    for (const role of Object.keys(profiles)) {
      const html = agentPanel(agents[role], state, settings, i18n);
      assert.match(html, new RegExp(`data-tab="skills"[^>]*title="2 (?:项 ${role} 专属技能|${role} role-specific skills)"[^>]*>[^<]+ <small>2<\\/small>`));
      assert.deepEqual(html.match(/data-details="skill:[^"]+"/g), [
        `data-details="skill:${role}:${role}-only"`, `data-details="skill:${role}:optional"`,
      ]);
      assert.match(html, /href="#shared-facilities"/);
      assert.match(html, /local-service/);
      assert.doesNotMatch(html, /collaboration-bridge|peer\.send/);
    }
  }

  const replay = skillFacilities(state, true);
  assert.deepEqual(replay.shared.skills.map(pair => pair.Alice.id), ['coordinate-calendar']);
  assert.equal(replay.shared.toolsets.length, 0);
  assert.equal(replay.shared.capabilities.length, 1);
  const { hermes, ...visibleAlice } = agents.Alice;
  const missingInventory = skillFacilities({ ...state, agents: { ...agents, Alice: visibleAlice } }, false);
  assert.deepEqual(missingInventory.shared.skills.map(pair => pair.Alice.id), ['coordinate-calendar']);
  assert.equal(missingInventory.shared.toolsets.length, 0);
  assert.equal(sharedFacilities(skillFacilities({ agents: { Bob: agents.Bob } }, false), strings('en')), '');
});

test('ontology and capability exchanges summarize only actual received definitions and skills', () => {
  const ontology = { owner: 'Alice', version: '2.0.0', modules: [{ name: '研究问题', concepts: [] }, { name: '语义模型', concepts: [] }] };
  const sent = event({ details: { resourceId: 'working-ontology', payload: { ontology }, receipt: { status: 'received' } } });
  const described = copy(describeActivity(sent));
  assert.match(described, /2/);
  assert.match(described, /2\.0\.0/);
  assert.match(described, /研究问题/);
  assert.match(described, /语义模型/);
  assert.doesNotMatch(described, /"modules"|"concepts"|已(?:完成|接受)对齐|建立共同本体/);
  const capabilities = event({ details: { resourceId: 'capabilities', payload: { skills: [{ id: 'alice:review', label: '语义审阅' }] }, receipt: { status: 'received' } } });
  const summary = copy(describeActivity(capabilities));
  assert.match(summary, /1/);
  assert.match(summary, /语义审阅/);
  assert.doesNotMatch(summary, /用户研究整理|"skills"|"id"/);
  const hidden = copy(describeActivity({ ...sent, redacted: true }));
  assert.doesNotMatch(hidden, /研究问题|语义模型|2\.0\.0/);
});

test('actual peer rejection does not invent a semantic failure or an oracle validity result', () => {
  const rejected = event({ name: 'alignment_accept', details: { status: 'rejected', reviewedBy: 'Bob', mappings: [{ source: 'alice:A', target: 'bob:B', relation: 'close' }] } });
  const summary = copy(describeActivity(rejected));
  assert.match(summary, /拒绝|未被接受/);
  assert.doesNotMatch(summary, /定义不一致|不满足当前定义|未通过.*检查|词面相似/);
  const proposed = copy(describeActivity({ ...rejected, name: 'alignment_propose', details: { mappings: [{ source: 'alice:A', target: 'bob:B', relation: 'exact', valid: false }] } }));
  assert.match(proposed, /仍需.*审阅/);
  assert.doesNotMatch(proposed, /未通过|无效|不能接受/);
});

test('workspace inventory presents only the authenticated owner’s immutable seed and runtime records', () => {
  const profile = researchProfile('Alice'), manifest = researchWorkspaceManifest('Alice');
  const state = { owner: 'Alice', workspaceId: 'experience-one', profile,
    workspace: { role: 'Alice', seed: profile.seed, manifest, seedPath: 'workspaces/alice', runtimePath: 'runs/experience-one/alice', nativeNamespace: 'urn:test:alice:experience-one:' },
    messages: [{ from: 'Alice', to: 'Bob' }, { from: 'Bob', to: 'Alice' }], artifacts: [{ owner: 'Alice' }, { owner: 'Bob' }] };
  const inventory = workspaceInventory(state);
  assert.equal(inventory.role, 'Alice');
  assert.equal(inventory.seedHash, profile.seed.hash);
  assert.equal(inventory.seedVersion, manifest.version);
  assert.equal(inventory.inboxCount, 1);
  assert.equal(inventory.outboxCount, 1);
  assert.equal(inventory.artifactCount, 1);
  assert.ok(inventory.files.some(file => file.path === 'ontology.json'));
  assert.ok(inventory.files.some(file => file.path.startsWith('skills/')));
  assert.equal(workspaceInventory({ ...state, workspace: { ...state.workspace, role: 'Bob' } }), null);
  assert.equal(workspaceInventory({ ...state, workspace: { ...state.workspace, manifest: researchWorkspaceManifest('Bob') } }), null);
  assert.equal(workspaceInventory({ ...state, workspace: { ...state.workspace, seedPath: 'workspaces/bob' } }), null);
  const injected = { ...state, workspace: { ...state.workspace, manifest: { ...manifest, files: { ...manifest.files, '../bob/private.json': { sha256: 'forged' } } } } };
  assert.ok(!workspaceInventory(injected).files.some(file => file.path.includes('bob')));
});

test('audience availability messages state actual time choices without a JSON payload', () => {
  const received = event({ role: 'Bob', direction: 'incoming', details: {
    resourceId: 'availability', fields: ['slots'], payload: { slots: [
      { day: 'Thu', time: '15:00–16:00', status: 'Free' },
      { day: 'Fri', time: '09:00–09:30', status: 'Free' },
    ] }, receipt: { status: 'received', operationId: 'op:availability' },
  } });
  const zh = copy(describeActivity(received, { lang: 'zh' }));
  assert.match(zh, /周四|星期四/);
  assert.match(zh, /周五|星期五/);
  assert.match(zh, /15:00[–—-]16:00/);
  assert.match(zh, /09:00[–—-]09:30/);
  assert.doesNotMatch(zh, /"slots"|"status"|\{"|\[\{/);
  assert.doesNotMatch(zh, /10:30|17:00/);
  const en = copy(describeActivity(received, { lang: 'en' }));
  assert.match(en, /Thu(?:rsday)?/i);
  assert.match(en, /15:00[–—-]16:00/);
});

test('presentation summaries resolve only the exchanged report IDs against the conference', () => {
  const conference = researchConference();
  const selected = event({ details: { resourceId: 'report-interests', payload: { reportIds: ['R1', 'R3'] },
    receipt: { status: 'received' } } });
  const text = copy(describeActivity(selected, { lang: 'zh', conference }));
  assert.ok(text.includes(conference.reports.find(report => report.id === 'R1').title));
  assert.ok(text.includes(conference.reports.find(report => report.id === 'R3').title));
  assert.ok(!text.includes(conference.reports.find(report => report.id === 'R2').title));
  assert.doesNotMatch(text, /"reportIds"|"payload"/);
  assert.doesNotMatch(text, /已共同(?:选定|选择)|双方已选/);
});

test('material summaries contain only delivered fields and never reconstruct redacted content', () => {
  const summary = '我们希望用户在接受语义映射前检查定义和证据。';
  const delivered = event({ details: { resourceId: 'alice:research-brief', fields: ['summary'],
    payload: { summary }, receipt: { status: 'received' } } });
  const visible = copy(describeActivity(delivered, { lang: 'zh' }));
  assert.ok(visible.includes(summary));
  assert.doesNotMatch(visible, /0\.82|未公开实验结果|method|results|Private draft/);
  const redacted = event({ kind: 'response', name: 'assistant_response', redacted: true,
    direction: 'outgoing', to: 'owner:Alice' });
  const concealed = copy(describeActivity(redacted, { lang: 'zh' }));
  assert.ok(concealed.trim());
  assert.ok(!concealed.includes(summary));
  assert.doesNotMatch(concealed, /0\.82|已发送摘要|已经分享/);
});

test('owner permission summaries distinguish approval or refusal from a completed delivery', () => {
  const approved = event({ kind: 'approval', name: 'owner_decision', direction: 'incoming',
    from: 'owner:Alice', to: 'Alice', status: 'approved', details: {
      requestId: 'request-current', decision: 'allow', approvedIntent: {
        action: 'peer.send', recipient: 'Bob', fields: ['summary'],
      },
    } });
  const allowed = copy(describeActivity(approved, { lang: 'zh' }));
  assert.match(allowed, /批准|允许|许可/);
  assert.doesNotMatch(allowed, /(?:已经|已)(?:发送|交付|分享)|(?:预约|预订)已成功|场地已确认/);
  const denied = copy(describeActivity({ ...approved, status: 'denied', details: {
    requestId: 'request-current', decision: 'deny', approvedIntent: null,
  } }, { lang: 'zh' }));
  assert.match(denied, /拒绝|不允许|未获/);
  assert.doesNotMatch(denied, /(?:已经|已)(?:发送|交付|分享)|(?:预约|预订)已成功|场地已确认/);
});

test('one owner approval highlights that agent while its peer waits for the right person', () => {
  const task = currentTask({ status: 'needs_owner', checkpoints: { Alice: { status: 'needs_owner' }, Bob: { status: 'waiting_peer' } } });
  const alice = describeAgentState({ role: 'Alice', owner: 'Alice', task, entries: [pendingEvent], requests: [request()] });
  assert.equal(alice.needsOwner, true);
  assert.equal(alice.tone, 'approval');
  assert.ok(alice.requestIds.includes('request-current'));
  const bob = describeAgentState({ role: 'Bob', owner: 'Alice', task, entries: [pendingEvent], requests: [request()] });
  assert.equal(bob.needsOwner, false);
  assert.equal(bob.tone, 'waiting');
  assert.deepEqual(bob.requestIds, []);
  assert.match(`${bob.label}\n${bob.body}`, /Alice|对方|合作方/);
  const observer = describeAgentState({ role: 'Alice', owner: 'Bob', task,
    entries: [{ ...pendingEvent, redacted: true, details: undefined }], requests: [] });
  assert.equal(observer.needsOwner, false, 'Another owner cannot approve Alice’s operation');
  assert.match(`${observer.label}\n${observer.body}`, /Alice/);
});

test('stale requests and checkpoints do not override later actual work in the selected task', () => {
  const task = currentTask({ checkpoints: { Alice: { status: 'needs_owner', at: '2026-11-05T09:59:00.000Z' } } });
  const oldRequest = request({ taskId: 'task-previous' });
  const approved = event({ id: 'decision', sequence: 2, kind: 'approval', name: 'owner_decision',
    direction: 'incoming', from: 'owner:Alice', to: 'Alice', status: 'approved',
    requestId: 'request-current',
    details: { requestId: 'request-current', decision: 'allow', approvedIntent: { action: 'peer.send', fields: ['summary'] } } });
  const working = event({ id: 'next-work', sequence: 3, kind: 'tool', name: 'artifact_prepare', direction: 'local',
    status: 'started', from: 'Alice', to: 'local-tools', at: '2026-11-05T10:01:00.000Z' });
  const state = describeAgentState({ role: 'Alice', owner: 'Alice', task, requests: [oldRequest],
    entries: [pendingEvent, approved, working] });
  assert.equal(state.needsOwner, false);
  assert.equal(state.tone, 'working');
  assert.deepEqual(state.requestIds, []);
});

test('tool or run completion cannot claim business success without a verified task result', () => {
  const task = currentTask();
  const completedTool = event({ kind: 'tool', name: 'peer_send', status: 'completed', direction: 'local' });
  const completedRun = event({ id: 'run-done', kind: 'run', name: 'native_run', status: 'completed', sequence: 2 });
  const running = describeAgentState({ role: 'Alice', owner: 'Alice', task, entries: [completedTool, completedRun] });
  assert.notEqual(running.tone, 'done');
  assert.equal(running.needsOwner, false);
  const verifiedTask = currentTask({ status: 'completed', result: { outcome: 'discussion_prepared',
    reservation: { status: 'confirmed', reservationId: 'CONF-TEST' }, receipts: ['op:received'] } });
  const done = describeAgentState({ role: 'Alice', owner: 'Alice', task: verifiedTask,
    entries: [pendingEvent, completedTool, completedRun], requests: [request()] });
  assert.equal(done.tone, 'done');
  assert.equal(done.needsOwner, false);
  assert.deepEqual(done.requestIds, []);
  const paused = describeAgentState({ role: 'Alice', owner: 'Alice',
    task: currentTask({ status: 'paused', error: 'Native connection unavailable.' }), entries: [completedRun] });
  assert.equal(paused.tone, 'error');
});

test('policy confirmation requests are scoped to their owner and current task', () => {
  const candidate = { id: 'candidate-current', taskId: 'task-current', status: 'pending',
    policy: { effect: 'allow', actions: ['peer.send'], fields: ['summary'] } };
  const own = describeAgentState({ role: 'Alice', owner: 'Alice', task: currentTask({ status: 'needs_owner' }),
    entries: [], policyCandidates: [candidate, { ...candidate, id: 'candidate-old', taskId: 'task-old' }] });
  assert.equal(own.needsOwner, true);
  assert.ok(own.requestIds.includes('candidate-current'));
  assert.ok(!own.requestIds.includes('candidate-old'));
  const peer = describeAgentState({ role: 'Bob', owner: 'Alice', task: currentTask({ status: 'needs_owner' }),
    entries: [], policyCandidates: [candidate] });
  assert.equal(peer.needsOwner, false);
});

test('audience summaries consume real engine message and approval records without changing their facts', async t => {
  const engine = new ResearchEngine({ persist: false });
  await engine.init();
  t.after(() => engine.close());
  const created = await engine.create();
  const schedule = await engine.start(created.workspaceId, { type: 'schedule' });
  const message = schedule.activity.find(entry => entry.kind === 'message' && entry.name === 'peer_send');
  const actual = copy(describeActivity(message, { lang: 'zh', task: schedule.tasks.at(-1), conference: schedule.conference }));
  for (const slot of message.details.payload.slots) assert.ok(actual.includes(slot.time));
  assert.doesNotMatch(actual, /"slots"|"status"/);
  const preparation = await engine.start(created.workspaceId, { type: 'prepare_discussion' });
  const task = preparation.tasks.at(-1);
  const state = describeAgentState({ role: 'Alice', owner: 'Alice', task, entries: preparation.activity,
    requests: preparation.authorizations.requests, policyCandidates: preparation.policyCandidates });
  assert.equal(state.needsOwner, true);
  assert.equal(state.requestIds.length, 1);
  const peer = describeAgentState({ role: 'Bob', owner: 'Alice', task, entries: preparation.activity,
    requests: preparation.authorizations.requests, policyCandidates: preparation.policyCandidates });
  assert.equal(peer.needsOwner, false);
  assert.equal(peer.tone, 'waiting');
});

test('a capability inquiry publishes one receipt-backed answer with origin and no undisclosed claims', () => {
  const alice = { role: 'Alice', knowledge: { nodes: [], edges: [] } };
  const bob = { role: 'Bob', knowledge: { nodes: [], edges: [] } };
  const payload = { skills: [{ id: 'prototype-review', label: 'Prototype review', description: '<review notes>' }] };
  const reply = { id: 'reply-inquiry', taskId: 'task-current', from: 'Bob', to: 'Alice', resourceId: 'capabilities',
    replyTo: 'inquiry-opening', fields: ['skills'], payload,
    receipt: { status: 'received', operationId: 'reply-inquiry', receiver: 'Alice', payloadHash: hashPayload(payload) } };
  const opening = event({ id: 'inquiry-open', name: 'capability_inquiry', messageId: 'inquiry-opening', details: { kind: 'capabilities' } });
  const incoming = event({ id: 'inquiry-incoming', sequence: 2, from: 'Bob', to: 'Alice', direction: 'incoming', messageId: reply.id,
    details: { resourceId: 'capabilities', payload: reply.payload, receipt: reply.receipt } });
  const result = event({ id: 'inquiry-result', sequence: 3, kind: 'result', name: 'verified_result', from: 'Alice', to: 'owner:Alice', status: 'completed' });
  const task = currentTask({ type: 'capability_inquiry', status: 'completed', origin: { kind: 'agent', role: 'Alice' }, initialRequestId: 'inquiry-opening',
    result: { outcome: 'capabilities_received', from: 'Bob', skills: [{ label: 'Unverified extra skill' }], receipts: [reply.id] } });
  const ownerState = { owner: 'Alice', profile: alice, authorizations: {}, messages: [reply], tasks: [task], activity: [opening, incoming, result] };
  const state = researchAudienceState(ownerState, { profile: bob });
  const selected = state.timeline.find(item => item.id === result.id);
  assert.deepEqual(state.tasks[0].result.skills, payload.skills);
  assert.equal(state.timeline.filter(item => item.receipt?.operationId === reply.id).length, 1);
  assert.equal(selected.from, 'Bob');
  assert.equal(state.agents.Alice.knowledge.nodes.find(item => item.id === reply.id).from, 'Bob');
  for (const lang of ['zh', 'en']) {
    const i18n = strings(lang);
    const chat = agentPanel(state.agents.Alice, state, {}, i18n);
    assert.equal(chat.split('Prototype review').length - 1, 1);
    assert.match(chat, /&lt;review notes&gt;/);
    assert.match(chat, /class="chat-message from-peer">\s*<div class="message-meta"><strong>(Bob 助理|Bob’s agent)<\/strong>/);
    assert.match(chat, /询问已结束|Inquiry complete/);
    assert.match(chat, /查看回执|View receipt/);
    const trace = timeline(state, { event: selected }, i18n);
    assert.match(trace, /Alice 向 Bob 询问能力|Alice asked Bob about capabilities/);
    assert.match(trace, /reply-inquiry/);
  }
  const unrelated = researchAudienceState({ ...ownerState, messages: [{ ...reply, replyTo: 'unrelated' }] }, { profile: bob });
  assert.equal(unrelated.tasks[0].result, null);
  assert.equal(unrelated.timeline.some(item => item.id === result.id), false);
  const absent = researchAudienceState({ ...ownerState, messages: [] }, { profile: bob });
  assert.equal(absent.tasks[0].result, null);
  assert.equal(absent.timeline.some(item => item.id === result.id), false);
});

test('both agent transcripts identify owner input, sent and received peer messages, and service notices', () => {
  for (const [role, peer] of [['Alice', 'Bob'], ['Bob', 'Alice']]) {
    const agent = { role, activity: [
      event({ role, source: 'agent', from: role, to: peer }),
      event({ role, source: 'agent', from: peer, to: role, direction: 'incoming' }),
      event({ role, kind: 'approval', from: `owner:${role}`, to: role, direction: 'incoming', status: 'approved' }),
      event({ role, kind: 'command', source: 'platform', from: 'controller', to: role, direction: 'incoming' }),
    ] };
    const chat = { messages: [{ role: 'user', text: 'Ask the other agent.' }, { role: 'assistant', text: 'I sent the request.' }] };
    const markup = { owner: role, agents: { [role]: agent } };
    const speakers = html => [...html.matchAll(/class="chat-message from-(\w+)"[^>]*>\s*<div class="message-meta"><strong>([^<]*)<\/strong>/g)]
      .map(([, source, author]) => [source, author]);
    const activitySpeakers = [['agent', role], ['peer', `${peer}’s agent`], ['owner', 'Owner'], ['platform', 'Collaboration service']];
    assert.deepEqual(speakers(agentPanel(agent, markup, { chat }, strings('en'))), [
      ['owner', 'Owner'], ['agent', role], ...activitySpeakers,
    ]);
    assert.deepEqual(speakers(agentPanel(agent, markup, { replay: true }, strings('en'))), activitySpeakers);
  }
});

test('chat progress and the verified result stay in the originating conversation without repeating the activity result', () => {
  const result = { outcome: 'common_time_found', meeting: { date: '2026-12-03', day: 'Thu', time: '15:00–15:30' },
    receipts: ['offer-alice', 'offer-bob'] };
  const task = currentTask({ type: 'schedule', status: 'completed', origin: { kind: 'agent', role: 'Alice' },
    timeWindow: { startDate: '2026-11-30', endDate: '2026-12-04', timeZone: 'Asia/Shanghai' }, result });
  const verified = event({ id: 'verified', at: '2026-11-26T13:07:19.409Z', kind: 'result', name: 'verified_result', details: result });
  const alice = { role: 'Alice', activity: [verified] };
  const state = { owner: 'Alice', tasks: [task], agents: { Alice: alice }, timeline: [verified] };
  const collaboration = { kind: 'collaboration_status', taskId: task.id, role: 'assistant', recipient: 'Bob' };
  const messages = [
    { role: 'user', text: '请和 Bob 找到双方方便的时间，约一次 30 分钟的学术讨论。', at: '2026-11-26T13:06:01.000Z' },
    { ...collaboration, phase: 'accepted', status: 'running', requestId: 'starting-turn', initialRequestId: 'delivered-opening', at: '2026-11-26T13:06:09.000Z' },
    { role: 'user', text: '继续', at: '2026-11-26T13:06:16.000Z' },
    { ...collaboration, phase: 'progress', status: 'waiting_peer', requestId: 'follow-up-turn', at: '2026-11-26T13:06:17.000Z' },
    { ...collaboration, phase: 'result', status: 'completed', requestId: 'starting-turn', result, at: verified.at },
  ];
  const settings = { chatAvailable: true, collaborationAvailable: true, chat: { available: true, status: 'idle', messages } };
  for (const [lang, accepted, waiting, title] of [
    ['zh', /已发给 Bob，正在协调。/, /正在等待 Bob 的回复。/, '找到共同讨论时间'],
    ['en', /Delivered to Bob. Coordination is underway./, /Waiting for a reply from Bob./, 'A shared discussion time was found'],
  ]) {
    const i18n = strings(lang);
    const html = agentPanel(alice, state, settings, i18n);
    assert.match(html, accepted);
    assert.match(html, waiting);
    assert.match(html, /15:00–15:30 \(Asia\/Shanghai\)/);
    assert.equal(html.split(title).length - 1, 1);
    assert.match(html, /class="chat-message from-platform" data-task-id="task-current" data-collaboration-phase="progress" data-request-id="follow-up-turn"/);
    assert.match(html, /class="chat-message from-platform" data-task-id="task-current" data-collaboration-phase="result" data-request-id="starting-turn"/);
    assert.match(html, /data-action="receipt" data-id="verified"/);
    assert.ok(timeline(state, { event: verified }, i18n).includes(title));
    assert.ok(agentPanel({ ...alice, activity: [] }, state, settings, i18n).includes(title));
  }
});

test('a collaboration response supersedes only the timeout in that same chat turn', () => {
  const alice = { role: 'Alice', activity: [] };
  const state = { owner: 'Alice', agents: { Alice: alice } };
  const messages = [{ role: 'assistant', kind: 'collaboration_status', taskId: 'task-current', requestId: 'request-current',
    phase: 'accepted', status: 'running', recipient: 'Bob' }];
  const error = { message: 'Original timeout text.', code: 'HERMES_CHAT_TIMEOUT', taskId: 'task-current', requestId: 'request-current' };
  const render = error => agentPanel(alice, state, { chatAvailable: true, collaborationAvailable: true,
    chat: { available: true, status: 'failed', messages, error } }, strings('en'));
  assert.doesNotMatch(render(error), /Original timeout text/);
  assert.match(render({ ...error, requestId: 'different-request' }), /Original timeout text/);
  assert.match(render({ ...error, code: 'HERMES_CHAT_TRANSPORT' }), /Original timeout text/);
});

test('an authenticated capability decline ends the inquiry with a receipt and no capability claims', () => {
  const payload = { kind: 'capability_inquiry_declined', replyTo: 'inquiry-opening' };
  const exchange = { id: 'decline-proof', taskId: 'task-current', kind: 'capability_inquiry_declined', from: 'Bob', to: 'Alice', payload,
    receipt: { status: 'received', operationId: 'decline-proof', receiver: 'Alice', payloadHash: hashPayload(payload) } };
  const task = currentTask({ type: 'capability_inquiry', status: 'partial', origin: { kind: 'agent', role: 'Alice' }, initialRequestId: 'inquiry-opening',
    exchanges: [exchange], result: { outcome: 'capability_inquiry_declined', from: 'Bob', receipts: [exchange.id] } });
  const profile = { knowledge: { nodes: [], edges: [] } };
  const result = event({ kind: 'result', name: 'verified_result', status: 'partial' });
  const state = researchAudienceState({ owner: 'Alice', profile, authorizations: {}, messages: [], tasks: [task], activity: [result] }, { profile });
  assert.equal(state.timeline[0].receipt.operationId, 'decline-proof');
  assert.equal(state.tasks[0].result.skills, undefined);
  assert.match(agentPanel(state.agents.Alice, state, {}, strings('en')), /Bob declined to share capabilities/);
});

test('an older visitor can see the synthetic graph when its archived core sources still match', () => {
  const alice = researchProfile('Alice');
  const bob = researchProfile('Bob');
  const { hash, ...current } = researchWorkspaceManifest('Bob');
  const previous = { ...current, version: 'previous-scenario-bundle' };
  const priorManifest = { ...previous, hash: hashPayload(previous) };
  bob.seed.hash = priorManifest.hash;
  const ownerState = { owner: 'Alice', profile: alice, authorizations: {}, tasks: [], activity: [], messages: [] };
  const peer = researchAudienceState(ownerState, { profile: bob, seedManifest: priorManifest }).agents.Bob;
  assert.equal(peer.knowledge.scope, 'demo-full');
  assert.equal(peer.knowledge.nodes.length, bob.knowledge.nodes.length);
  assert.deepEqual(peer.knowledge.edges, bob.knowledge.edges);
  const alteredPrior = structuredClone(previous);
  alteredPrior.files[alteredPrior.profile.knowledge].sha256 = 'a'.repeat(64);
  const mismatchedManifest = { ...alteredPrior, hash: hashPayload(alteredPrior) };
  bob.seed.hash = mismatchedManifest.hash;
  const mismatched = researchAudienceState(ownerState, { profile: bob, seedManifest: mismatchedManifest }).agents.Bob;
  assert.equal(mismatched.knowledge.scope, 'received');
  assert.deepEqual(mismatched.knowledge.nodes, []);
});

test('the live Bob exhibit renders the complete synthetic graph and replay retains its recorded scope', () => {
  const alice = researchProfile('Alice');
  const bob = researchProfile('Bob');
  const aliceState = { owner: 'Alice', profile: alice, authorizations: {}, tasks: [], activity: [], messages: [] };
  const bobState = { ...aliceState, owner: 'Bob', profile: bob };
  const observed = researchAudienceState(aliceState, { profile: bob });
  const owned = researchAudienceState(bobState, { profile: alice });
  const recorded = researchAudienceState(aliceState, { profile: bob }, { replay: true });

  assert.equal(observed.agents.Bob.knowledge.scope, 'demo-full');
  const trip = bob.knowledge.nodes.find(node => node.id === 'bob:trip-suzhou');
  assert.deepEqual(observed.agents.Bob.knowledge.nodes.find(node => node.id === trip.id), { ...trip, sample: true });
  assert.equal(owned.agents.Bob.knowledge.scope, 'owner');

  const bobKnowledgeHref = '/demo/bob?workspace=exhibit-id&tab=knowledge';
  const settings = { tabs: { Bob: 'knowledge' }, bobKnowledgeHref };
  const demoHtml = agentPanel(observed.agents.Bob, observed, settings, strings('zh'));
  assert.match(demoHtml, /观众视角 · 完整模拟图谱与已核验的接收记录/);
  assert.doesNotMatch(demoHtml, /查看 Bob 的完整图谱/);
  const ownerHtml = agentPanel(owned.agents.Bob, owned, settings, strings('en'));
  assert.match(ownerHtml, /Owner view · Private records and verified deliveries for this experience/);
  assert.doesNotMatch(ownerHtml, /Open Bob’s full graph/);
  const searched = agentPanel(observed.agents.Bob, observed, { ...settings, graphFilter: { Bob: 'Suzhou' } }, strings('en'));
  assert.match(searched, /Audience view · Full synthetic graph and verified deliveries/);
  const graphData = JSON.parse(searched.match(/data-graph="([^"]*)"/)[1]
    .replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'));
  assert.equal(graphData.nodes.length, bob.knowledge.nodes.length);
  assert.equal(graphData.edges.length, bob.knowledge.edges.length);
  assert.ok(graphData.matchIds.includes('bob:trip-suzhou'));
  const replayHtml = agentPanel(recorded.agents.Bob, recorded, { ...settings, replay: true }, strings('en'));
  assert.match(replayHtml, /Recorded graph · Public demo samples and verified deliveries/);
  assert.doesNotMatch(replayHtml, /Open Bob’s full graph/);
  assert.doesNotMatch(replayHtml, /bob:trip-suzhou/);
});
