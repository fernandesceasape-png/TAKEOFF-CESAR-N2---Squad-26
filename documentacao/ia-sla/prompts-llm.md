# P9 — Prompts versionados e validação de contexto/schema

> Status: **governança pronta; nenhuma LLM externa conectada.** A P7 registrou que o modelo preditivo roda em paralelo e que uma LLM não foi implementada. Este documento fixa como uma chamada de LLM deve ser feita quando houver provedor.

## Catálogo oficial

Arquivo: [`config/prompts.json`](../../simulation-engine/backend_logitwin_2/config/prompts.json).

Cada prompt tem:

| Campo | Regra |
|---|---|
| `id` | minúsculas, números e hífen |
| `version` | semver (`1.0.0`) |
| `purpose` | finalidade consultiva; o padrão é `advisory_explanation` |
| `template` | texto com variáveis `{{nome}}` |
| `contextSchema` | campos aceitos e tipos do contexto |
| `outputSchema` | campos e tipos da resposta estruturada |

O catálogo tem `catalogVersion` própria. `npm run prompts:check` falha se o arquivo estiver inválido, se uma versão se repetir, se um campo obrigatório não tiver tipo ou se o template usar uma variável fora do `contextSchema`.

## Versionamento

- Mudou o texto, o contexto ou a saída? **Crie uma nova versão** (`1.0.0` → `1.1.0`); não edite uma versão já usada.
- A versão antiga pode continuar no catálogo para auditoria e rollback.
- Quem chamar a LLM escolhe explicitamente `id` e `version`; a resposta devolve `promptRef` (`id@versão`).
- Registre o `promptRef` no log/auditoria da resposta. Sem ele não é possível saber qual prompt gerou o texto.

## Validação

`services/llmPromptGovernanceService.js` valida:

1. **Definição:** id, semver, template, schemas e variáveis do template.
2. **Contexto:** campos obrigatórios, tipos e campos extras quando `allowAdditionalFields: false`.
3. **Saída:** a resposta da LLM só é aceita se cumprir `outputSchema`.

## Chamada

`services/llmService.js` é o ponto único:

```js
const { createLlmService } = require('./services/llmService');

const llm = createLlmService({
  client: {
    complete: async ({ promptRef, prompt, context }) => {
      // chame o provedor aqui e devolva o objeto estruturado
      return { summary: '...', disclaimer: '...' };
    },
  },
});

const result = await llm.explainRisk({
  gateId: 'GATE_02',
  riskLevel: 'high',
  primaryCause: 'fila',
  waitMinutes: 42,
});
// result.promptRef === 'sla-alert-explanation@1.0.0'
// result.output foi validado pelo outputSchema
```

Sem `client`, `explainRisk` valida o contexto e devolve `{ available: false, promptRef, reason: 'LLM não configurada' }`. Nenhum texto é inventado e nenhum alerta é aberto por LLM: a autoridade continua na referência determinística.

## O que falta para conectar um provedor

1. Implementar `client.complete` com timeout, tratamento de erro e limite de custo.
2. Registrar `promptRef`, latência e custo na auditoria.
3. Não usar a saída da LLM para decidir alerta; ela é consultiva, como na P7.
4. Rodar `npm run prompts:check` no CI antes de qualquer chamada.
