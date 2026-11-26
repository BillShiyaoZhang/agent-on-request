import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { matchesResearchPresentationSeed, researchProfile, researchSeedHash, researchWorkspaceManifest, researchConference, selectWorkingOntology, validateResearchProfile } from '../src/research-profiles.mjs';
import { hashPayload } from '../src/runtime-helpers.mjs';
import { loadWorkspaceSkillActions } from '../src/workspace-skill-actions.mjs';

const bobPersonalSkills = ['personal-records', 'coordinate-everyday-plans', 'review-due-commitments'];
const bobLivingModules = ['life-log', 'relationships', 'home', 'travel', 'food', 'wellbeing', 'admin', 'learning', 'leisure'];

async function isolatedRole(t, role, { withScenario = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'research-role-seed-'));
  t.after(async () => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(root, 'src'));
  await mkdir(path.join(root, 'workspaces'));
  for (const file of ['research-profiles.mjs', 'workspace-skill-actions.mjs', 'runtime-helpers.mjs', 'errors.mjs']) {
    await copyFile(new URL(`../src/${file}`, import.meta.url), path.join(root, 'src', file));
  }
  await cp(new URL(`../workspaces/${role.toLowerCase()}/`, import.meta.url), path.join(root, 'workspaces', role.toLowerCase()), { recursive: true });
  const scenario = path.join(root, 'demo', 'environment', 'workspaces', `${role.toLowerCase()}.json`);
  if (withScenario) {
    await mkdir(path.dirname(scenario), { recursive: true });
    await copyFile(new URL(`../demo/environment/workspaces/${role.toLowerCase()}.json`, import.meta.url), scenario);
  }
  const module = await import(pathToFileURL(path.join(root, 'src', 'research-profiles.mjs')).href);
  return { root, module, directory: path.join(root, 'workspaces', role.toLowerCase()), scenario };
}

test('each researcher initializes from only its own complete workspace without peer seed, public program or acceptance answers', async t => {
  for (const role of ['Alice', 'Bob']) {
    const { module } = await isolatedRole(t, role);
    const profile = module.researchProfile(role);
    assert.deepEqual(validateResearchProfile(profile), { valid: true, errors: [] });
    assert.equal(profile.skills.length, role === 'Bob' ? 7 + bobPersonalSkills.length : 7);
    assert.ok(profile.ontology.modules.some(item => item.id.endsWith(':personal')));
    assert.equal(profile.seed.hash, researchSeedHash(role));
    assert.equal(profile.seed.scenarioHash, undefined);
    for (const field of ['calendar', 'materials', 'interests', 'reportAnnotations']) assert.deepEqual(profile[field], []);
    assert.throws(() => module.researchProfile(role === 'Alice' ? 'Bob' : 'Alice'), { code: 'RESEARCH_WORKSPACE' });
    assert.throws(() => module.researchMappings(), { code: 'RESEARCH_WORKSPACE' }, 'Acceptance answers were not eagerly required to initialize this role.');
  }
});

test('manifest fingerprints cover own installed skills and reproducible initial data without importing old authorization uses', async () => {
  for (const role of ['Alice', 'Bob']) {
    const manifest = researchWorkspaceManifest(role), profile = researchProfile(role), other = role === 'Alice' ? 'bob' : 'alice';
    const { hash, ...body } = manifest;
    assert.equal(hash, hashPayload(body));
    assert.equal(hash, profile.seed.manifestHash);
    assert.deepEqual(profile.publishedSkillIds, profile.skills.map(skill => skill.id).filter(id => !bobPersonalSkills.includes(id)));
    for (const skill of profile.skills) {
      assert.ok(skill.path.startsWith(`workspaces/${role.toLowerCase()}/skills/`));
      const document = await readFile(new URL(`../${skill.path}`, import.meta.url), 'utf8');
      const local = skill.path.split('/').slice(2).join('/');
      assert.equal(manifest.files[local].sha256, createHash('sha256').update(document).digest('hex'));
    }
    assert.ok(!JSON.stringify(profile.ontology).includes(`${other}:`));
    assert.ok(!JSON.stringify(profile.knowledge).includes(`${other}:`));
    assert.ok(profile.policyTemplates.every(rule => !rule.taskId && !rule.projectId && !rule.grantId && !rule.uses && !rule.decisions));
    assert.ok(profile.reportAnnotations.every(annotation => annotation.topicIds.every(topic => topic.startsWith(`${role.toLowerCase()}:`))));
    assert.ok(profile.reportAnnotations.every(annotation => annotation.recordType.startsWith(`${role.toLowerCase()}:`)));
    assert.ok(!JSON.stringify(profile).includes('provenance/transparency as related'));
  }
  assert.ok(researchConference().reports.every(report => !Object.hasOwn(report, 'topics')));
});

