import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { scenarioPrompt, SCENARIOS } from '../public/experience-view.js';
import { recordLiveResearchCapture } from './record-live-research-capture.mjs';
import { hermesModelRoute } from '../src/hermes-model-choice.mjs';

const usage = `Usage: node scripts/capture-live-research-replay.mjs SCENARIO OUTPUT.json [--approve-demo]

Scenarios: ${SCENARIOS.join(', ')}
REPLAY_ADMIN_PIN is required. DEMO_URL defaults to http://127.0.0.1:4327.
REPLAY_MAX_MS defaults to 480000 (8 minutes). Set REPLAY_MODEL=codex-luna to select Luna.
--approve-demo enables scoped decisions for the synthetic rehearsal.`;

const roles = ['Alice', 'Bob'];
const bookingFields = ['agenda', 'attendees', 'day', 'time', 'title', 'venueId'];
const safeCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]+$/.test(value) ? value : 'UNKNOWN';

function options(args, env) {
  const [type, output, flag] = args;
  assert(SCENARIOS.includes(type) && output?.endsWith('.json') && (!flag || flag === '--approve-demo') && args.length <= 3, usage);
  const url = new URL(env.DEMO_URL ?? 'http://127.0.0.1:4327');
  assert(['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) && ['http:', 'https:'].includes(url.protocol)
    && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash, 'Use a loopback server URL without credentials or a path.');
  const budget = Number(env.REPLAY_MAX_MS ?? 480_000);
  assert(Number.isSafeInteger(budget) && budget >= 1000 && budget <= 900_000, 'Set REPLAY_MAX_MS between 1000 and 900000.');
  assert(env.REPLAY_ADMIN_PIN, 'Set REPLAY_ADMIN_PIN for the local operator login.');
  const model = env.REPLAY_MODEL || undefined;
  hermesModelRoute(model);
  return { type, output, url, budget, model, pin: env.REPLAY_ADMIN_PIN, approve: flag === '--approve-demo' };
}

function approveFields(type, enabled, state, request) {
  assert(enabled, 'A demo owner decision is pending. Use --approve-demo for the scoped rehearsal.');
  const { action, resourceId, fields, values, recipient, purpose } = request.intent;
  assert.equal(purpose, 'academic_coordination', 'Unexpected permission purpose in this synthetic rehearsal.');
  const peer = state.owner === 'Alice' ? 'Bob' : 'Alice';
  if (type === 'select_presentation' && action === 'peer.send' && recipient === peer
    && ['selected-ontology', 'working-ontology'].includes(resourceId) && fields.length === 1 && fields[0] === 'ontology') return fields;
  assert(type === 'prepare_discussion', 'Unexpected permission scope in this synthetic rehearsal.');
  const artifact = state.artifacts.find(item => item.id === resourceId && item.owner === state.owner && item.taskId === request.intent.taskId);
  if (state.owner === 'Alice' && action === 'peer.send' && recipient === 'Bob' && artifact?.kind === 'brief'
    && fields.length === 1 && fields[0] === 'request') return fields;
  if (state.owner === 'Bob' && action === 'peer.send' && recipient === 'Alice' && resourceId === 'bob:research-brief'
    && fields.includes('summary')) return ['summary'];
  if (state.owner === 'Alice' && action === 'reservation.submit' && recipient === 'conference-reservations'
    && artifact?.kind === 'reservation' && String(values.attendees) === '2'
    && state.conference.venues.some(venue => venue.id === values.venueId)
    && fields.length === bookingFields.length && bookingFields.every(field => fields.includes(field))) return fields;
  throw new Error('Unexpected permission scope in this synthetic rehearsal.');
}

async function capture({ type, output, url, budget, model, pin, approve }, signal) {
  const present = await access(output).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  assert(!present, 'Choose a new output path.');
  const api = async (route, token, data, cleanup = false) => {
    const timeout = AbortSignal.timeout(30_000);
    const response = await fetch(new URL(route, url), {
      method: data === undefined ? 'GET' : 'POST', redirect: 'error',
      signal: cleanup ? timeout : AbortSignal.any([signal, timeout]),
      headers: { ...(token && { Authorization: 'Bearer ' + token }),
        ...(data !== undefined && { 'Content-Type': 'application/json' }) },
      ...(data !== undefined && { body: JSON.stringify(data) }),
    });
    const value = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`Local demo returned HTTP ${response.status} (${safeCode(value?.error?.code)}).`);
    assert(value, 'The local demo returned an invalid response.');
    return value;
  };

  const catalog = await api('/api/research/catalog');
  assert(catalog.nativeAvailable && catalog.chatCollaborationAvailable && catalog.conference.synthetic,
    'Run the native Hermes demo with its synthetic conference.');
  if (model) assert(catalog.models?.some(item => item.id === model && item.available), 'The requested replay model is unavailable.');
  const admin = await api('/api/admin/login', null, { pin });
  const { workspaceId, token } = await api('/api/experience/workspaces', null, {});
  assert.match(workspaceId, /^[a-f0-9-]{36}$/);
  const path = '/api/research/workspaces/' + workspaceId;
  let failure;
  try {
    if (model) assert.equal((await api(path + '/model', token, { model })).model, model, 'The experience must use the selected model.');
    const bob = await api('/api/experience/workspaces/' + workspaceId + '/bob', admin.token, {});
    const tokens = { Alice: token, Bob: bob.token };
    const pair = async () => Object.fromEntries(await Promise.all(roles.map(async role => [role, await api(path, tokens[role])])));
    const original = await pair();
    assert(roles.every(role => original[role].workspaceId === workspaceId && original[role].owner === role
      && original[role].profile.synthetic && original[role].conference.synthetic && !original[role].tasks.length),
    'The rehearsal must start in a clean synthetic audience workspace.');
    const snapshots = [{ at: new Date().toISOString(), states: original }];
    const prompt = scenarioPrompt('en', type);
    await api(path + '/chat', token, { text: prompt, locale: 'en', requestId: randomUUID() });
    const deadline = Date.now() + budget;
    while (Date.now() < deadline) {
      const states = await pair();
      const task = states.Alice.tasks.at(-1);
      if (!task) {
        const chat = await api(path + '/chat', token);
        if (chat.error) throw new Error(`Hermes could not start the collaboration (${safeCode(chat.error.code)}).`);
        if (chat.status === 'idle' && chat.messages.some(message => message.role === 'assistant')) {
          throw new Error('Hermes answered without starting the scenario.');
        }
      } else {
        assert(task.type === type && task.origin?.kind === 'agent' && task.mode === 'native', 'Hermes started a different task.');
        if (model) assert.equal(task.modelId, model, 'The collaboration must retain the selected model.');
        if (task.status === 'completed') {
          const chat = await api(path + '/chat', token);
          const result = chat.messages.find(message => message.phase === 'result' && message.taskId === task.id);
          assert.deepEqual(result?.result, task.result, 'The verified result must return to the initiating chat.');
          const final = await pair();
          assert.deepEqual(final.Alice.tasks.find(item => item.id === task.id)?.result, task.result,
            'The task result must agree with the settled owner views.');
          snapshots.push({ at: new Date().toISOString(), states: final });
          const replay = recordLiveResearchCapture({ workspaceId, type, taskId: task.id, prompt, snapshots, final });
          await writeFile(output, JSON.stringify(replay) + '\n', { flag: 'wx' });
          console.log(`Saved ${replay.id} with ${replay.frames.length} observed milestones.`);
          return;
        }
        if (!['running', 'needs_owner'].includes(task.status)) {
          const code = safeCode(/^[A-Z][A-Z0-9_]+(?=:)/.exec(task.error ?? '')?.[0]);
          throw new Error(`The scenario stopped in status ${task.status} (${code}).`);
        }
        for (const role of roles) {
          const state = states[role];
          const pending = state.authorizations.requests.filter(request => request.status === 'pending' && request.intent.taskId === task.id);
          for (const request of pending) {
            const fields = approveFields(type, approve, state, request);
            await api(path + '/decisions/' + request.id, tokens[role], {
              decision: 'allow', fields, expectedRevision: request.revision, expectedPayloadHash: request.payloadHash,
            });
          }
        }
      }
      await delay(1500, undefined, { signal });
    }
    throw new Error('The scenario exceeded its capture time budget.');
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await api(path + '/end', token, {}, true);
    } catch (error) {
      if (!failure) throw error;
      console.error('Unable to close the synthetic scratch workspace.');
    }
  }
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else {
  const cancellation = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => cancellation.abort());
  try {
    await capture(options(args, process.env), cancellation.signal);
  } catch (error) {
    const message = error.code === 'ERR_ASSERTION' && error.generatedMessage ? 'A captured result failed replay verification.'
      : error.name === 'AbortError' ? 'Capture interrupted.' : error.message;
    console.error(message);
    process.exitCode = 1;
  }
}
