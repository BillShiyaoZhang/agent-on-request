import { hashPayload } from './runtime-helpers.mjs';
import { matchesResearchPresentationSeed, researchProfile } from './research-profiles.mjs';

const roles = ['Alice', 'Bob'];
const peerOf = role => role === 'Alice' ? 'Bob' : 'Alice';
const seedCache = new Map();
const demoFactTypes = new Set(['OntologyArtifactVersion', 'MappingSet', 'ExperimentRun', 'MetricObservation', 'ResearchClaim',
  'UserStudy', 'StudySession', 'Observation', 'Finding', 'DesignImplication', 'DesignAlternative']);

function presentationSeed(role, profile, priorManifest) {
  if (!profile?.synthetic) return null;
  const matches = seed => seed?.synthetic && (seed.seed.hash === profile.seed?.hash
    || matchesResearchPresentationSeed(role, profile.seed, priorManifest, seed.seed));
  const cached = seedCache.get(role);
  if (matches(cached)) return cached;
  const seed = researchProfile(role);
  if (matches(seed)) {
    seedCache.set(role, seed);
    return seed;
  }
  return null;
}

function verifiedDelivery(message) {
  return message.payload !== undefined && message.receipt?.status === 'received'
    && message.receipt.operationId === message.id && message.receipt.receiver === message.to
    && message.receipt.payloadHash === hashPayload(message.payload);
}

function inquiryResult(task, delivered) {
  const result = task.result;
  if (!result) return null;
  const id = result.receipts?.[0];
  const declined = result.outcome === 'capability_inquiry_declined';
  const reply = declined ? task.exchanges?.find(exchange => exchange.id === id && verifiedDelivery(exchange)) : delivered.get(id);
  const requester = task.origin?.role;
  if (!reply || task.origin?.kind !== 'agent' || !task.initialRequestId || !roles.includes(requester)
    || reply.to !== requester || reply.from !== peerOf(requester) || reply.taskId !== task.id) return null;
  const proof = { outcome: result.outcome, from: reply.from, receipts: [reply.id], receipt: reply.receipt };
  if (declined && reply.kind === 'capability_inquiry_declined' && reply.payload.replyTo === task.initialRequestId) return proof;
  if (result.outcome === 'capabilities_received' && reply.resourceId === 'capabilities' && reply.replyTo === task.initialRequestId
    && Array.isArray(reply.payload.skills)) {
    return { ...proof, skills: reply.payload.skills.map(({ id, label, description }) => ({ id, label, description })) };
  }
  return null;
}

function graph(profile, seed, messages, role, owned, replay) {
  // The live Bob exhibit publishes the reviewed synthetic seed. Only the
  // authenticated owner view uses the working profile as its graph source.
  const fullDemo = !replay && !owned && role === 'Bob' && seed?.synthetic === true;
  let nodes, edges, scope;
  if (owned || fullDemo) {
    ({ nodes, edges } = structuredClone((owned ? profile : seed).knowledge));
    if (fullDemo) nodes.forEach(node => { node.sample = true; });
    scope = owned ? 'owner' : 'demo-full';
  } else {
    const types = new Map((seed?.ontology.modules ?? []).flatMap(module => module.concepts).map(term => [term.id, term.label]));
    nodes = (seed?.knowledge.nodes ?? []).filter(node => demoFactTypes.has(node.type.split(':').at(-1)))
      .map(({ id, type }) => ({ id, type, label: types.get(type), sample: true }));
    const ids = new Set(nodes.map(node => node.id));
    edges = (seed?.knowledge.edges ?? []).filter(edge => ids.has(edge.source) && ids.has(edge.target))
      .map(({ id, source, target, relation }) => ({ id, source, target, relation }));
    scope = seed ? 'demo-and-received' : 'received';
  }
  const receptions = messages.filter(message => message.to === role);
  if (receptions.length) {
    const source = `received-from:${peerOf(role)}`;
    nodes.push({ id: source, type: 'PeerAgent', label: peerOf(role) });
    for (const message of receptions) {
      nodes.push({ id: message.id, type: 'ReceivedInformation', label: message.resourceId, received: true,
        from: message.from, fields: message.fields, at: message.receipt.receivedAt, taskId: message.taskId,
        source: message.receipt, version: message.sourceVersion });
      edges.push({ id: `source:${message.id}`, source: message.id, target: source, relation: 'receivedFrom', at: message.receipt.receivedAt });
    }
  }
  return { nodes, edges, scope };
}