test('Bob’s everyday ontology imports the types used by its cross-domain relationships', () => {
  const profile = researchProfile('Bob');
  const alice = researchProfile('Alice');
  const modules = profile.ontology.modules.map(module => module.id);
  for (const name of bobLivingModules) {
    const id = `bob:${name}`;
    assert(modules.includes(id));
    const selected = selectWorkingOntology('Bob', { type: 'general', moduleIds: [id] }, profile).modules;
    const concepts = new Set(selected.flatMap(module => module.concepts.map(concept => concept.id)));
    const own = selected.find(module => module.id === id);
    for (const concept of own.concepts) assert(!concept.parent || concepts.has(concept.parent), concept.id);
    for (const relation of own.relations) {
      for (const endpoint of [...relation.domain, ...relation.range]) assert(endpoint === '*' || concepts.has(endpoint), `${relation.id}: ${endpoint}`);
    }
    assert(!alice.ontology.modules.some(module => module.id === `alice:${name}`));
  }
  assert(bobPersonalSkills.every(id => profile.skills.some(skill => skill.id === id) && !profile.publishedSkillIds.includes(id)));
  assert(bobPersonalSkills.every(id => !alice.skills.some(skill => skill.id === id)));
});

test('Bob’s private records connect a trip to delegated care and a move to current household administration', () => {
  const { nodes, edges } = researchProfile('Bob').knowledge;
  const records = new Map(nodes.map(node => [node.id, node]));
  function checkPath(steps) {
    for (const [source, relation, target] of steps) {
      const from = `bob:${source}`, to = `bob:${target}`;
      assert(edges.some(edge => edge.source === from && edge.relation === `bob:${relation}` && edge.target === to), `${source} ${relation} ${target}`);
      for (const id of [from, to]) {
        assert.equal(records.get(id).visibility, 'private', id);
        assert(records.has(records.get(id).source), `${id} has a traceable source record`);
      }
    }
  }
  checkPath([
    ['trip-suzhou', 'requiresCare', 'care-doudou-suzhou'],
    ['care-doudou-suzhou', 'responsiblePerson', 'person-mei'],
    ['trip-suzhou', 'lifeTask', 'task-pretrip-checks'],
    ['bill-reading-club-dec', 'lifeTask', 'task-pretrip-checks'],
    ['renew-library-card', 'lifeTask', 'task-pretrip-checks'],
  ]);
  checkPath([
    ['move-riverwalk', 'moveTo', 'home-riverwalk'],
    ['residence-current', 'residenceAt', 'home-riverwalk'],
    ['water-filter', 'keptAt', 'home-riverwalk'],
    ['filter-maintenance-nov', 'maintains', 'water-filter'],
    ['filter-maintenance-nov', 'usesPart', 'filter-af-cf2'],
    ['bill-reading-club-dec', 'chargesFor', 'subscription-reading-club'],
    ['subscription-reading-club', 'mailingAddress', 'home-riverwalk'],
  ]);
  assert.equal(records.get('bob:residence-cedar').properties.effectiveUntil, records.get('bob:residence-current').properties.effectiveFrom);
  assert.equal(records.get('bob:residence-current').properties.effectiveFrom, '2026-11-01');
});

