# 🧪 Testes — LogiTwin 2026.2

Checklist rápido para validar a mudança antes do PR. Use Node 24.22.1. Instalação e execução detalhadas estão no [README.md](./README.md).

Execute cada bloco a partir da raiz do repositório.

## ⚙️ Backend alterado

Pare o backend e rode:

```bash
cd simulation-engine/backend_logitwin_2
npm test
```

Todos os testes devem passar (`fail 0`).

Se mexeu em dados, parâmetros ou regras de capacidade, rode também:

```bash
npm run audit:data
```

Ele termina com código `1` por causa das inconsistências conhecidas dos dados de exemplo. Confira se são os cinco `OVER_CAPACITY` por fonte.

Se mexeu na previsão do SLA-2, nos alertas ou em `config/riskParameters.json`, rode também:

```bash
npm run evaluate:sla
```

Ele compara a referência com o modelo nos cenários de aceite da P7. A referência deve ficar dentro das três metas (FP, FN e antecedência). Detalhes em [avaliacao-p7.md](./documentacao/ia-sla/avaliacao-p7.md).

## 🎨 Frontend alterado

```bash
cd frontend-dashboard/frontend_logitwin_2
npm run type-check
npm test
npm run build
```

O `type-check` deve terminar sem erros, os testes com `fail 0` e o build com `Compiled successfully`.

## 📝 Quer criar um teste novo?

Escreva o teste antes da implementação e rode. Ele deve falhar **pelo motivo certo** (vermelho). Depois implemente o mínimo para passar (verde) e rode a suíte inteira. Se o teste já nasce verde, ele não está provando a mudança; se falha por erro de importação ou sintaxe, ainda não é o vermelho válido.

O ciclo é: **vermelho → verde → refatorar → rodar tudo**.

### Onde fica

| Área | Pasta | Nome do arquivo | Como roda |
|---|---|---|---|
| Backend | `simulation-engine/backend_logitwin_2/tests/` | `*.test.js` | `npm test` |
| Frontend | `frontend-dashboard/frontend_logitwin_2/src/lib/` | `*.test.mjs` | `npm test` |

**Backend:** JavaScript CommonJS (`require`) com `node:test` e `node:assert/strict`.
**Frontend:** JavaScript ESM (`.mjs`) com `node:test`; o teste importa o módulo `.ts` de `src/lib`. O projeto não usa Jest nem Vitest.

Os testes de frontend atuais cobrem funções puras de `src/lib`, não renderizam componentes React. Para validar tela, a conferência ainda é manual. Na P8, o teste de frontend cobre o type guard `isRecommendationView` e a classificação dos avisos (`src/lib/recommendations.ts`): ele garante que uma resposta incompleta vira erro de consulta e que a conferência separa carga incompleta de aviso indisponível, mas não renderiza o painel. A conferência da tela está em [Mexeu na P8?](#mexeu-na-p8).

Para rodar só um arquivo:

```bash
node --test tests/risk-reference.test.js
node --test src/lib/risk.test.mjs
```

Só a P8 (Recomendações operacionais):

```bash
node --test tests/recommendations.test.js
node --test src/lib/recommendations.test.mjs
```

Cada comando roda a partir da pasta da própria área: o primeiro em `simulation-engine/backend_logitwin_2`, o segundo em `frontend-dashboard/frontend_logitwin_2`.

### Devo: Alterar um arquivo existente ou novo?

Comece pelo arquivo que **já importa o módulo que você vai mudar**. Se o comportamento novo é só mais um caso da mesma regra, adicione um `test()` nele. Crie um arquivo novo quando for um módulo, contrato ou fluxo novo, ou quando o arquivo atual ficar com responsabilidades demais.

Mapa rápido:

- **Backend geral:** `contracts.test.js` (contratos e validação), `http.test.js` (API/SSE), `startup.test.js` (inicialização).
- **Backend por domínio:** `operational-*.test.js` (P4), `data-*.test.js` e `p5-quarantine.test.js` (dados/P5), `risk-*.test.js` (P6), `recommendations.test.js` (P8: API local, critérios de contêiner e doca, decisões e resultado), `telemetry.test.js` e `reproducibility.test.js` (eventos/determinismo).
- **Frontend:** `simulation.test.mjs` (docas/SLA), `operational.test.mjs` (P4), `dataIssues.test.mjs` e `issueWorkflow.test.mjs` (P5), `risk.test.mjs` (P6), `recommendations.test.mjs` (P8: type guard da resposta de `GET /recommendations`).

Para saber se já existe: procure o nome da função, rota ou comportamento nos arquivos `.test.*` e veja qual módulo eles importam. Se já houver teste do mesmo comportamento, não duplique: acrescente o caso novo no arquivo existente.

### Teste de dados

Use fixture (`tests/fixtures/operational.js`) ou diretório temporário. Não edite `data/data.json` nem os arquivos de amostra para fazer o teste passar. Os testes que persistem telemetria apontam `TELEMETRY_EVENTS_PATH` para um arquivo temporário próprio, então a suíte não altera `data/telemetry_events.json`.

Um detalhe importante: o `npm test` do frontend roda `node --test src/lib/*.test.mjs`.

## 💻 Sempre: confira se o sistema sobe

Em dois terminais:

**Terminal 1 — backend:**

```bash
cd simulation-engine/backend_logitwin_2
npm start
```

**Terminal 2 — frontend:**

```bash
cd frontend-dashboard/frontend_logitwin_2
npm run dev
```

Abra `http://localhost:3000` e confirme que o dashboard carrega e navega sem erro.


### Mexeu na P8?

Com os dois processos rodando, abra o dashboard por `http://localhost:3000` (as rotas da P8 só aceitam conexão local e origem do navegador nas URLs locais da porta 3000) e role até **Recomendações operacionais**:

1. Clique em **Atualizar sugestões** e confira a frase sobre reserva consultiva e o histórico desta sessão separado das anteriores.
2. Entregas e visitas sem alternativa devem aparecer em **Sem alternativa viável**, com o motivo e sem botões. Se nenhuma sugestão tiver alternativa, não haverá botões de decisão: isso não é erro, e o fluxo de decidir é coberto por `tests/recommendations.test.js`.
3. Havendo alternativa, decida (aceitar, ignorar, rejeitar, alterar ou pedir outra) e confira a linha nova em **Histórico desta sessão**, com entradas, alternativas e, em **Detalhes técnicos**, estratégia e confiança.
4. Numa decisão de aceitar ou alterar da sessão atual, registre o resultado observado. As decisões de **Sessões anteriores** são só consulta e não oferecem esse botão.
5. Havendo avisos de pré-saída, confira se **Carga possivelmente incompleta** aparece como alerta e se **Conferência indisponível** e **Alocação sem confirmação de carregamento** ficam em blocos separados.

As decisões ficam em `simulation-engine/backend_logitwin_2/data/recommendation_decisions.json`, ignorado pelo Git, e persistem entre reinícios do backend. Detalhes e limites em [recommendations-v1.md](./documentacao/api-contracts/recommendations-v1.md).

## ✅ Tudo passou?

Se os testes da área alterada passaram e o site subiu normalmente, a mudança está pronta para o PR. Volte ao **passo 5** do [CONTRIBUTING.md](./CONTRIBUTING.md#5-adicione-os-arquivos-alterados).

> Mudança somente de documentação? Não precisa rodar as suítes; revise os links e o diff. Testes passando reduzem muito o risco, mas não substituem a revisão do PR.