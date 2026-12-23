export const DEFAULT_PERSONA_EFFORT = Object.freeze({
  direct: 'medium',
  opportunity: 'low',
  followup: 'medium',
  // Uma única chamada reavalia interações e consolida a autobiografia.
  reflection: 'high',
});

const levels = ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

export function validEffortPatch(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([key, level]) =>
      Object.hasOwn(DEFAULT_PERSONA_EFFORT, key) && levels.includes(level));
}

export function personaEffort(config, operation) {
  const level = config?.personaReasoningEffort?.[operation];
  return levels.includes(level) ? level : DEFAULT_PERSONA_EFFORT[operation];
}

export function normalizePersonaEffort(config) {
  return Object.fromEntries(Object.keys(DEFAULT_PERSONA_EFFORT).map(key => [key, personaEffort(config, key)]));
}

export function sendsEffort(level) {
  return levels.includes(level) && level !== 'default';
}