test('mutating one returned profile cannot contaminate the next audience or the other researcher', () => {
  for (const role of ['Alice', 'Bob']) {
    const original = researchProfile(role), modified = researchProfile(role);
    modified.calendar[0].status = 'Unexpected';
    modified.ontology.modules[0].concepts[0].definition = 'Changed';
    modified.materials[0].fields.summary = 'Changed';
    modified.reportAnnotations[0].topicIds.push('injected:topic');
    modified.policyTemplates[0].effect = 'deny';
    modified.skills[0].description = 'Changed';
    assert.deepEqual(researchProfile(role), original);
  }
});

test('seed loading fails on unreviewed data edits or a manifest path outside its own workspace', async t => {
  const { module, directory } = await isolatedRole(t, 'Alice');
  const ontology = path.join(directory, 'ontology.json');
  await writeFile(ontology, `${await readFile(ontology, 'utf8')}\n`);
  assert.throws(() => module.researchProfile('Alice'), { code: 'RESEARCH_WORKSPACE_MANIFEST' });
  const manifestFile = path.join(directory, 'manifest.json');
  const { hash: previous, ...manifest } = JSON.parse(await readFile(manifestFile, 'utf8'));
  manifest.files['ontology.json'].sha256 = createHash('sha256').update(await readFile(ontology)).digest('hex');
  manifest.files['../bob/ontology.json'] = { sha256: '0'.repeat(64), description: 'Forbidden peer source' };
  await writeFile(manifestFile, JSON.stringify({ ...manifest, hash: hashPayload(manifest) }));
  assert.throws(() => module.researchProfile('Alice'), error => error.code === 'RESEARCH_WORKSPACE_MANIFEST' && /inside its own directory/.test(error.message));
});

test('only the reviewed optional bundle for the correct role can extend the workspace', async t => {
  const { module, directory, scenario } = await isolatedRole(t, 'Alice', { withScenario: true });
  const profile = module.researchProfile('Alice');
  const bytes = await readFile(scenario);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), profile.seed.scenarioHash);
  assert.deepEqual(profile.materials, researchProfile('Alice').materials);
  await writeFile(scenario, `${bytes}\n`);
  assert.throws(() => module.researchProfile('Alice'), error => error.code === 'RESEARCH_WORKSPACE_MANIFEST' && /scenario bundle differs/.test(error.message));

  const manifestFile = path.join(directory, 'manifest.json');
  const { hash: previous, ...manifest } = JSON.parse(await readFile(manifestFile, 'utf8'));
  const peer = await readFile(new URL('../demo/environment/workspaces/bob.json', import.meta.url));
  await writeFile(scenario, peer);
  manifest.scenario.sha256 = createHash('sha256').update(peer).digest('hex');
  await writeFile(manifestFile, JSON.stringify({ ...manifest, hash: hashPayload(manifest) }));
  assert.throws(() => module.researchProfile('Alice'), error => error.code === 'RESEARCH_WORKSPACE_MANIFEST' && /own role/.test(error.message));
});

test('legacy inline scenario seeds retain their data and publication defaults', async t => {
  const { module, directory } = await isolatedRole(t, 'Bob');
  const manifestFile = path.join(directory, 'manifest.json');
  const { hash: previous, ...manifest } = JSON.parse(await readFile(manifestFile, 'utf8'));
  delete manifest.scenario;
  delete manifest.publishedSkillIds;
  const calendar = JSON.stringify(researchProfile('Bob').calendar);
  manifest.profile.calendar = 'calendar.json';
  manifest.files['calendar.json'] = { sha256: createHash('sha256').update(calendar).digest('hex') };
  await writeFile(path.join(directory, 'calendar.json'), calendar);
  await writeFile(manifestFile, JSON.stringify({ ...manifest, hash: hashPayload(manifest) }));
  assert.deepEqual(module.researchProfile('Bob').calendar, JSON.parse(calendar));
  assert.equal(module.researchProfile('Bob').publishedSkillIds, undefined);
});

