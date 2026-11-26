import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { researchAudienceState } from '../src/research-audience.mjs';
import { validateResearchReplay } from '../src/research-replay.mjs';
import { hashPayload } from '../src/runtime-helpers.mjs';

const roles = ['Alice', 'Bob'];
const cases = {
  schedule: {
    id: 'shared-availability', title: 'Schedule a shared discussion', outcome: 'common_time_found',
    resource: 'availability', delivered: 'shares scoped availability', completed: 'A shared time is verified',
  },
  select_presentation: {
    id: 'shared-presentation', title: 'Choose a talk together', outcome: 'presentation_selected',
    resource: 'report-interests', delivered: 'shares talk interests', completed: 'A talk is verified against both offers',
  },
  prepare_discussion: {
    id: 'discussion-summary', title: 'Prepare a discussion and book a room', outcome: 'discussion_prepared',
    completed: 'The sourced agenda and booking are confirmed',
  },
};

function observedEvents(states, taskId) {
  const byId = new Map();
  for (const role of roles) {
    for (const event of states[role].activity.filter(item => item.taskId === taskId)) {
      if (!byId.has(event.id) || event.role === role) byId.set(event.id, event);
    }
  }
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence);
}

const requestEvent = (event, requestId) => event.kind === 'approval' && event.requestId === requestId;
const isPeerRequest = message => message.requestKind || message.fields.length === 1 && message.fields[0] === 'request';

function verifiedMessages(states, taskId, events) {
  return states.Alice.messages.filter(message => message.taskId === taskId).map(message => {
    const { id, from, to, payload, receipt } = message;
    const delivery = events.find(event => event.kind === 'message' && event.messageId === id);
    const peer = states.Bob.messages.find(item => item.id === id);
    assert(delivery && peer, 'Each published delivery must be recorded by both roles.');
    assert.notEqual(from, to);
    assert.deepEqual([from, to].sort(), roles);
    assert.deepEqual(peer.receipt, receipt);
    assert.deepEqual(peer.payload, payload);
    assert(message.signature && receipt.signature, 'The captured message and acknowledgement must both be signed.');
    assert.equal(receipt.status, 'received');
    assert.equal(receipt.operationId, id);
    assert.equal(receipt.receiver, to);
    assert.equal(receipt.payloadHash, hashPayload(payload));
    return { message, delivery };
  });
}

function grantEvidence(states, role, operationId, taskId, events, values) {
  const ledger = states[role].authorizations;
  const operation = ledger.operations.find(item => item.id === operationId);
  assert.equal(operation?.status, 'succeeded');
  assert.equal(operation.basisKind, 'grant');
  const grant = ledger.grants.find(item => item.id === operation.basisId);
  const request = ledger.requests.find(item => item.decisionId === grant?.decisionId && item.intent.taskId === taskId);
  assert.equal(request?.status, 'approved');
  assert.deepEqual(operation.intent.values, request.approvedIntent.values);
  assert.deepEqual(operation.intent.values, values);
  const waiting = events.find(event => requestEvent(event, request.id) && event.status === 'pending');
  const approved = events.find(event => requestEvent(event, request.id) && event.name === 'owner_decision' && event.status === 'approved');
  assert(waiting && approved && waiting.sequence < approved.sequence, 'An authenticated approval must follow the recorded request.');
  assert.equal(approved.from, `owner:${role}`);
  assert.equal(approved.to, role);
  return { request, waiting, approved, operation };
}

