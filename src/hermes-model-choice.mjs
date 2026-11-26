import { requireThat } from './errors.mjs';

export const defaultHermesModel = 'minimax';

const models = {
  minimax: { label: 'MiniMax M3.1 Flash', provider: 'minimax-cn', model: 'MiniMax-M3.1-Flash' },
  'codex-luna': { label: 'GPT-6 Luna · Codex', provider: 'custom:codex-luna', model: 'gpt-6-luna' },
};

export function hermesModelChoices(codexAvailable) {
  return Object.entries(models).map(([id, { label }]) => ({ id, label, available: id === defaultHermesModel || codexAvailable }));
}

export function hermesModelRoute(id) {
  if (id === undefined) return {};
  requireThat(Object.hasOwn(models, id), 'HERMES_MODEL_CHOICE', 'Choose a supported Hermes model.', 422);
  const { provider, model } = models[id];
  return { provider, model };
}
