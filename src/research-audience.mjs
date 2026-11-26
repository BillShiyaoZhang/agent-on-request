import { hashPayload } from './runtime-helpers.mjs';
import { researchProfile } from './research-profiles.mjs';

const roles = ['Alice', 'Bob'];
const peerOf = role => role === 'Alice' ? 'Bob' : 'Alice';
const seedCache = new Map();
const demoFactTypes = new Set(['OntologyArtifactVersion', 'MappingSet', 'ExperimentRun', 'MetricObservation', 'ResearchClaim',
  'UserStudy', 'StudySession', 'Observation', 'Finding', 'DesignImplication', 'DesignAlternative']);

function presentationSeed(role, profile) {
  if (!profile?.synthetic) return null;
  const cached = seedCache.get(role);
  if (cached?.seed.hash === profile.seed?.hash) return cached;
  const seed = researchProfile(role);
  if (seed.synthetic && seed.seed.hash === profile.seed?.hash) {
    seedCache.set(role, seed);
    return seed;
  }
  return null;
}

function verifiedMessages(messages) {
  return messages.filter(message => message.payload !== undefined && message.receipt?.status === 'received'
    && message.receipt.operationId === message.id && message.receipt.receiver === message.to
    && message.receipt.payloadHash === hashPayload(message.payload));
}

function graph(profile, seed, messages, role, owned) {
  const types = new Map((seed?.ontology.modules ?? []).flatMap(module => module.concepts).map(term => [term.id, term.label]));
  // The observer can see the shape of selected synthetic seed facts. Their
  // instance labels, values, private sources and later edits belong to the owner.
  const examples = (seed?.knowledge.nodes ?? []).filter(node => demoFactTypes.has(node.type.split(':').at(-1)));
  const nodes = owned ? structuredClone(profile.knowledge.nodes) : examples.map(({ id, type }) => ({ id, type, label: types.get(type), sample: true }));
  const ids = new Set(nodes.map(node => node.id));
  const edges = owned ? structuredClone(profile.knowledge.edges) : (seed?.knowledge.edges ?? [])
    .filter(edge => ids.has(edge.source) && ids.has(edge.target)).map(({ id, source, target, relation }) => ({ id, source, target, relation }));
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
  return { nodes, edges, scope: owned ? 'owner' : seed ? 'demo-and-received' : 'received' };
}

function skillCatalog(skills) {
  return (skills ?? []).map(({ id, label, description, modules, inputTypes, outputTypes, tools, sideEffects, enabled, origin }) =>
    ({ id, label, description, modules, inputTypes, outputTypes, tools, sideEffects, enabled, origin }));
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
  const { id, type, status, mode, createdAt, checkpoints, result, mappings, ontology, error, ownerGoal, origin, durationMinutes, timeWindow } = task;
  const progress = replay ? Object.fromEntries(Object.entries(checkpoints ?? {}).map(([role, value]) => [role, { status: value.status }])) : checkpoints;
  return { id, type, status, mode, createdAt, checkpoints: progress, result, mappings,
    ...(origin ? { origin: { kind: origin.kind, role: origin.role } } : {}), ...(type === 'schedule' ? { durationMinutes, timeWindow } : {}),
    ...(replay ? {} : { ontology, error, ownerGoal }) };
}

function timelineOf(activity, messages, agents) {
  const delivered = new Map(messages.map(message => [message.id, message]));
  const seen = new Set();
  return activity.flatMap(event => {
    if (!['command', 'run', 'message', 'checkpoint', 'approval', 'result'].includes(event.kind)) return [];
    const { id, taskId, role, kind, name, at, sequence, status, messageId, requestId } = event;
    const key = messageId ?? (kind === 'result' ? `${taskId}:${event.resultHash}` : id);
    if (seen.has(key)) return [];
    seen.add(key);
    const message = delivered.get(messageId);
    const request = agents[role]?.authorization.requests?.find(item => item.id === requestId);
    const fields = message?.fields ?? (name === 'owner_decision' && status === 'approved' ? request?.approvedIntent?.fields : undefined);
    return [{ id, taskId, role, kind, name, at, sequence, status, messageId, requestId,
      from: event.from, to: event.to, details: event.details, ...(fields ? { fields } : {}),
      ...(message ? { receipt: message.receipt, graphNodeId: message.id, resourceId: message.resourceId } : {}) }];
  });
}

/** Project the owner-authorized view for the exhibit. This view is presented
 * to humans only and never feeds a Hermes prompt or grants action authority. */
export function researchAudienceState(ownerState, peerState, { seedProfiles, endedAt = null, replay = false } = {}) {
  const { owner, workspaceId } = ownerState;
  const taskIds = new Set(ownerState.tasks.filter(task => !replay || task.type !== 'research_work').map(task => task.id));
  const messages = verifiedMessages(ownerState.messages).filter(message => taskIds.has(message.taskId));
  const messageIds = new Set(messages.map(message => message.id));
  const activity = ownerState.activity.filter(event => taskIds.has(event.taskId)
    && !(event.kind === 'message' && event.name === 'peer_send' && !messageIds.has(event.messageId))).map(event => replay ? sharedEvent(event) : event);
  const tasks = ownerState.tasks.filter(task => taskIds.has(task.id)).map(task => publicTask(task, replay));
  const agents = Object.fromEntries(roles.map(role => {
    const owned = !replay && role === owner;
    const state = role === owner ? ownerState : peerState;
    const profile = state.profile;
    const seed = seedProfiles?.[role] ?? presentationSeed(role, profile);
    const shared = messages.findLast(message => message.from === role && message.resourceId === 'working-ontology');
    const sharedSkills = messages.findLast(message => message.from === role && message.resourceId === 'capabilities');
    const skills = skillCatalog(owned || seed ? profile.skills : sharedSkills?.payload.skills);
    const authorization = owned ? state.authorizations : authorizationSummary(state.authorizations);
    const roleActivity = activity.filter(event => event.role === role);
    return [role, { role, field: profile.field, summary: profile.description, ontology: owned ? profile.ontology : seed?.ontology ?? shared?.payload.ontology ?? null,
      sharedOntology: shared?.payload.ontology ?? null, knowledge: graph(profile, seed, messages, role, owned), skills,
      capabilities: [...new Set(skills.flatMap(skill => skill.tools ?? []))], authorization, activity: roleActivity,
      status: roleActivity.at(-1)?.status ?? 'idle' }];
  }));
  const resources = new Map([...(ownerState.profile.materials ?? []), ...(ownerState.artifacts ?? [])]
    .map(resource => [resource.id, resource.label ?? resource.title]));
  const controls = { owner, policyCandidates: ownerState.policyCandidates, authorizations: { ...ownerState.authorizations,
    requests: (ownerState.authorizations?.requests ?? []).map(request => ({ ...request, resourceLabel: resources.get(request.intent.resourceId) })) } };
  return { workspaceId, owner, endedAt, conference: ownerState.conference, tasks, activity, messages, agents, timeline: timelineOf(activity, messages, agents),
    ...(replay ? {} : { ownerState: controls }) };
}