function skillCatalog(skills) {
  return (skills ?? []).map(({ id, label, description, modules, inputTypes, outputTypes, tools, sideEffects, enabled, origin, actions }) =>
    ({ id, label, description, modules, inputTypes, outputTypes, tools, sideEffects, enabled, origin,
      ...(actions?.length ? { actions: actions.map(({ id: actionId, description, context }) => ({ id: actionId, description, context })) } : {}) }));
}

function authorizationSummary(records = {}) {
  const requests = (records.requests ?? []).map(request => {
    const { id, status, revision, createdAt, intent, approvedIntent } = request;
    return { id, status, revision, createdAt, intent: { taskId: intent.taskId, action: intent.action,
      resourceClass: intent.resourceClass, recipient: intent.recipient, purpose: intent.purpose },
      ...(approvedIntent ? { approvedIntent: { fields: approvedIntent.fields } } : {}) };
  });
  const policies = (records.policies ?? []).map(({ id, status, effect, actions, resourceClass }) => ({ id, status, effect, actions, resourceClass }));
  const grants = (records.grants ?? []).map(({ id, status, expiresAt, maxUses, uses }) => ({ id, status, expiresAt, maxUses, uses }));
  return { requests, policies, grants };
}

function sharedEvent(event) {
  if (event.kind === 'message' || event.kind === 'result') return event;
  const { details, text, ...metadata } = event;
  return { ...metadata, ...(details !== undefined || text !== undefined ? { redacted: true } : {}) };
}

function publicTask(task, replay) {
  const { id, type, status, mode, modelId, createdAt, checkpoints, result, mappings, ontology, error, ownerGoal, origin, durationMinutes, timeWindow } = task;
  const progress = replay ? Object.fromEntries(Object.entries(checkpoints ?? {}).map(([role, value]) => [role, { status: value.status }])) : checkpoints;
  return { id, type, status, mode, createdAt, checkpoints: progress, result, mappings,
    ...(modelId ? { modelId } : {}),
    ...(origin ? { origin: { kind: origin.kind, role: origin.role } } : {}), ...(type === 'schedule' ? { durationMinutes, timeWindow } : {}),
    ...(replay ? {} : { ontology, error, ownerGoal }) };
}

function timelineOf(activity, delivered, agents) {
  const inquiryReplies = new Set(activity.filter(event => event.kind === 'result' && event.details?.receipt)
    .flatMap(event => event.details.receipts ?? []));
  const seen = new Set();
  return activity.flatMap(event => {
    if (!['command', 'run', 'message', 'checkpoint', 'approval', 'result'].includes(event.kind)) return [];
    const { id, taskId, role, kind, name, at, sequence, status, messageId, requestId } = event;
    if (kind === 'message' && inquiryReplies.has(messageId)) return [];
    const key = messageId ?? (kind === 'result' ? `${taskId}:${event.resultHash}` : id);
    if (seen.has(key)) return [];
    seen.add(key);
    const message = delivered.get(messageId);
    const request = agents[role]?.authorization.requests?.find(item => item.id === requestId);
    const fields = message?.fields ?? (name === 'owner_decision' && status === 'approved' ? request?.approvedIntent?.fields : undefined);
    const inquiryReceipt = (kind === 'result' || name === 'capability_inquiry') && event.details?.receipt;
    const counterpart = kind === 'result' && inquiryReceipt ? { from: event.details.from, to: role } : { from: event.from, to: event.to };
    return [{ id, taskId, role, kind, name, at, sequence, status, messageId, requestId,
      ...counterpart, details: event.details, ...(fields ? { fields } : {}), ...(inquiryReceipt ? { receipt: inquiryReceipt } : {}),
      ...(message ? { receipt: message.receipt, graphNodeId: message.id, resourceId: message.resourceId } : {}) }];
  });
}

