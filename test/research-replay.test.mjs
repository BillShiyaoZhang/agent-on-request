import assert from 'node:assert/strict';
import test from 'node:test';
import { researchProfile } from '../src/research-profiles.mjs';
import { loadResearchReplays, validateResearchReplay } from '../src/research-replay.mjs';
import { createDemoServer } from '../src/server.mjs';

test('the recorded native discussion exposes the approved summary only when its receipt enters Alice’s graph', async () => {
  const replay = (await loadResearchReplays()).find(item => item.id === 'discussion-summary');
  assert(replay, 'The authentic disclosure recording must ship with the demo.');
  const proof = replay.source.verifiedSummary;
  const waiting = replay.frames.find(frame => frame.milestone === 'waiting');
  const approved = replay.frames.find(frame => frame.milestone === 'approved');
  const delivered = replay.frames.find(frame => frame.milestone === 'delivered');
  assert(waiting.state.agents.Bob.authorization.requests.some(request => request.status === 'pending'));
  assert(approved.state.agents.Bob.authorization.requests.some(request => request.status === 'approved'
    && request.approvedIntent?.fields.length === 1 && request.approvedIntent.fields[0] === 'summary'));
  assert.equal(approved.state.agents.Alice.knowledge.nodes.some(node => node.id === proof.operationId), false);
  assert(delivered.state.agents.Alice.knowledge.nodes.some(node => node.id === proof.operationId && node.received));
  assert.equal(delivered.state.agents.Bob.knowledge.nodes.some(node => node.id === proof.operationId && node.received), false);
  for (const frame of replay.frames) {
    assert(frame.state.timeline.some(event => event.id === frame.eventId), 'Each chapter marks an observed timeline event.');
    assert(!Object.hasOwn(frame.state, 'ownerState'));
  }

  const visible = JSON.stringify(replay);
  const brief = researchProfile('Bob').materials.find(material => material.id === 'bob:research-brief');
  assert(visible.includes(brief.fields.summary));
  for (const [field, value] of Object.entries(brief.fields)) {
    if (field !== 'summary') assert(!visible.includes(value), `The withheld ${field} value must stay private.`);
  }
});

test('public replay rejects a forged payload and a receipt that appears before delivery', async () => {
  const replay = (await loadResearchReplays()).find(item => item.id === 'discussion-summary');
  const forged = structuredClone(replay);
  const message = forged.frames.at(-1).state.messages.find(item => item.id === replay.source.verifiedSummary.operationId);
  message.payload.summary = 'This value does not match the signed receipt.';
  assert.throws(() => validateResearchReplay(forged), { code: 'ERR_ASSERTION' });

  const premature = structuredClone(replay);
  const approved = premature.frames.find(frame => frame.milestone === 'approved');
  const delivered = replay.frames.find(frame => frame.milestone === 'delivered');
  approved.state.messages.push(delivered.state.messages.find(item => item.id === replay.source.verifiedSummary.operationId));
  assert.throws(() => validateResearchReplay(premature), /before the confirmed transfer/);
});

test('the recorded native schedule finds a shared time from both verified scoped availability receipts', async () => {
  const replay = (await loadResearchReplays()).find(item => item.id === 'shared-availability');
  assert(replay);
  const final = replay.frames.at(-1).state;
  const task = final.tasks.find(item => item.type === 'schedule');
  assert.equal(task.result.outcome, 'common_time_found');
  assert.deepEqual(task.result.meeting, { day: 'Thu', time: '15:00–15:30' });
  const messages = final.messages.filter(message => task.result.receipts.includes(message.id));
  assert.deepEqual(messages.map(message => message.from).sort(), ['Alice', 'Bob']);
  for (const message of messages) {
    assert.deepEqual(Object.keys(message.payload), ['slots']);
    assert(message.payload.slots.every(slot => Object.keys(slot).sort().join(',') === 'day,status,time'));
  }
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
