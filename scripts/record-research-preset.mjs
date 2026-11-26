import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { researchAudienceState } from '../src/research-audience.mjs';
import { validateResearchReplay } from '../src/research-replay.mjs';
import { hashPayload } from '../src/runtime-helpers.mjs';

const type = process.env.REPLAY_PRESET ?? 'schedule';
const presets = {
  schedule: {
    id: 'shared-availability', title: { zh: '约讨论 · 交换有限忙闲', en: 'Schedule a discussion · share scoped availability' },
    command: '请和 Bob 约一次 30 分钟的学术讨论。发送你经授权的有限忙闲 availability，向 Bob 请求 availability。使用已确认投递的忙闲信息找共同时间。只使用忙闲状态与时段，保留各自的日历详情。',
    resource: 'availability', outcome: 'common_time_found', first: { zh: '交换有限忙闲', en: 'Share scoped availability' }, last: { zh: '确认共同时间', en: 'Confirm a shared time' },
  },
  select_presentation: {
    id: 'shared-presentation', title: { zh: '选报告 · 核对双方定义', en: 'Choose a talk · review both definitions' },
    command: '和 Bob 选择一场共同参加的学术报告。请先交换实际任务工作本体，审阅两边的报告记录类型和各自研究兴趣中有关概念的定义，明确相关或可用于任务的对应关系。再根据实际批准的双方报告兴趣找到同一份公开报告。',
    resource: 'report-interests', outcome: 'presentation_selected', first: { zh: '分享参会兴趣', en: 'Share presentation interests' }, last: { zh: '确认共同报告', en: 'Confirm the shared presentation' },
  },
};
const preset = presets[type];
assert(preset, 'Set REPLAY_PRESET to schedule or select_presentation.');
const roles = ['Alice', 'Bob'];
const tokens = {};
const base = new URL(process.env.DEMO_URL ?? 'http://127.0.0.1:4327');
assert(['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname) && ['http:', 'https:'].includes(base.protocol)
  && !base.username && !base.password, 'Record on a dedicated localhost rehearsal.');
const captureBudgetMs = Number(process.env.REPLAY_MAX_MS ?? 580_000);
assert(Number.isSafeInteger(captureBudgetMs) && captureBudgetMs > 0 && captureBudgetMs <= 900_000,
  'Set REPLAY_MAX_MS to a positive capture budget no longer than 15 minutes.');
async function api(route, body, token) {
  const result = await fetch(new URL(route, base), { method: body === undefined ? 'GET' : 'POST', redirect: 'error',
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) });
  const value = await result.json();
  assert(result.ok, String(result.status) + ': ' + (value.error?.code ?? ''));
  return value;
}
const catalog = await api('/api/research/catalog');
assert(catalog.nativeAvailable && catalog.conference.synthetic);
const meta = await api('/api/meta');
assert(meta.openControls || process.env.REPLAY_ADMIN_PIN);
const admin = process.env.REPLAY_ADMIN_PIN ? (await api('/api/admin/login', { pin: process.env.REPLAY_ADMIN_PIN })).token : null;
const created = await api('/api/research/workspaces', {});
tokens.Alice = created.token;
const workspace = '/api/research/workspaces/' + created.workspaceId;
const snapshots = new Map();
const remember = (milestone, states, event, label) => {
  if (event && !snapshots.has(milestone)) snapshots.set(milestone, { milestone, states, event, label });
};
try {
  tokens.Bob = (await api('/api/admin/research/workspaces/' + created.workspaceId + '/claim/Bob', {}, admin)).token;
  const state = await api(workspace + '/commands', { mode: 'native', type, text: preset.command }, tokens.Alice);
  const taskId = state.tasks.at(-1).id;
  const deadline = Date.now() + captureBudgetMs;
  let complete; const recoveries = [];
  while (Date.now() < deadline) {
    const states = Object.fromEntries(await Promise.all(roles.map(async role => [role, await api(workspace, undefined, tokens[role])])));
    const owned = states.Alice;
    const task = owned.tasks.find(item => item.id === taskId);
    const activity = owned.activity.filter(item => item.taskId === taskId);
    const messages = owned.messages.filter(item => item.taskId === taskId);
    const eventFor = message => activity.find(item => item.messageId && item.messageId === message?.id);
    remember('started', states, activity.find(item => item.kind === 'command'), { zh: 'Alice 收到任务', en: 'Alice receives the request' });
    remember('ontology', states, eventFor(messages.find(item => item.resourceId === 'working-ontology')), { zh: '分享本体定义', en: 'Share ontology definitions' });
    remember('accepted', states, activity.find(item => item.name === 'alignment_accept' && item.details?.status === 'accepted'), { zh: '审阅并接受概念对应', en: 'Review and accept a mapping' });
    remember('shared', states, eventFor(messages.find(item => item.resourceId === preset.resource)), preset.first);
    if (task.status === 'completed') {
      assert.equal(task.result.outcome, preset.outcome);
      remember('completed', states, activity.find(item => item.kind === 'result' && item.status === 'completed'), preset.last);
      complete = { states, task }; break;
    }
    if (task.status === 'paused') {
      assert(recoveries.length < 2, 'Bounded native recovery attempts exhausted.');
      const code = /^[A-Z_]+/.exec(task.error)?.[0] ?? 'TASK_PAUSED';
      recoveries.push({ at: new Date().toISOString(), code });
      console.log('Resuming ' + type + ' after ' + code);
      await api(workspace + '/tasks/' + task.id + '/resume', {}, tokens.Alice);
    }
    assert.notEqual(task.status, 'needs_owner', 'The scoped exchange should use verified standing permission.');
    await delay(1000);
  }
  assert(complete && snapshots.has('completed'), 'The native task did not close with a verified result.');
  const messages = complete.states.Alice.messages.filter(item => complete.task.result.receipts.includes(item.id));
  assert.deepEqual(messages.map(message => message.from).sort(), roles);
  for (const message of messages) {
    assert.equal(message.receipt.operationId, message.id);
    assert.equal(message.receipt.status, 'received');
    assert.equal(message.receipt.payloadHash, hashPayload(message.payload));
    assert(message.receipt.signature);
    assert.deepEqual(complete.states.Bob.messages.find(item => item.id === message.id)?.receipt, message.receipt);
  }
  if (type === 'select_presentation') assert(snapshots.has('accepted'), 'A true accepted semantic mapping must appear in this recording.');
  const selected = [...snapshots.values()].sort((a,b) => a.event.sequence - b.event.sequence);
  const first = Date.parse(selected[0].event.at);
  const endedAt = new Date().toISOString();
  const frames = selected.map(({milestone,states,event,label}) => {
    const state = researchAudienceState(states.Alice, states.Bob, { replay: true, ...(milestone === 'completed' && { endedAt }) });
    return { milestone, eventId: event.id, at: event.at, label, offsetMs: Date.parse(event.at) - first,
      state: { ...state, workspaceId: 'replay:' + preset.id } };
  });
  const source = { kind: 'native', harness: 'Hermes', outcome: complete.task.result.outcome, capturedAt: endedAt, recoveries,
    seeds: Object.fromEntries(roles.map(role => {
      const { version, hash } = complete.states[role].profile.seed;
      return [role, { version, hash }];
    })),
    runs: Object.fromEntries(roles.map(role => [role, complete.states[role].activity.filter(event => event.taskId === taskId
      && event.role === role && event.kind === 'run' && event.status === 'started').length])),
    verifiedDeliveries: messages.map(message => ({ operationId: message.id, payloadHash: message.receipt.payloadHash, from: message.from, to: message.to, resourceId: message.resourceId })),
  };
  const recording = validateResearchReplay({ schemaVersion: 1, id: preset.id, taskType: type, title: preset.title, source, frames });
  const output = process.env.REPLAY_OUTPUT ?? fileURLToPath(new URL(`../demo/replays/${preset.id}.json`, import.meta.url));
  await writeFile(output, JSON.stringify(recording) + '\n', { flag: 'wx' });
  console.log('Saved ' + type + ' with ' + frames.length + ' actual frames and ' + messages.length + ' delivery proofs');
} finally {
  await api(workspace + '/end', {}, tokens.Alice).catch(() => {});
}
