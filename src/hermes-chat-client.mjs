import { setTimeout as delay } from 'node:timers/promises';
import { resolveHermesEndpoint, verifiedHermesRuntime } from './hermes-research-client.mjs';
import { hermesModelRoute } from './hermes-model-choice.mjs';
import { RuntimeError, invariant } from './runtime-helpers.mjs';

const roles = ['Alice', 'Bob'];
const running = new Set(['queued', 'started', 'running', 'stopping']);
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'incomplete']);
const runIdentifier = /^run_[A-Za-z0-9_-]{1,160}$/;
const sessionIdentifier = /^[A-Za-z0-9_-]{1,160}$/;

export function createHermesChatClient({ endpoints, fetchImpl = fetch, timeoutMs = 180_000, pollIntervalMs = 350 } = {}) {
  const profiles = Object.fromEntries(roles.map(role => [role, resolveHermesEndpoint(endpoints?.[role.toLowerCase()], role)]));
  invariant(profiles.Alice.port !== profiles.Bob.port && profiles.Alice.key !== profiles.Bob.key,
    'HERMES_CHAT_CONFIGURATION', 'Chat requires separate role endpoints and credentials.', 503);
  invariant(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 600_000
    && Number.isSafeInteger(pollIntervalMs) && pollIntervalMs > 0 && pollIntervalMs <= 5000,
    'HERMES_CHAT_CONFIGURATION', 'Configure a bounded chat timeout and poll interval.', 503);

  async function request(role, route, { signal, method = 'GET', payload, idempotencyKey } = {}) {
    const profile = profiles[role];
    invariant(profile, 'HERMES_CHAT_ROLE', 'Choose a configured chat owner.', 422);
    const deadline = AbortSignal.timeout(15_000);
    const response = await fetchImpl(`${profile.url}${route}`, {
      method, redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { Authorization: `Bearer ${profile.key}`, Accept: 'application/json',
        ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new RuntimeError(response.status === 404 ? 'HERMES_CHAT_NOT_FOUND' : 'HERMES_CHAT_TRANSPORT',
        `The Hermes chat API returned HTTP ${response.status}.`, response.status === 404 ? 404 : 502);
    }
    const chunks = []; let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      invariant(size <= 768 * 1024, 'HERMES_CHAT_TRANSPORT', 'The Hermes chat response exceeds its limit.', 502);
      chunks.push(chunk);
    }
    try { return size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; }
    catch { throw new RuntimeError('HERMES_CHAT_TRANSPORT', 'The Hermes chat API returned invalid JSON.', 502); }
  }

  async function inventory(role) {
    const signal = AbortSignal.timeout(5000);
    const [skills, toolsets] = await Promise.all([
      request(role, '/v1/skills', { signal }), request(role, '/v1/toolsets', { signal })
    ]);
    invariant(Array.isArray(skills?.data) && Array.isArray(toolsets?.data),
      'HERMES_CHAT_CONFIGURATION', 'Hermes must publish its skills and tool inventory.', 503);
    // Expose descriptive fields only. The discovery endpoints are never forwarded to browsers.
    return {
      skills: skills.data.filter(item => typeof item.name === 'string').slice(0, 250).map(item => ({
        name: item.name.slice(0, 160), description: String(item.description ?? '').slice(0, 400),
        category: String(item.category ?? '').slice(0, 100)
      })),
      toolsets: toolsets.data.filter(item => item.enabled && typeof item.name === 'string').map(item => ({
        name: item.name.slice(0, 160), label: String(item.label ?? item.name).slice(0, 160),
        description: String(item.description ?? '').slice(0, 400), configured: item.configured !== false
      }))
    };
  }

  async function run({ role, sessionId, requestId, text, instructions, runId, signal, onAdmitted, onObserved, modelId }) {
    const route = hermesModelRoute(modelId);
    const deadline = AbortSignal.timeout(timeoutMs);
    const combined = AbortSignal.any([signal, deadline]);
    try {
      if (!runId) {
        const admitted = await request(role, '/v1/runs', { signal: combined, method: 'POST', idempotencyKey: requestId,
          payload: { input: text, session_id: sessionId, instructions, ...route } });
        invariant(runIdentifier.test(admitted?.run_id ?? ''), 'HERMES_CHAT_TRANSPORT', 'Hermes returned an invalid chat run.', 502);
        runId = admitted.run_id;
        onAdmitted(runId);
      }
      invariant(runIdentifier.test(runId), 'HERMES_CHAT_TRANSPORT', 'The recorded Hermes run identifier is invalid.', 502);
      while (true) {
        const result = await request(role, `/v1/runs/${runId}`, { signal: combined });
        invariant(result.run_id === runId, 'HERMES_CHAT_TRANSPORT', 'Hermes returned a different chat run.', 502);
        if (typeof result.session_id === 'string' && sessionIdentifier.test(result.session_id)) {
          onObserved?.({ runId, sessionId: result.session_id });
        }
        if (terminal.has(result.status)) {
          invariant(result.status === 'completed' && result.completed !== false && !result.partial && !result.interrupted && !result.error
            && typeof result.output === 'string' && result.output.trim(),
          'HERMES_CHAT_FAILED', 'Hermes did not complete this chat turn.', 502);
          if (modelId === 'codex-luna') verifiedHermesRuntime(result.runtime, route.model);
          return result.output.trim().slice(0, 32_000);
        }
        if (result.status === 'unknown' && typeof result.admission_id === 'string' && Number.isSafeInteger(result.execution_generation)) {
          await request(role, `/v1/runs/${runId}/resolve-unknown`, { signal: combined, method: 'POST',
            payload: { admission_id: result.admission_id, execution_generation: result.execution_generation } });
          throw new RuntimeError('HERMES_CHAT_INTERRUPTED', 'Hermes restarted during the turn. Send a new message to continue.', 502);
        }
        invariant(running.has(result.status), 'HERMES_CHAT_CONTROL_REQUIRED', 'This Hermes run requires attention before it can continue.', 409);
        await delay(pollIntervalMs, undefined, { signal: combined });
      }
    } catch (error) {
      if (signal.aborted) throw error;
      // Retire a known interrupted tool run before accepting a new turn in its session.
      if (runId && !['HERMES_CHAT_FAILED', 'HERMES_CHAT_INTERRUPTED', 'HERMES_MODEL_MISMATCH'].includes(error.code)) await stop(role, runId);
      if (deadline.aborted) throw new RuntimeError('HERMES_CHAT_TIMEOUT', 'The Hermes chat turn timed out.', 504);
      throw error;
    }
  }

  async function stop(role, runId) {
    if (!runIdentifier.test(runId ?? '')) return;
    const signal = AbortSignal.timeout(5000);
    try { await request(role, `/v1/runs/${runId}/stop`, { signal, method: 'POST', payload: {} }); }
    catch { /* A settled or expired run does not require a new stop. */ }
  }

  async function retire(role, sessionId) {
    try { await request(role, `/api/sessions/${encodeURIComponent(sessionId)}`, { signal: AbortSignal.timeout(5000), method: 'PATCH',
      payload: { end_reason: 'audience_ended' } }); }
    catch { /* The local closed workspace remains authoritative if Hermes never created the session. */ }
  }

  return { inventory, run, stop, retire };
}
