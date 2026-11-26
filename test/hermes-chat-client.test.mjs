import test from 'node:test';
import assert from 'node:assert/strict';
import { hermesModelRoute } from '../src/hermes-model-choice.mjs';
import { createHermesChatClient } from '../src/hermes-chat-client.mjs';

const endpoints = {
  alice: { url: 'http://127.0.0.1:8645/', apiKey: 'alice-fixture' },
  bob: { url: 'http://127.0.0.1:8646/', apiKey: 'bob-fixture' },
};
const completed = { run_id: 'run_chat', status: 'completed', output: ' A chat reply. ' };
const input = { role: 'Bob', requestId: 'chat-fixture', text: 'What can you do?', sessionId: 'chat_session',
  instructions: 'Use only approved context.', signal: new AbortController().signal, onAdmitted: id => assert.equal(id, completed.run_id) };
const defaultBody = { input: input.text, session_id: input.sessionId, instructions: input.instructions };
const luna = hermesModelRoute('codex-luna');

test('chat forwards the selected route and keeps the string result and default payload', async () => {
  for (const modelId of [undefined, 'codex-luna']) {
    const client = createHermesChatClient({ endpoints, fetchImpl: async (url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer bob-fixture');
      if (options.method === 'POST') {
        assert.equal(url, 'http://127.0.0.1:8646/v1/runs');
        assert.equal(options.headers['Idempotency-Key'], input.requestId);
        assert.deepEqual(JSON.parse(options.body), modelId ? { ...defaultBody, ...luna } : defaultBody);
        return Response.json({ run_id: completed.run_id }, { status: 202 });
      }
      return Response.json({ ...completed, runtime: luna });
    } });
    assert.equal(await client.run({ ...input, modelId }), 'A chat reply.');
  }
});

test('recovered chat runs verify Luna when reported and accept older status without runtime metadata', async () => {
  for (const runtime of [undefined, { model: 'MiniMax-M3.1-Flash' }]) {
    const client = createHermesChatClient({ endpoints, fetchImpl: async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:8646/v1/runs/' + completed.run_id);
      assert.equal(options.method, 'GET');
      return Response.json({ ...completed, runtime });
    } });
    const recovered = client.run({ ...input, runId: completed.run_id, modelId: 'codex-luna',
      onAdmitted: () => assert.fail('Recovery must not submit a new run.') });
    if (runtime) await assert.rejects(recovered, { code: 'HERMES_MODEL_MISMATCH' });
    else assert.equal(await recovered, 'A chat reply.');
  }
});

test('lost chat admission reuses the original model and authenticated request', async () => {
  const admissions = [];
  const fetchImpl = async (_url, options) => {
    if (options.method === 'POST') {
      admissions.push({ body: options.body, requestId: options.headers['Idempotency-Key'], authorization: options.headers.Authorization });
      if (admissions.length === 1) throw new TypeError('The admission acknowledgement was lost.');
      return Response.json({ run_id: completed.run_id }, { status: 202 });
    }
    return Response.json({ ...completed, runtime: luna });
  };
  const call = { ...input, modelId: 'codex-luna' };
  await assert.rejects(createHermesChatClient({ endpoints, fetchImpl }).run(call), TypeError);
  assert.equal(await createHermesChatClient({ endpoints, fetchImpl }).run(call), 'A chat reply.');
  assert.equal(admissions.length, 2);
  assert.deepEqual(admissions[0], { body: JSON.stringify({ ...defaultBody, ...luna }), requestId: input.requestId, authorization: 'Bearer bob-fixture' });
  assert.deepEqual(admissions[1], admissions[0]);
});
