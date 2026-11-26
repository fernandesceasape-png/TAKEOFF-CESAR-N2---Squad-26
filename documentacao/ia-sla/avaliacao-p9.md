# P9 — Avaliação versionada da IA: cenários, comparação e regressão

Itens 2 e 3 do card **P9 — Comparar cenários e avaliar versões da IA**:

- **Item 2:** transforma os cenários da [P7](avaliacao-p7.md) num **catálogo versionado** que cobre fluxo normal, falhas, picos, extremos e conflitos, declara o que deve acontecer em cada cenário e grava cada avaliação no repositório.
- **Item 3:** compara modelo e referência **nos mesmos casos**, guarda as métricas de cada versão num **histórico** e **detecta regressão** quando uma versão nova piora.

> Status: **entregue para revisão do squad.** Todos os números vêm de dados **sintéticos** do simulador e descrevem o simulador, não a operação de Suape.
>
> Este documento também cobre a governança de promoção/recalibração, prompts e revisão/rollback (itens 3, 4 e 5 do recorte de revisão), nas seções “Portão de promoção/recalibração”, “Prompts versionados” e “Gatilhos de revisão e rollback”.

## Como rodar

```bash
cd simulation-engine/backend_logitwin_2
npm run evaluate:suite                       # resultado por categoria no terminal
npm run evaluate:suite -- --check            # compara com a última versão gravada; sai com 1 se piorou ou se não houver base
npm run evaluate:suite -- --save             # grava o relatório e atualiza o histórico; só grava avaliação válida e sem regressão
npm run evaluate:suite -- --history          # métricas de cada versão registrada
node scripts/evaluate-suite.js --json relatorio.json   # relatório completo em outro lugar
node --test tests/evaluation-suite.test.js tests/evaluation-history.test.js
```

O comando sai com código 1 se um cenário deixou de testar o que diz ou se a referência (autoridade sobre os alertas) falhou uma expectativa. Com `--check`, também sai com 1 se não houver base para comparar (a menos que `--save` esteja criando a primeira) ou se alguma estratégia piorou. Com `--save`, não grava se a avaliação não for válida ou se houver regressão. Uma expectativa que o modelo não cumpre não reprova, porque ele roda só em paralelo; já a **piora** do modelo entre versões reprova, porque é regressão.

A avaliação roda num processo próprio, como a da P7: ela para, reseta e reconfigura a simulação, então **não deve ser chamada dentro do servidor no ar**. Os cenários de conflito gravam telemetria; o comando usa um arquivo temporário e se recusa a gravar no `data/telemetry_events.json`.

## O catálogo

Arquivo: [`config/evaluationSuite.json`](../../simulation-engine/backend_logitwin_2/config/evaluationSuite.json). Versão atual: **`p9-1.0.0`**, 20 cenários de 60 ticks (5 h simuladas), seed fixa.

Cada cenário tem:

| Campo | Significado |
|---|---|
| `category` | `normal`, `falhas`, `picos`, `extremos` ou `conflitos` |
| `countsTowardTargets` | Se entra nas metas da P1 (FP ≤ 20%, FN ≤ 10%, antecedência de 30 a 45 min). Fica `false` onde **não alertar é o certo** (telemetria perdida ou atrasada, cenário extremo) e no limite conhecido da P7 |
| `steps` | Estresse do S02 (`queue_surge`, `dock_down`) ou telemetria da P3, no tick indicado |
| `faults` | Falha de telemetria (`telemetry_stale` ou `telemetry_lost`) num intervalo de ticks |
| `expect` | O que deve acontecer (abaixo) |
| `origin` | `P7` nos 7 cenários herdados, que são idênticos aos da P7 (um teste confere) |

### Expectativas

| Expectativa | Escopo | Confere |
|---|---|---|
| `sla2Breaches` | cenário | Quantos estouros do SLA-2 o motor produz. Se mudar, o cenário não testa mais o que diz |
| `extreme` | cenário | Se o cenário extremo da P6 abre |
| `telemetryObserved` | cenário | Se a falha de telemetria chegou ao monitor (`stale` ou `lost`) |
| `stepStatuses` | cenário | Resposta de cada passo (ex.: 409 da doca já parada, 400 da telemetria inválida) |
| `forecastAlerts` | estratégia | `none` (não alarmar) ou `some` |
| `allBreachesWarnedInWindow` | estratégia | Todo estouro avisado de 30 a 45 min antes |
| `noFalsePositives` | estratégia | Nenhum alerta sem estouro |
| `noForecastAlertDuringExtreme` | estratégia | Nenhum alerta de antecedência aberto enquanto o extremo dura |

