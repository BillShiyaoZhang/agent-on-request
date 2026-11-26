import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPayload } from './runtime-helpers.mjs';

const replayDirectory = fileURLToPath(new URL('../demo/replays/', import.meta.url));
const tasks = new Set(['schedule', 'select_presentation', 'prepare_discussion']);
const roles = ['Alice', 'Bob'];
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const sha256 = /^[a-f0-9]{64}$/;

function verifyCapturedEvidence(replay) {
  const { frames, source } = replay;
  const end = frames.at(-1);
  const task = end.state.tasks.find(task => task.type === replay.taskType);
  const result = task?.result;
  assert.equal(result?.outcome, source.outcome);
  assert.equal(result.outcome, {
    schedule: 'common_time_found',
    select_presentation: 'presentation_selected',
    prepare_discussion: 'discussion_prepared',
  }[replay.taskType]);
  assert(frames.every(frame => frame.state.timeline.some(event => event.id === frame.eventId)),
    'Each chapter must identify its observed timeline event.');
  assert.equal(frames[0].milestone, 'started');
  assert.equal(frames[1].milestone, 'requested');
  assert.equal(end.milestone, 'completed');
  const outcome = end.state.timeline.find(event => event.id === end.eventId);
  assert.equal(outcome.name, 'verified_result');
  assert.equal(outcome.status, 'completed');
  assert.deepEqual(outcome.details, result);
  const request = frames[1].state.timeline.find(event => event.id === frames[1].eventId);
  assert.equal(request.name, 'collaboration_request');
  assert.equal(request.from, 'Alice');
  assert.equal(request.to, 'Bob');
  assert(source.openingReceipt.signature);
  assert.equal(source.openingReceipt.operationId, request.messageId);
  assert.equal(source.openingReceipt.status, 'received');
  assert.equal(source.openingReceipt.receiver, request.to);
  assert.equal(source.openingReceipt.payloadHash, hashPayload(request.details));
  for (const message of end.state.messages) {
    const { id, payload, receipt, to } = message;
    const delivery = end.state.timeline.find(event => event.messageId === id && event.status === 'received');
    assert(delivery && message.signature && receipt?.signature);
    assert.equal(receipt.status, 'received');
    assert.equal(receipt.operationId, id);
    assert.equal(receipt.receiver, to);
    assert.equal(receipt.payloadHash, hashPayload(payload));
    for (const frame of frames) {
      const appeared = frame.state.timeline.some(event => event.id === delivery.id);
      const replayed = frame.state.messages.find(item => item.id === id);
      assert.equal(Boolean(replayed), appeared, 'Delivery must appear at the confirmed transfer.');
      if (replayed) assert.deepEqual(replayed, message, 'The recorded delivery must stay unchanged across frames.');
      assert.equal(frame.state.agents[to].knowledge.nodes.some(node => node.id === id && node.received), appeared);
      assert(!frame.state.agents[message.from].knowledge.nodes.some(node => node.id === id && node.received));
    }
  }
  const requestAt = (frame, owner, id) => frame.state.agents[owner].authorization.requests.find(request => request.id === id);
  for (const proof of source.verifiedDisclosures ?? []) {
    const { operationId, requestId, owner, recipient, requestedFields, approvedFields, deliveryEventId, receivedAt, payloadHash } = proof;
    const delivered = end.state.messages.find(item => item.id === operationId);
    assert.equal(delivered?.from, owner);
    assert.equal(delivered.to, recipient);
    assert.deepEqual(delivered.fields, approvedFields);
    assert.equal(delivered.receipt.receivedAt, receivedAt);
    assert.equal(delivered.receipt.payloadHash, payloadHash);
    assert.equal(result.receipts.includes(operationId), proof.includedInResult);
    const requested = frames.findIndex(frame => requestAt(frame, owner, requestId)?.status === 'pending');
    const approved = frames.findIndex(frame => requestAt(frame, owner, requestId)?.status === 'approved');
    const received = frames.findIndex(frame => frame.eventId === deliveryEventId);
    assert(requested >= 0 && requested < approved && approved < received, 'Record the request and decision before confirmed disclosure.');
    assert.deepEqual(requestAt(frames[requested], owner, requestId).intent.fields, requestedFields);
    assert(approvedFields.every(field => requestedFields.includes(field)));
    assert.deepEqual(requestAt(frames[approved], owner, requestId).approvedIntent.fields, approvedFields);
    assert(frames.slice(0, received).every(frame => !frame.state.messages.some(item => item.id === operationId)),
      'A received fact must not enter the playback timeline before the confirmed transfer.');
  }
  if (replay.taskType === 'prepare_discussion') {
    const { requestId, owner, receipt, agenda } = source.verifiedBooking;
    assert.deepEqual(result.reservation, receipt);
    assert(result.artifacts.some(item => item.id === agenda.id && item.owner === agenda.owner && item.version === agenda.version));
    assert(result.receipts.length > 0 && result.receipts.every(id => end.state.messages.some(message => message.id === id)));
    assert(agenda.sourceIds.length > 0 && agenda.sourceIds.every(id => result.receipts.includes(id)
      && end.state.messages.some(message => message.id === id && message.to === agenda.owner)));
    assert.equal(receipt.status, 'confirmed');
    const requested = frames.findIndex(frame => frame.milestone === 'booking-requested');
    const approved = frames.findIndex(frame => frame.milestone === 'booking-approved');
    const booked = frames.findIndex(frame => frame.milestone === 'booked');
    assert(requested >= 0 && requested < approved && approved < booked && booked < frames.length - 1);
    assert.equal(requestAt(frames[requested], owner, requestId)?.status, 'pending');
    assert.equal(requestAt(frames[approved], owner, requestId)?.status, 'approved');
    for (const frame of frames.slice(booked)) {
      assert.deepEqual(frame.state.timeline.find(item => item.id === frames[booked].eventId)?.receipt, receipt);
    }
    assert(frames.slice(0, booked).every(frame => frame.state.tasks.every(task => !task.result?.reservation)));
  } else {
    assert.deepEqual(source.verifiedDeliveries.map(item => item.operationId).sort(), [...result.receipts].sort());
  }
  if (replay.taskType === 'select_presentation') {
    const accepted = frames.find(frame => frame.milestone === 'accepted');
    const review = accepted?.state.timeline.find(item => item.id === accepted.eventId);
    assert.equal(review?.name, 'alignment_accept');
    assert.equal(review.details?.status, 'accepted');
    const ontologies = accepted.state.messages.filter(message => message.resourceId === 'working-ontology');
    assert.deepEqual([...new Set(ontologies.map(message => message.from))].sort(), roles);
    const terms = new Map(ontologies.flatMap(message => message.payload.ontology.modules
      .flatMap(module => module.concepts.map(term => [term.id, term.definition]))));
    assert(review.details.mappings.some(mapping => mapping.sourceDefinition === terms.get(mapping.source)
      && mapping.targetDefinition === terms.get(mapping.target) && result.mappings.some(item => item.id === mapping.id)));
  }
}

