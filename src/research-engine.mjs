import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomBytes, createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { AuthorizationLedger } from './authorization-ledger.mjs';
import { researchProfile, researchConference, researchWorkspaceManifest, selectWorkingOntology } from './research-profiles.mjs';
import { experienceDirectory, initializeExperienceFiles, experienceSnapshot, saveExperienceFiles } from './research-workspace-store.mjs';
import { AppError, requireThat } from './errors.mjs';
import { canonical, hashPayload } from './runtime-helpers.mjs';
import { defaultResearchCommand } from './research-commands.mjs';
import { guidedCorrespondences } from './research-guided-negotiation.mjs';
import { normalizeResearchTimeWindow, researchIntervalMinutes, researchScheduleStart, scopedResearchAvailability, sharedResearchIntervals } from './research-schedule.mjs';
import { loadWorkspaceSkillActions } from './workspace-skill-actions.mjs';
import { collaborationParticipants, collaborationParticipantInstructions } from './research-participants.mjs';
import { collaborationMessageFor, collaborationOwnerInputFor } from './research-message-context.mjs';
import { defaultHermesModel, hermesModelRoute } from './hermes-model-choice.mjs';

const clone = value => structuredClone(value);
const other = role => role === 'Alice' ? 'Bob' : 'Alice';
const digest = value => createHash('sha256').update(String(value)).digest('hex');
const TASKS = ['schedule', 'select_presentation', 'prepare_discussion'];
const ROLE_NAMES = ['Alice', 'Bob'];
const rehearsalActions = { schedule: 'find-overlap', select_presentation: 'choose-presentation' };
const INQUIRY = 'capability_inquiry';
const inquiryTools = new Set(['task_status', 'authorization_check', 'authorization_request', 'peer_send', 'task_checkpoint', 'receipt_inspect']);
const finished = ['completed', 'partial', 'cancelled'];
const hasText = fields => Object.values(fields ?? {}).some(value => typeof value === 'string' && value.trim());
const latestAvailability = (messages, role) => messages.findLast(message =>
  message.from === role && message.resourceId === 'availability' && Array.isArray(message.payload?.slots));
const pendingMappingReviews = (task, role) => (task.proposals ?? []).filter(proposal => proposal.from === other(role) && proposal.status === 'proposed')
  .map(proposal => ({ proposalId: proposal.id, from: proposal.from }));
const reservationOrganizer = task => task.type === 'prepare_discussion' && !task.origin ? 'Alice' : task.initiator;
const purpose = 'academic_coordination';
const activityDetails = value => {
  if (value === undefined) return undefined;
  const encoded = JSON.stringify(value);
  return encoded.length <= 24000 ? clone(value) : { truncated: true, preview: encoded.slice(0, 24000) };
};
const cleanFields = fields => {
  requireThat(fields && typeof fields === 'object' && !Array.isArray(fields) && Object.keys(fields).length > 0 && Object.keys(fields).length <= 16,
    'ARTIFACT_FIELDS', 'Provide a bounded field object.');
  for (const [key, value] of Object.entries(fields)) {
    requireThat(/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)
      && !['__proto__', 'prototype', 'constructor', 'owner', 'role', 'authorization', 'public', 'visibility'].includes(key),
    'ARTIFACT_FIELDS', `Field name ${key} is not allowed.`);
    requireThat(typeof value === 'string', 'ARTIFACT_FIELDS', `Field ${key} must be text, but received ${Array.isArray(value) ? 'an array' : typeof value}. Use a string for counts too, for example attendees: "2".`);
    requireThat(value.length <= 8000, 'ARTIFACT_FIELDS', `Field ${key} exceeds 8000 characters.`);
  }
  return clone(fields);
};
const minute = time => { const [h, m] = time.split(':').map(Number); return h * 60 + m; };
const interval = row => { const [a, b] = row.time.split(/[–—-]/); return [minute(a), minute(b)]; };
function validateReservationFields(fields) {
  const required = ['title', 'day', 'time', 'attendees', 'agenda'];
  const describe = value => {
    const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    const encoded = JSON.stringify(value) ?? String(value);
    return `${type} ${encoded.length > 200 ? encoded.slice(0, 200) + '…' : encoded}`;
  };
  requireThat(fields && typeof fields === 'object' && !Array.isArray(fields), 'RESERVATION_FIELDS',
    `Reservation fields must be an object containing ${required.join(', ')}. Received ${describe(fields)}.`);
  for (const key of required) {
    requireThat(Object.hasOwn(fields, key), 'RESERVATION_FIELDS',
      `Missing reservation field "${key}". Required text fields: ${required.join(', ')}. Received fields: ${Object.keys(fields).join(', ') || '(none)'}.`);
    const value = fields[key];
    if (key === 'day') requireThat(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].includes(value), 'RESERVATION_FIELDS',
      `Reservation field "day" must be a weekday string: Mon, Tue, Wed, Thu, Fri, Sat, Sun. Received ${describe(value)}.`);
    else if (key === 'time') requireThat(typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d[–-]([01]\d|2[0-3]):[0-5]\d$/.test(value)
      && interval(fields)[0] < interval(fields)[1], 'RESERVATION_FIELDS',
    `Reservation field "time" must use a valid same-day HH:MM–HH:MM interval with start < end, for example "15:00–15:30". Received ${describe(value)}.`);
    else if (key === 'attendees') requireThat(typeof value === 'string' && /^\d{1,4}$/.test(value) && Number(value) >= 1 && Number(value) <= 1000,
      'RESERVATION_FIELDS', `Reservation field "attendees" must be a positive-integer string for 1–1000 people, using 1–4 digits, for example "8". Received ${describe(value)}.`);
    else requireThat(typeof value === 'string' && value.trim().length > 0, 'RESERVATION_FIELDS',
      `Reservation field "${key}" must be non-empty text. Received ${describe(value)}.`);
  }
}
function deliveredResearchSources(w, role) {
  const exchanges = w.tasks.flatMap(task => (task.exchanges ?? []).filter(exchange => exchange.workspaceId === w.id && exchange.taskId === task.id
    && (exchange.from === role || exchange.to === role) && exchange.from !== exchange.to
    && ROLE_NAMES.includes(exchange.from) && ROLE_NAMES.includes(exchange.to)
    && exchange.receipt?.status === 'received' && exchange.receipt.operationId === exchange.id
    && exchange.receipt.receiver === exchange.to && exchange.payload !== undefined && exchange.receipt.payloadHash === hashPayload(exchange.payload)));
  const proposalIds = new Set(w.tasks.flatMap(task => (task.proposals ?? []).filter(proposal => exchanges.some(exchange => exchange.kind === 'alignment_propose'
    && exchange.taskId === task.id && exchange.id === proposal.id && exchange.payload?.id === proposal.id && exchange.from === proposal.from)).map(proposal => proposal.id)));
  return { exchanges, proposalIds };
}

function isDeliveredMessage(w, message) {
  return message.workspaceId === w.id && ROLE_NAMES.includes(message.from) && message.to === other(message.from) && message.payload !== undefined
    && message.receipt?.status === 'received' && message.receipt.operationId === message.id
    && message.receipt.receiver === message.to && message.receipt.payloadHash === hashPayload(message.payload);
}

function hasVerifiedMessageSignatures(w, { receipt, signature, ...envelope }) {
  const { signature: receiptSignature, ...ack } = receipt;
  const senderKey = w.keys?.[envelope.from]?.public;
  const recipientKey = w.keys?.[envelope.to]?.public;
  if (!senderKey || !recipientKey || typeof signature !== 'string' || typeof receiptSignature !== 'string'
    || envelope.payloadHash !== ack.payloadHash) return false;
  try {
    return verify(null, Buffer.from(canonical(envelope)), senderKey, Buffer.from(signature, 'base64'))
      && verify(null, Buffer.from(canonical(ack)), recipientKey, Buffer.from(receiptSignature, 'base64'));
  } catch {
    return false;
  }
}

function selectKnowledgeGraph(profile, messages, args, limit = Infinity) {
  const nodes = [...profile.knowledge.nodes, ...messages.map(message => ({
    id: message.id, type: 'ReceivedInformation', label: message.resourceId,
    properties: ['working-ontology', 'capabilities'].includes(message.resourceId)
      ? { resourceId: message.resourceId, from: message.from, version: message.sourceVersion, sourceRef: message.id, inspect: 'peer_describe' }
      : message.payload, source: message.receipt, version: message.sourceVersion
  }))];
  const query = String(args.query ?? '').toLowerCase();
  const parents = args.type && Number.isFinite(limit)
    ? new Map(profile.ontology.modules.flatMap(module => module.concepts.map(concept => [concept.id, concept.parent])))
    : new Map();
  const matchesType = type => {
    if (!args.type) return true;
    for (let depth = 0; type && depth <= parents.size; depth++, type = parents.get(type)) {
      if (type === args.type || type.endsWith(`:${args.type}`)) return true;
    }
    return false;
  };
  const matches = nodes.filter(node => matchesType(node.type)
    && (!args.ids || args.ids.includes(node.id)) && (!query || JSON.stringify(node).toLowerCase().includes(query)));
  const matchedIds = matches.slice(0, limit).map(node => node.id);
  const ids = new Set(matchedIds);
  let truncated = matches.length > limit;
  for (let depth = 0; depth < Math.min(2, Math.max(0, Number(args.hops ?? 1))); depth++) {
    const frontier = new Set(ids);
    for (const { source, target } of profile.knowledge.edges) {
      if (!frontier.has(source) && !frontier.has(target)) continue;
      for (const id of [source, target]) {
        if (ids.has(id)) continue;
        if (ids.size < limit) ids.add(id);
        else truncated = true;
      }
    }
  }
  const edges = profile.knowledge.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target));
  const selected = Number.isFinite(limit)
    ? [...ids].map(id => nodes.find(node => node.id === id)).filter(Boolean)
    : nodes.filter(node => ids.has(node.id));
  return { nodes: selected, edges, matchedIds, truncated };
}

function boundedOwnerEvidence(profile, graph) {
  const result = { owner: profile.role, ontologyVersion: profile.ontology.version, nodes: [], edges: [], matchedIds: [], truncated: graph.truncated };
  // Leave room below the Explorer response limit while keeping results valid JSON.
  const budget = 23 * 1024 - Buffer.byteLength(JSON.stringify(result));
  let remaining = budget;
  const countBytes = value => Buffer.byteLength(JSON.stringify(value)) + 1;
  for (const node of graph.nodes) {
    const matched = graph.matchedIds.includes(node.id);
    const idBytes = matched ? countBytes(node.id) : 0;
    let preview = node;
    if (countBytes(node) + idBytes > budget) {
      const { id, type, label, source, version } = node;
      preview = { id, type, label, source, version, propertiesOmitted: true };
      result.truncated = true;
    }
    const bytes = countBytes(preview) + idBytes;
    if (bytes > remaining) {
      result.truncated = true;
      continue;
    }
    result.nodes.push(preview);
    if (matched) result.matchedIds.push(node.id);
    remaining -= bytes;
  }
  const included = new Set(result.nodes.map(node => node.id));
  for (const edge of graph.edges.filter(edge => included.has(edge.source) && included.has(edge.target))) {
    const bytes = countBytes(edge);
    if (result.edges.length === 48 || bytes > remaining) {
      result.truncated = true;
      continue;
    }
    result.edges.push(edge);
    remaining -= bytes;
  }
  return clone(result);
}

/** Native agents use the same typed tools as the deterministic rehearsal driver.
 * The service owns identities, source projections, durable authorization and actual receipts.
 */