As de **cenário** são fatos da rodada, iguais para as duas estratégias. As de **estratégia** descrevem uma IA correta e são conferidas na referência e no modelo.

### Categorias e cenários

| Categoria | Cenários | O que se espera |
|---|---|---|
| **Normal** | `controle-fila-curta` (P7), `normal-fluxo-seed-42`, `normal-fluxo-seed-99`, `normal-fluxo-baixo-seed-7` | Nenhum estouro e nenhum alerta |
| **Falhas** | `doca-fora-com-fila`, `doca-cai-em-operacao`, `controle-doca-volta-cedo`, `limite-doca-cai-tarde` (P7); `falha-telemetria-perdida`, `falha-telemetria-parada`, `falha-telemetria-recupera` | Doca fora: aviso na janela. Telemetria perdida ou atrasada: nenhum alerta automático (sem dado, a IA não chuta). Telemetria que volta: o aviso ainda sai na janela |
| **Picos** | `fila-acumulada`, `pico-com-fluxo-normal` (P7), `pico-duas-docas` | Todos os estouros avisados de 30 a 45 min antes, sem falso positivo |
| **Extremos** | `extremo-duas-docas-fora`, `extremo-tres-docas-com-fila` | O cenário extremo abre e nenhum alerta de antecedência novo sai enquanto ele dura; a coordenação decide (P6) |
| **Conflitos** | `conflito-doca-ja-parada`, `conflito-telemetria-contraditoria`, `conflito-telemetria-duplicada`, `conflito-telemetria-invalida` | Pedido de parada em doca já parada é recusado (409); telemetria contraditória não move a previsão; duplicada é ignorada; inválida é recusada (400) |

**Como as falhas de telemetria são simuladas.** A avaliação adianta o relógio com que consulta o monitor: 1 min sem tick deixa a telemetria `stale`; 20 min, com o motor ligado, deixam `lost`. É a mesma regra do monitor real (`describeTelemetry`); só o relógio é da avaliação.

## Resultado da versão `p9-1.0.0`

Gravado em [`avaliacoes/p9-1.0.0__deterministic-reference@1.2.0__stay-regression@1.0.0__p7-2026.11.0.json`](avaliacoes/p9-1.0.0__deterministic-reference@1.2.0__stay-regression@1.0.0__p7-2026.11.0.json).

| Categoria | Referência (`deterministic-reference@1.2.0`) | Modelo (`stay-regression@1.0.0`) |
|---|---|---|
| Normal | Sem estouro e sem alerta | Igual |
| Falhas | FP 0%, FN 0%, antecedência 40 min | FP 67%, FN 75%: erra quando a doca cai |
| Picos | FP 0%, FN 0%, antecedência 40 min | FP 0%, FN 0%, antecedência 40 min |
| Extremos | Suspende durante o extremo | Suspende durante o extremo |
| Conflitos | FP 0%, FN 0%, antecedência 40 min | FP 33%, FN 50%: erra no conflito de doca parada |
| **Total que conta para as metas** | **FP 0% (0/10), FN 0% (0/15), 40 min** | **FP 30% (3/10), FN 33% (5/15), 40 min** |

Expectativas: cenários 32 de 32, referência 28 de 28, modelo 22 de 28. As 6 falhas do modelo são `allBreachesWarnedInWindow` e `noFalsePositives` em `doca-fora-com-fila`, `doca-cai-em-operacao` e `conflito-doca-ja-parada`: ele não sabe que a doca está parada, como a P7 já mostrava.

### Como ler

- **As proteções ficam no monitor, não na estratégia.** Telemetria ruim e cenário extremo bloqueiam o alerta para qualquer estratégia (`alertAllowed` e suspensão da P6). Por isso o modelo também "passa" em falhas de telemetria e extremos: o mérito é do monitor.
- **A referência gera os próprios dados.** O simulador usa a mesma fórmula de descarga que ela; contra ele, ela é quase um limite superior (ver P7).
- **0% em 15 estouros não prova 10% na operação real.** Os números servem para comparar versões entre si, não para prometer meta ao cliente.

## Quando subir a versão do catálogo

Suba `suiteVersion` (ex.: `p9-1.0.0` → `p9-1.1.0`) sempre que mudar um cenário, uma expectativa, `ticksPerScenario` ou incluir/remover cenários. Depois rode `npm run evaluate:suite -- --save` e versione o novo relatório e o `historico.json`.

Avaliações de **versões diferentes do catálogo não são comparáveis** diretamente: os casos mudaram. O `--check` só compara avaliações do mesmo catálogo.

