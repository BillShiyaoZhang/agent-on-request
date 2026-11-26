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

test('a workspace skill action uses only the active owner’s role and workspace', async t => {
  const runs = new Map(), lookups = [];
  const workspace = randomUUID(), otherWorkspace = randomUUID();
  const aliceEntry = { day: 'Tue', time: '10:00–11:00', status: 'Free' };
  const bobEntry = { day: 'Wed', time: '15:00–16:00', status: 'Busy' };
  const calendars = new Map([[`${workspace}:Alice`, [aliceEntry]], [`${workspace}:Bob`, [bobEntry]]]);
  const action = { skill: 'coordinate-calendar', action: 'read-calendar' };
  const result = (owner, entries) => ({ owner, source: 'demo_workspace_calendar', timeZone: 'Asia/Shanghai', recurrence: 'weekly', entries });
  const chat = createResearchChat({ persist: false, runSkillAction({ workspaceId, role }, requested) {
    assert.deepEqual(requested, action);
    lookups.push([workspaceId, role]);
    return result(role, calendars.get(`${workspaceId}:${role}`) ?? []);
  }, nativeClient: { async run(args) {
    const runId = `run_${args.requestId}`;
    args.onAdmitted(runId);
    runs.set(args.text, { runId, sessionId: args.sessionId, instructions: args.instructions });
    if (!args.signal.aborted) await new Promise(resolve => args.signal.addEventListener('abort', resolve, { once: true }));
    return 'Stopped';
  } } });
  await chat.init();
  t.after(() => chat.close());
  await chat.send(workspace, 'Alice', { text: '你都有什么日程？', locale: 'zh' }, { scope: {
    profile: { role: 'Alice', calendar: [aliceEntry] },
    skillActions: [{ skillId: action.skill, actionId: action.action }],
  } });
  await chat.send(workspace, 'Bob', { text: 'What do I have planned?' }, { scope: { profile: { role: 'Bob', calendar: [bobEntry] } } });
  await chat.send(otherWorkspace, 'Alice', { text: 'New visitor' });
  await waitFor(() => runs.size === 3);
  const alice = runs.get('你都有什么日程？'), bob = runs.get('What do I have planned?'), other = runs.get('New visitor');
  const request = ({ runId, sessionId }, args = action) => ({ runId, sessionId, name: 'skill_action', arguments: args });
  assert.match(alice.instructions, /Available skill_action calls in this owner chat: \[\{"skill":"coordinate-calendar","action":"read-calendar"\}\]/);
  assert.doesNotMatch(bob.instructions, /read-calendar/);
  assert.doesNotMatch(alice.instructions, /10:00|15:00/);
  assert.deepEqual(lookups, []);
  await assert.rejects(chat.agentTool('Alice', request(alice, { ...action, role: 'Bob' })), { code: 'CHAT_SKILL_INPUT' });
  await assert.rejects(chat.agentTool('Alice', request(alice, { ...action, workspaceId: otherWorkspace })), { code: 'CHAT_SKILL_INPUT' });
  await assert.rejects(chat.agentTool('Bob', request(alice)), { code: 'CHAT_AGENT_SCOPE' });
  await assert.rejects(chat.agentTool('Alice', request({ ...alice, sessionId: other.sessionId })), { code: 'CHAT_RUN_NOT_READY' });
  assert.deepEqual(await chat.agentTool('Alice', request(alice)), result('Alice', [aliceEntry]));
  assert.deepEqual(await chat.agentTool('Bob', request(bob)), result('Bob', [bobEntry]));
  assert.deepEqual(await chat.agentTool('Alice', request(other)), result('Alice', []));
  assert.deepEqual(lookups, [[workspace, 'Alice'], [workspace, 'Bob'], [otherWorkspace, 'Alice']]);
  assert.deepEqual(await chat.agentTool('Alice', { ...request(alice), name: 'workspace_calendar', arguments: {} }), result('Alice', [aliceEntry]));
  await chat.end(workspace);
  await assert.rejects(chat.agentTool('Alice', request(alice)), { code: 'CHAT_AGENT_SCOPE' });
});

test('non-retryable tool failures retire the chat run before the Hermes timeout', async t => {
  const admission = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const workspace = randomUUID();
  const chat = createResearchChat({ persist: false, runSkillAction() {
    assert.fail('Wrong-context tooling must not reach the skill runner');
  }, nativeClient: {
    async run(args) {
      args.onAdmitted('run_tool_retry_limit');
      admission.resolve(args);
      if (!args.signal.aborted) await new Promise(resolve => args.signal.addEventListener('abort', resolve, { once: true }));
      return 'Ignored stale output';
    },
    async stop(role, runId) { stopped.resolve({ role, runId }); },
  } });
  await chat.init();
  t.after(() => chat.close());
  await chat.send(workspace, 'Alice', { text: 'Check the current state', requestId: 'retry-limit' });
  const { sessionId } = await admission.promise;
  const call = action => chat.agentTool('Alice', { sessionId, runId: 'run_tool_retry_limit',
    name: 'skill_action', arguments: { skill: 'coordinate-calendar', action } });
  for (const action of ['task_status', 'peer_send', 'task_checkpoint', 'find-overlap']) {
    await assert.rejects(call(action), { code: 'CHAT_SKILL_SCOPE', message: /collaboration_status/ });
  }
  assert.deepEqual(await stopped.promise, { role: 'Alice', runId: 'run_tool_retry_limit' });
  const view = chat.view(workspace, 'Alice');
  assert.equal(view.status, 'failed');
  assert.equal(view.error.code, 'CHAT_TOOL_RETRY_LIMIT');
  assert.equal(view.error.requestId, 'retry-limit');
  assert.deepEqual(view.messages.map(message => message.role), ['user']);
  await assert.rejects(call('task_status'), { code: 'CHAT_AGENT_SCOPE' });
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
