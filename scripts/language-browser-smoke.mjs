import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createDemoServer } from '../src/server.mjs';

const require = createRequire(import.meta.url);
const playwright = require(process.env.DEMO_PLAYWRIGHT_MODULE || 'playwright');
const pin = 'language-smoke-pin';
const nativeRuns = [];
const app = await createDemoServer({ host: '127.0.0.1', port: 0, adminPin: pin, persist: false, minimaxApiKey: '',
  researchNative: { async run() { throw new Error('A collaboration must not be started by this fixture.'); } },
  researchChatAgentCredentials: { Alice: 'language-smoke-alice-fixture-token', Bob: 'language-smoke-bob-fixture-token' },
  researchChatNative: { async run(context) { nativeRuns.push(context); return 'English reply from the test assistant.'; } },
});
const address = await app.listen();
const url = `http://127.0.0.1:${address.port}`;
const artifacts = resolve('artifacts/language-browser');
const languageControls = '#language-toggle, #research-language, [data-action="language"]';
const han = /\p{Script=Han}/u;
const errors = [];
let browser;

try {
  await mkdir(artifacts, { recursive: true });
  browser = await playwright.chromium.launch({ headless: true,
    ...(process.env.DEMO_BROWSER_EXECUTABLE ? { executablePath: process.env.DEMO_BROWSER_EXECUTABLE } : {}) });
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('agent-on-request.language', 'zh');
    localStorage.setItem('research-language', '"zh"');
  });

  async function assertEnglish() {
    assert.equal(await page.locator('html').getAttribute('lang'), 'en', page.url());
    assert.equal(await page.locator(languageControls).count(), 0, page.url());
    assert.doesNotMatch(await page.locator('body').innerText(), han, page.url());
  }

  await page.goto(url);
  await page.getByRole('link', { name: 'Enter the demo' }).waitFor();
  assert.equal(await page.evaluate(() => navigator.language), 'zh-CN');
  await assertEnglish();
  await page.reload();
  await page.getByRole('link', { name: 'Enter the demo' }).click();
  await page.getByRole('button', { name: 'Find a time', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message Alice' });
  assert.match(await composer.inputValue(), /^Find a 30-minute slot/);
  await assertEnglish();
  for (const width of [320, 736, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Audience layout at ${width}px`);
  }

  await composer.fill('What can you help me with?');
  const chat = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/chat'));
  await page.getByRole('button', { name: 'Send message' }).click();
  assert.equal((await chat).postDataJSON().locale, 'en');
  await page.getByText('English reply from the test assistant.', { exact: true }).waitFor();
  assert.match(nativeRuns[0]?.instructions, /Reply in English/);

  await page.getByRole('link', { name: 'Bob’s owner view' }).click();
  await page.getByLabel('Operator PIN').fill(pin);
  await page.getByRole('button', { name: 'Enter Bob’s view' }).click();
  await page.getByRole('button', { name: 'Knowledge graph' }).click();
  const record = page.getByLabel('Select a graph record');
  await record.selectOption({ label: 'Mei Lin' });
  await page.getByText('Content and provenance', { exact: true }).click();
  assert.match(await page.locator('.graph-inspection').innerText(), /displayName\s+Mei Lin/i);
  await assertEnglish();
  await page.screenshot({ path: resolve(artifacts, 'bob-graph.png'), fullPage: true });

  await page.goto(`${url}/demo?mode=replay`);
  const replay = page.getByLabel('Choose a recording');
  await replay.waitFor();
  const choices = await replay.locator('option').evaluateAll(options => options.map(option => option.value));
  assert.ok(choices.length >= 3, 'The display includes all three recordings.');
  for (const choice of choices) {
    const response = page.waitForResponse(res => res.url().endsWith(`/api/research/replays/${choice}`));
    await replay.selectOption(choice);
    await response;
    const milestones = page.locator('.replay-milestones button');
    await milestones.last().click();
    await assertEnglish();
  }

  for (const [path, text] of [
    ['/console', 'Researcher sign in'], ['/calendar', 'Can two agents agree on a time?'], ['/research.html', 'Start a new visitor experience'],
  ]) {
    await page.goto(url + path);
    await page.getByText(text, { exact: true }).first().waitFor();
    await assertEnglish();
  }
  assert.deepEqual(errors, []);
  const report = { browserLocale: 'zh-CN', tested: ['Introduction and reload', 'Live example and chat locale',
    'Bob’s owner view and graph', 'Recorded outcomes', 'Operator console', 'Calendar', 'Research workspace'], errors };
  await writeFile(resolve(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  await app.close();
}
