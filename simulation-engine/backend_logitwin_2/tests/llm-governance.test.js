const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createPromptRegistry,
  createPromptRegistryFromCatalog,
  loadPromptCatalog,
  validatePromptDefinition,
} = require('../services/llmPromptGovernanceService');

function samplePrompt(version = '1.0.0') {
  return {
    id: 'sla-alert-explanation',
    version,
    template: 'Explique o risco {{riskLevel}} no gate {{gateId}} com espera estimada de {{waitMinutes}} min.',
    contextSchema: {
      required: ['gateId', 'riskLevel', 'waitMinutes'],
      fields: {
        gateId: 'string',
        riskLevel: 'string',
        waitMinutes: 'number',
      },
      allowAdditionalFields: false,
    },
    outputSchema: {
      required: ['summary', 'disclaimer'],
      fields: {
        summary: 'string',
        disclaimer: 'string',
      },
      allowAdditionalFields: false,
    },
  };
}

test('registra múltiplas versões de prompt e valida contexto válido', () => {
  const registry = createPromptRegistry([samplePrompt('1.0.0'), samplePrompt('1.1.0')]);
  assert.deepEqual(registry.listVersions('sla-alert-explanation'), ['1.0.0', '1.1.0']);

  const prepared = registry.prepareRequest({
    id: 'sla-alert-explanation',
    version: '1.1.0',
    context: { gateId: 'G1', riskLevel: 'HIGH', waitMinutes: 42 },
  });

  assert.equal(prepared.promptRef, 'sla-alert-explanation@1.1.0');
  assert.match(prepared.renderedPrompt, /G1/);
});

test('bloqueia requisição quando contexto viola schema ou traz campo extra não autorizado', () => {
  const registry = createPromptRegistry([samplePrompt('1.0.0')]);

  assert.throws(
    () =>
      registry.prepareRequest({
        id: 'sla-alert-explanation',
        version: '1.0.0',
        context: { gateId: 'G1', riskLevel: 'HIGH', waitMinutes: '42' },
      }),
    /waitMinutes deve ser do tipo number/
  );

  assert.throws(
    () =>
      registry.prepareRequest({
        id: 'sla-alert-explanation',
        version: '1.0.0',
        context: { gateId: 'G1', riskLevel: 'HIGH', waitMinutes: 42, secretToken: 'abc' },
      }),
    /secretToken não é permitido/
  );
});

test('valida saída estruturada da LLM e bloqueia resposta fora do schema', () => {
  const registry = createPromptRegistry([samplePrompt('1.0.0')]);

  const ok = registry.validateResponse({
    id: 'sla-alert-explanation',
    version: '1.0.0',
    output: {
      summary: 'Fila elevada no gate G1 exige atenção operacional.',
      disclaimer: 'Explicação consultiva; decisões seguem regras determinísticas.',
    },
  });
  assert.equal(ok.valid, true);

  assert.throws(
    () =>
      registry.validateResponse({
        id: 'sla-alert-explanation',
        version: '1.0.0',
        output: { summary: 'Apenas texto sem disclaimer' },
      }),
    /output\.disclaimer é obrigatório/
  );
});

test('catálogo oficial de prompts é versionado e válido', () => {
  const catalog = loadPromptCatalog();
  assert.equal(catalog.catalogVersion, '1.0.0');
  assert.ok(catalog.prompts.some(prompt => prompt.id === 'sla-alert-explanation' && prompt.version === '1.0.0'));

  const registry = createPromptRegistryFromCatalog(catalog);
  assert.deepEqual(registry.listVersions('sla-alert-explanation'), ['1.0.0']);
});

test('schema precisa declarar tipo para campo obrigatório', () => {
  const definition = samplePrompt('1.0.0');
  delete definition.contextSchema.fields.waitMinutes;
  assert.throws(() => validatePromptDefinition(definition), /contextSchema\.waitMinutes é obrigatório mas não tem tipo/);
});

test('template não pode usar variável fora do contextSchema', () => {
  const definition = samplePrompt('1.0.0');
  definition.template += ' Token: {{tokenNaoDeclarado}}.';
  assert.throws(() => validatePromptDefinition(definition), /tokenNaoDeclarado/);
});

test('catálogo não aceita a mesma versão duas vezes', () => {
  const definition = samplePrompt('1.0.0');
  assert.throws(
    () => createPromptRegistryFromCatalog({
      catalogVersion: '1.0.0',
      prompts: [definition, definition],
    }),
    /versão repetida/
  );
});