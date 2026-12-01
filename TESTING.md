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

Se mexeu em dados, parâmetros ou capacidade, rode também `npm run audit:data`. Ele termina com código `1` por causa das inconsistências conhecidas dos dados de exemplo; confira se são os cinco `OVER_CAPACITY` por fonte.

Se mexeu na previsão do SLA-2, nos alertas ou em `config/riskParameters.json`, rode também `npm run evaluate:sla`. A referência deve ficar dentro das três metas (FP, FN e antecedência). Detalhes em [avaliacao-p7.md](./documentacao/ia-sla/avaliacao-p7.md).

Se mexeu em modelo, regra ou parâmetro da P9, rode `npm run evaluate:suite -- --check` e, se a mudança for intencional, `--save`. Antes de promover/recalibrar, use `npm run promote:check -- --report <relatorio> --type model|rules|parameters|all`. Para classificar revisão/rollback, use `npm run review:check -- --report <relatorio> --type model|rules|parameters|all`. Se mexeu em prompt, rode `npm run prompts:check`. Detalhes em [avaliacao-p9.md](./documentacao/ia-sla/avaliacao-p9.md), [prompts-llm.md](./documentacao/ia-sla/prompts-llm.md) e [revisao-rollback.md](./documentacao/ia-sla/revisao-rollback.md).

### Validação do produto (P10)

Se mexeu no fluxo completo, na resiliência, no acesso ou nas evidências da P10, rode:

```bash
npm run validate:p10
npm run validate:p10 -- --strict   # lacunas de acesso também reprovam
```

O comando sobe uma instância própria, usa arquivos temporários e sai com código 1 se fluxo, latência, qualidade, segredos ou resiliência falharem. As lacunas de acesso são listadas e só reprovam com `--strict`. Detalhes em [p10-validacao-produto.md](./documentacao/validacao/p10-validacao-produto.md).

## 🎨 Frontend alterado

```bash
cd frontend-dashboard/frontend_logitwin_2
npm run type-check
npm test
npm run build
```

O `type-check` deve terminar sem erros, os testes com `fail 0` e o build com `Compiled successfully`.

## 📝 Quer criar um teste novo?

Escreva o teste antes da implementação e confirme que ele falha pelo motivo certo. Depois implemente o mínimo para passar e rode a suíte inteira. Teste que já nasce verde não prova a mudança; erro de importação ou sintaxe também não é o vermelho válido. O ciclo é **vermelho → verde → refatorar → rodar tudo**.

### Onde fica

| Área | Pasta | Nome do arquivo | Como roda |
|---|---|---|---|
| Backend | `simulation-engine/backend_logitwin_2/tests/` | `*.test.js` | `npm test` |
| Frontend | `frontend-dashboard/frontend_logitwin_2/src/lib/` | `*.test.mjs` | `npm test` |

Os testes de frontend cobrem funções puras de `src/lib`; a tela é conferida manualmente em [Mexeu nas recomendações?](#mexeu-nas-recomendações).

Para rodar só um arquivo, use `node --test` na pasta da área:

```bash
node --test tests/risk-reference.test.js
node --test src/lib/risk.test.mjs
```

### Alterar um arquivo existente ou criar outro?

Comece pelo arquivo que **já importa o módulo que você vai mudar**. Se o comportamento novo é só mais um caso da mesma regra, adicione um `test()` nele. Crie um arquivo novo quando for um módulo, contrato ou fluxo novo, ou quando o arquivo atual ficar com responsabilidades demais.

Mapa rápido:

- **Backend geral:** `contracts.test.js` (contratos e validação), `http.test.js` (API/SSE), `startup.test.js` (inicialização).
- **Backend por domínio:** `operational-*.test.js` (operação/simulação), `data-*.test.js` e `p5-quarantine.test.js` (qualidade de dados), `risk-*.test.js` (risco/SLA), `recommendations.test.js` e `recommendations-http.test.js` (recomendações), `telemetry.test.js` e `reproducibility.test.js` (eventos/determinismo).
- **Frontend:** `simulation.test.mjs` (docas/SLA), `operational.test.mjs` (operação), `dataIssues.test.mjs` e `issueWorkflow.test.mjs` (dados), `risk.test.mjs` (risco), `recommendations.test.mjs` (recomendações).

Antes de criar, procure o comportamento nos arquivos `.test.*` e veja qual módulo eles importam. Se já existir, acrescente o caso novo em vez de duplicar.

### Teste de dados

Use fixture (`tests/fixtures/operational.js`) ou diretório temporário. Não edite `data/data.json` nem os arquivos de amostra para fazer o teste passar.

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

### Mexeu nas recomendações?

Com os dois processos rodando, abra `http://localhost:3000` e role até **Recomendações operacionais**:

1. Clique em **Atualizar sugestões** e confira a reserva consultiva e o histórico desta sessão separado das anteriores; as anteriores são só consulta.
2. Sem alternativa, o grupo aparece em **Sem alternativa viável**, com motivo e sem botões; com alternativa, decida, confira a linha no histórico e registre o resultado.
3. Nos avisos de saída, só **Carga possivelmente incompleta** é alerta vermelho; **Carregamento em andamento**, **Conferência indisponível** e **Alocação sem confirmação de carregamento** ficam em blocos próprios.

As decisões ficam em `simulation-engine/backend_logitwin_2/data/recommendation_decisions.json`, ignorado pelo Git, e persistem entre reinícios do backend. Detalhes e limites em [recommendations-v1.md](./documentacao/api-contracts/recommendations-v1.md).

## ✅ Tudo passou?

Se os testes da área alterada passaram e o site subiu normalmente, a mudança está pronta para o PR. Volte ao **passo 5** do [CONTRIBUTING.md](./CONTRIBUTING.md#5-adicione-os-arquivos-alterados).

> Mudança somente de documentação? Não precisa rodar as suítes; revise os links e o diff. Testes passando reduzem muito o risco, mas não substituem a revisão do PR.