function discussionEvidence(states, task, events, transfers) {
  const { result } = task;
  const confirmed = result.reservation;
  assert.equal(confirmed?.status, 'confirmed');
  const booking = states.Alice.reservations.find(item => item.taskId === task.id && item.operationId === confirmed.operationId);
  const peerBooking = states.Bob.reservations.find(item => item.operationId === confirmed.operationId);
  assert.deepEqual(booking?.receipt, confirmed);
  assert.deepEqual(peerBooking?.receipt, confirmed);
  const permission = grantEvidence(states, booking.owner, booking.operationId, task.id, events, booking.values);
  assert.equal(permission.request.intent.action, 'reservation.submit');
  assert.deepEqual(permission.request.intent.fields, permission.request.approvedIntent.fields);
  assert.deepEqual(permission.operation.receipt, confirmed);
  const booked = events.find(event => event.role === booking.owner && event.name === 'reservation_submit' && event.status === 'completed'
    && event.details?.result?.operationId === booking.operationId);
  assert(booked && permission.approved.sequence < booked.sequence
    && Date.parse(confirmed.confirmedAt) >= Date.parse(permission.approved.at), 'The owner must approve before the room is booked.');
  const agenda = result.artifacts.map(reference => states[reference.owner]?.artifacts.find(item =>
    item.id === reference.id && item.version === reference.version && item.taskId === task.id && item.kind === 'agenda')).find(Boolean);
  assert(agenda && result.receipts.length, 'The completed discussion requires a sourced agenda.');

  const sources = result.receipts.map(id => {
    const transfer = transfers.find(item => item.message.id === id);
    assert(transfer, 'Every cited agenda delivery must be verified.');
    return transfer;
  });
  const sourceIds = sources.filter(({ message }) => !isPeerRequest(message) && message.to === agenda.owner && agenda.sourceRefs.includes(message.id))
    .map(({ message }) => message.id);
  assert(sourceIds.length, 'The recorded agenda must cite evidence delivered to its owner.');
  const disclosures = transfers.flatMap(transfer => {
    const { message, delivery } = transfer;
    const operation = states[message.from].authorizations.operations.find(item => item.id === message.id);
    if (operation?.basisKind !== 'grant') return [];
    const evidence = grantEvidence(states, message.from, message.id, task.id, events, message.payload);
    assert.equal(evidence.request.intent.action, 'peer.send');
    assert.deepEqual(evidence.request.approvedIntent.fields, message.fields);
    assert.deepEqual(evidence.operation.receipt, message.receipt);
    assert(evidence.approved.sequence < delivery.sequence && Date.parse(evidence.approved.at) <= Date.parse(message.receipt.receivedAt),
      'A disclosure must follow its recorded owner approval.');
    return [{ ...transfer, ...evidence }];
  });
  const { id, owner, version } = agenda;
  return { booking, booked, permission, agenda: { id, owner, version, sourceIds }, sources, disclosures };
}

function authorizationAt(state, cutoff, events, taskId) {
  const { role } = state.profile;
  const requests = state.authorizations.requests.filter(item => item.intent.taskId === taskId).flatMap(request => {
    const history = events.filter(event => event.role === role && requestEvent(event, request.id) && event.sequence <= cutoff);
    const entry = history.at(-1);
    if (!entry) return [];
    const { approvedIntent, ...scope } = request;
    return [{ ...scope, status: entry.status, revision: entry.revision ?? (entry.name === 'owner_decision' ? request.revision : 1),
      ...(entry.status === 'approved' && { approvedIntent }) }];
  });
  return { requests, policies: state.authorizations.policies, grants: [] };
}

