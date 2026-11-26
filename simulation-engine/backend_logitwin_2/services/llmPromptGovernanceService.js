const { isObject, isText } = require('../validation/primitives');

const SEMVER_REGEX = /^\d+\.\d+\.\d+$/;
const SUPPORTED_TYPES = new Set(['string', 'number', 'boolean', 'object', 'array']);

function matchesType(value, expectedType) {
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return isObject(value);
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === expectedType;
}

/**
 * Valida um objeto contra um schema declarativo simples:
 * { required: ['campoA'], fields: { campoA: 'string', campoB: 'number' } }
 */
function validateAgainstSchema(payload, schema, label = 'payload') {
  const errors = [];
  if (!isObject(payload)) {
    return { valid: false, errors: [`${label} deve ser um objeto`] };
  }
  if (!isObject(schema)) {
    return { valid: false, errors: [`schema de ${label} inválido`] };
  }

  const required = Array.isArray(schema.required) ? schema.required : [];
  const fields = isObject(schema.fields) ? schema.fields : {};

  for (const key of required) {
    if (payload[key] === undefined || payload[key] === null || payload[key] === '') {
      errors.push(`${label}.${key} é obrigatório`);
    }
  }

  for (const [key, expectedType] of Object.entries(fields)) {
    if (payload[key] === undefined || payload[key] === null) continue;
    if (!SUPPORTED_TYPES.has(expectedType)) {
      errors.push(`tipo não suportado no schema para ${label}.${key}: ${expectedType}`);
      continue;
    }
    if (!matchesType(payload[key], expectedType)) {
      errors.push(`${label}.${key} deve ser do tipo ${expectedType}`);
    }
  }

  if (schema.allowAdditionalFields === false) {
    for (const key of Object.keys(payload)) {
      if (!Object.hasOwn(fields, key)) {
        errors.push(`${label}.${key} não é permitido pelo schema`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function validatePromptDefinition(definition) {
  const errors = [];
  if (!isObject(definition)) throw new Error('Definição de prompt inválida');
  if (!/^[a-z0-9-]+$/.test(definition.id ?? '')) errors.push('id deve usar minúsculas, números e hífen');
  if (!SEMVER_REGEX.test(definition.version ?? '')) errors.push('version deve seguir semver (ex.: 1.0.0)');
  if (!isText(definition.template)) errors.push('template obrigatório');
  if (!isObject(definition.contextSchema)) errors.push('contextSchema obrigatório');
  if (!isObject(definition.outputSchema)) errors.push('outputSchema obrigatório');

  if (errors.length > 0) {
    throw new Error(`Prompt inválido: ${errors.join('; ')}`);
  }
  return Object.freeze({
    id: definition.id,
    version: definition.version,
    purpose: definition.purpose ?? 'advisory_explanation',
    template: definition.template,
    contextSchema: definition.contextSchema,
    outputSchema: definition.outputSchema,
  });
}

function createPromptRegistry(initialDefinitions = []) {
  const store = new Map();

  function register(definition) {
    const validated = validatePromptDefinition(definition);
    const key = `${validated.id}@${validated.version}`;
    if (store.has(key)) {
      throw new Error(`Versão de prompt já registrada: ${key}`);
    }
    store.set(key, validated);
    return validated;
  }

  function get(id, version) {
    const key = `${id}@${version}`;
    const found = store.get(key);
    if (!found) throw new Error(`Prompt não encontrado: ${key}`);
    return found;
  }

  function listVersions(id) {
    return [...store.values()]
      .filter(item => item.id === id)
      .map(item => item.version);
  }

  function prepareRequest({ id, version, context }) {
    const prompt = get(id, version);
    const check = validateAgainstSchema(context, prompt.contextSchema, 'context');
    if (!check.valid) {
      throw new Error(`Contexto inválido para ${id}@${version}: ${check.errors.join('; ')}`);
    }

    const rendered = prompt.template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, token) =>
      Object.hasOwn(context, token) ? String(context[token]) : ''
    );

    return {
      promptRef: `${prompt.id}@${prompt.version}`,
      purpose: prompt.purpose,
      renderedPrompt: rendered,
      context,
    };
  }

  function validateResponse({ id, version, output }) {
    const prompt = get(id, version);
    const check = validateAgainstSchema(output, prompt.outputSchema, 'output');
    if (!check.valid) {
      throw new Error(`Saída da LLM inválida para ${id}@${version}: ${check.errors.join('; ')}`);
    }
    return {
      promptRef: `${prompt.id}@${prompt.version}`,
      valid: true,
      output,
    };
  }

  for (const def of initialDefinitions) register(def);

  return { register, get, listVersions, prepareRequest, validateResponse };
}

module.exports = {
  validateAgainstSchema,
  validatePromptDefinition,
  createPromptRegistry,
};