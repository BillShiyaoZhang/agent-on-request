import assert from 'node:assert/strict';
import test from 'node:test';
import { recordLiveResearchCapture } from '../scripts/record-live-research-capture.mjs';
import { researchProfile } from '../src/research-profiles.mjs';
import { ResearchEngine } from '../src/research-engine.mjs';
import { loadResearchReplays, validateResearchReplay } from '../src/research-replay.mjs';
import { researchIntervalMinutes, researchScheduleStart, sharedResearchIntervals } from '../src/research-schedule.mjs';
import { createDemoServer } from '../src/server.mjs';

test('the recorded native discussion keeps approved disclosures scoped to their confirmed recipient', async () => {
  const replay = (await loadResearchReplays()).find(item => item.id === 'discussion-summary');
  assert(replay, 'The authentic disclosure recording must ship with the demo.');
  for (const frame of replay.frames) {
    assert(frame.state.timeline.some(event => event.id === frame.eventId), 'Each chapter marks an observed timeline event.');
    assert(!Object.hasOwn(frame.state, 'ownerState'));
  }
  const proofs = replay.source.verifiedDisclosures ?? [{ ...replay.source.verifiedSummary, owner: 'Bob', recipient: 'Alice' }];
  for (const proof of proofs) {
    const delivered = replay.frames.find(frame => frame.eventId === proof.deliveryEventId || !proof.deliveryEventId && frame.milestone === 'delivered');
    const approved = replay.frames.find(frame => frame.milestone === 'approved' && frame.state.agents[proof.owner].authorization.requests
      .some(request => (!proof.requestId || proof.requestId === request.id) && request.status === 'approved'));
    assert(approved.state.agents[proof.owner].authorization.requests.some(request => request.status === 'approved'
      && proof.approvedFields.every(field => request.approvedIntent.fields.includes(field))));
    assert.equal(approved.state.agents[proof.recipient].knowledge.nodes.some(node => node.id === proof.operationId), false);
    assert(delivered.state.agents[proof.recipient].knowledge.nodes.some(node => node.id === proof.operationId && node.received));
    assert.equal(delivered.state.agents[proof.owner].knowledge.nodes.some(node => node.id === proof.operationId && node.received), false);
  }
  if (replay.source.entryPoint === 'audience-chat') {
    assert.equal(replay.source.outcome, 'discussion_prepared');
    assert.equal(replay.source.verifiedBooking.receipt.status, 'confirmed');
    assert(replay.frames.find(frame => frame.milestone === 'booked'));
  }

  const visible = JSON.stringify(replay);
  const brief = researchProfile('Bob').materials.find(material => material.id === 'bob:research-brief');
  const deliveredFields = replay.frames.at(-1).state.messages.filter(message => message.resourceId === brief.id).flatMap(message => message.fields);
  for (const [field, value] of Object.entries(brief.fields)) {
    if (!deliveredFields.includes(field)) assert(!visible.includes(value), `The withheld ${field} value must stay private.`);
  }
});

test('public replay rejects a forged payload and a receipt that appears before delivery', async () => {
  const replay = (await loadResearchReplays()).find(item => item.id === 'discussion-summary');
  const forged = structuredClone(replay);
  const task = forged.frames.at(-1).state.tasks.find(item => item.type === 'prepare_discussion');
  const operationId = replay.source.verifiedSummary?.operationId ?? task.result.receipts[0];
  const message = forged.frames.at(-1).state.messages.find(item => item.id === operationId);
  message.payload[message.fields[0]] = 'This value does not match the signed receipt.';
  assert.throws(() => validateResearchReplay(forged), { code: 'ERR_ASSERTION' });

  const premature = structuredClone(replay);
  const early = premature.frames[0];
  early.state.messages.push(replay.frames.at(-1).state.messages.find(item => item.id === operationId));
  assert.throws(() => validateResearchReplay(premature), /before the confirmed transfer|at the confirmed transfer/);
});

test('the recorded native schedule finds a shared time from both verified scoped availability receipts', async () => {
  const replay = (await loadResearchReplays()).find(item => item.id === 'shared-availability');
  assert(replay);
  const final = replay.frames.at(-1).state;
  const task = final.tasks.find(item => item.type === 'schedule');
  assert.equal(task.result.outcome, 'common_time_found');
  const messages = final.messages.filter(message => task.result.receipts.includes(message.id));
  assert.deepEqual(messages.map(message => message.from).sort(), ['Alice', 'Bob']);
  for (const message of messages) {
    assert.deepEqual(Object.keys(message.payload), ['slots']);
    assert(message.payload.slots.every(slot => Object.keys(slot).sort().join(',') === (task.timeWindow ? 'date,day,status,time' : 'day,status,time')));
  }
  const slots = Object.fromEntries(messages.map(message => [message.from, message.payload.slots]));
  const available = sharedResearchIntervals({ slots, durationMinutes: task.durationMinutes, timeWindow: task.timeWindow,
    earliest: task.timeWindow ? researchScheduleStart(task.createdAt) : null });
  const { day, date, time } = task.result.meeting;
  const { start, end } = researchIntervalMinutes(time);
  assert.equal(end - start, task.durationMinutes);
  assert(available.some(interval => interval.day === day && interval.date === date && interval.start <= start && interval.end >= end));
});