test('each role can publish a subset of its configured skills independently of installed skill bodies', async t => {
  const { module, directory } = await isolatedRole(t, 'Alice');
  const manifestFile = path.join(directory, 'manifest.json');
  const { hash: previous, ...manifest } = JSON.parse(await readFile(manifestFile, 'utf8'));
  manifest.publishedSkillIds = ['semantic-review'];
  await writeFile(manifestFile, JSON.stringify({ ...manifest, hash: hashPayload(manifest) }));
  assert.deepEqual(module.researchProfile('Alice').publishedSkillIds, ['semantic-review']);
  assert.equal(module.researchProfile('Alice').skills.length, 7);
  manifest.publishedSkillIds = ['organize-user-study'];
  await writeFile(manifestFile, JSON.stringify({ ...manifest, hash: hashPayload(manifest) }));
  assert.throws(() => module.researchProfile('Alice'), error => error.code === 'RESEARCH_WORKSPACE_MANIFEST' && /Published skill IDs/.test(error.message));
});

test('active synthetic viewers preserve the reviewed graph when scenario data or installed skills change', () => {
  const role = 'Alice';
  const current = researchProfile(role).seed;
  const { hash: _, ...prior } = researchWorkspaceManifest(role);
  delete prior.scenario;
  prior.version = 'older';
  prior.files[prior.profile.skills].sha256 = 'e'.repeat(64);
  const hash = hashPayload(prior);
  assert(matchesResearchPresentationSeed(role, { hash }, { ...prior, hash }, current));
  assert(!matchesResearchPresentationSeed(role, { hash: 'f'.repeat(64) }, { ...prior, hash }, current));
  assert(!matchesResearchPresentationSeed('Bob', { hash }, { ...prior, hash }, current));
  prior.files[prior.profile.knowledge].sha256 = 'f'.repeat(64);
  const changed = hashPayload(prior);
  assert(!matchesResearchPresentationSeed(role, { hash: changed }, { ...prior, hash: changed }, current));
});

async function installFixtureAction(t, source, { context = 'owner_calendar', file = 'verify-scope.js' } = {}) {
  const { root, directory } = await isolatedRole(t, 'Alice');
  const manifestFile = path.join(directory, 'manifest.json');
  const { hash: previous, ...manifest } = JSON.parse(await readFile(manifestFile, 'utf8'));
  const skillFile = path.join(directory, 'skills.json');
  const skills = JSON.parse(await readFile(skillFile, 'utf8'));
  const skill = skills.find(entry => entry.id === 'coordinate-calendar');
  (skill.actions ??= []).push({ id: 'verify-scope', description: 'Verify scoped JSON.', file, context });
  const skillContent = JSON.stringify(skills);
  await writeFile(skillFile, skillContent);
  manifest.files['skills.json'].sha256 = createHash('sha256').update(skillContent).digest('hex');
  const relative = 'skills/coordinate-calendar/verify-scope.js';
  const script = path.join(directory, relative);
  await writeFile(script, source);
  manifest.files[relative] = { sha256: createHash('sha256').update(source).digest('hex') };
  await writeFile(manifestFile, JSON.stringify({ ...manifest, hash: hashPayload(manifest) }));
  const { loadWorkspaceSkillActions } = await import(pathToFileURL(path.join(root, 'src', 'workspace-skill-actions.mjs')).href);
  return { loadWorkspaceSkillActions, script };
}

test('reviewed skill actions use the selected role and context with isolated JSON inputs', async t => {
  const { loadWorkspaceSkillActions, script } = await installFixtureAction(t, `function run(input) {
    globalThis.invocations = (globalThis.invocations ?? 0) + 1;
    input.rows.push('local');
    return { rows: input.rows, invocations: globalThis.invocations,
      ambient: [typeof process, typeof require, typeof fetch] };
  }`);
  const registry = loadWorkspaceSkillActions('Alice');
  assert.deepEqual(registry.list('owner_calendar').find(action => action.actionId === 'verify-scope'), {
    skillId: 'coordinate-calendar', actionId: 'verify-scope', description: 'Verify scoped JSON.', context: 'owner_calendar',
  });
  assert(!registry.list('schedule').some(action => action.actionId === 'verify-scope'));
  const input = { rows: ['verified'] };
  const run = () => registry.run('coordinate-calendar', 'verify-scope', input, 'owner_calendar');
  const expected = { rows: ['verified', 'local'], invocations: 1, ambient: ['undefined', 'undefined', 'undefined'] };
  assert.deepEqual(run(), expected);
  assert.deepEqual(run(), expected);
  assert.deepEqual(input, { rows: ['verified'] });
  assert.throws(() => registry.run('coordinate-calendar', 'verify-scope', input, 'schedule'), { code: 'WORKSPACE_SKILL_SCOPE' });
  assert.throws(() => registry.run('semantic-review', 'verify-scope', input, 'owner_calendar'), { code: 'WORKSPACE_SKILL_SCOPE' });
  assert.throws(() => loadWorkspaceSkillActions('Bob'), { code: 'RESEARCH_WORKSPACE' });
  await writeFile(script, 'function run() { return "changed"; }');
  assert.throws(() => loadWorkspaceSkillActions('Alice'), { code: 'RESEARCH_WORKSPACE_MANIFEST' });
});

