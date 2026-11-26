const fs = require('fs');
const path = require('path');
const { isObject, isText } = require('../validation/primitives');

const SEMVER_REGEX = /^\d+\.\d+\.\d+$/;
const SUPPORTED_TYPES = new Set(['string', 'number', 'boolean', 'object', 'array']);
const PROMPTS_PATH = path.join(__dirname, '../config/prompts.json');
const TEMPLATE_TOKEN_REGEX = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

function matchesType(value, expectedType) {
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return isObject(value);
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === expectedType;
}

function validateSchema(schema, label) {
  const errors = [];
  if (!isObject(schema)) {
    errors.push(`${label} deve ser um objeto`);
    return errors;
  }

  const required = schema.required ?? [];
  if (!Array.isArray(required) || !required.every(isText)) {
    errors.push(`${label}.required deve ser uma lista de textos`);
  }

  const fields = schema.fields ?? {};
  if (!isObject(fields)) {
    errors.push(`${label}.fields deve ser um objeto`);
  } else {
    for (const [key, expectedType] of Object.entries(fields)) {
      if (!SUPPORTED_TYPES.has(expectedType)) {
        errors.push(`tipo não suportado no schema para ${label}.${key}: ${expectedType}`);
      }
    }
  }

  if (schema.allowAdditionalFields !== undefined && typeof schema.allowAdditionalFields !== 'boolean') {
    errors.push(`${label}.allowAdditionalFields deve ser booleano`);
  }

  if (Array.isArray(required) && isObject(fields)) {
    for (const key of required) {
      if (!Object.hasOwn(fields, key)) errors.push(`${label}.${key} é obrigatório mas não tem tipo em fields`);
    }
  }

  return errors;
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
  const schemaErrors = validateSchema(schema, `schema de ${label}`);
  if (schemaErrors.length > 0) {
    return { valid: false, errors: schemaErrors };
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

  if (isObject(definition.contextSchema)) {
    errors.push(...validateSchema(definition.contextSchema, 'contextSchema'));
    const fields = isObject(definition.contextSchema.fields) ? definition.contextSchema.fields : {};
    const tokens = [...String(definition.template ?? '').matchAll(TEMPLATE_TOKEN_REGEX)].map(match => match[1]);
    for (const token of new Set(tokens)) {
      if (!Object.hasOwn(fields, token)) errors.push(`template usa {{${token}}} sem tipo em contextSchema.fields`);
    }
  }
  if (isObject(definition.outputSchema)) {
    errors.push(...validateSchema(definition.outputSchema, 'outputSchema'));
  }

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

    const rendered = prompt.template.replace(TEMPLATE_TOKEN_REGEX, (_, token) =>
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

function validatePromptCatalog(catalog) {
  if (!isObject(catalog)) throw new Error('Catálogo de prompts inválido: o arquivo deve ser um objeto');
  if (!SEMVER_REGEX.test(catalog.catalogVersion ?? '')) {
    throw new Error('Catálogo de prompts inválido: catalogVersion deve seguir semver');
  }
  if (!Array.isArray(catalog.prompts) || catalog.prompts.length === 0) {
    throw new Error('Catálogo de prompts inválido: prompts deve ser uma lista não vazia');
  }

  const seen = new Set();
  for (const definition of catalog.prompts) {
    const validated = validatePromptDefinition(definition);
    const key = `${validated.id}@${validated.version}`;
    if (seen.has(key)) throw new Error(`Catálogo de prompts inválido: versão repetida ${key}`);
    seen.add(key);
  }
  return catalog;
}

function loadPromptCatalog(filePath = PROMPTS_PATH) {
  if (!fs.existsSync(filePath)) throw new Error(`Catálogo de prompts não encontrado: ${filePath}`);
  let catalog;
  try {
    catalog = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Catálogo de prompts inválido: ${filePath} (${error.message})`);
  }
  return validatePromptCatalog(catalog);
}

function createPromptRegistryFromCatalog(catalog = loadPromptCatalog()) {
  const validated = validatePromptCatalog(catalog);
  return createPromptRegistry(validated.prompts);
}

module.exports = {
  PROMPTS_PATH,
  validateSchema,
  validateAgainstSchema,
  validatePromptDefinition,
  validatePromptCatalog,
  loadPromptCatalog,
  createPromptRegistry,
  createPromptRegistryFromCatalog,
};