function projectFrame(states, events, transfers, task, event, prompt, id, initialPolicies) {
  const cutoff = event.sequence;
  // The trace stores a separate per-role event for one acknowledged transfer.
  const activity = events.filter(item => item.kind !== 'response' && (item.sequence <= cutoff
    || event.messageId && item.messageId === event.messageId || event.resultHash && item.resultHash === event.resultHash));
  const messages = transfers.filter(item => item.delivery.sequence <= cutoff).map(({ message }) => message);
  const finished = activity.some(item => item.kind === 'result' && item.status === 'completed');
  const accepted = activity.filter(item => item.kind === 'message' && item.name === 'alignment_accept' && item.details?.status === 'accepted');
  const mappings = [...new Map(accepted.flatMap(item => item.details.mappings).map(item => [item.id, item])).values()];
  const checkpoints = Object.fromEntries(roles.flatMap(role => {
    const checkpoint = activity.findLast(item => item.role === role && item.kind === 'checkpoint');
    return checkpoint ? [[role, { status: checkpoint.status }]] : [];
  }));
  const frameRoles = Object.fromEntries(roles.map(role => {
    const state = states[role];
    const authorizations = authorizationAt({ ...state, authorizations: { ...state.authorizations,
      policies: initialPolicies?.[role]?.authorizations.policies ?? [] } }, cutoff, events, task.id);
    return [role, { ...state, messages, activity, authorizations }];
  }));
  const pending = roles.some(role => frameRoles[role].authorizations.requests.some(request => request.status === 'pending'));
  const publicTask = { ...task, status: finished ? 'completed' : pending ? 'needs_owner' : 'running',
    checkpoints, mappings, result: finished ? task.result : null };
  frameRoles.Alice.tasks = [publicTask];
  const projected = researchAudienceState(frameRoles.Alice, frameRoles.Bob,
    { replay: true, endedAt: finished ? event.at : null });
  const exposePrompt = item => item.kind === 'command' && item.source === 'user' && item.from === 'owner:Alice'
    ? { ...item, text: prompt } : item;
  projected.activity = projected.activity.map(exposePrompt);
  for (const role of roles) {
    const agent = projected.agents[role];
    agent.activity = agent.activity.map(exposePrompt);
    for (const request of agent.authorization.requests) {
      request.intent.fields = frameRoles[role].authorizations.requests.find(item => item.id === request.id).intent.fields;
    }
  }
  const receipt = task.result.reservation;
  const booking = receipt && activity.find(item => item.name === 'reservation_submit' && item.status === 'completed'
    && item.details?.result?.operationId === receipt.operationId);
  if (booking) {
    const chapter = projected.activity.find(item => item.id === booking.id);
    projected.timeline.push({ ...chapter, receipt });
    projected.timeline.sort((first, second) => first.sequence - second.sequence);
  }
  return { ...projected, workspaceId: `replay:${id}` };
}

function pairOffers(result, transfers, resource) {
  const evidence = result.receipts.map(id => transfers.find(transfer => transfer.message.id === id));
  assert(evidence.every(item => item?.message.resourceId === resource));
  assert.deepEqual(evidence.map(({ message }) => message.from).sort(), roles);
  return evidence;
}

function matchingPresentationReview(result, events, offers, transfers) {
  const offeredTypes = new Map(offers.map(({ message }) => [message.from, message.payload.recordType]));
  const [aliceType, bobType] = roles.map(role => offeredTypes.get(role));
  const finalMappings = new Set(result.mappings.map(hashPayload));
  const deliveries = new Map(transfers.map(item => [item.message.id, item]));
  for (const review of events) {
    if (review.kind !== 'message' || review.name !== 'alignment_accept' || review.details?.status !== 'accepted') continue;
    for (const mapping of review.details.mappings) {
      const { source, target, relation, sourceRefs, ontologyHashes } = mapping;
      if (!['exact', 'close', 'conditional'].includes(relation) || !finalMappings.has(hashPayload(mapping))
        || !((source === aliceType && target === bobType) || (source === bobType && target === aliceType))) continue;
      const definitions = sourceRefs?.map(id => deliveries.get(id));
      if (definitions?.length !== roles.length || !definitions.every(item => item?.message.resourceId === 'working-ontology'
        && item.delivery.sequence < review.sequence)) continue;
      const verified = roles.every(role => {
        const ontology = definitions.find(({ message }) => message.from === role)?.message.payload.ontology;
        if (ontology?.owner !== role || ontology.taskType !== 'select_presentation') return false;
        const { hash, ...payload } = ontology;
        const type = offeredTypes.get(role);
        const definition = type === source ? mapping.sourceDefinition : mapping.targetDefinition;
        return hash === ontologyHashes?.[role] && hash === hashPayload(payload)
          && ontology.modules.some(module => module.concepts.some(term => term.id === type && term.definition === definition));
      });
      if (verified) return { review, definitions };
    }
  }
  assert.fail('An accepted mapping between the offered presentation types must cite both verified ontology deliveries.');
}