/** Project the exhibit for human visitors. The synthetic graph projection is
 * independent of Hermes context and owner action authority. */
export function researchAudienceState(ownerState, peerState, { seedProfiles, endedAt = null, replay = false } = {}) {
  const { owner, workspaceId } = ownerState;
  const visibleTasks = ownerState.tasks.filter(task => !replay || task.type !== 'research_work');
  const taskIds = new Set(visibleTasks.map(task => task.id));
  const messages = ownerState.messages.filter(message => taskIds.has(message.taskId) && verifiedDelivery(message));
  const delivered = new Map(messages.map(message => [message.id, message]));
  const inquiries = new Map(visibleTasks.filter(task => task.type === 'capability_inquiry').map(task => [task.id, inquiryResult(task, delivered)]));
  const activity = ownerState.activity.flatMap(event => {
    if (!taskIds.has(event.taskId) || event.kind === 'message' && event.name === 'peer_send' && !delivered.has(event.messageId)) return [];
    if (event.kind === 'result' && inquiries.has(event.taskId)) {
      const result = inquiries.get(event.taskId);
      return result ? [{ ...event, details: result }] : [];
    }
    return [replay ? sharedEvent(event) : event];
  });
  const tasks = visibleTasks.map(task => publicTask(inquiries.has(task.id) ? { ...task, result: inquiries.get(task.id) } : task, replay));
  const agents = Object.fromEntries(roles.map(role => {
    const owned = !replay && role === owner;
    const state = role === owner ? ownerState : peerState;
    const profile = state.profile;
    const seed = seedProfiles?.[role] ?? presentationSeed(role, profile, state.seedManifest ?? state.workspace?.manifest);
    const shared = messages.findLast(message => message.from === role && message.resourceId === 'working-ontology');
    const sharedSkills = messages.findLast(message => message.from === role && message.resourceId === 'capabilities');
    const skills = skillCatalog(owned ? profile.skills : seed?.skills ?? sharedSkills?.payload.skills?.filter(skill =>
      replay || profile.skills?.some(active => active.id === skill.id)));
    const authorization = owned ? state.authorizations : authorizationSummary(state.authorizations);
    const roleActivity = activity.filter(event => event.role === role);
    return [role, { role, field: profile.field, summary: profile.description, ontology: owned ? profile.ontology : seed?.ontology ?? shared?.payload.ontology ?? null,
      sharedOntology: shared?.payload.ontology ?? null, knowledge: graph(profile, seed, messages, role, owned, replay), skills,
      capabilities: [...new Set(skills.flatMap(skill => skill.tools ?? []))], authorization, activity: roleActivity,
      status: roleActivity.at(-1)?.status ?? 'idle' }];
  }));
  const resources = new Map([...(ownerState.profile.materials ?? []), ...(ownerState.artifacts ?? [])]
    .map(resource => [resource.id, resource.label ?? resource.title]));
  const controls = { owner, policyCandidates: ownerState.policyCandidates, authorizations: { ...ownerState.authorizations,
    requests: (ownerState.authorizations?.requests ?? []).map(request => ({ ...request, resourceLabel: resources.get(request.intent.resourceId) })) } };
  return { workspaceId, owner, endedAt, conference: ownerState.conference, tasks, activity, messages, agents, timeline: timelineOf(activity, delivered, agents),
    ...(replay ? {} : { ownerState: controls, model: ownerState.model }) };
}
