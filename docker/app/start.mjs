import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createConnection, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';

function forward(listenHost, listenPort, targetHost, targetPort) {
  return createServer({ allowHalfOpen: true }, client => {
    const target = createConnection({ host: targetHost, port: targetPort, allowHalfOpen: true });
    client.on('error', () => target.destroy());
    target.on('error', () => client.destroy());
    client.pipe(target).pipe(client);
  }).listen(listenPort, listenHost);
}

function forwardChatTool(listenHost) {
  const callback = '/api/research/chat-agent-tools';
  return createHttpServer({ requestTimeout: 30000 }, (incoming, answer) => {
    if (incoming.method !== 'POST' || incoming.url !== callback) {
      answer.writeHead(404).end(); return;
    }
    const upstream = httpRequest({ host: '127.0.0.1', port: 4327, path: callback, method: 'POST', headers: {
      Authorization: incoming.headers.authorization ?? '', 'Content-Type': incoming.headers['content-type'] ?? ''
    } }, reply => {
      answer.writeHead(reply.statusCode, { 'Content-Type': reply.headers['content-type'] ?? 'application/json', 'Cache-Control': 'no-store' });
      reply.pipe(answer);
    });
    upstream.setTimeout(25000, () => upstream.destroy());
    upstream.on('error', () => {
      if (answer.headersSent) answer.destroy();
      else answer.writeHead(502).end();
    });
    incoming.on('aborted', () => upstream.destroy());
    incoming.pipe(upstream);
  }).listen(4331, listenHost);
}

// The browser listener lives on the ingress interface, away from the role links.
// The demo and both gateway clients keep their numeric-loopback contracts.
const interfaces = networkInterfaces();
const address = name => interfaces[name]?.find(entry => entry.family === 'IPv4')?.address;
const [ingress, aliceLink, bobLink, aliceChatLink, bobChatLink] = ['eth0', 'eth1', 'eth2', 'eth3', 'eth4'].map(address);
if (!ingress || !aliceLink || !bobLink || !aliceChatLink || !bobChatLink) throw new Error('The Docker demo requires dedicated ingress, research and chat links.');
const [aliceKey, bobKey] = await Promise.all(['alice', 'bob'].map(async role => {
  const key = (await readFile(`/run/demo-gateway-auth/${role}/key`, 'utf8')).trim();
  if (!/^[!-~]{16,512}$/.test(key)) throw new Error(`Invalid ${role} gateway key file.`);
  return key;
}));
if (aliceKey === bobKey) throw new Error('The Docker demo requires distinct gateway keys.');
const [aliceExplorerKey, bobExplorerKey] = await Promise.all(['alice', 'bob'].map(async role => {
  const key = (await readFile(`/run/demo-gateway-auth/explore-${role}/key`, 'utf8')).trim();
  if (!/^[!-~]{16,512}$/.test(key)) throw new Error(`Invalid ${role} native chat key file.`);
  return key;
}));
if (new Set([aliceKey, bobKey, aliceExplorerKey, bobExplorerKey]).size !== 4) throw new Error('Research and chat gateways require distinct credentials.');
const [aliceKGToken, bobKGToken] = await Promise.all(['alice', 'bob'].map(async role => {
  const token = (await readFile(`/run/demo-gateway-auth/${role}/kg-token`, 'utf8')).trim();
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new Error(`Invalid ${role} KG token file.`);
  return token;
}));
if (aliceKGToken === bobKGToken) throw new Error('The Docker demo requires distinct KG console tokens.');
const [aliceKGServiceToken, bobKGServiceToken] = await Promise.all(['alice', 'bob'].map(async role => {
  const token = (await readFile(`/run/demo-gateway-auth/${role}/kg-service-token`, 'utf8')).trim();
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new Error(`Invalid ${role} KG service token file.`);
  return token;
}));
if (new Set([aliceKGToken, bobKGToken, aliceKGServiceToken, bobKGServiceToken]).size !== 4) {
  throw new Error('The Docker demo requires separate role and native/service KG credentials.');
}
const servers = [
  forward(ingress, 4328, '127.0.0.1', 4327),
  // The protected assignment API listens only on the two research links.
  forward(aliceLink, 4330, '127.0.0.1', 4327),
  forward(bobLink, 4330, '127.0.0.1', 4327),
  forwardChatTool(aliceChatLink),
  forwardChatTool(bobChatLink),
  forward('127.0.0.1', 8643, 'hermes-alice', 8642),
  forward('127.0.0.1', 8644, 'hermes-bob', 8642),
  forward('127.0.0.1', 8645, 'explore-alice', 8642),
  forward('127.0.0.1', 8646, 'explore-bob', 8642),
];
await Promise.all(servers.map(server => once(server, 'listening')));

const demo = spawn(process.execPath, ['scripts/demo.mjs', '--hermes'], {
  stdio: 'inherit',
  env: { ...process.env, DEMO_HERMES_ALICE_KEY: aliceKey, DEMO_HERMES_BOB_KEY: bobKey,
    DEMO_HERMES_CHAT_ALICE_KEY: aliceExplorerKey, DEMO_HERMES_CHAT_BOB_KEY: bobExplorerKey,
    DEMO_KG_ALICE_TOKEN: aliceKGToken, DEMO_KG_BOB_TOKEN: bobKGToken,
    DEMO_KG_ALICE_SERVICE_TOKEN: aliceKGServiceToken, DEMO_KG_BOB_SERVICE_TOKEN: bobKGServiceToken },
});
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (stopping) return;
  stopping = true;
  for (const server of servers) server.close();
  demo.kill(signal);
});
const [code] = await once(demo, 'exit');
process.exit(code ?? (stopping ? 0 : 1));
