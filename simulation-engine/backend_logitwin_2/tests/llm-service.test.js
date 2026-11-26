const test = require('node:test');
const assert = require('node:assert/strict');
const { createLlmService } = require('../services/llmService');

const context = {
  gateId: 'GATE_02',
  riskLevel: 'high',
  primaryCause: 'fila',
  waitMinutes: 42,
};

test('sem cliente configurado, valida o contexto mas não inventa resposta', async () => {
  const service = createLlmService();
  const result = await service.explainRisk(context);
  assert.equal(result.available, false);
  assert.equal(result.promptRef, 'sla-alert-explanation@1.0.0');
  assert.match(result.reason, /não configurada/i);
});

test('cliente recebe prompt versionado e saída validada', async () => {
  let received = null;
  const service = createLlmService({
    client: {
      complete: request => {
        received = request;
        return {
          summary: 'Fila alta no GATE_02; acompanhar a evacuação.',
          disclaimer: 'Explicação consultiva; a decisão segue a referência determinística.',
        };
      },
    },
  });

  const result = await service.explainRisk(context);
  assert.equal(result.available, true);
  assert.equal(result.promptRef, 'sla-alert-explanation@1.0.0');
  assert.match(received.promptRef, /sla-alert-explanation@1\.0\.0/);
  assert.match(received.prompt, /GATE_02/);
  assert.deepEqual(received.context, context);
  assert.match(result.output.summary, /GATE_02/);
});

test('saída fora do schema bloqueia a resposta da LLM', async () => {
  const service = createLlmService({
    client: { complete: () => ({ summary: 'Sem disclaimer' }) },
  });
  await assert.rejects(() => service.explainRisk(context), /output\.disclaimer é obrigatório/);
});

test('contexto inválido é recusado antes de chamar o cliente', async () => {
  let called = false;
  const service = createLlmService({
    client: {
      complete: () => {
        called = true;
        return { summary: 'x', disclaimer: 'y' };
      },
    },
  });

  await assert.rejects(
    () => service.explainRisk({ ...context, waitMinutes: '42' }),
    /waitMinutes deve ser do tipo number/
  );
  assert.equal(called, false);
});

test('cliente sem contrato é recusado na criação', () => {
  assert.throws(() => createLlmService({ client: {} }), /complete deve ser uma função/);
});