export function validateResearchReplay(replay) {
  assert.equal(replay.schemaVersion, 1);
  assert.match(replay.id, slug);
  assert(tasks.has(replay.taskType), 'A replay requires a recognized research task.');
  assert(replay.title?.en, 'A replay requires an English title.');
  assert.equal(replay.source?.kind, 'native');
  assert.equal(replay.source.harness, 'Hermes');
  assert(Number.isFinite(Date.parse(replay.source.capturedAt)), 'A replay requires a capture timestamp.');
  for (const role of roles) {
    assert(Number.isSafeInteger(replay.source.runs?.[role]) && replay.source.runs[role] > 0, 'Both native agents must appear in the execution trace.');
    assert(replay.source.seeds?.[role]?.version, 'A replay requires both seed versions.');
    assert.match(replay.source.seeds[role].hash, sha256);
  }
  assert(Array.isArray(replay.frames) && replay.frames.length > 1, 'A replay requires multiple frames.');
  const started = Date.parse(replay.frames[0].at);
  const eventIds = new Set();
  let previous = 0;
  for (const frame of replay.frames) {
    assert(typeof frame.eventId === 'string' && frame.eventId && !eventIds.has(frame.eventId), 'Replay events must have distinct identifiers.');
    eventIds.add(frame.eventId);
    assert(frame.label?.en, 'Replay events require an English label.');
    assert(Number.isSafeInteger(frame.offsetMs) && frame.offsetMs >= previous, 'Replay frames must be in capture order.');
    assert.equal(Date.parse(frame.at) - started, frame.offsetMs);
    assert.equal(frame.state.workspaceId, `replay:${replay.id}`);
    assert(!Object.hasOwn(frame.state, 'ownerState'), 'Owner-only view cannot appear in a public recording.');
    for (const role of roles) assert.equal(frame.state.agents?.[role]?.role, role);
    previous = frame.offsetMs;
  }
  if (replay.source.verifiedDeliveries) {
    assert.equal(replay.source.verifiedDeliveries.length, roles.length);
    assert.deepEqual(replay.source.verifiedDeliveries.map(item => item.from).sort(), roles);
    const delivered = replay.frames.at(-1).state.messages;
    for (const proof of replay.source.verifiedDeliveries) {
      assert.match(proof.payloadHash, sha256);
      const message = delivered.find(item => item.id === proof.operationId);
      assert.equal(message?.resourceId, proof.resourceId);
      assert.equal(message.from, proof.from);
      assert.equal(message.to, proof.to);
      assert.equal(message.receipt?.status, 'received');
      assert.equal(message.receipt.receiver, proof.to);
      assert.equal(message.receipt.operationId, proof.operationId);
      assert.equal(message.receipt.payloadHash, proof.payloadHash);
      assert.equal(hashPayload(message.payload), proof.payloadHash);
    }
  }
  if (replay.source.verifiedSummary) {
    const { operationId, payloadHash, receivedAt, requestedFields, approvedFields } = replay.source.verifiedSummary;
    assert.match(payloadHash, sha256);
    assert(Number.isFinite(Date.parse(receivedAt)));
    assert(requestedFields.includes('summary') && requestedFields.length > 1);
    assert.deepEqual(approvedFields, ['summary']);
    const last = replay.frames.at(-1);
    const delivered = last.state.messages.find(message => message.id === operationId);
    assert.equal(delivered?.from, 'Bob');
    assert.equal(delivered?.to, 'Alice');
    assert.deepEqual(delivered.fields, ['summary']);
    assert.equal(hashPayload(delivered.payload), payloadHash);
    assert.equal(delivered.receipt?.payloadHash, payloadHash);
    assert.equal(delivered.receipt?.operationId, operationId);
    assert.equal(delivered.receipt?.status, 'received');
    assert.equal(delivered.receipt?.receivedAt, receivedAt);
    const received = replay.frames.findIndex(frame => frame.milestone === 'delivered');
    const approved = replay.frames.findIndex(frame => frame.milestone === 'approved');
    const waiting = replay.frames.findIndex(frame => frame.milestone === 'waiting');
    assert(waiting >= 0 && waiting < approved && approved < received, 'Record the request, narrowed approval and confirmed delivery separately.');
    assert(replay.frames.slice(0, received).every(frame => !frame.state.messages.some(message => message.id === operationId)),
      'A received fact must not enter the playback timeline before the confirmed transfer.');
    assert(replay.frames.slice(0, received).every(frame => !frame.state.agents.Alice.knowledge.nodes.some(node => node.id === operationId)));
    const knowledge = replay.frames[received].state.agents.Alice.knowledge;
    assert(knowledge.nodes.some(node => node.id === operationId && node.received === true && node.from === 'Bob'));
    assert(knowledge.edges.some(edge => edge.source === operationId && edge.relation === 'receivedFrom'));
  }
  if (replay.source.entryPoint === 'audience-chat') verifyCapturedEvidence(replay);
  return replay;
}

export async function loadResearchReplays() {
  const entries = await readdir(replayDirectory, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const files = entries.filter(entry => entry.isFile() && entry.name.endsWith('.json')).map(entry => entry.name).sort();
  return Promise.all(files.map(async name => {
    const replay = validateResearchReplay(JSON.parse(await readFile(path.join(replayDirectory, name), 'utf8')));
    assert.equal(name, `${replay.id}.json`, 'The replay filename must match its identifier.');
    return replay;
  }));
}