export class ResearchEngine {
  constructor({ directory, persist = true, nativeClient, knowledge, peerTransport, agentTokens = {} } = {}) {
    this.directory = directory; this.persist = persist; this.nativeClient = nativeClient; this.knowledge = knowledge;
    this.agentTokens = agentTokens; this.workspaces = new Map(); this.ledgers = new Map(); this.queues = new Map();
    this.assignments = new Map(); this.roleBusy = new Map(); this.running = new Set(); this.controllers = new Map(); this.blockedRoles = new Set(); this.closed = false;
    this.projectionRuns = new Map(); this.peerTransport = peerTransport; this.transportQueue = Promise.resolve(); this.fileSaves = new Map(); this.nativeWorkspaceRuns = new Map();
  }
  async init() {
    this.installedSkillIds = Object.fromEntries(ROLE_NAMES.map(role => [role, new Set(researchProfile(role).skills.map(skill => skill.id))]));
    this.skillActions = Object.fromEntries(ROLE_NAMES.map(role => [role, loadWorkspaceSkillActions(role)]));
    await this.peerTransport?.start?.();
    if (this.nativeClient?.check) await Promise.all(ROLE_NAMES.map(role => this.nativeClient.check({ role })));
    // Every audience receives an immutable seed in its own native namespace.
    // The mutable base KG is never a source of initial conditions.
    if (this.persist) await mkdir(this.directory, { recursive: true, mode: 0o700 });
    this.stateDB = new DatabaseSync(this.persist ? path.join(this.directory, 'workspaces.sqlite') : ':memory:');
    this.stateDB.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,state TEXT NOT NULL)');
    for (const entry of this.stateDB.prepare('SELECT id,state FROM workspaces').all()) {
      const w = JSON.parse(entry.state);
      requireThat(w.id === entry.id && w.schemaVersion === 1, 'RESEARCH_STORAGE', 'The collaboration workspace cannot be loaded.', 503);
      this.workspaces.set(w.id, w); this.openLedgers(w);
      for (const report of w.conference.reports ?? []) if (report.topics) {
        for (const role of ROLE_NAMES) {
          w.profiles[role].reportAnnotations ??= [];
          const types = w.profiles[role].ontology.modules.flatMap(module => module.concepts).filter(term => term.parent === `${role.toLowerCase()}:Presentation`);
          if (!w.profiles[role].reportAnnotations.some(annotation => annotation.reportId === report.id)) w.profiles[role].reportAnnotations.push({
            reportId: report.id, topicIds: clone(report.topics[role] ?? []), recordType: types.length === 1 ? types[0].id : null, source: 'legacy-own-annotation-import' });
        }
        delete report.topics;
      }
      w.policyCandidates ??= { Alice: [], Bob: [] };
      w.activity ??= [];
      for (const task of w.tasks) if (task.status === 'running') { task.status = 'paused'; task.error = 'The service restarted. Resume the task to verify its existing receipts.'; }
      for (const task of w.tasks) for (const role of ROLE_NAMES) if (task.nativeRuns?.[role] && task.nativeRuns[role].status !== 'settled') this.blockedRoles.add(role);
      let settledSchedule = false;
      for (const task of w.tasks) if (this.settleEmptyNativeSchedule(w, task)) settledSchedule = true;
      if (settledSchedule) await this.save(w);
      await this.flush(w);
    }
    if (this.nativeClient) for (const role of [...this.blockedRoles]) {
      try { await this.recoverRole(role); }
      catch (error) {
        for (const w of this.workspaces.values()) for (const task of w.tasks) if (task.nativeRuns?.[role]?.status !== 'settled' && task.nativeRuns?.[role]) {
          if (finished.includes(task.status)) continue;
          task.status = 'paused';
          task.error = `${error.code ?? 'HERMES_RUN_UNSETTLED'}: The native run from before the restart is still unconfirmed.`; await this.save(w);
        }
      }
    }
    this.projectionTimer = setInterval(() => { if (!this.closed) for (const w of this.workspaces.values()) this.projectOutbox(w); }, 5000);
    this.projectionTimer.unref();
    return this;
  }
  openLedgers(w) {
    const rows = {};
    for (const role of ROLE_NAMES) {
      const legacy = this.persist ? path.join(this.directory, w.id, `${role.toLowerCase()}.sqlite`) : '';
      rows[role] = new AuthorizationLedger({ owner: `${w.id}:${role}`, filename: this.persist
        ? existsSync(legacy) ? legacy : path.join(experienceDirectory(this.directory, w.id, role), 'authorization.sqlite') : ':memory:' });
    }
    this.ledgers.set(w.id, rows); return rows;
  }
  ledger(w, role) { return this.ledgers.get(w.id)[role]; }
  get(id) { const w = this.workspaces.get(id); requireThat(w, 'RESEARCH_NOT_FOUND', 'The collaboration workspace does not exist.', 404); return w; }
  task(w, id) { const t = w.tasks.find(item => item.id === id); requireThat(t, 'RESEARCH_TASK', 'The task does not exist.', 404); return t; }
  lock(w, fn) {
    const next = (this.queues.get(w.id) ?? Promise.resolve()).then(fn);
    this.queues.set(w.id, next.catch(() => {})); return next;
  }
  async save(w) {
    this.recordResults(w);
    this.stateDB.prepare('INSERT INTO workspaces(id,state) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state').run(w.id, JSON.stringify(w));
    if (this.persist) {
      const snapshot = experienceSnapshot(w);
      const saved = (this.fileSaves.get(w.id) ?? Promise.resolve()).then(() => saveExperienceFiles(this.directory, w.id, snapshot));
      this.fileSaves.set(w.id, saved.catch(() => {})); await saved;
    }
  }
  async transfer(role, value, beforeSend) {
    const transfer = this.transportQueue.then(async () => {
      beforeSend?.();
      const received = this.peerTransport ? await this.peerTransport.transfer(role, value, { beforeSend }) : clone(value);
      requireThat(canonical(received) === canonical(value), 'RESEARCH_TRANSPORT', 'The peer did not receive the same content.', 502);
      return received;
    });
    this.transportQueue = transfer.catch(() => {}); return transfer;
  }
  receivedOntology(w, t, role, { currentTaskOnly = false } = {}) {
    const messages = (currentTaskOnly ? this.verifiedTaskMessages(w, t) : w.messages).filter(message => message.to === role && message.from === other(role)
      && message.resourceId === 'working-ontology');
    const message = messages.findLast(message => message.payload.ontology?.taskType === t.type) ?? messages.at(-1);
    return message ? { ...clone(message.payload.ontology), receivedSource: message.id } : null;
  }
  peerView(w, t, role) {
    const ontology = t ? this.receivedOntology(w, t, role) : null;
    const capability = w.messages.findLast(message => message.to === role && message.from === other(role) && message.resourceId === 'capabilities');
    const skills = (capability?.payload.skills ?? []).filter(skill => this.installedSkillIds[other(role)].has(skill.id));
    return { role: other(role), known: Boolean(ontology || capability), ontology, skills: clone(skills),
      sources: [ontology?.receivedSource, capability?.id].filter(Boolean) };
  }
  async ensureNativeWorkspace(w, role) {
    if (!this.knowledge?.createWorkspace || w.profiles[role].nativeWorkspace) return;
    const key = `${w.id}:${role}`;
    if (!this.nativeWorkspaceRuns.has(key)) {
      const run = this.knowledge.createWorkspace(role, { workspaceId: w.id, profile: clone(w.profiles[role]) }).then(profile => {
        const peerNamespace = w.profiles[other(role)].nativeWorkspace?.namespace;
        requireThat(!peerNamespace || profile.nativeWorkspace?.namespace !== peerNamespace,
          'RESEARCH_KG_ISOLATION', 'Each role requires its own experience namespace.', 503);
        w.profiles[role].nativeWorkspace = profile.nativeWorkspace;
      }).finally(() => this.nativeWorkspaceRuns.delete(key));
      this.nativeWorkspaceRuns.set(key, run);
    }
    await this.nativeWorkspaceRuns.get(key);
  }
  activity(w, event, { ownerOnly = false, sharedDetails = false } = {}) {
    w.activity ??= [];
    const entry = { ...clone(event), id: randomUUID(), sequence: (w.activity.at(-1)?.sequence ?? 0) + 1,
      at: new Date().toISOString(), ownerOnly, sharedDetails,
      ...(event.details === undefined ? {} : { details: activityDetails(event.details) }) };
    w.activity.push(entry); return entry;
  }
  activityView(w, role) {
    return (w.activity ?? []).filter(event => {
      const task = w.tasks.find(t => t.id === event.taskId);
      return task && this.taskVisible(task, role) && (!event.ownerOnly || event.role === role);
    }).map(event => {
      const { ownerOnly, sharedDetails, ...visible } = clone(event);
      if (event.role !== role && !sharedDetails) {
        delete visible.text; delete visible.details;
        if (event.text !== undefined || event.details !== undefined) visible.redacted = true;
      }
      return visible;
    });
  }
  conversation(w, t, from, to, name, details, messageId) {
    for (const role of [from, to]) this.activity(w, { taskId: t.id, role, kind: 'message',
      direction: role === from ? 'outgoing' : 'incoming', source: 'agent', from, to, name, messageId, status: 'received', details }, { sharedDetails: true });
  }
  recordResults(w) {
    for (const t of w.tasks) {
      if (!t.result) continue;
      const resultHash = hashPayload({ status: t.status, result: t.result });
      if ((w.activity ?? []).some(event => event.taskId === t.id && event.kind === 'result' && event.resultHash === resultHash)) continue;
      for (const role of ['research_work', INQUIRY].includes(t.type) ? [t.initiator] : ROLE_NAMES) this.activity(w, { taskId: t.id, role,
        kind: 'result', direction: 'outgoing', from: role, to: `owner:${role}`, name: 'verified_result',
        status: t.status, resultHash, details: t.result }, { sharedDetails: true, ownerOnly: t.type === INQUIRY });
    }
  }
  async flush(w) {
    let changed = false;
    for (const role of ROLE_NAMES) {
      const ledger = this.ledger(w, role);
      for (const item of ledger.pendingOutbox()) {
        const key = `${role}:${item.id}`;
        if (!w.authorizationProjection.some(row => row.key === key)) { w.authorizationProjection.push({ key, role, ...item }); changed = true; }
      }
    }
    // A discoverable local projection is committed before delivery acknowledgement.
    if (changed) await this.save(w);
    if (!this.knowledge) for (const role of ROLE_NAMES) { const ledger = this.ledger(w, role); for (const item of ledger.pendingOutbox()) ledger.acknowledgeOutbox(item.id); }
    else this.projectOutbox(w);
  }
  projectOutbox(w) {
    if (!this.knowledge || this.closed || this.projectionRuns.has(w.id)) return;
    const run = Promise.allSettled(ROLE_NAMES.map(async role => {
      const ledger = this.ledger(w, role);
      for (const item of ledger.pendingOutbox()) {
        try {
          const pendingSeed = !w.profiles[role].nativeWorkspace;
          await this.ensureNativeWorkspace(w, role);
          if (pendingSeed && w.profiles[role].nativeWorkspace) await this.lock(w, () => this.save(w));
          await this.knowledge.project(role, { workspaceId: w.id, ...item });
          ledger.acknowledgeOutbox(item.id);
        }
        catch { break; } // Never delay authorization/execution on an unavailable KG projection.
      }
    }));
    this.projectionRuns.set(w.id, run);
    run.finally(() => this.projectionRuns.delete(w.id)).catch(() => {});
  }
  async create({ audienceExperience = false } = {}) {
    const id = randomUUID(); const tokens = Object.fromEntries(ROLE_NAMES.map(role => [role, randomBytes(32).toString('base64url')]));
    const seeds = ROLE_NAMES.map(role => [role, researchProfile(role)]);
    // The audience opens from the reviewed seeds. Its authorization outbox
    // provisions the same role-scoped native workspaces in the background.
    const profiles = this.knowledge?.createWorkspace && !audienceExperience
      ? Object.fromEntries(await Promise.all(seeds.map(async ([role, profile]) =>
        [role, await this.knowledge.createWorkspace(role, { workspaceId: id, profile })])))
      : Object.fromEntries(seeds);
    if (profiles.Alice.nativeWorkspace && profiles.Bob.nativeWorkspace) requireThat(profiles.Alice.nativeWorkspace.namespace !== profiles.Bob.nativeWorkspace.namespace,
      'RESEARCH_KG_ISOLATION', 'Each role requires its own experience namespace.', 503);
    const keys = Object.fromEntries(ROLE_NAMES.map(role => {
      const pair = generateKeyPairSync('ed25519'); return [role, { private: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), public: pair.publicKey.export({ type: 'spki', format: 'pem' }) }];
    }));
    const w = { schemaVersion: 1, id, projectId: `collaboration:${id}`, createdAt: new Date().toISOString(), ...(audienceExperience ? { audienceExperience } : {}),
      ownerHashes: Object.fromEntries(ROLE_NAMES.map(role => [role, digest(tokens[role])])), keys, profiles,
      conference: researchConference(), seedManifests: Object.fromEntries(ROLE_NAMES.map(role => [role, researchWorkspaceManifest(role)])),
      tasks: [], artifacts: [], messages: [], reservations: [], authorizationProjection: [], policyCandidates: { Alice: [], Bob: [] }, events: [], activity: [] };
    if (this.persist) await initializeExperienceFiles(this.directory, w);
    this.workspaces.set(id, w); this.openLedgers(w);
    for (const role of ROLE_NAMES) for (const template of profiles[role].policyTemplates ?? []) {
      const { key, ...policy } = template;
      this.ledger(w, role).policy({ ...policy, id: key === 'public-materials' ? `standing:${role}` : key === 'coordination' ? `availability:${role}` : `${key}:${role}`, projectId: w.projectId });
    }
    await this.flush(w); await this.save(w);
    return { workspaceId: id, owner: 'Alice', token: tokens.Alice, state: this.view(w, 'Alice') };
  }
  authorize(id, token) {
    const w = this.get(id); const role = ROLE_NAMES.find(name => w.ownerHashes[name] === digest(token ?? ''));
    requireThat(role && !(w.audienceExperience && w.endedAt), 'RESEARCH_OWNER_AUTH', 'Open this workspace with its active owner credential.', 401); return { w, role };
  }
  async claimOwner(id, role) {
    requireThat(ROLE_NAMES.includes(role), 'RESEARCH_ROLE', 'Choose an owner.');
    const w = this.get(id); const token = randomBytes(32).toString('base64url');
    await this.lock(w, async () => {
      requireThat(!w.endedAt, 'RESEARCH_ENDED', 'This experience has ended.', 409);
      w.ownerHashes[role] = digest(token); await this.save(w);
    }); return { token, owner: role, workspaceId: id };
  }
  catalog() {
    return { tasks: TASKS, nativeAvailable: Boolean(this.nativeClient), profiles: Object.fromEntries(ROLE_NAMES.map(role => {
      const p = researchProfile(role); return [role, { role, field: p.field, ontology: { version: p.ontology.version }, skillCount: p.skills.length }];
    })), conference: researchConference() };
  }
  taskVisible(task, role) {
    return task.initiator === role || (task.type !== 'research_work' && (!task.origin || Boolean(task.initialRequestId)));
  }
  taskView(task, role, w) {
    if (task.type === 'research_work' && task.initiator !== role) return { id: task.id, type: task.type, status: task.status };
    const { nativeRuns, ownerGoal, objective, admissionHash, origin, mappingReview, ontology, ontologySelections, ...view } = clone(task);
    view.ontology = { [role]: clone(ontology[role]), [other(role)]: w && task.type !== INQUIRY ? this.receivedOntology(w, task, role) : null };
    view.proposals = (view.proposals ?? []).map(({ localNotes, ...proposal }) => proposal);
    if (origin) view.origin = task.initiator === role ? origin : { kind: origin.kind, role: origin.role };
    if (task.initiator === role) {
      view.ownerGoal = ownerGoal;
      if (objective) view.modelObjective = objective;
    }
    return { ...view, checkpoints: Object.fromEntries(Object.entries(task.checkpoints).map(([owner, checkpoint]) => [owner, owner === role ? clone(checkpoint) : { status: checkpoint.status }])) };
  }
  activeProfile(w, role) {
    const profile = w.profiles[role], installed = this.installedSkillIds[role];
    // A live workspace can outlast an installation. Its historical seed and messages stay intact.
    return { ...profile, skills: profile.skills.filter(skill => installed.has(skill.id)),
      ...(profile.publishedSkillIds === undefined ? {} : { publishedSkillIds: profile.publishedSkillIds.filter(id => installed.has(id)) }) };
  }
  async changeModel(w, model, chatBusy) {
    hermesModelRoute(model);
    await this.lock(w, async () => {
      requireThat(!w.endedAt, 'RESEARCH_ENDED', 'Start a new experience to choose a model.', 409);
      requireThat(!chatBusy() && !w.tasks.some(task => ['running', 'needs_owner'].includes(task.status)),
        'RESEARCH_MODEL_BUSY', 'Wait for the current chat or collaboration to finish.', 409);
      w.model = model;
      await this.save(w);
    });
  }
  view(w, role) {
    const own = clone(this.activeProfile(w, role));
    const visibleTasks = w.tasks.filter(task => this.taskVisible(task, role));
    const sharedTask = visibleTasks.findLast(task => task.type !== 'research_work');
    return { workspaceId: w.id, projectId: w.projectId, owner: role, createdAt: w.createdAt, model: w.model ?? defaultHermesModel, profile: own,
      peer: this.peerView(w, sharedTask, role), conference: clone(w.conference),
      workspace: { role, seed: clone(own.seed), manifest: clone(w.seedManifests?.[role] ?? null),
        seedPath: `workspaces/${role.toLowerCase()}`, runtimePath: `runs/${w.id}/${role.toLowerCase()}`,
        nativeNamespace: own.nativeWorkspace?.namespace ?? null },
      tasks: visibleTasks.map(task => this.taskView(task, role, w)), artifacts: clone(w.artifacts.filter(a => a.owner === role)),
      messages: clone(w.messages.filter(m => m.from === role || m.to === role)),
      activity: this.activityView(w, role),
      authorizations: this.ledger(w, role).list(),
      policyCandidates: clone(w.policyCandidates[role]),
      authorizationProjection: clone(w.authorizationProjection.filter(row => row.role === role)),
      reservations: w.reservations.map(r => ({ ...clone(r), ...(r.owner !== role ? { values: undefined } : {}) })), events: clone(w.events.filter(e => !e.role || e.role === role)) };
  }
  async start(id, input = {}, initiator = 'Alice') {
    const w = this.get(id); const type = input.type; const mode = input.mode ?? 'controlled';
    const { locale, origin, requireReservation } = input;
    const admittedModel = origin ? input.modelId : undefined;
    hermesModelRoute(admittedModel);
    requireThat(ROLE_NAMES.includes(initiator), 'RESEARCH_ROLE', 'Invalid agent role.');
    requireThat(TASKS.includes(type) || ['research_work', 'general', INQUIRY].includes(type), 'RESEARCH_TASK_TYPE', 'Choose a supported collaboration task.');
    requireThat(['controlled', 'native'].includes(mode) && (mode !== 'native' || this.nativeClient), 'RESEARCH_MODE', 'Native Hermes is not configured.', 409);
    requireThat(!['general', INQUIRY].includes(type) || mode === 'native' && origin, 'RESEARCH_MODE', 'This request starts from an authenticated Hermes turn.');
    requireThat(locale === undefined || ['zh', 'en'].includes(locale), 'RESEARCH_LANGUAGE', 'Choose Simplified Chinese or English.');
    if (origin !== undefined) requireThat(origin?.kind === 'agent' && typeof origin.requestId === 'string'
      && /^[A-Za-z0-9:_-]{1,160}$/.test(origin.requestId) && mode === 'native' && type !== 'research_work',
    'RESEARCH_ORIGIN', 'Collaboration admission must come from the current Hermes owner turn.', 403);
    requireThat(input.objective === undefined || type !== INQUIRY && origin && typeof input.objective === 'string' && input.objective.trim()
      && input.objective.length <= 2000, 'RESEARCH_OBJECTIVE', 'Provide a bounded agent-proposed objective.');
    requireThat(requireReservation === undefined || origin && type === 'prepare_discussion' && typeof requireReservation === 'boolean',
      'RESEARCH_OUTCOME', 'Choose a booking result only when a discussion explicitly calls for it.');
    const objective = input.objective?.trim();
    const command = input.command ?? (type === 'research_work' ? input.goal : defaultResearchCommand(type));
    const ownerProvidedCommand = typeof input.command === 'string' || type === 'research_work';
    requireThat(typeof command === 'string' && command.trim().length > 0 && command.length <= (origin ? 8000 : 4000), 'RESEARCH_COMMAND', 'Provide a bounded owner command.');
    requireThat(type === 'schedule' || input.durationMinutes === undefined && input.timeWindow === undefined,
      'RESEARCH_TIME_WINDOW', 'Duration and date window apply to scheduling tasks.');
    const durationMinutes = input.durationMinutes === undefined ? 30 : input.durationMinutes;
    requireThat(Number.isInteger(durationMinutes) && durationMinutes >= 1 && durationMinutes <= 1440,
      'RESEARCH_DURATION', 'Choose a whole-minute duration from 1 to 1440.');
    const timeWindow = normalizeResearchTimeWindow(input.timeWindow);
    // Use the requested window in the idempotency hash. A replay of a relative
    // week after midnight or restart must return the originally resolved dates.
    const admissionHash = origin ? hashPayload({ type, mode, command: command.trim(), objective: objective ?? null, locale: locale ?? null,
      durationMinutes, timeWindow: input.timeWindow ?? null, ...(admittedModel ? { modelId: admittedModel } : {}),
      ...(requireReservation === undefined ? {} : { requireReservation }) }) : null;
    if (type === 'research_work') requireThat(mode === 'native' && typeof input.goal === 'string' && input.goal.trim().length > 0 && input.goal.length <= 4000, 'RESEARCH_GOAL', 'A native research task needs a bounded owner goal.');
    const t = await this.lock(w, async () => {
      requireThat(!w.endedAt && !this.closed, 'RESEARCH_ENDED', 'Start a new identity to begin another experience.', 409);
      requireThat(!origin || origin.role === initiator, 'RESEARCH_ORIGIN', 'The collaboration requester must be the authenticated Hermes role.', 403);
      const existing = origin && w.tasks.find(item => item.origin?.role === initiator && item.origin.requestId === origin.requestId);
      if (existing) {
        requireThat(existing.admissionHash === admissionHash, 'RESEARCH_START_CONFLICT', 'This owner turn already started a different collaboration.', 409);
        if (existing.type !== 'general' && !existing.initialRequestId && existing.status === 'paused') {
          requireThat(existing.type === INQUIRY || !w.tasks.some(item => item !== existing && item.type !== INQUIRY && ['running', 'needs_owner'].includes(item.status)),
            'RESEARCH_BUSY', 'Finish or pause the current task first.', 409);
          await this.deliverOpening(w, existing);
        }
        return existing;
      }
      requireThat(type === INQUIRY || !w.tasks.some(item => item.type !== INQUIRY && ['running', 'needs_owner'].includes(item.status)),
        'RESEARCH_BUSY', 'Finish or pause the current task first.', 409);
      if (mode === 'native') for (const role of type === INQUIRY ? [other(initiator)] : type === 'research_work' ? [initiator] : ROLE_NAMES) {
        if (this.blockedRoles.has(role)) await this.recoverRole(role);
      }
      const modelId = mode === 'native' ? admittedModel ?? w.model : undefined;
      const t = { id: randomUUID(), type, mode, initiator, ownerGoal: command.trim(), ...(locale ? { locale } : {}),
        ...(modelId ? { modelId } : {}),
        ...(origin ? { origin: { kind: 'agent', role: initiator, requestId: origin.requestId }, admissionHash } : {}),
        ...(origin && type === 'general' ? { boundedGeneral: true } : {}),
        ...(requireReservation === undefined ? {} : { requireReservation }),
        ...(objective ? { objective } : {}), status: 'running', createdAt: new Date().toISOString(), durationMinutes, ...(timeWindow ? { timeWindow } : {}),
        ontology: Object.fromEntries(ROLE_NAMES.map(role => [role, this.workingOntology(w, role, type)])),
        proposals: [], mappings: [], checkpoints: {},
        wakeRoles: Object.fromEntries(ROLE_NAMES.map(role => [role, role === initiator && (!origin || type === 'general')])),
        runCounts: { Alice: 0, Bob: 0 },
        result: null, error: null, input: { scheduleTask: w.tasks.findLast(x => x.type === 'schedule' && x.result)?.id ?? null,
          reportTask: w.tasks.findLast(x => x.type === 'select_presentation' && x.result)?.id ?? null } };
      if (type === 'research_work') {
        const peerRole = other(initiator), peerOntology = w.profiles[peerRole].ontology;
        t.ontology[peerRole] = { owner: peerRole, id: peerOntology.id, version: peerOntology.version, hash: peerOntology.hash, modules: [] };
      }
      w.tasks.push(t);
      this.activity(w, { taskId: t.id, role: initiator, kind: 'command', direction: 'incoming', source: ownerProvidedCommand ? 'user' : 'platform',
        from: ownerProvidedCommand ? `owner:${initiator}` : 'controller', to: initiator, name: 'owner_command', text: command.trim(), status: 'received' });
      await this.save(w);
      if (origin && type !== 'general') await this.deliverOpening(w, t);
      return t;
    });
    if (mode === 'controlled') await this.drive(w, t); else if (t.status === 'running') this.wakeNative(w);
    return this.view(w, initiator);
  }
  async deliverOpening(w, t) {
    const from = t.initiator, to = other(from);
    const request = { id: `request:${t.id}`, source: 'agent', requester: from, from, to, taskId: t.id,
      ...(t.type === INQUIRY ? { kind: 'capabilities' } : { kind: 'collaboration_request', workflow: t.type }),
      ...(t.requireReservation === undefined ? {} : { requireReservation: t.requireReservation }),
      ...(t.type === 'schedule' ? { durationMinutes: t.durationMinutes, ...(t.timeWindow ? { timeWindow: t.timeWindow } : {}) } : {}) };
    try {
      await this.exchange(w, t, from, t.type === INQUIRY ? INQUIRY : 'collaboration_request', request, request.id);
    } catch (error) {
      t.status = 'paused';
      t.error = `${error.code ?? 'RESEARCH_TRANSPORT'}: The collaboration request was not confirmed delivered.`;
      await this.save(w);
      throw error;
    }
    t.initialRequestId = request.id;
    (t.requests ??= []).push(request);
    t.status = 'running';
    t.error = null;
    t.wakeRoles[from] = t.type !== INQUIRY;
    await this.save(w);
  }
  workingOntology(w, role, type, moduleIds) {
    if (type === INQUIRY) return null;
    if (type === 'research_work' && moduleIds === undefined) return { owner: role, ...clone(w.profiles[role].ontology), taskType: type };
    return selectWorkingOntology(role, { type, moduleIds }, w.profiles[role]);
  }
  sharedDefinitions(w, t, role) {
    const currentTaskOnly = Boolean(t.boundedGeneral || t.ontologySelections);
    const messages = currentTaskOnly ? this.verifiedTaskMessages(w, t) : w.messages;
    const own = messages.findLast(message => message.from === role && message.resourceId === 'working-ontology'
      && message.payload.ontology?.taskType === t.type);
    const peer = this.receivedOntology(w, t, role, { currentTaskOnly });
    requireThat(own && peer && own.payload.ontology.hash === this.workingOntology(w, role, t.type, t.ontologySelections?.[role]).hash,
      'RESEARCH_ONTOLOGY_REQUIRED', 'Exchange your current task definitions and request the peer definitions before proposing a correspondence.', 409);
    return { own: own.payload.ontology, peer, sources: [own.id, peer.receivedSource] };
  }
  source(w, t, role, id) {
    const p = w.profiles[role];
    if (id === 'availability') return { id, version: p.ontology.version, visibility: 'availability', fields: { slots: scopedResearchAvailability(p.calendar, t.timeWindow) } };
    if (id === 'report-interests') {
      const reports = w.conference.reports.filter(report => (p.reportAnnotations ?? []).some(annotation => annotation.reportId === report.id
        && annotation.topicIds.some(topic => (p.interests ?? []).includes(topic))));
      const recordTypes = [...new Set((p.reportAnnotations ?? []).filter(annotation => reports.some(report => report.id === annotation.reportId)).map(annotation => annotation.recordType).filter(Boolean))];
      return { id, version: p.ontology.version, visibility: 'availability', fields: { reportIds: reports.map(r => r.id), interests: clone(p.interests ?? []),
        recordType: recordTypes.length === 1 ? recordTypes[0] : null } };
    }
    if (id === 'selected-ontology') {
      const moduleIds = t.ontologySelections?.[role];
      requireThat(moduleIds, 'RESEARCH_ONTOLOGY_REQUIRED', 'Select your own modules before offering them to the peer.', 409);
      const ontology = this.workingOntology(w, role, t.type, moduleIds);
      // Existing policies for preset modules do not authorize this newly selected content.
      return { id, version: ontology.hash, visibility: 'coordination', fields: { ontology } };
    }
    if (id === 'working-ontology') return { id, version: p.ontology.version, visibility: 'coordination', fields: { ontology: this.workingOntology(w, role, t.type) } };
    if (id === 'capabilities') {
      const active = this.activeProfile(w, role);
      const published = active.publishedSkillIds === undefined ? active.skills : active.skills.filter(skill => active.publishedSkillIds.includes(skill.id));
      return { id, version: p.seed?.version ?? p.ontology.version, visibility: 'coordination',
        fields: { skills: published.map(({ id, label, description }) => ({ id, label, description })) } };
    }
    const material = p.materials.find(m => m.id === id || m.id.endsWith(`:${id}`));
    if (material) return clone(material);
    const artifact = w.artifacts.find(a => a.id === id && a.owner === role && a.taskId === t.id);
    requireThat(artifact, 'RESEARCH_SOURCE', 'The source does not belong to this agent and task.', 404); return clone(artifact);
  }
  intent(w, t, role, args) {
    const action = args.action ?? 'peer.send'; const source = this.source(w, t, role, args.resourceId ?? args.artifactId);
    requireThat(['peer.send', 'reservation.submit'].includes(action), 'RESEARCH_ACTION', 'Choose a supported action.');
    const fields = args.fields ?? Object.keys(source.fields);
    requireThat(Array.isArray(fields) && fields.length > 0 && new Set(fields).size === fields.length && fields.every(k => Object.hasOwn(source.fields, k)), 'RESEARCH_FIELDS', 'Select existing source fields.');
    let values = Object.fromEntries(fields.map(k => [k, clone(source.fields[k])]));
    let recipient = other(role); let resourceClass = source.visibility === 'public' && source.ownerConfirmedVisibility === true ? 'public' : source.visibility === 'availability' ? 'availability' : 'private';
    if (action === 'peer.send') requireThat(!args.recipient || args.recipient === recipient, 'RESEARCH_RECIPIENT', 'Send only to the paired agent.');
    else {
      const organizer = reservationOrganizer(t);
      requireThat(role === organizer, 'RESERVATION_ORGANIZER', `${organizer} is the designated submitting organizer. Share an approved draft with that agent; only the organizer prepares its own executable form and requests its owner's booking decision.`, 403);
      requireThat(source.kind === 'reservation', 'RESERVATION_DRAFT', 'Prepare a reservation draft first.');
      validateReservationFields(source.fields);
      requireThat(fields.length === Object.keys(source.fields).length, 'RESERVATION_FIELDS', 'A reservation requires the complete reviewed form.');
      const venue = w.conference.venues.find(v => v.id === args.venueId);
      requireThat(venue, 'RESEARCH_VENUE', 'Choose an existing venue.');
      recipient = 'conference-reservations'; resourceClass = 'reservation'; values = { ...values, venueId: venue.id };
    }
    return { taskId: t.id, projectId: w.projectId, action, resourceId: source.id, resourceVersion: String(source.version), resourceClass,
      recipient, purpose, fields: Object.keys(values).sort(), values };
  }
  operationId(intent) { return `op:${hashPayload(intent)}`; }
  async execute(w, t, role, intent, perform) {
    const ledger = this.ledger(w, role); const id = this.operationId(intent);
    let operation = ledger.getOperation(id);
    if (operation?.status === 'succeeded') return clone(operation.receipt);
    const known = w.messages.find(m => m.id === id)?.receipt ?? w.reservations.find(r => r.operationId === id)?.receipt;
    if (known && operation) { ledger.complete(id, { status: 'succeeded', receipt: known }); await this.flush(w); return clone(known); }
    requireThat(!operation || !['dispatching', 'uncertain'].includes(operation.status), 'OPERATION_UNCERTAIN', 'The earlier operation has no confirmed receipt. Reconcile it before submitting again.', 409);
    if (!operation) {
      const check = ledger.check(intent);
      requireThat(check.status === 'allowed', check.status === 'denied' ? 'AUTHORIZATION_DENIED' : 'AUTHORIZATION_REQUIRED', check.reason ?? 'Owner approval is required.', 403);
      operation = ledger.prepare(id, intent);
    }
    ledger.dispatch(id);
    try {
      const receipt = await perform(id); await this.save(w);
      ledger.complete(id, { status: 'succeeded', receipt }); await this.flush(w); return receipt;
    } catch (error) {
      if (ledger.getOperation(id)?.status !== 'succeeded') ledger.complete(id, { status: ['VENUE_UNAVAILABLE', 'RESERVATION_TIME'].includes(error.code) ? 'failed' : 'uncertain' });
      throw error;
    }
  }
  async send(w, t, role, args, { followUpRequest = false } = {}) {
    const intent = this.intent(w, t, role, { ...args, action: 'peer.send' });
    const inquiryRequest = t.type === INQUIRY ? t.initialRequestId : null;
    const availabilityRequest = t.type === 'schedule' && intent.resourceId === 'availability'
      ? t.requests?.findLast(request => request.from === other(role) && request.to === role
        && (request.kind === 'availability' || request.id === t.initialRequestId && request.workflow === 'schedule'))
      : null;
    const replyTo = inquiryRequest ?? availabilityRequest?.id;
    if (inquiryRequest) {
      const ledger = this.ledger(w, role);
      const check = ledger.check(intent);
      if (check.status === 'denied') {
        await this.declineInquiry(w, t, role);
        return { status: 'declined', ...t.result };
      }
      if (check.status !== 'allowed') {
        const request = ledger.request(intent);
        if (request.status === 'pending') t.status = 'needs_owner';
        return request;
      }
    }
    const isOpening = t.type === 'general' && !t.initialRequestId;
    const requestKind = isOpening ? 'collaboration_request' : followUpRequest ? 'peer_request' : null;
    if (isOpening) {
      const draft = w.artifacts.find(artifact => artifact.id === intent.resourceId && artifact.taskId === t.id && artifact.owner === role);
      requireThat(role === t.initiator && draft?.kind === 'brief' && intent.fields.includes('request') && draft.fields.request.trim(),
        'RESEARCH_COLLABORATION_DRAFT', 'Prepare a private brief with a request field and obtain authorization before contacting the peer.', 409);
    }
    const receipt = await this.execute(w, t, role, intent, async id => {
      const payload = clone(intent.values);
      const resourceId = intent.resourceId === 'selected-ontology' ? 'working-ontology' : intent.resourceId;
      const envelope = { id, workspaceId: w.id, taskId: t.id, from: role, to: other(role), resourceId,
        sourceVersion: intent.resourceVersion, fields: intent.fields, payload, payloadHash: hashPayload(payload), mappingHash: hashPayload(t.mappings),
        ...(t.origin || followUpRequest ? { source: 'agent' } : {}), ...(requestKind ? { requestKind } : {}), ...(replyTo ? { replyTo } : {}) };
      const signature = sign(null, Buffer.from(canonical(envelope)), w.keys[role].private).toString('base64');
      const received = await this.transfer(role, { ...envelope, signature }, () => requireThat(!w.endedAt && !this.closed, 'RESEARCH_ENDED', 'This experience has ended.', 409));
      requireThat(verify(null, Buffer.from(canonical(envelope)), w.keys[role].public, Buffer.from(received.signature, 'base64')), 'RESEARCH_SIGNATURE', 'Message signature verification failed.', 503);
      const ack = { operationId: id, status: 'received', receiver: other(role), payloadHash: envelope.payloadHash, receivedAt: new Date().toISOString() };
      const receipt = await this.transfer(other(role), { ...ack, signature: sign(null, Buffer.from(canonical(ack)), w.keys[other(role)].private).toString('base64') });
      if (replyTo || requestKind) requireThat(verify(null, Buffer.from(canonical(ack)), w.keys[other(role)].public, Buffer.from(receipt.signature, 'base64')),
        'RESEARCH_SIGNATURE', 'The peer receipt origin could not be verified.', 503);
      w.messages.push({ ...envelope, signature, receipt });
      if (isOpening) t.initialRequestId = id;
      if (requestKind) {
        (t.requests ??= []).push({ id, taskId: t.id, source: 'agent', requester: role, from: role, to: other(role),
          kind: requestKind, ...(isOpening ? { workflow: 'general' } : {}), messageId: id });
      }
      this.conversation(w, t, role, other(role), 'peer_send', { resourceId: envelope.resourceId, sourceVersion: envelope.sourceVersion,
        fields: envelope.fields, payload, receipt, ...(requestKind ? { requestKind } : {}), ...(replyTo ? { replyTo } : {}) }, id);
      if (inquiryRequest) this.finishInquiry(t, 'completed', { outcome: 'capabilities_received', from: role, skills: payload.skills, receipts: [id] });
      else t.wakeRoles[other(role)] = true;
      return receipt;
    });
    this.reconcile(w, t); return receipt;
  }
  async exchange(w, t, role, name, details, id) {
    requireThat(t.type !== 'general' || t.initialRequestId, 'RESEARCH_COLLABORATION_DRAFT',
      'Send the authorized collaboration request before contacting the peer.', 409);
    const signed = Boolean(t.origin);
    const envelope = { id, workspaceId: w.id, taskId: t.id, from: role, to: other(role), kind: name, payload: details };
    const outgoing = signed ? { ...envelope, signature: sign(null, Buffer.from(canonical(envelope)), w.keys[role].private).toString('base64') } : envelope;
    const received = await this.transfer(role, outgoing, () => requireThat(!w.endedAt && !this.closed, 'RESEARCH_ENDED', 'This experience has ended.', 409));
    if (signed) requireThat(verify(null, Buffer.from(canonical(envelope)), w.keys[role].public, Buffer.from(received.signature, 'base64')),
      'RESEARCH_SIGNATURE', 'The peer request origin could not be verified.', 503);
    const acknowledgment = { operationId: id, receiver: other(role), status: 'received', payloadHash: hashPayload(received.payload) };
    const receipt = await this.transfer(other(role), signed
      ? { ...acknowledgment, signature: sign(null, Buffer.from(canonical(acknowledgment)), w.keys[other(role)].private).toString('base64') } : acknowledgment);
    if (signed) requireThat(verify(null, Buffer.from(canonical(acknowledgment)), w.keys[other(role)].public, Buffer.from(receipt.signature, 'base64')),
      'RESEARCH_SIGNATURE', 'The peer receipt origin could not be verified.', 503);
    t.exchanges ??= []; t.exchanges.push({ ...received, receipt });
    this.conversation(w, t, role, other(role), name, t.type === INQUIRY ? { ...received.payload, receipt } : received.payload, id);
    if (name !== 'capability_inquiry_declined') t.wakeRoles[other(role)] = true;
    return received.payload;
  }
  finishInquiry(t, status, result) {
    t.status = status;
    t.result = result;
    t.error = null;
    t.wakeRoles = { Alice: false, Bob: false };
  }
  async declineInquiry(w, t, role) {
    const id = `decline:${t.id}`, to = t.initiator;
    try {
      await this.exchange(w, t, role, 'capability_inquiry_declined', { id, kind: 'capabilities', source: 'agent', from: role, to,
        taskId: t.id, replyTo: t.initialRequestId }, id);
    } catch (error) {
      t.status = 'paused';
      t.error = `${error.code ?? 'RESEARCH_TRANSPORT'}: The capability reply could not be delivered.`;
      await this.save(w);
      throw error;
    }
    this.finishInquiry(t, 'partial', { outcome: 'capability_inquiry_declined', from: role, receipts: [id] });
  }
  verifiedTaskMessages(w, t) {
    return w.messages.filter(message => message.taskId === t.id && isDeliveredMessage(w, message)
      && (t.type !== 'schedule' || message.resourceId !== 'availability' || hasVerifiedMessageSignatures(w, message)));
  }
  ownerKnowledgeSearch(w, role, args) {
    const profile = w.profiles[role];
    const tasks = new Set(w.tasks.map(task => task.id));
    const received = w.messages.filter(message => message.to === role && tasks.has(message.taskId)
      && isDeliveredMessage(w, message) && hasVerifiedMessageSignatures(w, message));
    return boundedOwnerEvidence(profile, selectKnowledgeGraph(profile, received, args, args.limit ?? 16));
  }
  agendaEvidence(agenda, messages) {
    const verifiedSourceIds = agenda.sourceRefs.filter(id => messages.some(message => message.id === id && message.to === agenda.owner));
    const share = messages.find(message => message.from === agenda.owner && message.resourceId === agenda.id
      && String(message.sourceVersion) === String(agenda.version));
    return { input: { fields: agenda.fields, verifiedSourceIds, sharedFields: share?.payload ?? null },
      receipts: [...verifiedSourceIds, ...(share ? [share.id] : [])] };
  }
  skillEvidence(w, t, messages) {
    if (!Object.hasOwn(rehearsalActions, t.type)) return null;
    const offer = t.type === 'schedule' ? role => latestAvailability(messages, role) : role => messages.findLast(message =>
      message.from === role && message.resourceId === 'report-interests' && Array.isArray(message.payload?.reportIds)
      && (!message.payload.reportIds.length || typeof message.payload.recordType === 'string' && Boolean(message.payload.recordType)));
    const alice = offer('Alice'), bob = offer('Bob');
    if (!alice || !bob) return null;
    const receipts = [alice.id, bob.id];
    if (t.type === 'schedule') return { receipts, input: { slots: { Alice: alice.payload.slots, Bob: bob.payload.slots },
      durationMinutes: t.durationMinutes, timeWindow: t.timeWindow ?? null, earliest: t.timeWindow ? researchScheduleStart(t.createdAt) : null } };
    return { receipts, input: { reportIds: { Alice: alice.payload.reportIds, Bob: bob.payload.reportIds },
      recordTypes: { Alice: alice.payload.recordType ?? null, Bob: bob.payload.recordType ?? null },
      mappings: t.mappings.map(({ source, target, relation }) => ({ source, target, relation })), programIds: w.conference.reports.map(report => report.id) } };
  }
  settleEmptyNativeSchedule(w, t) {
    if (w.endedAt || t.mode !== 'native' || t.type !== 'schedule' || finished.includes(t.status)
      || ROLE_NAMES.some(role => this.ledger(w, role).pendingRequests().some(request => request.intent.taskId === t.id)
        || w.policyCandidates[role].some(candidate => candidate.taskId === t.id && candidate.status === 'pending'))) return false;
    const evidence = this.skillEvidence(w, t, this.verifiedTaskMessages(w, t));
    if (!evidence || sharedResearchIntervals(evidence.input).length) return false;
    t.result = { outcome: 'no_common_time', meeting: null, receipts: evidence.receipts };
    t.status = 'completed';
    t.error = null;
    t.wakeRoles = { Alice: false, Bob: false };
    return true;
  }
  taskSkillActions(w, t, role) {
    const scoped = this.skillActions[role].list(t.type);
    const installed = new Set(this.activeProfile(w, role).skills.map(skill => skill.id));
    return scoped.filter(action => installed.has(action.skillId));
  }
  runRehearsalSkill(w, t, role, evidence) {
    const action = this.taskSkillActions(w, t, role).find(item => item.actionId === rehearsalActions[t.type]);
    requireThat(action, 'RESEARCH_SKILL_SCOPE', 'The assigned workspace is missing the expected result skill action.', 409);
    const arguments_ = { skill: action.skillId, action: action.actionId };
    const event = { taskId: t.id, role, kind: 'tool', direction: 'local', from: role, to: 'local-tools', name: 'skill_action' };
    const started = this.activity(w, { ...event, status: 'started', details: { arguments: arguments_ } });
    try {
      const result = this.skillActions[role].run(action.skillId, action.actionId, evidence.input, t.type);
      this.activity(w, { ...event, from: 'local-tools', to: role, status: 'completed', callId: started.id,
        details: { result: { ...arguments_, result, receipts: evidence.receipts } } });
      return result;
    } catch (error) {
      this.activity(w, { ...event, from: 'local-tools', to: role, status: 'failed', callId: started.id,
        details: { code: error.code ?? 'RESEARCH_SKILL_ACTION', message: 'The workspace skill action could not verify a result.' } });
      throw error;
    }
  }
  reconcile(w, t) {
    if (t.mode !== 'controlled' || !TASKS.includes(t.type) || finished.includes(t.status)) return;
    const messages = this.verifiedTaskMessages(w, t);
    if (t.type === 'prepare_discussion') {
      this.reconcileDiscussion(w, t, messages);
      return;
    }
    const role = t.initiator;
    const evidence = this.skillEvidence(w, t, messages);
    if (!evidence) return;
    if (t.type === 'schedule') {
      const { meeting } = this.runRehearsalSkill(w, t, role, evidence);
      requireThat(meeting === null || typeof meeting?.time === 'string' && typeof meeting.day === 'string'
        && (!t.timeWindow || typeof meeting.date === 'string'), 'RESEARCH_SKILL_RESULT', 'The calendar action must return an interval or null.', 503);
      t.result = { outcome: meeting ? 'common_time_found' : 'no_common_time', meeting, receipts: evidence.receipts };
    } else {
      const { ready, reportId } = this.runRehearsalSkill(w, t, role, evidence);
      requireThat(typeof ready === 'boolean' && (reportId === null || evidence.input.programIds.includes(reportId)),
        'RESEARCH_SKILL_RESULT', 'The presentation action must return readiness and a reviewed program identifier or null.', 503);
      if (!ready) return;
      const report = w.conference.reports.find(item => item.id === reportId) ?? null;
      t.result = { outcome: report ? 'presentation_selected' : 'no_shared_presentation', report: clone(report), mappings: clone(t.mappings), receipts: evidence.receipts };
    }
    t.status = 'completed';
  }
  reconcileDiscussion(w, t, messages) {
    const reservation = w.reservations.find(item => item.taskId === t.id && item.receipt?.status === 'confirmed');
    const needsReservation = t.requireReservation !== false;
    if (needsReservation && !reservation) return;
    const sourced = w.artifacts.filter(agenda => agenda.taskId === t.id && agenda.kind === 'agenda').filter(agenda => {
      const { input } = this.agendaEvidence(agenda, messages);
      return input.verifiedSourceIds.length && hasText(input.fields) && (needsReservation || hasText(input.sharedFields));
    }).map(({ id, owner, version }) => ({ id, owner, version }));
    const receipts = messages.map(message => message.id);
    if (!needsReservation && sourced.length) {
      t.status = 'completed'; t.result = { outcome: 'discussion_plan_prepared', artifacts: [sourced[0]], receipts };
    } else if (reservation && sourced.length && ROLE_NAMES.every(role => messages.some(message => message.from === role))) {
      t.status = 'completed'; t.result = { outcome: 'discussion_prepared', reservation: clone(reservation.receipt), artifacts: sourced, receipts };
    } else if (reservation) t.result = { outcome: 'reservation_confirmed_preparation_pending', reservation: clone(reservation.receipt) };
  }

  confirmNativeResult(w, t, role, candidate) {
    requireThat(role === t.initiator, 'RESEARCH_RESULT_OWNER', 'Only the agent assigned the owner’s goal can confirm the result.', 403);
    requireThat(!ROLE_NAMES.some(owner => this.ledger(w, owner).pendingRequests().some(request => request.intent.taskId === t.id)),
      'RESEARCH_OWNER_REQUIRED', 'Wait for the outstanding owner decision before confirming a result.', 409);
    const messages = this.verifiedTaskMessages(w, t);
    if (t.type === 'prepare_discussion') return this.confirmDiscussion(w, t, role, candidate, messages);
    const evidence = this.skillEvidence(w, t, messages);
    requireThat(evidence, 'RESEARCH_RESULT_EVIDENCE', 'Wait for the relevant information from both agents to be delivered before submitting a choice.', 409);
    if (t.type === 'schedule') {
      const intervals = sharedResearchIntervals(evidence.input);
      const interval = candidate && researchIntervalMinutes(candidate.time);
      const valid = interval && interval.end - interval.start === t.durationMinutes && intervals.some(available =>
        candidate.day === available.day && candidate.date === available.date && interval.start >= available.start && interval.end <= available.end);
      requireThat(candidate === null ? intervals.length === 0 : valid && Object.keys(candidate).every(key => ['day', 'date', 'time'].includes(key)),
        'RESEARCH_RESULT_CANDIDATE', 'Copy a supported candidate with only day, time and date when required. Use candidate: null only when both verified offers have no matching interval.', 409);
      const meeting = candidate && { day: candidate.day, ...(candidate.date ? { date: candidate.date } : {}), time: candidate.time.replace(/\s*[–—-]\s*/, '–') };
      return { outcome: meeting ? 'common_time_found' : 'no_common_time', meeting, receipts: evidence.receipts };
    }
    const matches = this.presentationOptions(w, t, evidence);
    requireThat(matches, 'RESEARCH_RESULT_EVIDENCE', 'The current exchanged presentation types still need a reviewed correspondence.', 409);
    const report = candidate && matches.find(item => item.id === candidate.reportId);
    requireThat(candidate === null ? matches.length === 0 : report && Object.keys(candidate).length === 1,
      'RESEARCH_RESULT_CANDIDATE', 'Choose a report supported by both delivered selections, or submit null if there is no common report.', 409);
    return { outcome: report ? 'presentation_selected' : 'no_shared_presentation', report: clone(report), mappings: clone(t.mappings), receipts: evidence.receipts };
  }

  presentationOptions(w, t, evidence) {
    if (!evidence) return null;
    const { reportIds, recordTypes } = evidence.input;
    if (ROLE_NAMES.some(owner => !reportIds[owner].length)) return [];
    const definitions = Object.fromEntries(ROLE_NAMES.map(owner => [owner, this.receivedOntology(w, t, other(owner))]));
    const comparable = recordTypes.Alice && recordTypes.Bob && t.mappings.some(mapping =>
      ['exact', 'close', 'conditional'].includes(mapping.relation)
      && ((mapping.source === recordTypes.Alice && mapping.target === recordTypes.Bob)
        || (mapping.source === recordTypes.Bob && mapping.target === recordTypes.Alice))
      && ROLE_NAMES.every(owner => mapping.ontologyHashes?.[owner] === definitions[owner]?.hash));
    return comparable ? w.conference.reports.filter(report => ROLE_NAMES.every(owner => reportIds[owner].includes(report.id))) : null;
  }

  confirmDiscussion(w, t, role, candidate, messages) {
    requireThat(candidate && Object.keys(candidate).every(key => ['artifactId', 'operationId'].includes(key)) && Object.keys(candidate).length,
      'RESEARCH_RESULT_CANDIDATE', 'Choose a sourced agenda or a confirmed reservation operation for the requested result.', 409);
    const discussionPlan = t.requireReservation === false;
    const agenda = candidate.artifactId && w.artifacts.find(item => item.id === candidate.artifactId && item.taskId === t.id && item.kind === 'agenda');
    const evidence = agenda && this.agendaEvidence(agenda, messages);
    const hasAgenda = evidence && evidence.input.verifiedSourceIds.length > 0 && hasText(evidence.input.fields)
      && (agenda.owner === role || hasText(evidence.input.sharedFields));
    requireThat(discussionPlan ? hasAgenda && !candidate.operationId : !candidate.artifactId || hasAgenda,
      'RESEARCH_RESULT_EVIDENCE', 'Use a current agenda with actual received sources. A peer-owned agenda must also have been delivered to you.', 409);
    const artifacts = hasAgenda ? [{ id: agenda.id, owner: agenda.owner, version: agenda.version }] : [];
    if (discussionPlan) return { outcome: 'discussion_plan_prepared', artifacts, receipts: evidence.receipts };
    const bookings = w.reservations.filter(item => item.taskId === t.id && item.owner === role && item.receipt?.status === 'confirmed');
    const reservation = candidate.operationId ? bookings.find(item => item.operationId === candidate.operationId) : bookings.length === 1 && bookings[0];
    requireThat(reservation, 'RESEARCH_RESULT_EVIDENCE', 'A booking result requires an actual confirmed reservation receipt. Identify the operation if there is more than one.', 409);
    return { outcome: 'discussion_prepared', reservation: clone(reservation.receipt), artifacts, receipts: evidence?.receipts ?? [] };
  }

  resultContract(w, t, role) {
    if (t.mode !== 'native' || role !== t.initiator) return null;
    const shape = {
      schedule: 'Choose an interval supported by both verified offers. Submit only {day, time, date if requested} as candidate. The service records a verified empty outcome.',
      select_presentation: 'Choose one report supported by the two delivered selections and a reviewed correspondence between their presentation types. Submit candidate {reportId}, or null if the mapped selections have no common report.',
      prepare_discussion: t.requireReservation === false
        ? 'Choose a task agenda with actual peer evidence. Submit candidate {artifactId}. A peer-owned agenda must have been delivered to you.'
        : 'For booking, submit candidate {operationId, optional artifactId} after receiving a confirmed reservation receipt for this task. Include a verified agenda if it forms part of the requested result.',
      general: 'Use the actual delivered reply to answer the owner’s goal. Submit task_checkpoint complete when you have enough evidence to finish.',
    }[t.type];
    if (!shape) return null;
    if (t.type === 'schedule') {
      const evidence = this.skillEvidence(w, t, this.verifiedTaskMessages(w, t));
      const action = this.taskSkillActions(w, t, role).find(item => item.actionId === rehearsalActions.schedule);
      const contract = { tool: 'task_checkpoint', status: 'complete', evidence: shape, evidenceReady: Boolean(evidence) };
      if (!evidence || !action) return contract;
      const { candidates } = this.skillActions[role].run(action.skillId, action.actionId, evidence.input, t.type);
      return { ...contract, candidates, receipts: evidence.receipts };
    }
    const options = t.type === 'select_presentation' && this.presentationOptions(w, t, this.skillEvidence(w, t, this.verifiedTaskMessages(w, t)));
    return { tool: 'task_checkpoint', status: 'complete', evidence: shape,
      ...(options ? { candidates: options.map(({ id, title }) => ({ reportId: id, title })) } : {}) };
  }
  async tool(id, taskId, role, name, args = {}) {
    const w = this.get(id); requireThat(ROLE_NAMES.includes(role), 'RESEARCH_ROLE', 'Invalid agent role.');
    if (name === 'peer_request') {
      // Hermes may emit empty strings for optional tool arguments.
      args = Object.fromEntries(Object.entries(args).filter(([field, value]) => value !== '' || !['kind', 'resourceId'].includes(field)));
    }
    return this.lock(w, async () => {
      const t = this.task(w, taskId);
      requireThat(t.type !== 'research_work' || t.initiator === role, 'RESEARCH_PRIVATE_TASK', 'This research task belongs to the other owner.', 403);
      const readOnly = ['knowledge_search', 'ontology_describe', 'peer_describe', 'authorization_list', 'receipt_inspect', 'task_status', 'resource_search'];
      requireThat(!finished.includes(t.status) || readOnly.includes(name), 'RESEARCH_TASK_CLOSED', 'This task is closed.', 409);
      if (t.type === INQUIRY) this.checkInquiryTool(t, role, name, args);
      if (t.boundedGeneral) this.checkGeneralTool(w, t, role, name, args);
      if (t.requireReservation === false || t.origin && ['schedule', 'select_presentation'].includes(t.type)) {
        requireThat(!['resource_search', 'reservation_submit'].includes(name) && args.action !== 'reservation.submit'
        && !(name === 'artifact_prepare' && args.kind === 'reservation'), 'RESEARCH_COLLABORATION_SCOPE',
        'A venue reservation needs a separate request.', 403);
      }
      const result = await this.toolUnlocked(w, t, role, name, args);
      const settled = name === 'peer_send' && this.settleEmptyNativeSchedule(w, t);
      await this.flush(w); await this.save(w);
      if (settled) this.stopAtCheckpoint(w, t, role, 'verified_task_finished');
      return clone(result);
    });
  }
  checkInquiryTool(t, role, name, args) {
    requireThat(role === other(t.initiator) && Boolean(t.initialRequestId) && inquiryTools.has(name),
      'RESEARCH_INQUIRY_SCOPE', 'This capability inquiry allows only the receiving agent to check and answer the request.', 403);
    if (['peer_send', 'authorization_check', 'authorization_request'].includes(name)) {
      requireThat(args.resourceId === 'capabilities' && (args.action === undefined || args.action === 'peer.send')
        && (args.fields === undefined || Array.isArray(args.fields) && args.fields.length === 1 && args.fields[0] === 'skills'),
      'RESEARCH_INQUIRY_SCOPE', 'Only the capability catalog can be shared in this inquiry.', 403);
    }
    if (name === 'task_checkpoint') requireThat(args.status === 'complete', 'RESEARCH_INQUIRY_SCOPE',
      'Answer with the capability catalog or close the inquiry without it.', 403);
  }
  checkGeneralTool(w, t, role, name, args) {
    requireThat(!['resource_search', 'reservation_submit', 'authorization_propose_policy'].includes(name),
      'RESEARCH_COLLABORATION_SCOPE', 'This task supports scoped exchange. Start a separate assignment for this operation.', 403);
    if (['alignment_propose', 'alignment_accept'].includes(name)) requireThat(t.initialRequestId && ROLE_NAMES.every(agent => t.ontologySelections?.[agent]),
      'RESEARCH_COLLABORATION_SCOPE', 'Each agent must choose which of its own definitions to exchange before proposing or reviewing a mapping.', 403);
    if (name === 'peer_request' && args.resourceId === undefined && t.initialRequestId) requireThat(['capabilities', 'research_material'].includes(args.kind),
      'RESEARCH_COLLABORATION_SCOPE', 'This collaboration request does not include calendar, ontology, or agenda exchange.', 403);
    if (name === 'artifact_prepare') requireThat(args.kind === 'brief', 'RESEARCH_COLLABORATION_SCOPE', 'Save a brief related to this request.', 403);
    if (['authorization_check', 'authorization_request', 'peer_send'].includes(name)) {
      const id = args.resourceId ?? args.artifactId;
      requireThat((!args.action || args.action === 'peer.send') && !['availability', 'report-interests', 'working-ontology'].includes(id),
        'RESEARCH_COLLABORATION_SCOPE', 'Choose an authorized capability catalog, brief, task-related material or explicitly selected definitions.', 403);
      if (!t.initialRequestId) requireThat(role === t.initiator && w.artifacts.some(artifact => artifact.id === id && artifact.taskId === t.id
        && artifact.owner === role && artifact.kind === 'brief' && Object.hasOwn(artifact.fields, 'request')),
      'RESEARCH_COLLABORATION_DRAFT', 'Prepare a private brief with a request field and obtain authorization before contacting the peer.', 409);
    }
  }
  async toolUnlocked(w, t, role, name, args) {
    // The visible trace records real tool boundaries, never the model's private reasoning.
    // Query-only owner requests have no task and do not create collaboration activity.
    if (!w.tasks.some(task => task.id === t.id)) return this.toolImplementation(w, t, role, name, args);
    const started = this.activity(w, { taskId: t.id, role, kind: 'tool', direction: 'local', from: role,
      to: 'local-tools', name, status: 'started', details: { arguments: args } });
    await this.save(w);
    try {
      const result = await this.toolImplementation(w, t, role, name, args);
      this.activity(w, { taskId: t.id, role, kind: 'tool', direction: 'local', from: 'local-tools', to: role,
        name, status: 'completed', callId: started.id, details: { result } });
      const approvalEvent = name === 'peer_send' && t.type === INQUIRY ? 'authorization_request' : name;
      if (['authorization_request', 'authorization_propose_policy'].includes(approvalEvent) && result.status === 'pending'
        && !w.activity.some(e => e.taskId === t.id && e.kind === 'approval' && e.name === approvalEvent && e.requestId === result.id && e.revision === result.revision)) {
        this.activity(w, { taskId: t.id, role, kind: 'approval', direction: 'outgoing', from: role, to: `owner:${role}`,
          name: approvalEvent, status: 'pending', requestId: result.id, revision: result.revision, details: result });
      }
      if (name === 'task_checkpoint') this.activity(w, { taskId: t.id, role, kind: 'checkpoint', direction: 'outgoing',
        from: role, to: `owner:${role}`, name, status: result.status, text: result.summary });
      await this.save(w); return result;
    } catch (error) {
      this.activity(w, { taskId: t.id, role, kind: 'tool', direction: 'local', from: 'local-tools', to: role,
        name, status: 'failed', callId: started.id, details: { code: error.code ?? 'RESEARCH_FAILURE', message: error.message } });
      await this.save(w); throw error;
    }
  }
  async toolImplementation(w, t, role, name, args) {
    const profile = w.profiles[role];
    if (name === 'skill_action') {
      requireThat(args && Object.keys(args).length === 2 && typeof args.skill === 'string' && typeof args.action === 'string',
        'RESEARCH_SKILL_INPUT', 'Choose a skill and action from task_status.skillActions. Evidence is bound to this task.');
      const action = this.taskSkillActions(w, t, role).find(item => item.skillId === args.skill && item.actionId === args.action);
      requireThat(action, 'RESEARCH_SKILL_SCOPE', args.skill === 'coordinate-calendar' && args.action === 'read-calendar'
        ? 'Use task_status to see delivered offers and the availability source for this shared task. read-calendar is for your private owner chat.'
        : 'This skill action is outside the current role or task scope. Choose from task_status.skillActions.', 403);
      const evidence = this.skillEvidence(w, t, this.verifiedTaskMessages(w, t));
      if (!evidence) return { status: 'waiting_evidence', skill: args.skill, action: args.action };
      return { status: 'computed', skill: args.skill, action: args.action,
        result: this.skillActions[role].run(action.skillId, action.actionId, evidence.input, t.type), receipts: evidence.receipts };
    }
    if (name === 'knowledge_search') {
      const exactIds = Array.isArray(args.ids) ? new Set(args.ids) : null;
      const { nodes, edges } = selectKnowledgeGraph(profile, w.messages.filter(message => message.to === role), args);
      const q = String(args.query ?? '').toLowerCase();
      const matches = value => (!exactIds || exactIds.has(value.id ?? value.recordId)) && (!q || JSON.stringify(value).toLowerCase().includes(q));
      const projections = new Map();
      for (const row of w.authorizationProjection.filter(row => row.role === role)) {
        const record = row.record;
        projections.set(row.recordId, { recordId: row.recordId, kind: row.topic, status: record.status,
          action: record.intent?.action, resourceId: record.intent?.resourceId, taskId: record.intent?.taskId,
          createdAt: row.createdAt, inspect: 'authorization_list' });
      }
      const broad = !exactIds && !args.type;
      const collectScenarioData = broad && (!t.boundedGeneral || Boolean(q));
      return { owner: role, ontologyVersion: profile.ontology.version, nodes: clone(nodes), edges,
        materials: args.type ? [] : profile.materials.filter(matches),
        calendar: collectScenarioData && (!q || /calendar|availability|schedule|日程|忙闲/.test(q)) ? clone(profile.calendar) : [],
        reportAnnotations: collectScenarioData && (!q || /report|presentation|报告/.test(q)) ? clone(profile.reportAnnotations ?? []) : [],
        authorizations: [...projections.values()].filter(matches) };
    }
    if (name === 'knowledge_record') {
      const nodes = args.nodes ?? [], edges = args.edges ?? [];
      requireThat(Array.isArray(nodes) && Array.isArray(edges) && nodes.length + edges.length > 0 && nodes.length <= 32 && edges.length <= 64,
        'KNOWLEDGE_RECORD', 'Record a bounded set of typed research facts.');
      const concepts = new Map(profile.ontology.modules.flatMap(m => m.concepts).map(c => [c.id, c]));
      const relations = new Map(profile.ontology.modules.flatMap(m => m.relations).map(r => [r.id, r]));
      const prefix = role.toLowerCase() + ':';
      const { exchanges: deliveredExchanges, proposalIds: deliveredProposalIds } = deliveredResearchSources(w, role);
      const publicSources = [w.conference.id, ...w.conference.reports.flatMap(report => [report.id, report.source]), ...w.conference.venues.map(venue => venue.id)].filter(Boolean);
      const knownSources = new Set([...profile.knowledge.nodes.map(n => n.id), ...profile.materials.map(m => m.id),
        ...w.artifacts.filter(artifact => artifact.owner === role && artifact.sourceRefs?.length).map(artifact => artifact.id),
        ...w.messages.filter(m => m.to === role || m.from === role).map(m => m.id), ...deliveredExchanges.map(exchange => exchange.id), ...publicSources]);
      const prepared = nodes.map(node => {
        requireThat(node && typeof node.id === 'string' && node.id.startsWith(prefix) && /^[A-Za-z0-9:_-]{1,160}$/.test(node.id), 'KNOWLEDGE_ID', 'A fact ID must belong to the current researcher.');
        const concept = concepts.get(node.type);
        requireThat(concept && !/Permission|Authorization|Grant|Policy|AgentSkill|ToolCapability/.test(node.type), 'KNOWLEDGE_TYPE', 'Use a declared research-domain type; authorization is issued separately.');
        requireThat(typeof node.label === 'string' && node.label.length > 0 && node.label.length <= 300, 'KNOWLEDGE_LABEL', 'Provide a short fact label.');
        const old = profile.knowledge.nodes.find(n => n.id === node.id);
        requireThat(!old || String(node.expectedVersion) === String(old.version), 'KNOWLEDGE_VERSION', 'Review the current fact version before changing it.', 409);
        const properties = node.properties ?? {}; const declared = new Map(); let current = concept;
        for (let i = 0; current && i < concepts.size; i++) { for (const p of current.properties ?? []) declared.set(p.key ?? p.id.split('.').at(-1), p); current = concepts.get(current.parent); }
        requireThat(properties && typeof properties === 'object' && !Array.isArray(properties) && Object.keys(properties).length <= 32, 'KNOWLEDGE_PROPERTIES', 'Use declared typed properties.');
        for (const [key, value] of Object.entries(properties)) {
          const property = declared.get(key);
          requireThat(property && !['__proto__', 'prototype', 'constructor'].includes(key), 'KNOWLEDGE_PROPERTY',
            `Property "${key}" is not declared for ${node.type}. Use the declared properties: ${[...declared.keys()].join(', ') || '(none)'}.`);
          const type = property.datatype;
          const actualType = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
          requireThat(type === 'string[]' ? Array.isArray(value) && value.length <= 100 && value.every(v => typeof v === 'string' && v.length <= 1000)
            : type === 'integer' ? Number.isSafeInteger(value) : ['number', 'decimal', 'float', 'double'].includes(type) ? typeof value === 'number' && Number.isFinite(value)
            : type === 'boolean' ? typeof value === 'boolean' : typeof value === 'string' && value.length <= 8000, 'KNOWLEDGE_DATATYPE',
          `Property "${key}" expects datatype ${type}; received ${actualType}. Use values within the declared datatype and size bounds.`, 400,
          { property: key, expectedDatatype: type, actualType });
          const constraints = property.constraints ?? {};
          requireThat((!constraints.enum || constraints.enum.includes(value)) && (constraints.minimum === undefined || value >= constraints.minimum)
            && (constraints.maximum === undefined || value <= constraints.maximum) && (constraints.maxLength === undefined || typeof value !== 'string' || value.length <= constraints.maxLength), 'KNOWLEDGE_CONSTRAINT', `Property "${key}" violates its declared ontology constraints.`);
          if (constraints.pattern === 'HH:MM–HH:MM') {
            requireThat(typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d[–-]([01]\d|2[0-3]):[0-5]\d$/.test(value)
              && interval({ time: value })[0] < interval({ time: value })[1], 'KNOWLEDGE_CONSTRAINT', `Property "${key}" requires a valid same-day time interval.`);
          }
        }
        const suppliedRefs = node.sourceRefs ?? [];
        requireThat(Array.isArray(suppliedRefs) && suppliedRefs.length > 0 && suppliedRefs.length <= 32,
          'KNOWLEDGE_SOURCE', 'Facts require 1–32 existing local or actually exchanged source references.');
        const refs = suppliedRefs.map(ref => {
          const alias = typeof ref === 'string' && /^proposal:([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.exec(ref);
          return alias && deliveredProposalIds.has(alias[1].toLowerCase()) ? alias[1].toLowerCase() : ref;
        });
        const unknown = refs.find(ref => typeof ref !== 'string' || !knownSources.has(ref));
        requireThat(unknown === undefined && refs.every(ref => typeof ref === 'string' && knownSources.has(ref)), 'KNOWLEDGE_SOURCE',
          `Unknown source reference "${String(unknown).slice(0, 200)}". Use own record IDs or sourced local artifacts, sent or received message receipts, this audience's delivered proposal/exchange IDs, or actual public program records and source IDs.`);
        return { id: node.id, type: node.type, label: node.label, properties: clone(properties), source: { taskId: t.id, references: clone(refs) }, version: String(Number(old?.version ?? 0) + 1), visibility: 'private' };
      });
      requireThat(new Set(prepared.map(n => n.id)).size === prepared.length, 'KNOWLEDGE_ID', 'A fact ID cannot be repeated.');
      const all = new Map([...profile.knowledge.nodes, ...prepared].map(n => [n.id, n]));
      const isType = (type, allowed) => {
        const visited = new Set(); while (type && !visited.has(type)) { if (allowed.includes(type) || allowed.includes('*')) return true; visited.add(type); type = concepts.get(type)?.parent; } return false;
      };
      const preparedEdges = edges.map(edge => {
        const relation = relations.get(edge.relation), source = all.get(edge.source), target = all.get(edge.target);
        requireThat(relation && source && target && isType(source.type, relation.domain) && isType(target.type, relation.range), 'KNOWLEDGE_RELATION', 'Relationship endpoints must satisfy the local ontology.');
        return { id: `${prefix}edge-${hashPayload([edge.source, edge.target, edge.relation]).slice(0, 24)}`, source: edge.source, target: edge.target, relation: edge.relation, sourceRecord: `task:${t.id}`, version: '1' };
      });
      if (this.knowledge?.record) { await this.ensureNativeWorkspace(w, role); await this.knowledge.record(role, { workspaceId: w.id, nodes: prepared, edges: preparedEdges }); }
      for (const node of prepared) { const index = profile.knowledge.nodes.findIndex(n => n.id === node.id); if (index < 0) profile.knowledge.nodes.push(node); else profile.knowledge.nodes[index] = node; }
      for (const edge of preparedEdges) if (!profile.knowledge.edges.some(e => e.id === edge.id)) profile.knowledge.edges.push(edge);
      return { owner: role, ontologyHash: profile.ontology.hash, nodes: prepared, edges: preparedEdges };
    }
    if (name === 'ontology_describe') {
      const type = args.taskType ?? t.type;
      const ontology = this.workingOntology(w, role, type, args.moduleIds);
      requireThat(ontology, 'RESEARCH_ONTOLOGY_MODULES', 'Choose modules from your own research ontology.');
      if (args.selectForSharing === true) {
        requireThat(args.moduleIds && type === t.type && t.type !== 'research_work' && !finished.includes(t.status),
          'RESEARCH_ONTOLOGY_SCOPE', 'Choose modules for this active collaboration before requesting permission to share.', 403);
        (t.ontologySelections ??= {})[role] = [...args.moduleIds];
        t.ontology[role] = ontology;
      }
      if (t.mode === 'native' && args.moduleIds === undefined) return { ...ontology,
        moduleIndex: profile.ontology.modules.map(({ id, name, dependencies }) => ({ id, name, dependencies })) };
      return ontology;
    }
    if (name === 'peer_describe') return this.peerView(w, t, role);
    if (name === 'artifact_prepare' || name === 'artifact_revise') {
      const fields = cleanFields(args.fields); let refs = args.sourceRefs ?? [];
      requireThat(Array.isArray(refs) && refs.length <= 32, 'ARTIFACT_SOURCES', 'Use a bounded source list.');
      const control = this.ledger(w, role).list();
      const controlSources = ['policies', 'requests', 'decisions', 'grants', 'operations'].flatMap(kind => control[kind].map(record => record.id));
      const { exchanges, proposalIds: proposals } = deliveredResearchSources(w, role);
      const exchangedSources = exchanges.map(exchange => exchange.id);
      refs = refs.map(ref => typeof ref === 'string' && ref.startsWith('proposal:') && proposals.has(ref.slice(9)) ? ref.slice(9) : ref);
      const publicSources = [w.conference.id, ...w.conference.reports.flatMap(report => [report.id, report.source]), ...w.conference.venues.map(venue => venue.id)].filter(Boolean);
      const known = new Set([...profile.knowledge.nodes.map(n => n.id), ...profile.materials.map(m => m.id), ...w.messages.filter(m => m.to === role || m.from === role).map(m => m.id), ...w.artifacts.filter(a => a.owner === role).map(a => a.id), ...controlSources, ...publicSources, ...exchangedSources]);
      requireThat(refs.every(ref => known.has(ref)), 'ARTIFACT_SOURCE', `Unknown source reference: ${refs.find(ref => !known.has(ref)) ?? ''}. Use own record IDs, actual message receipts, or public program records and source IDs.`);
      let artifact;
      if (name === 'artifact_revise') {
        artifact = w.artifacts.find(a => a.id === args.artifactId && a.owner === role && a.taskId === t.id);
        requireThat(artifact && artifact.version === args.expectedVersion, 'ARTIFACT_REVISION', 'Reload the current artifact version.', 409);
        if (artifact.kind === 'reservation') validateReservationFields(fields);
        artifact.history ??= []; artifact.history.push({ version: artifact.version, fields: artifact.fields, sourceRefs: artifact.sourceRefs }); artifact.version++;
        artifact.fields = fields; if (args.sourceRefs) artifact.sourceRefs = clone(refs);
      } else {
        requireThat(['brief', 'agenda', 'reservation'].includes(args.kind), 'ARTIFACT_KIND', 'Choose a supported artifact kind.');
        if (args.kind === 'reservation') validateReservationFields(fields);
        requireThat(typeof args.title === 'string' && args.title.length > 0 && args.title.length <= 200, 'ARTIFACT_TITLE', 'Provide a short artifact title.');
        artifact = { id: `artifact:${randomUUID()}`, taskId: t.id, owner: role, kind: args.kind, title: args.title, version: 1, fields, sourceRefs: clone(refs), visibility: 'private' }; w.artifacts.push(artifact);
      }
      this.reconcile(w, t); return artifact;
    }
    if (name === 'peer_request') {
      requireThat(!args.recipient || args.recipient === other(role), 'RESEARCH_RECIPIENT', 'Request information only from the paired agent.');
      if (args.resourceId !== undefined) {
        requireThat(t.mode === 'native' && t.type !== 'research_work', 'RESEARCH_COLLABORATION_SCOPE',
          'Use this follow-up only in an active native collaboration.', 403);
        requireThat(Object.keys(args).every(key => ['resourceId', 'recipient'].includes(key)) && typeof args.resourceId === 'string',
          'PEER_REQUEST', 'For a prepared request, pass resourceId for your authorized brief and optionally recipient. Use kind for a generic request.');
        const draft = w.artifacts.find(artifact => artifact.id === args.resourceId && artifact.owner === role && artifact.taskId === t.id);
        requireThat(draft?.kind === 'brief' && draft.fields.request?.trim(),
          'RESEARCH_COLLABORATION_DRAFT', 'Create a private brief with a request field and obtain authorization for that field.');
        return this.send(w, t, role, { resourceId: draft.id, recipient: args.recipient, fields: ['request'] }, { followUpRequest: true });
      }
      requireThat(Object.keys(args).every(key => ['kind', 'recipient'].includes(key))
        && ['availability', 'report_interests', 'research_material', 'agenda_review', 'ontology', 'capabilities'].includes(args.kind),
        'PEER_REQUEST', 'Choose a request draft, or a supported structured request kind.');
      const request = { id: randomUUID(), taskId: t.id, source: 'agent', requester: role, from: role, to: other(role), kind: args.kind };
      await this.exchange(w, t, role, name, request, request.id);
      t.requests ??= []; t.requests.push(request);
      t.wakeRoles[other(role)] = true; return collaborationMessageFor(role, request);
    }
    if (name === 'peer_send') return this.send(w, t, role, args);
    if (name === 'alignment_propose') {
      requireThat(Array.isArray(args.mappings) && args.mappings.length > 0 && args.mappings.length <= 12, 'RESEARCH_MAPPING', 'Propose correspondences between definitions actually exchanged.');
      const shared = this.sharedDefinitions(w, t, role);
      const terms = new Map([shared.own, shared.peer].flatMap(ontology => ontology.modules.flatMap(module => module.concepts.map(term => [term.id, term]))));
      const mappings = args.mappings.map(mapping => {
        const source = terms.get(mapping.source), target = terms.get(mapping.target);
        requireThat(source && target && source.id.split(':')[0] !== target.id.split(':')[0]
          && ['exact', 'close', 'related', 'narrower', 'broader', 'conditional', 'disjoint'].includes(mapping.relation), 'RESEARCH_MAPPING', 'Use two actually exchanged terms and an explicit relation.');
        const relation = mapping.relation;
        return { id: typeof mapping.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(mapping.id) ? mapping.id : `mapping-${randomUUID()}`,
          source: source.id, target: target.id, relation,
          sourceDefinition: source.definition, targetDefinition: target.definition,
          reason: `Proposed ${relation} correspondence between the exchanged definitions of ${source.label} and ${target.label}.`,
          condition: relation === 'conditional' ? `For this task only, with the target restricted to the scope of this disclosed source definition: ${source.definition}` : 'Within this task and these exact disclosed definitions.',
          sourceRefs: shared.sources, ontologyHashes: { [role]: shared.own.hash, [other(role)]: shared.peer.hash } };
      });
      requireThat(new Set(mappings.map(mapping => mapping.id)).size === mappings.length, 'RESEARCH_MAPPING', 'Use distinct mapping IDs.');
      const proposal = { id: randomUUID(), from: role, mappings, status: 'proposed' };
      await this.exchange(w, t, role, name, proposal, proposal.id); t.proposals.push(proposal);
      t.wakeRoles[other(role)] = true; return proposal;
    }
    if (name === 'alignment_accept') {
      const proposal = t.proposals.find(p => p.id === args.proposalId);
      if (!proposal || proposal.from === role) {
        const reviews = pendingMappingReviews(t, role);
        throw new AppError('RESEARCH_MAPPING_PEER', reviews.length
          ? `Use an incoming proposal ID from task_status.pendingMappingReviews: ${reviews.map(review => review.proposalId).join(', ')}.`
          : 'Wait for a proposal from the paired agent. Incoming proposals appear in task_status.pendingMappingReviews.');
      }
      requireThat(['accept', 'reject'].includes(args.decision), 'RESEARCH_MAPPING_REVIEW', 'Explicitly accept or reject the proposal after reviewing the received definitions.');
      const definitions = this.sharedDefinitions(w, t, role);
      requireThat(proposal.mappings.every(mapping => mapping.ontologyHashes[role] === definitions.own.hash
        && mapping.ontologyHashes[other(role)] === definitions.peer.hash), 'RESEARCH_MAPPING_VERSION', 'Definitions changed after this proposal. Exchange and review a new proposal.', 409);
      if (proposal.status !== 'proposed') {
        requireThat(proposal.status === (args.decision === 'accept' ? 'accepted' : 'rejected'), 'RESEARCH_MAPPING_REVIEW', 'This proposal already has a different review decision.', 409);
        return proposal;
      }
      const reviewed = { ...proposal, status: args.decision === 'accept' ? 'accepted' : 'rejected', reviewedBy: role };
      await this.exchange(w, t, role, name, reviewed, `${proposal.id}:${reviewed.status}`);
      Object.assign(proposal, reviewed);
      if (proposal.status === 'accepted') t.mappings = [...t.mappings.filter(mapping => !proposal.mappings.some(item => item.id === mapping.id)), ...clone(proposal.mappings)];
      this.reconcile(w, t); t.wakeRoles[other(role)] = true;
      const resultContract = this.resultContract(w, t, role);
      return resultContract?.candidates ? { ...proposal, resultContract } : proposal;
    }
    if (name === 'authorization_list') {
      const records = this.ledger(w, role).list();
      w.events.push({ role, taskId: t.id, kind: 'authorization_recalled', policyIds: records.policies.map(p => p.id), at: new Date().toISOString() });
      // The exact disclosed bytes stay in the ledger and owner review. Repeating them for
      // every operation would swamp the agent's context with previously shared ontologies.
      const compactIntent = intent => { const { values, ...scope } = intent; return scope; };
      return { ...records, operations: records.operations.map(operation => ({ ...operation, intent: compactIntent(operation.intent) })),
        policyCandidates: clone(w.policyCandidates[role]) };
    }
    if (name === 'authorization_propose_policy') {
      requireThat(['allow', 'ask', 'deny'].includes(args.effect) && Array.isArray(args.actions) && args.actions.length > 0 && args.actions.every(a => ['peer.send', 'reservation.submit'].includes(a)), 'POLICY_CANDIDATE', 'Use a supported policy effect and action.');
      requireThat(Array.isArray(args.recipients) && args.recipients.length > 0 && args.recipients.every(r => [other(role), 'conference-reservations'].includes(r))
        && Array.isArray(args.purposes) && args.purposes.length > 0 && args.purposes.every(p => p === purpose), 'POLICY_CANDIDATE', 'Use explicit known recipients and purpose.');
      requireThat((Array.isArray(args.resources) && args.resources.length > 0 && args.resources.length <= 32 && args.resources.every(id => typeof id === 'string'))
        || ['public', 'availability'].includes(args.resourceClass), 'POLICY_CANDIDATE', 'Select explicit resources or a trusted public/availability classification.');
      requireThat(args.fields === undefined || Array.isArray(args.fields) && args.fields.length > 0 && args.fields.length <= 32
        && new Set(args.fields).size === args.fields.length && args.fields.every(field => typeof field === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field)), 'POLICY_CANDIDATE', 'Use a bounded selection of source fields.');
      const policy = { effect: args.effect, actions: clone(args.actions), recipients: clone(args.recipients), purposes: clone(args.purposes), projectId: w.projectId,
        ...(args.resources?.length ? { resources: clone(args.resources) } : {}), ...(args.resourceClass ? { resourceClass: args.resourceClass } : {}),
        ...(args.fields ? { fields: clone(args.fields) } : {}),
        ...(args.label ? { label: String(args.label).slice(0, 300) } : {}) };
      const hash = hashPayload(policy); let candidate = w.policyCandidates[role].find(c => c.hash === hash && c.taskId === t.id);
      if (!candidate) { candidate = { id: randomUUID(), taskId: t.id, owner: role, status: 'pending', hash, policy, createdAt: new Date().toISOString() }; w.policyCandidates[role].push(candidate); }
      if (candidate.status === 'pending') t.status = 'needs_owner'; return candidate;
    }
    if (name === 'authorization_check' || name === 'authorization_request') {
      const intent = this.intent(w, t, role, args); const ledger = this.ledger(w, role);
      const check = ledger.check(intent);
      if (name === 'authorization_check') {
        w.events.push({ role, taskId: t.id, kind: 'authorization_checked', resourceId: intent.resourceId, fields: intent.fields,
          status: check.status, basisId: check.basisId ?? null, at: new Date().toISOString() });
        if (t.type === INQUIRY) return { status: check.status, reason: check.reason, sourceRef: check.basisId ?? null };
        const summary = check.status === 'allowed'
          ? `This exact action is allowed by ${check.basisKind} ${check.basisId}. Nothing has been sent or submitted by this check.`
          : check.status === 'denied' ? 'This exact action is denied by the current rules. Do not execute it.'
            : 'This exact action requires an owner decision. If the task needs it, call authorization_request with the same action, resource, recipient and fields.';
        return { ...check, summary, sourceRef: check.basisId ?? null, intent };
      }
      if (t.type === INQUIRY && ['allowed', 'denied'].includes(check.status)) return { status: check.status, reason: check.reason, sourceRef: check.basisId ?? null };
      if (check.status === 'allowed') return { ...check, intent };
      const request = ledger.request(intent); if (request.status === 'pending') t.status = 'needs_owner'; return request;
    }
    if (name === 'resource_search') return w.conference.venues.filter(v => (v.capacity ?? 0) >= (args.capacity ?? 0) && (args.equipment ?? []).every(e => (v.equipment ?? []).includes(e)));
    if (name === 'reservation_submit') {
      const intent = this.intent(w, t, role, { ...args, action: 'reservation.submit' });
      const receipt = await this.execute(w, t, role, intent, async operationId => {
        const day = intent.values.day; const time = intent.values.time;
        const venue = w.conference.venues.find(v => v.id === args.venueId);
        requireThat(typeof day === 'string' && typeof time === 'string' && /^\d{2}:\d{2}[–-]\d{2}:\d{2}$/.test(time), 'RESERVATION_TIME', 'The reservation needs a valid day and time.');
        const [start, end] = interval({ time });
        requireThat(start < end && venue.availableTimes.some(row => row.day === day && interval(row)[0] <= start && interval(row)[1] >= end)
          && Number(intent.values.attendees) <= venue.capacity, 'VENUE_UNAVAILABLE', 'The room does not meet the requested time or capacity.', 409);
        requireThat(!w.reservations.some(r => r.venueId === args.venueId && r.day === day && interval(r)[0] < end && interval(r)[1] > start), 'VENUE_UNAVAILABLE', 'The room is no longer available.', 409);
        const receipt = { operationId, status: 'confirmed', reservationId: `CONF-${randomUUID().slice(0, 8).toUpperCase()}`, venueId: args.venueId, day, time, confirmedAt: new Date().toISOString() };
        w.reservations.push({ operationId, owner: role, taskId: t.id, venueId: args.venueId, day, time, values: clone(intent.values), receipt }); return receipt;
      });
      this.reconcile(w, t); return receipt;
    }
    if (name === 'receipt_inspect') return { messages: w.messages.filter(m => m.taskId === t.id && (m.from === role || m.to === role) && (!args.operationId || args.operationId === m.id))
      .map(message => collaborationMessageFor(role, message)),
      reservations: w.reservations.filter(r => r.taskId === t.id && (!args.operationId || args.operationId === r.operationId)).map(r => ({ ...clone(r), ...(r.owner !== role ? { values: undefined } : {}) })) };
    if (name === 'task_checkpoint') {
      requireThat(['working', 'waiting_peer', 'needs_owner', 'complete'].includes(args.status), 'TASK_CHECKPOINT', 'Choose a checkpoint state.');
      const hasCandidate = Object.hasOwn(args, 'candidate');
      requireThat(!hasCandidate || args.status === 'complete' && t.mode === 'native' && TASKS.includes(t.type)
        && (args.candidate === null || args.candidate && typeof args.candidate === 'object' && !Array.isArray(args.candidate)
          && Object.values(args.candidate).every(value => typeof value === 'string' && value.length > 0 && value.length <= 200)),
      'RESEARCH_RESULT_CANDIDATE', 'Submit a bounded candidate only when confirming a supported outcome.');
      requireThat(args.readOnly === undefined || args.readOnly === true && t.type === 'research_work' && args.status === 'complete',
        'TASK_CHECKPOINT', 'Use readOnly only to complete an owner’s private permission query.');
      if (t.type === INQUIRY) {
        const ledger = this.ledger(w, role);
        requireThat(!ledger.pendingRequests().some(request => request.intent.taskId === t.id), 'RESEARCH_OWNER_REQUIRED',
          'Wait for the outstanding owner decision before closing this inquiry.', 409);
        const exact = this.intent(w, t, role, { resourceId: 'capabilities', fields: ['skills'] });
        requireThat(ledger.check(exact).status === 'denied', 'RESEARCH_INQUIRY_REPLY_REQUIRED',
          'Use peer_send with resourceId "capabilities" and fields ["skills"]. The controller handles sending, approval, or a confirmed decline.', 409);
        await this.declineInquiry(w, t, role);
      }
      if (t.type === 'general' && args.status === 'complete') {
        const ledger = this.ledger(w, role);
        requireThat(!ROLE_NAMES.some(owner => this.ledger(w, owner).pendingRequests().some(request => request.intent.taskId === t.id)), 'RESEARCH_OWNER_REQUIRED',
          'Wait for the outstanding owner decision before completing this collaboration.', 409);
        const denied = ledger.list().requests.some(request => request.status === 'denied' && request.intent.taskId === t.id && request.intent.action === 'peer.send');
        requireThat(t.initialRequestId || role === t.initiator && denied, 'RESEARCH_RESULT_REQUIRED',
          'Send an authorized request or record the owner declining it before completing this collaboration.', 409);
        const messages = this.verifiedTaskMessages(w, t);
        const reply = messages.find(message => message.from === other(t.initiator) && !message.requestKind);
        const peerFinished = t.checkpoints[other(role)]?.status === 'complete';
        requireThat(role !== t.initiator || !t.initialRequestId || reply || peerFinished,
          'RESEARCH_RESULT_EVIDENCE', 'Wait for a reply or the peer’s recorded conclusion before finishing this collaboration.', 409);
        if (role === t.initiator && reply || !t.initialRequestId || peerFinished) {
          t.status = reply ? 'completed' : 'partial';
          t.result = { outcome: reply ? 'collaboration_completed' : t.initialRequestId ? 'collaboration_no_reply' : 'collaboration_not_delivered',
            receipts: messages.map(message => message.id) };
          t.error = null;
        } else if (role !== t.initiator) t.wakeRoles[t.initiator] = true;
      }
      if (t.mode === 'native' && TASKS.includes(t.type) && args.status === 'complete' && (role === t.initiator || hasCandidate)) {
        requireThat(hasCandidate, 'RESEARCH_RESULT_CANDIDATE', 'Submit the chosen candidate with the completion checkpoint.', 409);
        t.result = this.confirmNativeResult(w, t, role, args.candidate);
        t.status = 'completed';
        t.error = null;
      }
      if (t.type === 'research_work' && args.status === 'complete') {
        const artifacts = w.artifacts.filter(a => a.taskId === t.id && a.owner === role && a.sourceRefs.length).map(a => ({ id: a.id, version: a.version }));
        const facts = profile.knowledge.nodes.filter(n => n.source?.taskId === t.id).map(n => ({ id: n.id, version: n.version }));
        if (args.readOnly) {
          const evidence = w.events.findLast(event => event.taskId === t.id && event.role === role
            && ['authorization_recalled', 'authorization_checked'].includes(event.kind));
          requireThat(evidence, 'RESEARCH_RESULT_EVIDENCE', 'Read the current permission records before completing a permission query.', 409);
          requireThat(!this.ledger(w, role).pendingRequests().some(request => request.intent.taskId === t.id)
            && !w.policyCandidates[role].some(item => item.taskId === t.id && item.status === 'pending'),
          'RESEARCH_OWNER_REQUIRED', 'Wait for the outstanding owner decision before completing this task.', 409);
          t.result = { outcome: 'authorization_reviewed', owner: role };
        } else {
          requireThat(artifacts.length + facts.length > 0, 'RESEARCH_RESULT_REQUIRED', 'Save a sourced research artifact or fact before completing the task.');
          t.result = { outcome: 'research_work_saved', owner: role, artifacts, facts };
        }
        t.status = 'completed';
      }
      t.checkpoints[role] = { status: args.status, summary: String(args.summary ?? '').slice(0, 1500), at: new Date().toISOString() };
      if (args.status === 'needs_owner' && (this.ledger(w, role).pendingRequests().some(r => r.intent.taskId === t.id)
        || w.policyCandidates[role].some(c => c.taskId === t.id && c.status === 'pending'))) t.status = 'needs_owner';
      return t.checkpoints[role];
    }
    if (name === 'task_status') {
      const taskRequests = (t.requests ?? []).map(request => collaborationMessageFor(role, request));
      const requests = taskRequests.filter(request => request.direction === 'incoming');
      const command = t.initiator === role && w.activity.find(event => event.taskId === t.id
        && event.role === role && event.name === 'owner_command');
      const ownerInput = command && (command.source === 'user'
        || command.source === undefined && (t.origin?.kind === 'agent' || t.type === 'research_work'))
        ? collaborationOwnerInputFor(role, command) : undefined;
      const participants = collaborationParticipants(role);
      if (t.type === INQUIRY) return {
        task: { id: t.id, type: t.type, status: t.status, origin: { kind: 'agent', role: t.initiator }, result: t.result },
        requests, participants,
        pending: this.ledger(w, role).pendingRequests().filter(request => request.intent.taskId === t.id),
        sourceResources: [{ id: 'capabilities', label: 'Owner-publishable capability descriptions', fields: ['skills'] }]
      };
      const { ontology, mappingReview, exchanges, ...task } = this.taskView(t, role, w);
      if (task.requests) task.requests = taskRequests;
      task.ontologyVersions = Object.fromEntries(Object.entries(ontology).filter(([, value]) => value).map(([r, value]) => [r, { id: value.id, version: value.version, hash: value.hash }]));
      task.proposals = task.proposals.map(proposal => ({ id: proposal.id, from: proposal.from, status: proposal.status, reviewedBy: proposal.reviewedBy,
        mappings: proposal.mappings.map(({ sourceDefinition, targetDefinition, reason, ...mapping }) => mapping) }));
      const peer = this.peerView(w, t, role);
      if (peer.ontology) peer.ontology = { id: peer.ontology.id, owner: peer.ontology.owner, version: peer.ontology.version,
        hash: peer.ontology.hash, receivedSource: peer.ontology.receivedSource, modules: peer.ontology.modules.map(module => ({ id: module.id, name: module.name })),
        inspect: 'Use peer_describe to read the actual received definitions.' };
      const scheduleMessages = t.type === 'schedule' ? this.verifiedTaskMessages(w, t) : null;
      const peerOffer = scheduleMessages && latestAvailability(scheduleMessages, other(role));
      const received = w.messages.filter(m => m.to === role && m.taskId === t.id
        && (!scheduleMessages || m.resourceId !== 'availability' || m.id === peerOffer?.id))
        .map(message => collaborationMessageFor(role, ['working-ontology', 'capabilities'].includes(message.resourceId)
          ? { id: message.id, taskId: message.taskId, from: message.from, to: message.to, resourceId: message.resourceId,
            sourceVersion: message.sourceVersion, receipt: message.receipt, ...(message.replyTo ? { replyTo: message.replyTo } : {}),
            inspect: 'The full received definitions or skills are available through peer_describe.' } : message));
      const skillActions = this.taskSkillActions(w, t, role);
      const resultContract = this.resultContract(w, t, role);
      const scoped = { ...(resultContract ? { resultContract } : {}),
        ...(t.type === 'select_presentation' || task.proposals.length ? { pendingMappingReviews: pendingMappingReviews(t, role) } : {}),
        task, participants, ...(ownerInput ? { ownerInput } : {}), requests, received,
        pending: this.ledger(w, role).pendingRequests().filter(request => request.intent.taskId === t.id),
        authorizationDecisions: this.ledger(w, role).list().requests.filter(r => r.intent.taskId === t.id && r.status !== 'pending'),
        artifacts: w.artifacts.filter(a => a.owner === role && a.taskId === t.id), ...(skillActions.length ? { skillActions } : {}) };
      const availability = { id: 'availability', version: profile.ontology.version, label: 'Scoped offered availability', fields: ['slots'],
        description: t.timeWindow ? 'The service projects dates, days, times and status within the requested calendar window.'
          : 'The service projects only day, time and status.' };
      const interests = { id: 'report-interests', version: profile.ontology.version, label: 'Independently relevant presentation IDs, local record type and own interest terms',
        fields: ['reportIds', 'interests', 'recordType'] };
      const selected = t.ontologySelections?.[role] && this.workingOntology(w, role, t.type, t.ontologySelections[role]);
      const definitions = { id: selected ? 'selected-ontology' : 'working-ontology', version: selected?.hash ?? profile.ontology.version,
        label: 'Own task-relevant definitions for an actual peer exchange', fields: ['ontology'] };
      const capabilities = { id: 'capabilities', version: profile.ontology.version, label: 'Own capability descriptions', fields: ['skills'] };
      const materials = profile.materials.map(m => ({ id: m.id, version: m.version, label: m.label, fields: Object.keys(m.fields) }));
      if (t.boundedGeneral) return { ...scoped, sourceResources: [capabilities, ...(selected ? [definitions] : [])] };
      if (scheduleMessages) {
        const summarizeOffer = offer => offer ? collaborationMessageFor(role, {
          id: offer.id, taskId: offer.taskId, from: offer.from, to: offer.to, slots: offer.payload.slots, sourceVersion: offer.sourceVersion,
          receipt: offer.receipt, ...(offer.replyTo ? { replyTo: offer.replyTo } : {}) }) : null;
        scoped.availability = { own: summarizeOffer(latestAvailability(scheduleMessages, role)), peer: summarizeOffer(peerOffer) };
        if (t.origin) return { ...scoped, sourceResources: [availability, ...(selected ? [definitions] : [])] };
      }
      if (t.origin && t.type === 'select_presentation') return { ...scoped, peer, ownReportAnnotations: clone(profile.reportAnnotations ?? []),
        sourceResources: [interests, definitions], conference: { id: w.conference.id, reports: clone(w.conference.reports) } };
      if (t.requireReservation !== undefined) return { ...scoped, sourceResources: [...materials, ...(selected ? [definitions] : [])],
        ...(t.requireReservation ? { execution: { reservationOrganizer: reservationOrganizer(t) },
          conference: { id: w.conference.id, venues: clone(w.conference.venues) } } : {}),
        relatedResults: { schedule: w.tasks.find(item => item.id === t.input.scheduleTask)?.result ?? null,
          presentation: w.tasks.find(item => item.id === t.input.reportTask)?.result?.report ?? null } };
      return { ...scoped, execution: { reservationOrganizer: reservationOrganizer(t) },
      pending: this.ledger(w, role).pendingRequests(),
      policyCandidates: clone(w.policyCandidates[role]), peer, ownReportAnnotations: clone(profile.reportAnnotations ?? []),
      ownCalendar: clone(profile.calendar),
      sourceResources: [
        availability, interests, definitions, capabilities, ...materials,
        ...w.artifacts.filter(a => a.owner === role && a.taskId === t.id).map(a => ({ id: a.id, version: a.version, kind: a.kind, label: a.title, fields: Object.keys(a.fields) }))],
      conference: w.conference, relatedResults: { schedule: w.tasks.find(item => item.id === t.input.scheduleTask)?.result ?? null,
        presentation: w.tasks.find(item => item.id === t.input.reportTask)?.result?.report ?? null } };
    }
    throw new AppError('RESEARCH_TOOL', 'The tool is not registered.', 404);
  }
  async decide(id, role, requestId, input) {
    const w = this.get(id);
    const t = await this.lock(w, async () => {
      const currentRequest = this.ledger(w, role).getRequest(requestId);
      requireThat(currentRequest, 'AUTHORIZATION_NOT_FOUND', 'This request does not belong to this owner.', 404);
      const currentTask = this.task(w, currentRequest.intent.taskId);
      requireThat(!['completed', 'partial', 'cancelled'].includes(currentTask.status), 'TASK_FINISHED', 'The task has finished.', 409);
      if (currentRequest.intent.action === 'reservation.submit' && input.decision !== 'deny' && input.fields) {
        requireThat(input.fields.length === currentRequest.intent.fields.length && currentRequest.intent.fields.every(f => input.fields.includes(f)), 'RESERVATION_FIELDS', 'Review and approve the complete reservation form.');
      }
      const result = this.ledger(w, role).decide(requestId, input, `${w.id}:${role}`);
      const request = result.request; const t = this.task(w, request.intent.taskId);
      this.activity(w, { taskId: t.id, role, kind: 'approval', direction: 'incoming', from: `owner:${role}`, to: role,
        name: 'owner_decision', requestId, status: request.status,
        details: { requestId, decision: input.decision, approvedIntent: request.approvedIntent ?? null } });
      if (t.type === INQUIRY && request.status === 'denied') {
        try { await this.declineInquiry(w, t, role); }
        catch { /* The recorded denial remains in force while delivery can be retried. */ }
      } else { t.wakeRoles[role] = true; t.status = 'running'; }
      this.settleEmptyNativeSchedule(w, t);
      await this.flush(w); await this.save(w);
      return t;
    });
    if (this.blockedRoles.has(role) && !finished.includes(t.status)) {
      try { await this.recoverRole(role); }
      catch (error) { const task = this.task(w, this.ledger(w, role).getRequest(requestId).intent.taskId); task.status = 'paused'; task.error = `${error.code ?? 'HERMES_RUN_UNSETTLED'}: The decision was saved. The previous native run awaits verification.`; await this.save(w); }
    }
    if (finished.includes(t.status)) this.stopAtCheckpoint(w, t, role, 'verified_task_finished');
    else if (t.mode === 'controlled' && t.status === 'running') await this.drive(w, t);
    else this.wakeNative(w);
    return this.view(w, role);
  }
  async ownerPolicy(id, role, input) {
    const w = this.get(id); await this.lock(w, async () => { this.ledger(w, role).policy({ ...input, projectId: w.projectId }, `${w.id}:${role}`); await this.flush(w); }); return this.view(w, role);
  }
  async decidePolicy(id, role, candidateId, input) {
    const w = this.get(id);
    await this.lock(w, async () => {
      const c = w.policyCandidates[role].find(item => item.id === candidateId);
      requireThat(c && c.status === 'pending' && c.hash === input.expectedHash, 'POLICY_CANDIDATE_STALE', 'Review the current proposed rule.', 409);
      requireThat(['allow', 'deny'].includes(input.decision), 'POLICY_CANDIDATE', 'Confirm or decline the rule.');
      const t = this.task(w, c.taskId); requireThat(!['completed', 'partial', 'cancelled'].includes(t.status) && !w.endedAt, 'TASK_FINISHED', 'This request has ended.', 409);
      if (input.decision === 'allow') c.policyId = this.ledger(w, role).policy(c.policy, `${w.id}:${role}`).id;
      c.status = input.decision === 'allow' ? 'approved' : 'denied'; c.decidedAt = new Date().toISOString();
      this.activity(w, { taskId: t.id, role, kind: 'approval', direction: 'incoming', from: `owner:${role}`, to: role,
        name: 'owner_policy_decision', requestId: c.id, status: c.status, details: { decision: input.decision, policyId: c.policyId ?? null, policy: c.policy } });
      if (t.type === 'research_work') { t.status = 'completed'; t.result = { outcome: input.decision === 'allow' ? 'policy_remembered' : 'policy_not_adopted', owner: role, policyId: c.policyId ?? null }; }
      else { t.status = 'running'; t.wakeRoles[role] = true; }
      const settled = this.settleEmptyNativeSchedule(w, t);
      await this.flush(w); await this.save(w);
      if (settled) this.stopAtCheckpoint(w, t, role, 'verified_task_finished');
    });
    this.wakeNative(w); return this.view(w, role);
  }
  async revoke(id, role, recordId) { const w = this.get(id); await this.lock(w, async () => { this.ledger(w, role).revoke(recordId, {}, `${w.id}:${role}`); await this.flush(w); }); return this.view(w, role); }
  async end(id) {
    const w = this.get(id);
    await this.lock(w, async () => {
      for (const t of w.tasks) if (!['completed', 'partial', 'cancelled'].includes(t.status)) { t.status = 'cancelled'; t.wakeRoles = { Alice: false, Bob: false }; }
      for (const [role, assignment] of this.assignments) if (assignment.workspaceId === w.id) {
        assignment.retired = true; this.controllers.get(assignment.assignmentId)?.abort('workspace_ended');
      }
      w.endedAt ??= new Date().toISOString(); await this.save(w);
    });
    return this.view(w, 'Alice');
  }
  async resume(id, taskId, { onlyPaused = false } = {}) {
    const w = this.get(id); const t = this.task(w, taskId);
    requireThat(!w.endedAt, 'RESEARCH_ENDED', 'This experience has ended.', 409);
    if (t.mode === 'native' && (!onlyPaused || t.status === 'paused')) {
      requireThat(this.nativeClient, 'RESEARCH_MODE', 'Configure native Hermes before resuming this task.', 409);
      for (const role of [...this.blockedRoles]) if (t.type !== INQUIRY || role === other(t.initiator)) await this.recoverRole(role);
    }
    const resumed = await this.lock(w, async () => {
      requireThat(!w.endedAt && !this.closed, 'RESEARCH_ENDED', 'This experience has ended.', 409);
      if (onlyPaused && t.status !== 'paused') return false;
      requireThat(!['completed', 'cancelled', 'partial'].includes(t.status), 'TASK_FINISHED', 'The task has finished.', 409);
      if (this.settleEmptyNativeSchedule(w, t)) {
        await this.save(w);
        this.stopAtCheckpoint(w, t, t.initiator, 'verified_task_finished');
        return false;
      }
      requireThat(t.type === INQUIRY || !w.tasks.some(item => item !== t && item.type !== INQUIRY && ['running', 'needs_owner'].includes(item.status)),
        'RESEARCH_BUSY', 'Finish or pause the current task first.', 409);
      if (t.type === INQUIRY) requireThat(!this.ledger(w, other(t.initiator)).pendingRequests().some(request => request.intent.taskId === t.id),
        'RESEARCH_OWNER_REQUIRED', 'Wait for the outstanding owner decision before resuming this inquiry.', 409);
      if (t.origin && t.type !== 'general' && !t.initialRequestId) await this.deliverOpening(w, t);
      const ownOnly = t.type === 'research_work' || t.type === 'general' && !t.initialRequestId;
      t.status = 'running'; t.error = null;
      t.wakeRoles = Object.fromEntries(ROLE_NAMES.map(role => [role, t.type === INQUIRY ? role !== t.initiator : !ownOnly || role === t.initiator]));
      for (const role of ROLE_NAMES.filter(r => t.wakeRoles[r])) this.activity(w, { taskId: t.id, role, kind: 'run', direction: 'incoming', from: 'controller', to: role, name: 'task_resume', status: 'resumed' });
      await this.save(w);
      return true;
    });
    if (resumed) {
      if (t.mode === 'controlled') await this.drive(w, t);
      else this.wakeNative(w);
    }
    return this.view(w, 'Alice');
  }
  async controlledAction(w, t, role, action, args) {
    const intent = this.intent(w, t, role, { ...args, action }); const ledger = this.ledger(w, role);
    const existing = ledger.list().requests.find(r => r.intent.taskId === t.id && r.intent.resourceId === intent.resourceId && r.intent.action === action && r.status === 'approved');
    const effective = existing?.approvedIntent ?? intent;
    const previous = ledger.getOperation(this.operationId(effective));
    if (previous?.status === 'succeeded') return { status: 'allowed', receipt: previous.receipt };
    const check = ledger.check(effective);
    this.activity(w, { taskId: t.id, role, kind: 'tool', direction: 'local', from: 'local-tools', to: role,
      name: 'authorization_check', status: 'completed', details: { result: { ...check, intent: effective } } });
    if (check.status !== 'allowed') {
      if (check.status === 'needs_approval') {
        const request = ledger.request(intent);
        if (!w.activity.some(e => e.kind === 'approval' && e.name === 'authorization_request' && e.requestId === request.id && e.revision === request.revision)) {
          this.activity(w, { taskId: t.id, role, kind: 'approval', direction: 'outgoing', from: role, to: `owner:${role}`,
            name: 'authorization_request', status: request.status, requestId: request.id, revision: request.revision, details: request });
        }
      }
      t.status = check.status === 'denied' ? 'running' : 'needs_owner'; return { status: check.status };
    }
    const narrowed = { ...args, fields: effective.fields.filter(f => f !== 'venueId') };
    const receipt = await this.toolUnlocked(w, t, role, action === 'peer.send' ? 'peer_send' : 'reservation_submit', narrowed); return { status: 'allowed', receipt };
  }
  async drive(w, t) {
    return this.lock(w, async () => {
      if (t.status === 'completed') return;
      try {
        if (t.type === 'schedule') {
          for (const role of ROLE_NAMES) { const out = await this.controlledAction(w, t, role, 'peer.send', { resourceId: 'availability' }); if (out.status === 'needs_approval') break; if (out.status === 'denied') { t.status = 'partial'; t.result = { outcome: 'sharing_declined' }; break; } }
        } else if (t.type === 'select_presentation') {
          if (!t.mappings.length) {
            for (const role of ROLE_NAMES) {
              const out = await this.controlledAction(w, t, role, 'peer.send', { resourceId: 'working-ontology' });
              if (out.status !== 'allowed') { await this.flush(w); await this.save(w); return; }
            }
            const shared = this.sharedDefinitions(w, t, 'Alice');
            const mappings = guidedCorrespondences(shared.own, shared.peer);
            if (mappings.disputed.length) {
              const disputed = await this.toolUnlocked(w, t, 'Alice', 'alignment_propose', { mappings: mappings.disputed });
              await this.toolUnlocked(w, t, 'Bob', 'alignment_accept', { proposalId: disputed.id, decision: 'reject' });
            }
            if (mappings.proposed.length) {
              const proposal = await this.toolUnlocked(w, t, 'Alice', 'alignment_propose', { mappings: mappings.proposed });
              await this.toolUnlocked(w, t, 'Bob', 'alignment_accept', { proposalId: proposal.id, decision: 'accept' });
            }
          }
          for (const role of ROLE_NAMES) { const out = await this.controlledAction(w, t, role, 'peer.send', { resourceId: 'report-interests' }); if (out.status === 'needs_approval') break; if (out.status === 'denied') { t.status = 'partial'; t.result = { outcome: 'sharing_declined' }; break; } }
        } else {
          for (const role of ROLE_NAMES) {
            const intro = w.profiles[role].materials.find(m => m.visibility === 'public');
            if (intro) await this.controlledAction(w, t, role, 'peer.send', { resourceId: intro.id });
          }
          const material = w.profiles.Alice.materials.find(m => m.visibility !== 'public');
          if (material) {
            const out = await this.controlledAction(w, t, 'Alice', 'peer.send', { resourceId: material.id });
            if (out.status === 'needs_approval') { await this.flush(w); await this.save(w); return; }
          }
          let agenda = w.artifacts.find(a => a.taskId === t.id && a.kind === 'agenda');
          if (!agenda) agenda = await this.toolUnlocked(w, t, 'Bob', 'artifact_prepare', { kind: 'agenda', title: 'Understandable and controllable semantic collaboration between agents',
            fields: { topic: 'Evidence for semantic mappings and human control', agenda: 'Review the research questions and methods, discuss the mapping review interface, and identify follow-up questions.' },
            sourceRefs: w.messages.filter(m => m.taskId === t.id && m.to === 'Bob').map(m => m.id) });
          // The organizer prepares the final form using public topic information; restricted excerpts are not copied into it.
          let form = w.artifacts.find(a => a.taskId === t.id && a.kind === 'reservation');
          if (!form) form = await this.toolUnlocked(w, t, 'Alice', 'artifact_prepare', { kind: 'reservation', title: 'Room reservation for the post-conference discussion',
            fields: { title: 'Research discussion on semantic collaboration between agents', day: 'Thu', time: '15:00–15:30', attendees: '8', agenda: 'Discuss semantic mapping methods and human-computer interaction design.' },
            sourceRefs: w.profiles.Alice.materials.filter(m => m.visibility === 'public').map(m => m.id) });
          const venue = w.conference.venues.find(v => v.capacity >= 8) ?? w.conference.venues[0];
          const out = await this.controlledAction(w, t, 'Alice', 'reservation.submit', { resourceId: form.id, venueId: venue.id });
          if (out.status === 'denied') { t.status = 'partial'; t.result = { outcome: 'prepared_not_submitted', agendaId: agenda.id, reservationSubmitted: false }; }
        }
        this.reconcile(w, t);
        if (t.type === 'select_presentation' && !t.mappings.length && t.status === 'running') {
          t.status = 'paused'; t.error = 'Both agents exchanged definitions. Resume to continue reviewing the proposed correspondences.';
        }
        await this.flush(w); await this.save(w);
      } catch (error) { t.status = 'paused'; t.error = `${error.code ?? 'RESEARCH_FAILURE'}: ${error.message}`; await this.save(w); throw error; }
    });
  }
  agentContext(token) {
    const role = ROLE_NAMES.find(r => this.agentTokens[r] && digest(this.agentTokens[r]) === digest(token ?? ''));
    requireThat(role, 'RESEARCH_AGENT_AUTH', 'The agent gateway credential is invalid.', 401);
    const assignment = this.assignments.get(role); requireThat(assignment && !assignment.retired, 'RESEARCH_ASSIGNMENT', 'No task is assigned to this agent.', 409); return clone(assignment);
  }
  async recoverRole(role) {
    requireThat(this.nativeClient?.reconcile, 'HERMES_RUN_UNSETTLED', 'The interrupted native run requires reconciliation.', 409);
    let adopted = false;
    for (const w of this.workspaces.values()) for (const task of w.tasks) {
      const record = task.nativeRuns?.[role]; if (!record || record.status === 'settled') continue;
      const result = await this.nativeClient.reconcile({ role, workspaceId: w.id, sessionId: record.sessionId, runId: record.runId, requestId: record.requestId, input: record.input, instructions: record.instructions,
        ...(record.modelId ? { modelId: record.modelId } : {}) });
      requireThat(result?.settled === true, 'HERMES_RUN_UNSETTLED', 'The interrupted native run has not been confirmed stopped.', 409);
      record.status = 'settled'; record.reconciledAt = new Date().toISOString(); adopted = true; await this.save(w);
    }
    if (!adopted) {
      const result = await this.nativeClient.reconcile({ role });
      requireThat(result?.settled === true, 'HERMES_RUN_UNSETTLED', 'The previous native run has not stopped.', 409);
    }
    this.blockedRoles.delete(role); this.assignments.delete(role);
  }
  stopAtCheckpoint(w, task, role, reason) {
    const targets = reason === 'verified_task_finished' ? ROLE_NAMES : [role];
    for (const target of targets) {
      const assignment = this.assignments.get(target);
      if (!assignment || assignment.workspaceId !== w.id || assignment.taskId !== task.id) continue;
      const assignmentId = assignment.assignmentId;
      // Give the tool response a chance to flush; the checkpoint is already durable.
      setTimeout(() => {
        const current = this.assignments.get(target);
        if (current?.assignmentId !== assignmentId || current.retired) return;
        current.retired = true; this.controllers.get(assignmentId)?.abort(reason);
      }, 0).unref();
    }
  }
  async agentTool(token, input) {
    const assignment = this.agentContext(token);
    requireThat(input.assignmentId === assignment.assignmentId, 'RESEARCH_STALE_RUN', 'The agent run has been superseded.', 409);
    requireThat(assignment.toolBudget > 0, 'RESEARCH_BUDGET', 'The task tool budget has been exhausted.', 429);
    this.assignments.get(assignment.role).toolBudget--;
    const task = this.task(this.get(assignment.workspaceId), assignment.taskId);
    if (['completed', 'partial', 'cancelled'].includes(task.status)
      && !['task_status', 'knowledge_search', 'ontology_describe', 'peer_describe', 'authorization_list', 'receipt_inspect', 'resource_search'].includes(input.name)) {
      return { status: 'task_finished', task: this.taskView(task, assignment.role), instruction: 'The task has finished from verified records. End this run without further mutations.' };
    }
    const result = await this.tool(assignment.workspaceId, assignment.taskId, assignment.role, input.name, input.arguments ?? {});
    const w = this.get(assignment.workspaceId);
    if (['completed', 'partial'].includes(task.status)) this.stopAtCheckpoint(w, task, assignment.role, 'verified_task_finished');
    else if (result.status === 'pending' && (['authorization_request', 'authorization_propose_policy'].includes(input.name)
      || task.type === INQUIRY && input.name === 'peer_send')) {
      task.checkpoints[assignment.role] = { status: 'needs_owner', requestId: result.id, summary: 'The exact request was saved and awaits the owner’s decision.', at: new Date().toISOString() };
      await this.save(w); this.stopAtCheckpoint(w, task, assignment.role, 'owner_decision_required');
    } else if (input.name === 'task_checkpoint' && (['waiting_peer', 'needs_owner'].includes(result.status)
      || task.type === 'schedule' && assignment.role !== task.initiator && result.status === 'complete')) {
      this.stopAtCheckpoint(w, task, assignment.role, 'checkpoint_saved');
    }
    this.wakeNative(w); return result;
  }
  wakeNative(w) {
    if (!this.nativeClient || this.closed) return;
    for (const role of ROLE_NAMES) {
      if (this.roleBusy.has(role) || this.blockedRoles.has(role)) continue;
      const task = w.tasks.find(t => t.mode === 'native' && t.status === 'running' && t.wakeRoles[role]);
      if (!task) continue;
      const run = this.runNative(w, task, role); this.roleBusy.set(role, run); this.running.add(run);
      run.finally(() => { this.roleBusy.delete(role); this.running.delete(run); if (!this.closed) for (const workspace of this.workspaces.values()) this.wakeNative(workspace); }).catch(() => {});
    }
  }
  async runNative(w, t, role) {
    const assignmentId = randomUUID(); t.wakeRoles[role] = false; t.runCounts[role]++;
    const inquiry = t.type === INQUIRY;
    if (t.runCounts[role] > (inquiry ? 3 : 12)) { t.status = 'paused'; t.error = 'The native collaboration reached its run limit.'; await this.save(w); return; }
    this.assignments.set(role, { assignmentId, workspaceId: w.id, taskId: t.id, role, toolBudget: inquiry ? 8 : 64 });
    const controller = new AbortController(); this.controllers.set(assignmentId, controller);
    try {
      this.activity(w, { taskId: t.id, role, kind: 'run', direction: 'local', from: 'controller', to: role, name: 'native_run', status: 'started' });
      await this.save(w);
      const input = `Continue task ${t.id} in workspace ${w.id}. Use task_status to retrieve the task context and verified evidence.${!inquiry && t.initiator === role && t.ownerGoal ? ` Task goal ${JSON.stringify(t.ownerGoal)}.` : ''}${!inquiry && t.type !== 'schedule' && t.initiator === role && t.objective ? ` Agent-proposed planning context ${JSON.stringify(t.objective)}.` : ''}`;
      const identity = t.type === 'research_work'
        ? `You are ${role}, the assistant for your workspace owner (owner:${role}).`
        : `${collaborationParticipantInstructions(role)}\nThe initiating agent for this task is ${t.initiator}.`;
      let effectiveInstructions = `${identity}\nUse task_status to recover the current task, any authenticated ownerInput, and verified evidence. Choose relevant workspace skills and tools based on the current goal and what is missing. Follow the authorization result and report effects supported by receipts. The platform pauses after a pending owner decision. Use task_checkpoint when waiting for the peer. New goals need separate requests.`;
      if (inquiry) effectiveInstructions += ` The authenticated agent ${t.initiator} asks what you can help with. Use task_status, then call peer_send with {"resourceId":"capabilities","fields":["skills"]}. The controller checks your actual policy and handles sending, saving an approval request or returning a verified decline. Finish after that result.`;
      else if (t.type === 'research_work') effectiveInstructions += ' Work privately and cite your owner’s actual records. For a permission question, read the formal ledger and answer directly, then record the answer in task_checkpoint with status complete, readOnly true and a concise summary. Save a sourced artifact or typed knowledge when the owner asks for one.';
      else {
        effectiveInstructions += ' Read agent-collaboration for the channel and use research_skills or research_skill_view as needed. Use the evidence, optional skill actions and result contract in task_status. As the initiator, submit the supported choice with task_checkpoint complete as soon as the evidence satisfies the contract, with a short reason in the summary. A peer can finish once the needed evidence or review has been delivered. Create additional drafts or knowledge records only if the goal calls for those outputs.';
        const resultContract = this.resultContract(w, t, role);
        if (t.type === 'schedule') {
          effectiveInstructions += ' This task finds a common time. Use the effective task.timeWindow from task_status whenever it is present. Read task_status.availability for the latest delivered offers; a null own or peer offer means it is still missing. The approved availability projection can be shared with peer_send using resourceId "availability" and fields ["slots"]. Request an offer with peer_request when it is needed. The service closes the task when both verified offers have no overlap in the date window. A completed task needs no further exchanges. Use task_status.skillActions to see actions available here.';
          effectiveInstructions += role === t.initiator
            ? ' When task_status.resultContract lists one or more candidates, choose one and pass that exact object to task_checkpoint with status "complete". Report the receipt-backed result directly. The time result alone needs no draft, agenda, calendar write, invitation or additional peer delivery.'
            : ' Your contribution is the availability requested by the initiator. Once it has a verified receipt and you have answered any outstanding request, use task_checkpoint with status "complete" and a short summary. The initiator confirms the choice.';
        }
        if (t.type === 'select_presentation') {
          effectiveInstructions += ' Check task_status.pendingMappingReviews for proposals addressed to you. Review the actual received definitions and copy the exact proposalId into alignment_accept. The receiving agent reviews each proposal.';
          effectiveInstructions += role === t.initiator
            ? ' When task_status.resultContract lists candidates, choose one and submit its exact {reportId} with task_checkpoint status "complete". Give the recommendation and its rationale in the checkpoint summary. A talk recommendation only needs this verified choice and a brief explanation.'
            : ' The initiator records the recommendation. Once you have supplied the evidence and responded to any mapping review addressed to you, use task_checkpoint with status "complete" and a short summary.';
        }
        if (t.type === 'prepare_discussion' && t.origin) {
          effectiveInstructions += role === t.initiator
            ? ' To ask the peer for specific material, prepare your own brief with a request field, obtain its peer.send authorization, and call peer_request with just the brief resourceId. Cite the actual received message IDs in any sourced agenda, and submit both artifactId and operationId when the owner requested an agenda and a booking.'
            : ' Read the latest signed messages addressed to you in task_status.received and task_status.requests, including any request field, to see the requested contribution. If only the opening is visible, use task_checkpoint with status "waiting_peer" while awaiting a specific request. Check authorization for the exact fields and use authorization_request when the policy calls for an owner decision.';
        }
        if (resultContract?.candidates?.length) effectiveInstructions += ` Current verified candidates: ${JSON.stringify(resultContract.candidates)}. Choose by the owner's goal and submit the result now.`;
      }
      if (t.locale) effectiveInstructions += ` Write owner-facing explanations in ${t.locale === 'zh' ? 'Simplified Chinese' : 'English'}, unless your owner requests another language.`;
      t.nativeRuns ??= {}; t.nativeRuns[role] = { assignmentId, requestId: `research-${assignmentId}`, input, instructions: effectiveInstructions,
        ...(t.modelId ? { modelId: t.modelId } : {}),
        runId: null, status: 'submitted', startedAt: new Date().toISOString() };
      await this.save(w);
      if (finished.includes(t.status)) return;
      const output = await this.nativeClient.run({ role, workspaceId: w.id, taskId: t.id, input, instructions: effectiveInstructions,
        requestId: `research-${assignmentId}`, signal: controller.signal, ...(t.modelId ? { modelId: t.modelId } : {}),
        onAdmitted: async ({ runId, sessionId }) => { await this.lock(w, async () => { t.nativeRuns[role].runId = runId; t.nativeRuns[role].sessionId = sessionId ?? null; await this.save(w); }); } });
      await this.lock(w, async () => {
        w.events.push({ role, taskId: t.id, kind: 'native_run_completed', at: new Date().toISOString(), status: output.status ?? 'completed' });
        this.activity(w, { taskId: t.id, role, kind: 'run', direction: 'local', from: role, to: 'controller', name: 'native_run', status: output.status ?? 'completed',
          ...(output.runtime ? { details: { runtime: output.runtime } } : {}) });
        if (!inquiry && typeof output.output === 'string' && output.output.trim()) this.activity(w, { taskId: t.id, role, kind: 'response', direction: 'outgoing',
          from: role, to: `owner:${role}`, name: 'assistant_response', status: 'explanatory', text: output.output.slice(0, 12000) });
        this.reconcile(w, t); await this.save(w);
      });
    } catch (error) {
      const intentional = ['owner_decision_required', 'checkpoint_saved', 'verified_task_finished'].includes(controller.signal.reason);
      if (error.code === 'HERMES_RUN_UNSETTLED') { this.blockedRoles.add(role); if (this.assignments.get(role)) this.assignments.get(role).retired = true; }
      await this.lock(w, async () => {
        if (intentional && error.code !== 'HERMES_RUN_UNSETTLED') w.events.push({ role, taskId: t.id,
          kind: controller.signal.reason === 'verified_task_finished' ? 'native_run_completed' : 'native_run_checkpoint', status: controller.signal.reason, at: new Date().toISOString() });
        else if (t.status === 'running') {
          const peerAssignment = this.assignments.get(other(role));
          const peerActive = peerAssignment?.taskId === t.id && !peerAssignment.retired;
          const queued = ROLE_NAMES.some(owner => t.wakeRoles[owner] && !this.blockedRoles.has(owner));
          t.error = `${error.code ?? 'NATIVE_FAILURE'}: ${error.message}`;
          if (!peerActive && !queued) t.status = 'paused';
        }
        this.activity(w, { taskId: t.id, role, kind: intentional ? 'checkpoint' : 'run', direction: 'local', from: role, to: 'controller',
          name: 'native_run', status: intentional ? controller.signal.reason : 'failed',
          ...(!intentional ? { details: { code: error.code ?? 'NATIVE_FAILURE', message: error.message } } : {}) });
        await this.save(w);
      });
    }
    finally {
      if (t.nativeRuns?.[role]?.assignmentId === assignmentId) { t.nativeRuns[role].status = this.blockedRoles.has(role) ? 'unsettled' : 'settled'; await this.save(w); }
      this.controllers.delete(assignmentId); if (this.assignments.get(role)?.assignmentId === assignmentId && !this.blockedRoles.has(role)) this.assignments.delete(role);
      if (!this.closed && t.status === 'running' && !ROLE_NAMES.some(r => this.assignments.get(r)?.taskId === t.id && !this.blockedRoles.has(r))
        && !ROLE_NAMES.some(r => t.wakeRoles[r] && !this.blockedRoles.has(r))) {
        t.status = 'paused';
        t.error ??= 'The agents finished this run. Review the recorded progress and resume the task to complete the remaining work.';
        await this.save(w);
      }
    }
  }
  close() {
    this.closePromise ??= (async () => { this.closed = true; for (const controller of this.controllers.values()) controller.abort('service_closing');
      clearInterval(this.projectionTimer); await Promise.allSettled([...this.running]); for (const pending of this.queues.values()) await pending;
      await Promise.allSettled([...this.projectionRuns.values(), ...this.fileSaves.values()]); await this.transportQueue;
      await this.peerTransport?.close?.();
      for (const rows of this.ledgers.values()) for (const ledger of Object.values(rows)) ledger.close(); this.stateDB?.close(); })();
    return this.closePromise;
  }
}
