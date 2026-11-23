# P9 — Avaliação versionada da IA: normal, falhas, picos, extremos e conflitos

Item 2 do card **P9 — Comparar cenários e avaliar versões da IA**. Transforma os cenários da [P7](avaliacao-p7.md) num **catálogo versionado** que cobre as cinco categorias, declara o que deve acontecer em cada cenário e grava cada avaliação no repositório.

> Status: **entregue para revisão do squad.** Todos os números vêm de dados **sintéticos** do simulador e descrevem o simulador, não a operação de Suape.

## Como rodar

```bash
cd simulation-engine/backend_logitwin_2
npm run evaluate:suite                       # resultado por categoria no terminal
npm run evaluate:suite -- --save             # grava documentacao/ia-sla/avaliacoes/<versão>.json
node scripts/evaluate-suite.js --json relatorio.json   # relatório completo em outro lugar
node --test tests/evaluation-suite.test.js   # os mesmos cenários como teste
```

O comando sai com código 1 se um cenário deixou de testar o que diz ou se a referência (autoridade sobre os alertas) falhou uma expectativa. Falha do modelo não reprova: ele roda só em paralelo.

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

Gravado em [`avaliacoes/p9-1.0.0.json`](avaliacoes/p9-1.0.0.json).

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

Suba `suiteVersion` (ex.: `p9-1.0.0` → `p9-1.1.0`) sempre que mudar um cenário, uma expectativa, `ticksPerScenario` ou incluir/remover cenários. Depois rode `npm run evaluate:suite -- --save` e versione o novo arquivo em `avaliacoes/`.

Avaliações de **versões diferentes do catálogo não são comparáveis** diretamente: os casos mudaram. A comparação de estratégias e versões ao longo do tempo é o item 3 do card.

Mudanças no código da IA (parâmetros, versão da referência ou do modelo) **não** sobem o catálogo: aparecem em `identity` (`parametersVersion`, `reference`, `model`) da avaliação gravada.

## Limites

- **Cobertura de extremo:** `QUEUE_OUTLIER` exige 30 visitas e 30 amostras por gate, mais do que uma rodada de 60 ticks produz. Continua coberto pelos testes de unidade da P6 (`risk-guards.test.js`), não pelo catálogo.
- **Falhas não cobertas:** fonte com erro (`SOURCE_ERROR`) e pausa pedida pelo operador (`SOURCE_PAUSED`) não são simuladas pelo relógio; seguem nos testes da P6.
- **"Conflitos"** foi definido nesta entrega (proposta acima) e precisa de validação do squad.
- Dados sintéticos, seed fixa e rodadas curtas, como na P7.
