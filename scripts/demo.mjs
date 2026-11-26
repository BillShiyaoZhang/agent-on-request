import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDemoServer } from '../src/server.mjs';
import { loadDemoEnvironment } from '../src/demo-environment.mjs';
import { createHermesDemoClient } from '../src/hermes-demo-client.mjs';
import { createAgentCommDirect } from '../src/agent-comm-direct.mjs';
import { createKGClient } from '../src/kg-client.mjs';
import { createHermesResearchClient } from '../src/hermes-research-client.mjs';
import { createHermesChatClient } from '../src/hermes-chat-client.mjs';
import { createResearchKGClient } from '../src/research-kg-client.mjs';
import { existsSync } from 'node:fs';

// A separate event workspace keeps rehearsals away from existing research data.
const root = fileURLToPath(new URL('../', import.meta.url));
const useHermes = process.argv.includes('--hermes');
const researchNative = useHermes && process.env.HERMES_RESEARCH_ENABLED === '1';
const directCommand = process.env.DEMO_AGENT_COMM_DIRECT
  || path.join(root, 'bridge', 'agent-comm-direct', process.platform === 'win32' ? 'agent-comm-direct.exe' : 'agent-comm-direct');
let app;
try {
  await loadDemoEnvironment({ root, migrate: !useHermes });
  const endpoints = { alice: { url: process.env.DEMO_HERMES_ALICE_URL, apiKey: process.env.DEMO_HERMES_ALICE_KEY },
    bob: { url: process.env.DEMO_HERMES_BOB_URL, apiKey: process.env.DEMO_HERMES_BOB_KEY } };
  const chatEndpoints = Object.fromEntries(['alice', 'bob'].map(role => [role, {
    url: process.env[`DEMO_HERMES_CHAT_${role.toUpperCase()}_URL`], apiKey: process.env[`DEMO_HERMES_CHAT_${role.toUpperCase()}_KEY`]
  }]));
  let researchChatNative;
  if (Object.values(chatEndpoints).some(config => config.url || config.apiKey)) {
    const profileAddress = config => config.url ? new URL(config.url).origin + new URL(config.url).pathname.replace(/\/$/, '').replace(/\/v1$/, '') : null;
    if (Object.values(chatEndpoints).some(chat => Object.values(endpoints).some(research => research.url &&
      (profileAddress(research) === profileAddress(chat) || research.apiKey && research.apiKey === chat.apiKey)))) {
      throw new Error('Native chat endpoints must be distinct from the two protected research profiles.');
    }
    researchChatNative = createHermesChatClient({ endpoints: chatEndpoints });
  }
  const hermesOptions = researchNative ? { researchNative: createHermesResearchClient({ endpoints }),
    researchAgentTokens: { Alice: process.env.DEMO_KG_ALICE_SERVICE_TOKEN, Bob: process.env.DEMO_KG_BOB_SERVICE_TOKEN } } : useHermes ? {
    hermes: createHermesDemoClient({ endpoints: {
      alice: { url: process.env.DEMO_HERMES_ALICE_URL, apiKey: process.env.DEMO_HERMES_ALICE_KEY },
      bob: { url: process.env.DEMO_HERMES_BOB_URL, apiKey: process.env.DEMO_HERMES_BOB_KEY },
    } }),
    peerTransport: createAgentCommDirect({ command: directCommand }),
  } : {};
  const workspace = useHermes ? 'demo-hermes' : 'demo';
  // Research transfers have their own serialized agent-comm bridge, so they do
  // not contend with the separately preserved legacy calendar demonstration.
  const researchPeerTransport = useHermes || process.env.DEMO_AGENT_COMM_DIRECT || existsSync(directCommand)
    ? createAgentCommDirect({ command: directCommand }) : undefined;
  const useKnowledge = useHermes && Boolean(process.env.DEMO_KG_ALICE_URL || process.env.DEMO_KG_BOB_URL);
  const nativeInterfaces = useKnowledge ? Object.fromEntries(['Alice', 'Bob'].map(role => {
    const suffix = role.toUpperCase();
    const kgUrl = new URL(process.env['DEMO_KG_' + suffix + '_PUBLIC_URL'] || (role === 'Alice' ? 'http://127.0.0.1:8765/?view=graph' : 'http://127.0.0.1:8766/?view=graph'));
    kgUrl.hash = 'token=' + encodeURIComponent(process.env['DEMO_KG_' + suffix + '_TOKEN']);
    return [role, { kgUrl: kgUrl.href,
      hermesUrl: process.env['DEMO_HERMES_' + suffix + '_PUBLIC_URL'] || (role === 'Alice' ? 'http://127.0.0.1:9119/' : 'http://127.0.0.1:9121/') }];
  })) : undefined;
  const knowledge = useKnowledge ? createKGClient({ endpoints: Object.fromEntries(['Alice', 'Bob'].map(role => [role, {
    url: process.env['DEMO_KG_' + role.toUpperCase() + '_URL'], token: process.env['DEMO_KG_' + role.toUpperCase() + '_SERVICE_TOKEN']
  }])) }) : undefined;
  const researchKnowledge = useKnowledge ? createResearchKGClient({ endpoints: Object.fromEntries(['Alice', 'Bob'].map(role => [role, {
    url: process.env['DEMO_KG_' + role.toUpperCase() + '_URL'], token: process.env['DEMO_KG_' + role.toUpperCase() + '_SERVICE_TOKEN']
  }])) }) : undefined;
  app = await createDemoServer({ host: '127.0.0.1', port: Number(process.env.DEMO_PORT || 4327),
    directory: path.join(root, '.data', workspace), openControls: true, ...hermesOptions, researchChatNative, knowledge, researchKnowledge, researchPeerTransport, nativeInterfaces,
    codexLunaAvailable: process.env.AOR_CODEX_LUNA_AVAILABLE === '1',
    ...(researchNative && researchChatNative ? { researchChatAgentCredentials: { Alice: chatEndpoints.alice.apiKey, Bob: chatEndpoints.bob.apiKey } } : {}),
    minimaxApiKey: '', environmentApiKey: useHermes ? '' : process.env.MINIMAX_TOKEN_PLAN_KEY ?? '' });
  const address = await app.listen();
  console.log(`Demo ready: http://127.0.0.1:${address.port}`);
  console.log(`Research collaboration: http://127.0.0.1:${address.port}/research.html${researchNative ? ' (native Hermes skills and tools)' : ' (guided rehearsal)'}`);
  console.log(`Separate demo workspace: .data/${workspace} · Research controls are available without sign-in.`);
  console.log(useHermes ? 'Live uses two local Hermes profiles. Agent-comm connects the two local peers directly.'
    : app.models.view().keyConfigured ? 'Live uses the saved provider configuration.' : 'Controlled is ready. Configure MINIMAX_TOKEN_PLAN_KEY in .env for Live.');
} catch (error) {
  await app?.close();
  console.error(error.code === 'EADDRINUSE' ? 'This demo port is already in use. Open the running demo, or set DEMO_PORT to another port.' : error.message);
  process.exitCode = 1;
}
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  if (closing) return; closing = true;
  await app?.close(); process.exit(0);
});
