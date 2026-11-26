import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { createResearchChat } from '../src/research-chat.mjs';

async function waitFor(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await pause(5);
  }
  assert.fail('Timed out waiting for the chat turn');
}

test('chat conversation continuity stays scoped to role and visitor, with idempotent admission', async t => {
  const calls = [];
  const nativeClient = { async run(args) { calls.push(args); return `Reply to ${args.text}`; } };
  const chat = createResearchChat({ nativeClient, persist: false });
  await chat.init();
  t.after(() => chat.close());
  const workspace = randomUUID(), nextVisitor = randomUUID();
  const first = { text: 'Private Alice note', locale: 'en', requestId: randomUUID() };
  const scope = { profile: { role: 'Alice', knowledge: { nodes: [{ id: 'alice:finding' }] } } };
  await chat.send(workspace, 'Alice', first, { scope });
  await chat.send(workspace, 'Alice', first, { scope });
  await waitFor(() => chat.view(workspace, 'Alice').status === 'idle');
  await assert.rejects(chat.send(workspace, 'Alice', { ...first, text: 'Different request' }), { code: 'CHAT_REQUEST_CONFLICT' });
  await chat.send(workspace, 'Alice', { text: 'Keep going', locale: 'zh' });
  await chat.send(workspace, 'Bob', { text: 'Unrelated owner message' }, { scope });
  await chat.send(nextVisitor, 'Alice', { text: 'New visitor' });
  await waitFor(() => calls.length === 4);
  assert.equal(calls[0].sessionId, calls[1].sessionId);
  assert.equal(new Set(calls.map(call => call.sessionId)).size, 3);
  assert.match(calls[0].instructions, /alice:finding/);
  assert.doesNotMatch(calls[2].instructions, /alice:finding/);
  assert.equal(chat.view(workspace, 'Bob').messages.some(item => item.text.includes('Private Alice note')), false);
  await chat.end(workspace);
  await assert.rejects(chat.send(workspace, 'Alice', first), { code: 'CHAT_ENDED' });
});

test('chat restart reconciles the original Hermes run in the same continued session', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'audience-chat-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspace = randomUUID();
  let admission;
  const before = createResearchChat({ directory, nativeClient: { async run(args) {
    args.onAdmitted('run_recover'); admission = args;
    await pause(5000, undefined, { signal: args.signal });
  } } });
  await before.init();
  await before.send(workspace, 'Bob', { text: 'Check my evidence' });
  await waitFor(() => admission);
  await before.close();
  let restored;
  const after = createResearchChat({ directory, nativeClient: { async run(args) { restored = args; return 'Recovered evidence'; } } });
  await after.init();
  t.after(() => after.close());
  await waitFor(() => after.view(workspace, 'Bob').status === 'idle');
  assert.equal(restored.sessionId, admission.sessionId);
  assert.equal(restored.requestId, admission.requestId);
  assert.equal(restored.runId, 'run_recover');
  assert.deepEqual(after.view(workspace, 'Bob').messages.map(item => item.text), ['Check my evidence', 'Recovered evidence']);
});
