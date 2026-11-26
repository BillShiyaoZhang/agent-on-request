import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPayload } from './runtime-helpers.mjs';
import { AppError } from './errors.mjs';

export const RESEARCH_ROLES = Object.freeze(['Alice', 'Bob']);
export const RESEARCH_TASK_TYPES = Object.freeze(['schedule', 'select_presentation', 'prepare_discussion']);
const skillActionContexts = new Set([...RESEARCH_TASK_TYPES, 'owner_calendar']);
const skillName = /^[a-z][a-z0-9-]{0,63}$/;
const skillActionBasename = /^[a-z][a-z0-9-]{0,63}\.js$/;
const clone = value => structuredClone(value);
const repository = fileURLToPath(new URL('../', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const sha256Pattern = /^[a-f0-9]{64}$/;
const profileKeys = ['ontology', 'knowledge', 'skills', 'policyTemplates'];
const scenarioKeys = ['calendar', 'materials', 'interests', 'reportAnnotations'];

function manifestError(role, message) {
  throw new AppError('RESEARCH_WORKSPACE_MANIFEST', `${role}'s ${message}`, 503);
}

function requireRole(role) {
  if (!RESEARCH_ROLES.includes(role)) throw new AppError('RESEARCH_ROLE', 'Choose Alice or Bob.', 422);
  return role.toLowerCase();
}
function readJson(filename, description) {
  try { return JSON.parse(readFileSync(filename, 'utf8')); }
  catch { throw new AppError('RESEARCH_WORKSPACE', `Cannot load ${description}.`, 503); }
}

/** The optional scene data comes from the fixed path for this role, approved by its own manifest. */
export function readResearchScenario(role, manifest) {
  const key = requireRole(role), descriptor = manifest.scenario;
  if (descriptor === undefined) return null;
  if (manifest.role !== role || typeof descriptor?.sha256 !== 'string' || !sha256Pattern.test(descriptor.sha256)
    || Object.keys(descriptor).some(key => key !== 'sha256'))
    manifestError(role, 'scenario bundle is not identified by its own reviewed manifest.');
  const directory = path.join(repository, 'demo', 'environment', 'workspaces');
  const filename = path.join(directory, `${key}.json`);
  let bytes;
  try {
    if (realpathSync(directory) !== path.join(realpathSync(repository), 'demo', 'environment', 'workspaces'))
      manifestError(role, 'scenario bundle must stay inside the demo environment.');
    if (!lstatSync(filename).isFile()) manifestError(role, 'scenario bundle must be a regular role file.');
    bytes = readFileSync(filename);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error.code === 'RESEARCH_WORKSPACE_MANIFEST') throw error;
    manifestError(role, 'scenario bundle cannot be read.');
  }
  if (sha256(bytes) !== descriptor.sha256) manifestError(role, 'scenario bundle differs from its reviewed manifest.');
  let data;
  try { data = JSON.parse(bytes.toString('utf8')); } catch { manifestError(role, 'scenario bundle is not valid JSON.'); }
  if (data?.role !== role || Object.keys(data).some(key => key !== 'role' && !scenarioKeys.includes(key))
    || scenarioKeys.some(key => Object.hasOwn(data, key) && !Array.isArray(data[key])))
    manifestError(role, 'scenario bundle must contain only its own role and optional scenario arrays.');
  if (['calendar', 'materials', 'reportAnnotations'].some(key => data[key]?.some(item => !item || typeof item !== 'object' || Array.isArray(item))))
    manifestError(role, 'scenario records must be objects.');
  return { bytes, data, hash: descriptor.sha256 };
}

function presentationFingerprint(manifest) {
  const reviewed = ['ontology', 'knowledge'].map(key => manifest.files?.[manifest.profile?.[key]]?.sha256);
  return reviewed.every(hash => typeof hash === 'string' && sha256Pattern.test(hash)) ? hashPayload(reviewed) : null;
}

/** An older synthetic display can reuse the reviewed redacted shapes only when its core sources are unchanged. */
export function matchesResearchPresentationSeed(role, profileSeed, priorManifest, currentSeed) {
  if (priorManifest?.role !== role || priorManifest.synthetic !== true || !currentSeed?.presentationHash) return false;
  const { hash, ...body } = priorManifest;
  return typeof hash === 'string' && hash === profileSeed?.hash && hash === hashPayload(body)
    && presentationFingerprint(priorManifest) === currentSeed.presentationHash;
}

/** A role can initialize from its own core seed and use demo resources when installed. */
function readWorkspace(role) {
  const key = requireRole(role), directory = path.join(repository, 'workspaces', key);
  const manifest = readJson(path.join(directory, 'manifest.json'), `${role}'s workspace manifest`);
  const fail = message => { throw new AppError('RESEARCH_WORKSPACE_MANIFEST', message, 503); };
  if (manifest.schemaVersion !== 1 || manifest.role !== role || !manifest.version || !manifest.files || !manifest.profile)
    fail(`${role}'s workspace manifest has an invalid identity or structure.`);
  const { hash, ...body } = manifest;
  if (hash !== hashPayload(body)) fail(`${role}'s workspace manifest fingerprint changed. Review and update the manifest.`);
  const root = realpathSync(directory), contents = new Map();
  for (const [relative, record] of Object.entries(manifest.files)) {
    if (!/^[A-Za-z0-9_.\/-]+$/.test(relative) || relative.split('/').some(part => !part || part === '.' || part === '..') || path.isAbsolute(relative))
      fail(`${role}'s workspace file reference must stay inside its own directory.`);
    const local = path.join(root, relative);
    let resolved;
    try { resolved = realpathSync(local); }
    catch { fail(`${role}'s workspace file ${relative} is missing or unreadable.`); }
    if (!resolved.startsWith(root + path.sep)) fail(`${role}'s workspace file reference leaves its own directory.`);
    if (relative.endsWith('.js') && (resolved !== local || !lstatSync(resolved).isFile()))
      fail(`${role}'s skill action source must be a regular file within its own skill directory.`);
    let bytes;
    try { bytes = readFileSync(resolved); }
    catch { fail(`${role}'s workspace file ${relative} is missing or unreadable.`); }
    if (typeof record?.sha256 !== 'string' || sha256(bytes) !== record.sha256)
      fail(`${role}'s workspace file ${relative} differs from its reviewed manifest. Update the manifest after reviewing the change.`);
    contents.set(relative, bytes.toString('utf8'));
  }
  const profile = { role, name: manifest.name, field: manifest.field, description: manifest.description, synthetic: manifest.synthetic === true };
  const scenario = readResearchScenario(role, manifest);
  if (manifest.scenario !== undefined && scenarioKeys.some(key => Object.hasOwn(manifest.profile, key)))
    fail(`${role}'s manifest must use one source for the scenario data.`);
  for (const name of [...profileKeys, ...scenarioKeys]) {
    const relative = manifest.profile[name];
    if (scenarioKeys.includes(name) && relative === undefined) {
      profile[name] = scenario?.data[name] ?? [];
      continue;
    }
    if (typeof relative !== 'string' || !contents.has(relative)) fail(`${role}'s manifest does not include its ${name} source.`);
    try { profile[name] = JSON.parse(contents.get(relative)); } catch { fail(`${role}'s ${name} source is not valid JSON.`); }
  }
  if (scenarioKeys.some(key => !Array.isArray(profile[key]))) fail(`${role}'s scenario data must be arrays.`);
  if (profile.ontology?.owner !== role) fail(`${role}'s ontology belongs to a different workspace.`);
  for (const skill of profile.skills ?? []) {
    const prefix = `workspaces/${key}/`;
    if (typeof skill.path !== 'string' || !skill.path.startsWith(prefix) || !contents.has(skill.path.slice(prefix.length)))
      fail(`${role}'s skill source must be a reviewed file in this workspace.`);
  }
  if (Object.hasOwn(manifest, 'publishedSkillIds')) profile.publishedSkillIds = manifest.publishedSkillIds;
  profile.seed = { version: manifest.version, hash, manifestHash: hash, directory: `workspaces/${key}`,
    presentationHash: presentationFingerprint(manifest), ...(scenario ? { scenarioHash: scenario.hash } : {}) };
  const validation = validateResearchProfile(profile);
  if (!validation.valid) fail(`${role}'s workspace has invalid ontology, evidence or skill references: ${validation.errors[0].message}`);
  const actions = (profile.skills ?? []).flatMap(skill => (skill.actions ?? []).map(action => {
    const file = `skills/${skill.id}/${action.file}`;
    if (skill.path !== `workspaces/${key}/skills/${skill.id}/SKILL.md` || !contents.has(file))
      fail(`${role}'s skill action ${skill.id}/${action.id} has no reviewed source in its own skill directory.`);
    return { skillId: skill.id, actionId: action.id, description: action.description, context: action.context, source: contents.get(file) };
  }));
  return { manifest, profile, actions };
}

export function researchProfile(role) {
  return clone(readWorkspace(role).profile);
}

export function researchWorkspaceManifest(role) {
  return clone(readWorkspace(role).manifest);
}

export function researchSeedHash(role) {
  return readWorkspace(role).manifest.hash;
}

export function researchWorkspaceSkillActions(role) {
  return readWorkspace(role).actions;
}

export function researchConference() {
  const conference = readJson(path.join(repository, 'demo', 'environment', 'conference.json'), 'the public conference program');
  if ((conference.reports ?? []).some(report => report.topics && (Object.hasOwn(report.topics, 'Alice') || Object.hasOwn(report.topics, 'Bob'))))
    throw new AppError('RESEARCH_ENVIRONMENT', 'Public conference data cannot contain personal researcher annotations.', 503);
  return conference;
}

/** Test-only reference fixture. Runtime agents receive proposed correspondences
 * exclusively through their actual task communication, not this answer file. */
export function researchMappings() {
  return readJson(path.join(repository, 'demo', 'acceptance', 'mappings.json'), 'the acceptance-only reference mappings');
}

/** The optional profile is the version exported by the role's actual KG, rather than a second schema copy. */
export function selectWorkingOntology(role, input, profile = researchProfile(role)) {
  requireRole(role);
  const taskType = typeof input === 'string' ? input : input?.type;
  const moduleIds = typeof input === 'object' ? input?.moduleIds : undefined;
  if (![...RESEARCH_TASK_TYPES, 'general', 'research_work'].includes(taskType)) throw new AppError('RESEARCH_TASK', 'Choose a supported research task.', 422);
  if (profile.role !== role || profile.ontology?.owner !== role) throw new AppError('RESEARCH_ROLE', 'The ontology belongs to a different role.', 422);
  const prefix = role.toLowerCase();
  const index = new Map(profile.ontology.modules.map(module => [module.id, module]));
  if (moduleIds !== undefined && (!Array.isArray(moduleIds) || !moduleIds.length || moduleIds.length > index.size
    || new Set(moduleIds).size !== moduleIds.length || !moduleIds.every(id => index.has(id)))) {
    throw new AppError('RESEARCH_ONTOLOGY_MODULES', 'Choose distinct module IDs from your own ontology.', 422);
  }
  const defaultRoots = {
    schedule: [`${prefix}:time`],
    select_presentation: [`${prefix}:research`],
    prepare_discussion: [`${prefix}:collaboration`, `${prefix}:${role === 'Alice' ? 'evidence' : 'findings'}`],
    general: [],
    research_work: [...index.keys()],
  };
  const selected = new Set();
  function add(id) {
    if (selected.has(id)) return;
    const item = index.get(id);
    if (!item) throw new AppError('RESEARCH_ONTOLOGY', `Missing required ontology module ${id}.`, 422);
    selected.add(id);
    item.dependencies.forEach(add);
  }
  (moduleIds ?? defaultRoots[taskType]).forEach(add);
  const modules = profile.ontology.modules.filter(module => selected.has(module.id));
  const result = { owner: role, id: profile.ontology.id, version: profile.ontology.version,
    ontologyHash: profile.ontology.hash, taskType, modules: clone(modules),
    excludedModuleIds: profile.ontology.modules.filter(module => !selected.has(module.id)).map(module => module.id) };
  return { ...result, hash: hashPayload(result) };
}

export function validateResearchProfile(profile) {
  const errors = [];
  const error = (path, message) => errors.push({ path, message });
  if (!profile || typeof profile !== 'object') return { valid: false, errors: [{ path: '$', message: 'A profile is required.' }] };
  if (!RESEARCH_ROLES.includes(profile.role)) error('$.role', 'A supported role is required.');
  const modules = profile.ontology?.modules;
  if (!Array.isArray(modules)) return { valid: false, errors: [...errors, { path: '$.ontology.modules', message: 'Ontology modules are required.' }] };
  if (profile.ontology.owner !== profile.role) error('$.ontology.owner', 'Ontology and profile owners must agree.');
  const moduleIndex = new Map(), concepts = new Map(), relations = new Map();
  const ids = new Set();
  function unique(id, path) {
    if (typeof id !== 'string' || !id.startsWith(`${String(profile.role).toLowerCase()}:`)) error(path, 'Use an ID within the role namespace.');
    if (ids.has(id)) error(path, 'Identifiers must be unique.');
    ids.add(id);
  }
  modules.forEach((module, i) => {
    unique(module.id, `$.ontology.modules[${i}].id`); moduleIndex.set(module.id, module);
    if (!Array.isArray(module.dependencies) || !Array.isArray(module.concepts) || !Array.isArray(module.relations)) { error(`$.ontology.modules[${i}]`, 'Module arrays are required.'); return; }
    module.concepts.forEach((term, j) => {
      unique(term.id, `$.ontology.modules[${i}].concepts[${j}].id`); concepts.set(term.id, term);
      if (!term.definition?.trim()) error(term.id, 'Every concept needs an explicit definition.');
      (term.properties ?? []).forEach(property => {
        unique(property.id, `${term.id}.properties`);
        if (!['string', 'string[]', 'integer', 'number', 'boolean'].includes(property.datatype)) error(property.id, 'Use a supported property datatype.');
      });
    });
    module.relations.forEach(relation => { unique(relation.id, `$.ontology.modules[${i}].relations`); relations.set(relation.id, relation); });
  });
  const visiting = new Set(), visited = new Set();
  function visitModule(id) {
    if (visiting.has(id)) { error(id, 'Module dependencies cannot be cyclic.'); return; }
    if (visited.has(id)) return;
    const module = moduleIndex.get(id);
    if (!module) { error(id, 'Module dependency is missing.'); return; }
    visiting.add(id); (module.dependencies ?? []).forEach(visitModule); visiting.delete(id); visited.add(id);
  }
  moduleIndex.forEach((_, id) => visitModule(id));
  function ancestors(id, chain = new Set()) {
    if (chain.has(id)) { error(id, 'Class inheritance cannot be cyclic.'); return new Set(); }
    const term = concepts.get(id);
    if (!term) { error(id, 'Concept reference is missing.'); return new Set(); }
    const result = new Set([id]);
    if (term.parent) for (const parent of ancestors(term.parent, new Set([...chain, id]))) result.add(parent);
    return result;
  }
  concepts.forEach((_, id) => ancestors(id));
  relations.forEach(relation => {
    if (!relation.definition?.trim()) error(relation.id, 'Every relation needs an explicit definition.');
    for (const id of [...(relation.domain ?? []), ...(relation.range ?? [])]) if (id !== '*' && !concepts.has(id)) error(relation.id, `Unknown relation endpoint type ${id}.`);
  });
  const nodes = new Map();
  for (const node of profile.knowledge?.nodes ?? []) {
    if (typeof node.id !== 'string' || !node.id.startsWith(`${profile.role.toLowerCase()}:`)) error(node.id, 'Knowledge belongs in this role namespace.');
    if (nodes.has(node.id)) error(node.id, 'Knowledge node IDs must be unique.');
    nodes.set(node.id, node);
    if (!concepts.has(node.type)) { error(node.id, 'The node type must be declared in the ontology.'); continue; }
    if (!node.source || !node.version) error(node.id, 'Knowledge must retain a source and version.');
    if (!['public', 'private'].includes(node.visibility)) error(node.id, 'Knowledge must have explicit visibility.');
    const properties = new Map([...ancestors(node.type)].flatMap(type => (concepts.get(type)?.properties ?? []).map(property => [property.key, property])));
    for (const [key, value] of Object.entries(node.properties ?? {})) {
      const property = properties.get(key);
      if (!property) { error(`${node.id}.${key}`, 'The property is not declared for this type.'); continue; }
      const checks = { string: value => typeof value === 'string', 'string[]': value => Array.isArray(value) && value.every(item => typeof item === 'string'), integer: Number.isSafeInteger, number: value => typeof value === 'number' && Number.isFinite(value), boolean: value => typeof value === 'boolean' };
      if (!checks[property.datatype]?.(value)) error(`${node.id}.${key}`, 'The value does not match its declared datatype.');
    }
  }
  const edgeIds = new Set();
  for (const edge of profile.knowledge?.edges ?? []) {
    if (typeof edge.id !== 'string' || !edge.id.startsWith(`${profile.role.toLowerCase()}:`)) error(edge.id, 'Knowledge edges belong in this role namespace.');
    if (edgeIds.has(edge.id)) error(edge.id, 'Knowledge edge IDs must be unique.'); edgeIds.add(edge.id);
    const source = nodes.get(edge.source), target = nodes.get(edge.target), relation = relations.get(edge.relation);
    if (!source || !target || !relation) { error(edge.id, 'Graph endpoints and relation definitions must exist.'); continue; }
    for (const [node, allowed, side] of [[source, relation.domain, 'domain'], [target, relation.range, 'range']]) {
      if (!allowed.includes('*') && !allowed.some(type => ancestors(node.type).has(type))) error(edge.id, `The relation ${side} does not accept ${node.type}.`);
    }
  }
  const materialIds = new Set();
  for (const material of profile.materials ?? []) {
    if (typeof material.id !== 'string' || !material.id.startsWith(`${profile.role.toLowerCase()}:`)) error(material.id, 'Material belongs in this role namespace.');
    if (materialIds.has(material.id)) error(material.id, 'Material IDs must be unique.'); materialIds.add(material.id);
    if (!material.version || !['public', 'private'].includes(material.visibility) || typeof material.ownerConfirmedVisibility !== 'boolean'
      || material.visibility === 'public' && !material.ownerConfirmedVisibility) error(material.id, 'Materials need a version and trusted certification for public visibility.');
    if (!material.sourceIds?.length || material.sourceIds.some(id => !nodes.has(id))) error(material.id, 'Material source references must exist.');
  }
  for (const skill of profile.skills ?? []) {
    for (const id of skill.modules ?? []) if (!moduleIndex.has(id)) error(skill.id, 'Skill dependency module is missing.');
    for (const id of [...(skill.inputTypes ?? []), ...(skill.outputTypes ?? [])]) if (!concepts.has(id)) error(skill.id, 'Skill I/O type must exist in the ontology.');
    if (!skill.tools?.length) error(skill.id, 'A usable skill declares required tools.');
    if (skill.actions !== undefined) {
      const actions = skill.actions;
      const valid = typeof skill.id === 'string' && skillName.test(skill.id) && Array.isArray(actions) && actions.length > 0
        && actions.length <= 16 && actions.every(action => action && typeof action === 'object' && !Array.isArray(action)
          && Object.keys(action).length === 4 && typeof action.id === 'string' && skillName.test(action.id)
          && typeof action.description === 'string' && action.description.trim() && action.description.length <= 500
          && typeof action.file === 'string' && skillActionBasename.test(action.file) && skillActionContexts.has(action.context));
      if (!valid || new Set(actions.map(action => action.id)).size !== actions.length)
        error(skill.id, 'Skill actions must declare distinct local JavaScript files, descriptions and supported contexts.');
    }
  }
  if (Object.hasOwn(profile, 'publishedSkillIds')) {
    const selected = profile.publishedSkillIds, owned = new Set((profile.skills ?? []).map(skill => skill.id));
    if (!Array.isArray(selected) || new Set(selected).size !== selected.length || selected.some(id => typeof id !== 'string' || !owned.has(id)))
      error('$.publishedSkillIds', 'Published skill IDs must be distinct skills from this role.');
  }
  for (const interest of profile.interests ?? []) if (!nodes.has(interest)) error(interest, 'Research interests must reference knowledge nodes.');
  const reportIds = new Set();
  for (const annotation of profile.reportAnnotations ?? []) {
    if (typeof annotation.reportId !== 'string' || !annotation.reportId || reportIds.has(annotation.reportId)) error('$.reportAnnotations', 'Personal report annotations need unique report IDs.');
    reportIds.add(annotation.reportId);
    if (typeof annotation.recordType !== 'string' || !concepts.has(annotation.recordType)) error(annotation.reportId, 'Personal presentation record types must be declared in this role ontology.');
    if (!Array.isArray(annotation.topicIds) || annotation.topicIds.some(id => !nodes.has(id))) error(annotation.reportId, 'Personal report annotations may reference only own research topics.');
    if (!annotation.source || !annotation.version) error(annotation.reportId, 'Personal report annotations retain a source and version.');
  }
  const { hash, ...definition } = profile.ontology;
  if (hash !== hashPayload(definition)) error('$.ontology.hash', 'The ontology digest does not match its actual definitions.');
  return { valid: errors.length === 0, errors };
}