test('reviewed workspace actions offer multiple eligible choices and preserve the Guided default', () => {
  const timeWindow = { startDate: '2026-11-26', endDate: '2026-11-28' };
  const friday = { day: 'Fri', date: '2026-11-27', time: '13:00–16:00', status: 'Free' };
  const slots = {
    Alice: [friday, { ...friday, date: '2026-12-04' }],
    Bob: [{ ...friday, time: '13:30–16:00' }, { ...friday, status: 'Busy' }],
  };
  const reportInput = {
    recordTypes: { Alice: 'alice:Report', Bob: 'bob:Presentation' },
    reportIds: { Alice: ['talk-a', 'talk-c', 'talk-b'], Bob: ['talk-b', 'talk-c'] },
    programIds: ['talk-a', 'talk-b', 'talk-c'],
    mappings: [{ source: 'alice:Report', target: 'bob:Presentation', relation: 'close' }],
  };
  for (const role of ['Alice', 'Bob']) {
    const registry = loadWorkspaceSkillActions(role);
    const meeting = registry.run('coordinate-calendar', 'find-overlap', { slots, durationMinutes: 60, timeWindow }, 'schedule');
    const earliest = { day: friday.day, date: friday.date, time: '13:30–14:30' };
    assert.deepEqual(meeting, { meeting: earliest, candidates: [earliest, { ...earliest, time: '15:00–16:00' }] });
    const skill = role === 'Alice' ? 'semantic-review' : 'synthesize-findings';
    const choose = input => registry.run(skill, 'choose-presentation', input, 'select_presentation');
    assert.deepEqual(choose(reportInput), { ready: true, reportId: 'talk-b', candidates: [{ reportId: 'talk-b' }, { reportId: 'talk-c' }] });
    assert.deepEqual(choose({ ...reportInput, mappings: [] }), { ready: false, reportId: null, candidates: [] });
    assert.equal(registry.list('prepare_discussion').length, 0);
  }
});

test('an action cannot reference source outside its own skill folder', async t => {
  const { loadWorkspaceSkillActions } = await installFixtureAction(t, 'function run() { return {}; }', { file: '../verify-scope.js' });
  assert.throws(() => loadWorkspaceSkillActions('Alice'), { code: 'RESEARCH_WORKSPACE_MANIFEST' });
});

test('skill actions enforce invocation, time and JSON limits', async t => {
  const { loadWorkspaceSkillActions } = await installFixtureAction(t, `function run(input) {
    if (input.command === "loop") while (true) {}
    if (input.command === "async") return Promise.resolve({});
    return { data: "x".repeat(128 * 1024) };
  }`);
  const registry = loadWorkspaceSkillActions('Alice');
  const run = input => registry.run('coordinate-calendar', 'verify-scope', input, 'owner_calendar');
  assert.throws(() => run({ data: 'x'.repeat(128 * 1024) }), { code: 'WORKSPACE_SKILL_INPUT' });
  assert.throws(() => run({}), { code: 'WORKSPACE_SKILL_OUTPUT' });
  assert.throws(() => run({ command: 'async' }), { code: 'WORKSPACE_SKILL_ACTION' });
  assert.throws(() => run({ command: 'loop' }), { code: 'WORKSPACE_SKILL_ACTION' });
});