function checkStageEvidence(type, result, events, offers, transfers) {
  if (type === 'schedule') {
    assert(result.meeting?.time);
    for (const { message } of offers) {
      assert.deepEqual(message.fields, ['slots']);
      assert(message.payload.slots.every(slot => Object.keys(slot).every(key => ['date', 'day', 'status', 'time'].includes(key))),
        'Availability evidence must use only the scoped calendar projection.');
    }
    return [];
  }
  assert(offers.every(({ message }) => message.payload.reportIds.includes(result.report.id)));
  const { review, definitions } = matchingPresentationReview(result, events, offers, transfers);
  return [...definitions.map(({ message, delivery }) => [delivery, 'ontology', `${message.from} shares its working ontology`]),
    [review, 'accepted', `${review.from} accepts a mapping between the exchanged definitions`]];
}

export function recordLiveResearchCapture({ workspaceId, type, taskId, prompt, final, snapshots, recoveries = [] }) {
  const scenario = cases[type];
  assert(scenario, 'Choose one of the three exhibit cases.');
  for (const role of roles) {
    assert.equal(final[role]?.workspaceId, workspaceId);
    assert.equal(final[role].owner, role);
    assert.equal(final[role].conference.synthetic, true, 'Only the synthetic demonstration conference may be recorded.');
    assert.equal(final[role].profile.synthetic, true, 'Only synthetic role profiles may be recorded.');
  }
  const task = final.Alice.tasks.find(item => item.id === taskId);
  assert.equal(task?.mode, 'native');
  assert.equal(task.type, type);
  assert.equal(task.status, 'completed');
  assert.equal(task.result.outcome, scenario.outcome);
  assert.equal(task.origin?.kind, 'agent', 'The rehearsal must start in the audience chat.');
  assert.equal(task.origin.role, 'Alice');
  assert.equal(task.ownerGoal, prompt, 'The recorded owner prompt must match the actual task input.');

  const events = observedEvents(final, taskId);
  const started = events.find(item => item.kind === 'command' && item.role === 'Alice' && item.source === 'user');
  const delivered = events.find(item => item.kind === 'message' && item.name === 'collaboration_request'
    && item.status === 'received' && item.messageId === task.initialRequestId && item.from === 'Alice' && item.to === 'Bob');
  const completed = events.find(item => item.kind === 'result' && item.status === 'completed' && item.role === 'Alice');
  assert(started && delivered && completed, 'Record the owner’s authenticated prompt, peer request and final verified result.');
  assert.equal(started.text, prompt);
  const opening = task.exchanges.find(item => item.id === delivered.messageId && item.kind === 'collaboration_request');
  const peerOpening = final.Bob.tasks.find(item => item.id === taskId)?.exchanges.find(item => item.id === delivered.messageId);
  assert(opening?.signature && opening.receipt?.signature);
  assert.deepEqual(opening.payload, delivered.details);
  assert.deepEqual(opening.receipt, peerOpening?.receipt);
  assert.equal(opening.receipt.status, 'received');
  assert.equal(opening.receipt.operationId, delivered.messageId);
  assert.equal(opening.receipt.receiver, 'Bob');
  assert.equal(opening.receipt.payloadHash, hashPayload(opening.payload));
  assert.deepEqual(completed.details, task.result);

  const transfers = verifiedMessages(final, taskId, events);
  const milestones = [[started, 'started', 'Alice receives her owner’s request'],
    [delivered, 'requested', 'Alice’s collaboration request reaches Bob']];
  const source = {
    kind: 'native', harness: 'Hermes', entryPoint: 'audience-chat', outcome: task.result.outcome, capturedAt: snapshots?.at(-1)?.at ?? completed.at,
    openingReceipt: opening.receipt,
    recoveries: recoveries.map(({ at, code }) => ({ at, code })),
    seeds: Object.fromEntries(roles.map(role => {
      const { version, hash } = final[role].profile.seed;
      return [role, { version, hash }];
    })),
    runs: Object.fromEntries(roles.map(role => [role, events.filter(event => event.kind === 'run' && event.role === role
      && event.name === 'native_run' && event.status === 'started' && event.sequence < completed.sequence).length])),
  };
  const relevantDeliveries = transfers.filter(({ delivery }) => delivery.sequence <= completed.sequence);
  if (scenario.resource) {
    const offers = pairOffers(task.result, relevantDeliveries, scenario.resource);
    milestones.push(...checkStageEvidence(type, task.result, events, offers, relevantDeliveries));
    milestones.push(...offers.map(({ message, delivery }) => [delivery, 'shared', `${message.from} ${scenario.delivered}`]));
    source.verifiedDeliveries = offers.map(({ message }) => ({ operationId: message.id, payloadHash: message.receipt.payloadHash,
      from: message.from, to: message.to, resourceId: message.resourceId }));
  } else {
    const { booking, booked, permission, agenda, sources, disclosures } = discussionEvidence(final, task, events, relevantDeliveries);
    milestones.push(...disclosures.flatMap(({ message, waiting, approved, delivery }) => [
      [waiting, 'waiting', `${message.from} requests permission to ${isPeerRequest(message) ? 'send a follow-up' : 'share material'}`],
      [approved, 'approved', `${message.from}’s owner approves the disclosed fields`],
      [delivery, 'delivered', `The authorized ${isPeerRequest(message) ? 'follow-up' : 'material'} reaches ${message.to}`],
    ]));
    for (const { message, delivery } of sources) {
      if (!milestones.some(([event]) => event.id === delivery.id)) milestones.push([delivery, 'source', `${message.to} receives agenda evidence from ${message.from}`]);
    }
    milestones.push([permission.waiting, 'booking-requested', `${booking.owner} requests permission to book the room`],
      [permission.approved, 'booking-approved', `${booking.owner}’s owner approves the booking`],
      [booked, 'booked', 'The reservation service confirms the room']);
    source.verifiedBooking = { requestId: permission.request.id, owner: booking.owner, receipt: booking.receipt, agenda };
    source.verifiedDisclosures = disclosures.map(({ message, request, delivery }) => ({ operationId: message.id,
      requestId: request.id, receivedAt: message.receipt.receivedAt, payloadHash: message.receipt.payloadHash,
      owner: message.from, recipient: message.to, requestedFields: request.intent.fields, approvedFields: message.fields,
      deliveryEventId: delivery.id, includedInResult: task.result.receipts.includes(message.id) }));
  }
  milestones.push([completed, 'completed', scenario.completed]);
  const first = Date.parse(started.at);
  const uniqueMilestones = [...new Map(milestones.map(step => [step[0].id, step])).values()];
  const frames = uniqueMilestones.sort(([a], [b]) => a.sequence - b.sequence).map(([event, milestone, label]) => ({
    eventId: event.id, at: event.at, offsetMs: Date.parse(event.at) - first, milestone, label: { en: label },
    state: projectFrame(final, events, relevantDeliveries, task, event, prompt, scenario.id, snapshots?.[0]?.states),
  }));
  return validateResearchReplay({ schemaVersion: 1, id: scenario.id, taskType: type, title: { en: scenario.title }, source, frames });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [input, output] = process.argv.slice(2);
  assert(input && output, 'Usage: node scripts/record-live-research-capture.mjs CAPTURE.json OUTPUT.json');
  const replay = recordLiveResearchCapture(JSON.parse(await readFile(input, 'utf8')));
  await writeFile(output, JSON.stringify(replay) + '\n', { flag: 'wx' });
  console.log(`Saved ${replay.id} with ${replay.frames.length} observed milestones.`);
}
