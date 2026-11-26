import { createContext, Script } from 'node:vm';
import { AppError, requireThat } from './errors.mjs';
import { researchWorkspaceSkillActions } from './research-profiles.mjs';

const maxInput = 128 * 1024;
const maxOutput = 128 * 1024;
const maxSource = 64 * 1024;
const timeLimitMs = 100;

/** Execute only reviewed local skill code using scoped JSON from the harness. The
 * VM limits accidental access to application objects. It is not a sandbox for untrusted code. */
export function loadWorkspaceSkillActions(role) {
  const actions = new Map();
  for (const { source, ...metadata } of researchWorkspaceSkillActions(role)) {
    const key = `${metadata.skillId}/${metadata.actionId}`;
    requireThat(Buffer.byteLength(source) <= maxSource && !actions.has(key), 'WORKSPACE_SKILL_CONFIG',
      `${role}'s skill action ${key} is duplicated or exceeds the source limit.`, 503);
    let script;
    try {
      script = new Script(`"use strict";\n${source}\n;(() => {
        const result = run(JSON.parse(__skillInput));
        if (result === undefined || (result && typeof result.then === "function")) {
          throw new TypeError("Skill actions return synchronous JSON values");
        }
        return JSON.stringify(result);
      })()`, { filename: `${role}/${key}` });
    } catch {
      throw new AppError('WORKSPACE_SKILL_CONFIG', `${role}'s skill action ${key} could not be loaded.`, 503);
    }
    actions.set(key, { metadata: Object.freeze(metadata), script });
  }

  return Object.freeze({
    list(context) {
      return [...actions.values()].map(entry => entry.metadata).filter(action => action.context === context);
    },
    run(skillId, actionId, input, context) {
      const entry = typeof skillId === 'string' && typeof actionId === 'string' && actions.get(`${skillId}/${actionId}`);
      requireThat(entry && entry.metadata.context === context, 'WORKSPACE_SKILL_SCOPE',
        'That skill action is unavailable in this role and context.', 403);
      let json;
      try { json = JSON.stringify(input); }
      catch { throw new AppError('WORKSPACE_SKILL_INPUT', 'Skill actions require bounded JSON input.', 422); }
      requireThat(typeof json === 'string' && Buffer.byteLength(json) <= maxInput, 'WORKSPACE_SKILL_INPUT',
        'Skill actions require bounded JSON input.', 422);
      const globals = Object.assign(Object.create(null), { __skillInput: json });
      const vmContext = createContext(globals, { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
      let result;
      try { result = entry.script.runInContext(vmContext, { timeout: timeLimitMs }); }
      catch { throw new AppError('WORKSPACE_SKILL_ACTION', 'The reviewed skill action could not complete.', 422); }
      requireThat(typeof result === 'string' && Buffer.byteLength(result) <= maxOutput, 'WORKSPACE_SKILL_OUTPUT',
        'The skill action returned an unsupported or oversized result.', 422);
      try { return JSON.parse(result); }
      catch { throw new AppError('WORKSPACE_SKILL_OUTPUT', 'The skill action returned an invalid JSON result.', 422); }
    }
  });
}