Mudanças no código da IA (parâmetros, versão da referência ou do modelo) **não** sobem o catálogo: aparecem em `identity` (`parametersVersion`, `reference`, `model`) da avaliação gravada.

## Item 3: modelo contra referência e métricas por versão

### Nos mesmos casos

Referência e modelo recebem **a mesma rodada** de cada cenário (mesma seed, mesmos passos, mesmos estouros reais) e passam pela mesma regra de alerta. O relatório traz `comparison`, com um veredito por cenário:

| Veredito | Critério, nesta ordem |
|---|---|
| `model_better` / `model_worse` | Menos / mais expectativas falhas; no empate, menos / mais falsos negativos (estouro sem aviso é o erro mais caro); no empate, menos / mais falsos positivos |
| `same` | Empate nos três |

Na versão atual: **modelo melhor em 0, igual em 14 e pior em 6** dos 20 cenários.

### Histórico por versão

`npm run evaluate:suite -- --save` grava:

- o relatório completo em `avaliacoes/<catálogo>__<referência>__<modelo>__<parâmetros>.json`, um arquivo por combinação de versões;
- uma linha em [`avaliacoes/historico.json`](avaliacoes/historico.json) com a identidade, as métricas de cada estratégia (total e por categoria), as expectativas que falharam e o resumo da comparação. Salvar de novo a mesma combinação substitui a linha, sem duplicar.

`--history` mostra a tabela por versão.

### Detecção de regressão

`--check` compara a avaliação atual com a **última do mesmo catálogo** no histórico, mesmo que as versões sejam iguais: números diferentes com as mesmas versões indicam código mudado sem subir a versão. Para cada estratégia, no total e por categoria:

| Piorou quando | Melhorou quando |
|---|---|
| Falsos negativos ou falsos positivos aumentam | Diminuem |
| A taxa de falso negativo ou de falso positivo aumenta | Diminui |
| `leadInWindowRate` cai | Sobe |
| A antecedência média ou uma taxa de FP/FN sai da meta da P1 | Volta para a meta |
| Uma expectativa que passava passa a falhar | Uma que falhava passa |

A saída diz **quais versões mudaram** e **onde** piorou. Exemplo real, com o modelo treinado só no cenário de fila de 8 cargas como "versão nova" (`stay-regression@1.1.0-teste`, não gravada):

```
versão mudou: model stay-regression@1.0.0 → stay-regression@1.1.0-teste
PIOROU   modelo / total / falseNegatives: 5 → 7
PIOROU   modelo / total / falsePositives: 3 → 4
PIOROU   modelo / picos / falseNegatives: 0 → 2
PIOROU   modelo / expectativa / pico-com-fluxo-normal:allBreachesWarnedInWindow: "ok" → "falhou"
```

**Portão no `npm test`.** O teste `evaluation-history.test.js` compara a avaliação atual com o histórico versionado e **falha se houver regressão**, na referência ou no modelo. Uma mudança que piora a IA sem querer não passa despercebida. Se a mudança for intencional e melhorar, rode `--save` e versione o histórico junto com o código. O `--save` só grava avaliação válida e sem regressão.

### Como promover uma estratégia com evidência

1. Mudar o código ou os parâmetros e **subir a versão** da estratégia (`strategyVersion`) ou dos parâmetros (`parametersVersion`).
2. `npm run evaluate:suite -- --check`: nenhuma regressão, e as melhorias listadas são a evidência.
3. `npm run evaluate:suite -- --save` e versionar o relatório e o `historico.json` no mesmo PR.
4. Rodar o portão de promoção antes de trocar a autoridade (abaixo).

### Portão de promoção/recalibração (item 3)

`services/promotionGateService.js` exige avaliação válida, identidade alinhada, comparação com o histórico, ausência de regressão e metas da P1 cumpridas. As metas padrão vêm de `config/riskParameters.json`; um conjunto de metas ausente ou inválido **bloqueia** em vez de liberar por omissão.

| Tipo | O que precisa passar |
|---|---|
| `model` | `verdict.modelPassed === true`, FP/FN/antecedência do modelo dentro da meta |
| `rules` / `parameters` | referência aprovada, FP/FN/antecedência da referência dentro da meta |
| `all` | referência e modelo aprovados e dentro da meta |

O `promotionService` lê o relatório salvo, compara com a última avaliação do mesmo catálogo e só executa uma aplicação programática via `applyPromotion` depois que o gate libera. A porta operacional é:

```bash
cd simulation-engine/backend_logitwin_2
npm run promote:check -- --report ../../documentacao/ia-sla/avaliacoes/<relatorio>.json --type model --target-model <modelo@versao>
npm run promote:check -- --report ../../documentacao/ia-sla/avaliacoes/<relatorio>.json --type parameters --target-parameters <parametersVersion> --record
```

O comando sai com código 1 quando bloqueia. `--record` grava a decisão em `data/promotions.json` (ignorado no git). A troca de autoridade continua manual e exige a aprovação do squad; o que muda é que ela agora tem uma evidência obrigatória e um registro.

O `npm test` inclui `promotion-flow.test.js`: ele exige uma avaliação salva para a versão atual de parâmetros/referência e confirma que o modelo atual (`stay-regression@1.0.0`) está bloqueado para promoção por falhar expectativas e metas.

### Prompts versionados e validação de schema/contexto (item 4)

O catálogo oficial fica em `config/prompts.json`, com `id@versão`, template, `contextSchema` e `outputSchema`. `services/llmPromptGovernanceService.js` valida o catálogo (semver, campos obrigatórios com tipo, variáveis do template e versões duplicadas) e renderiza o prompt. `npm run prompts:check` valida o catálogo.

`services/llmService.js` é o ponto único para uma chamada de LLM: ele resolve o prompt versionado, valida o contexto antes da chamada, chama `client.complete(...)` e valida a saída estruturada antes de devolver. Sem provedor configurado, a resposta é `available: false` e nenhum texto é inventado. O `promptRef` (`id@versão`) deve ser registrado junto da resposta. Detalhes: [prompts-llm.md](prompts-llm.md).

### Gatilhos de revisão e rollback (item 5)

`services/reviewPolicyService.js` classifica a versão atual em `continue`, `review` ou `rollback`. Ele reutiliza as metas do gate de promoção e o histórico versionado, mas não troca autoridade sozinho. A política completa está em [revisao-rollback.md](revisao-rollback.md).

| Situação | Resultado |
|---|---|
| referência autoritativa falha expectativa, meta ou regride, quando está no escopo (`rules`/`parameters`/`all`) | rollback |
| modelo em shadow falha expectativa, meta ou regride | revisão |
| modelo já promovido (`authoritativeRole: model`) falha ou regride | rollback |
| incidente crítico informado | rollback |
| evidência ausente, vencida (padrão: 30 dias) ou sem base de comparação | revisão |
| incidente warning ou revisão manual | revisão |

O destino do rollback é a **versão anterior elegível mais recente** do mesmo catálogo, com versão diferente no campo revertido, sem expectativas falhas e dentro das metas atuais. Se não houver essa versão, o serviço marca `NO_ROLLBACK_TARGET`, mantém a referência/fallback e escala para decisão humana.

```bash
npm run review:check -- --report ../../documentacao/ia-sla/avaliacoes/<relatorio>.json --type model
npm run review:check -- --report ../../documentacao/ia-sla/avaliacoes/<relatorio>.json --type rules
npm run review:check -- --report ../../documentacao/ia-sla/avaliacoes/<relatorio>.json --type model --authoritative-role model --incident critical --incident-note "falso negativo confirmado"
```

O comando sai com código `1` quando a revisão ou o rollback é necessário. Com o relatório atual, `model` exige revisão (FP 30%, FN 33%) e `rules` não exige ação.

## Limites

- **Cobertura de extremo:** `QUEUE_OUTLIER` exige 30 visitas e 30 amostras por gate, mais do que uma rodada de 60 ticks produz. Continua coberto pelos testes de unidade da P6 (`risk-guards.test.js`), não pelo catálogo.
- **Falhas não cobertas:** fonte com erro (`SOURCE_ERROR`) e pausa pedida pelo operador (`SOURCE_PAUSED`) não são simuladas pelo relógio; seguem nos testes da P6.
- **"Conflitos"** foi definido nesta entrega (proposta acima) e precisa de validação do squad.
- **LLM:** a governança de prompts e schemas está pronta, mas nenhum provedor está conectado. `llmService` responde `available: false` e não participa de alerta.
- **Rollback:** a política recomenda a versão anterior e aponta o destino, mas a troca de autoridade continua manual. Incidentes de produção ainda são entradas explícitas (`--incident`), não um feed automático.
- Dados sintéticos, seed fixa e rodadas curtas, como na P7.
- A regressão é detectada contra a **última** versão gravada. Uma piora gradual aparece a cada passo, desde que cada versão seja gravada.
- Com poucos estouros (15 nos cenários que contam), uma diferença de 1 já aparece como regressão. É proposital: com dados sintéticos e determinísticos, qualquer mudança no resultado precisa ser explicada.