test('the anonymous replay API lists small summaries and serves the verified recording read-only', async context => {
  const app = await createDemoServer({ host: '127.0.0.1', port: 0, persist: false, minimaxApiKey: '', environmentApiKey: '' });
  context.after(() => app.close());
  const address = await app.listen();
  const base = `http://127.0.0.1:${address.port}/api/research/replays`;
  const list = await fetch(base);
  assert.equal(list.status, 200);
  const recording = (await list.json()).find(item => item.id === 'discussion-summary');
  assert.equal(recording.source.kind, 'native');
  assert(!Object.hasOwn(recording, 'frames'));
  const detail = await fetch(base + '/' + recording.id);
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).frames.length, recording.frameCount);
  assert.equal((await fetch(base + '/does-not-exist')).status, 404);
  const mutation = await fetch(base + '/' + recording.id, { method: 'POST' });
  assert([404, 405].includes(mutation.status));
});

test('the recorded native presentation includes accepted definitions and a result from both delivered interests', async () => {
  const replay = (await loadResearchReplays()).find(item => item.id === 'shared-presentation');
  assert(replay, 'The genuine ontology and presentation recording must ship with the demo.');
  const accepted = replay.frames.find(frame => frame.milestone === 'accepted');
  const review = accepted.state.timeline.find(event => event.id === accepted.eventId);
  assert.equal(review.name, 'alignment_accept');
  assert.equal(review.details.status, 'accepted');
  assert(review.details.mappings.some(mapping => mapping.sourceDefinition && mapping.targetDefinition));
  const final = replay.frames.at(-1).state;
  const result = final.tasks.find(task => task.type === 'select_presentation').result;
  assert.equal(result.outcome, 'presentation_selected');
  const interests = final.messages.filter(message => result.receipts.includes(message.id));
  assert.deepEqual(interests.map(message => message.from).sort(), ['Alice', 'Bob']);
  assert(interests.every(message => message.payload.reportIds.includes(result.report.id)));
});

test('a captured presentation identifies the accepted mapping backed by the two offered types and their receipts', async context => {
  const roles = ['Alice', 'Bob'];
  const engine = await new ResearchEngine({ persist: false, nativeClient: { async run({ signal }) {
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return { status: 'completed' };
  } } }).init();
  context.after(() => engine.close());
  const { workspaceId } = await engine.create();
  const type = 'select_presentation';
  const prompt = 'Ask Bob to choose a talk we both want to attend.';
  const started = await engine.start(workspaceId, { type, mode: 'native', command: prompt,
    origin: { kind: 'agent', role: 'Alice', requestId: 'owner-turn' } });
  const taskId = started.tasks[0].id;
  const call = (role, name, args) => engine.tool(workspaceId, taskId, role, name, args);
  for (const role of roles) {
    await call(role, 'peer_send', { resourceId: 'report-interests' });
    await call(role, 'peer_send', { resourceId: 'working-ontology' });
  }
  const propose = async mapping => {
    const proposal = await call('Alice', 'alignment_propose', { mappings: [mapping] });
    await call('Bob', 'alignment_accept', { proposalId: proposal.id, decision: 'accept' });
    return proposal;
  };
  await propose({ id: 'related-topics', source: 'alice:MappingProvenanceTopic', target: 'bob:TransparencyTopic', relation: 'related' });
  const supporting = await propose({ id: 'talk-types', source: 'alice:ResearchTalk', target: 'bob:PresentationActivity', relation: 'close' });
  await call('Alice', 'task_checkpoint', { status: 'complete', candidate: { reportId: 'R3' } });
  const final = Object.fromEntries(roles.map(role => [role, engine.view(engine.get(workspaceId), role)]));
  const capture = { workspaceId, type, taskId, prompt, final };
  const accepted = recordLiveResearchCapture(capture).frames.find(frame => frame.milestone === 'accepted');
  assert.equal(accepted.state.timeline.find(item => item.id === accepted.eventId).details.id, supporting.id);

  const wrongSource = mapping => { mapping.sourceRefs[0] = 'another-message'; };
  const wrongHash = mapping => { mapping.ontologyHashes.Alice = '0'.repeat(64); };
  for (const change of [wrongSource, wrongHash]) {
    const forged = structuredClone(capture);
    for (const role of roles) {
      const state = forged.final[role];
      const changeSupportingMapping = ({ mappings }) => change(mappings.find(mapping => mapping.id === 'talk-types'));
      changeSupportingMapping(state.tasks[0].result);
      for (const event of state.activity) {
        if (event.name === 'verified_result' || event.kind === 'message' && event.name === 'alignment_accept' && event.details.id === supporting.id) {
          changeSupportingMapping(event.details);
        }
      }
    }
    assert.throws(() => recordLiveResearchCapture(forged), /accepted mapping between the offered presentation types/);
  }
});
