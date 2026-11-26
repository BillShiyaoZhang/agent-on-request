import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const authPath = join(process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'), 'auth.json');
const minimumValidity = 10 * 60 * 1000;

async function codexAccessToken() {
  let auth;
  try {
    auth = JSON.parse(await readFile(authPath, 'utf8'));
  } catch {
    throw new Error('Codex CLI auth.json is unavailable. Sign in to Codex with ChatGPT using file-backed credentials.');
  }
  const token = auth?.tokens?.access_token;
  if (typeof token !== 'string' || token.length > 16384 || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2}$/.test(token)) {
    throw new Error('Codex CLI auth.json does not contain a ChatGPT access token. Sign in with ChatGPT.');
  }
  let expiry;
  try {
    ({ exp: expiry } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')));
  } catch {
    throw new Error('The Codex CLI access token has no readable expiry. Sign in again with ChatGPT.');
  }
  if (!Number.isSafeInteger(expiry) || expiry * 1000 < Date.now() + minimumValidity) {
    throw new Error('The Codex CLI access token expires in under 10 minutes. Refresh the Codex login before starting.');
  }
  return token;
}

const args = process.argv.slice(2);
try {
  const [option] = args;
  if (args.length > 1 || option && !['--check', '--force-recreate'].includes(option)) {
    throw new Error('Usage: node scripts/start-codex-luna.mjs [--check | --force-recreate]');
  }
  const env = { ...process.env, AOR_CODEX_ACCESS_TOKEN: await codexAccessToken() };
  const command = option === '--check' ? ['config', '--quiet'] : ['up', '--detach', '--build', '--wait', '--wait-timeout', '120'];
  if (option === '--force-recreate') command.push(option);
  const child = spawnSync('docker', ['compose', '-f', 'compose.yaml', '-f', 'compose.codex-luna.yaml', ...command],
    { cwd: repository, env, stdio: 'inherit' });
  if (child.error) throw new Error('Could not run Docker Compose. Check that Docker is installed and running.');
  process.exitCode = child.status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
