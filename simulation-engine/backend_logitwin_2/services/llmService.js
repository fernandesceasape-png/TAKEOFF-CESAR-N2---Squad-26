const { createPromptRegistryFromCatalog } = require('./llmPromptGovernanceService');

const DEFAULT_PROMPT_ID = 'sla-alert-explanation';
const DEFAULT_PROMPT_VERSION = '1.0.0';

// P9, item 4: ponto único para uma chamada de LLM. O prompt oficial é resolvido pelo
// catálogo versionado, o contexto é validado antes da chamada e a saída é validada
// antes de chegar ao produto. Enquanto não houver cliente/provedor configurado, a
// chamada informa `available: false` sem inventar texto.
//
// Contrato do cliente:
//   client.complete({ promptRef, purpose, prompt, context }) => output estruturado
function createLlmService({
  registry = createPromptRegistryFromCatalog(),
  client = null,
} = {}) {
  if (client !== null && typeof client?.complete !== 'function') {
    throw new Error('Cliente LLM inválido: complete deve ser uma função');
  }

  async function explainRisk(context, {
    id = DEFAULT_PROMPT_ID,
    version = DEFAULT_PROMPT_VERSION,
  } = {}) {
    const request = registry.prepareRequest({ id, version, context });
    if (!client) {
      return {
        available: false,
        promptRef: request.promptRef,
        reason: 'LLM não configurada',
      };
    }

    const output = await client.complete({
      promptRef: request.promptRef,
      purpose: request.purpose,
      prompt: request.renderedPrompt,
      context: request.context,
    });
    const validated = registry.validateResponse({ id, version, output });
    return {
      available: true,
      promptRef: validated.promptRef,
      output: validated.output,
    };
  }

  return {
    explainRisk,
    prepareRequest: options => registry.prepareRequest(options),
    validateResponse: options => registry.validateResponse(options),
    listVersions: id => registry.listVersions(id),
  };
}

const defaultLlmService = createLlmService();

module.exports = {
  DEFAULT_PROMPT_ID,
  DEFAULT_PROMPT_VERSION,
  createLlmService,
  defaultLlmService,
};
