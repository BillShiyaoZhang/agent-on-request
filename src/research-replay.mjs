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

export function validateResearchReplay(replay) {
  assert.equal(replay.schemaVersion, 1);
  assert.match(replay.id, slug);
  assert(tasks.has(replay.taskType), 'A replay requires a recognized research task.');
  assert(replay.title?.en && replay.title?.zh, 'A replay requires both titles.');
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
    assert(frame.label?.en && frame.label?.zh, 'Replay events require bilingual labels.');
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
