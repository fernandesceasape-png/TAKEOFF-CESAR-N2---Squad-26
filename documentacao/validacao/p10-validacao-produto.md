# P10 — Validação do produto completo

Roteiro e evidências dos **itens 1 a 3** do cartão P10 (fluxo, resiliência e métricas/acesso). O item 4 (README, API, execução, cenários, Next.js e sigla SLA) está no [README raiz](../../README.md) e no [README do backend](../../simulation-engine/backend_logitwin_2/README.md); os itens 5 e 6 (vínculos de evidências e revisão de afirmações) estão em [evidências de testes, métricas e custos](./evidencias-testes-metricas-custos.md). Tudo roda em instância própria, com arquivos temporários: `data/*.json` não é tocado.

## Como rodar

```bash
cd simulation-engine/backend_logitwin_2
npm run validate:p10                 # relatório completo (sobe uma instância própria)
npm run validate:p10 -- --strict     # lacunas de acesso também reprovam
npm run validate:p10 -- --json p10.json
node --test tests/p10-*.test.js      # as mesmas verificações como testes
```

Sai com código 1 se falhar fluxo, latência, qualidade (incluindo 100% dos estouros avisados na janela), segredos ou resiliência. As lacunas de acesso são listadas, não reprovam (a menos que use `--strict`).

## 1. Fluxo completo

Evento → validação → estado → previsão → alerta → recomendação → decisão, de ponta a ponta por HTTP (`services/p10FlowService.js`, `tests/p10-flow.test.js`).

| Etapa | O que prova |
| --- | --- |
| Evento | `POST /events/telemetry` aceito e idempotente por `eventId` |
| Validação | inconsistência vira ficha em `/data-issues` |
| Estado | `/operations/state` reflete o evento |
| Previsão | monitor de risco emite previsão de SLA-2 |
| Alerta | alerta `sla2_forecast` publicado em `/risk/state` e no SSE |
| Recomendação | `/recommendations` devolve opções ordenadas |
| Decisão | decisão registrada, recurso reservado, alerta respondido, desfecho `completed` |

O fluxo para na primeira etapa que falhar; as seguintes aparecem como puladas.

## 2. Falhas, reinício, reconstrução, capacidades e conflitos

`tests/p10-resilience.test.js` (13 testes): telemetria malformada (400), falha de disco (503), perda de telemetria suspendendo recomendações, **reinício lógico** (recarga de módulos no mesmo processo Node: decisão persiste, sessão nova), reconstrução com a mesma semente, contêiner acima da capacidade em quarentena, limite exato de capacidade, parâmetros fora da faixa (400) e conflitos 409 (versão defasada, transição inválida, mesmo recurso em duas decisões). `eventId` repetido com o mesmo conteúdo é idempotente e responde **200**, não 409.

**Limite:** não há teste com um processo de sistema operacional novo (`spawn`/`kill`). O “reinício” validado é a recarga de módulos; um reinício real de processo ainda não está coberto.

## 3. Qualidade, latência, acesso e segredos

### Latência (SLA-4, meta: pior caso < 2000 ms)

Medida de `emittedAt` até o recebimento no cliente SSE, 25 eventos críticos: média **2,2 ms**, p95 **6,0 ms** e pior caso **6,0 ms**. Rotas de leitura (30 amostras cada): p95 de **5,2 ms** (`/simulation/gates`) a **10,6 ms** (`/recommendations`); pior caso **36,4 ms**. Fonte: [`evidencias/p10-relatorio.json`](./evidencias/p10-relatorio.json). Os valores variam com o hardware e não incluem o tempo de pintura na tela.

### Qualidade (suíte P9, referência determinística)

| Métrica | Meta | Resultado |
| --- | --- | --- |
| Falso positivo | ≤ 20% | 0/10 = 0% |
| Falso negativo | ≤ 10% | 0/15 = 0% |
| Antecedência média | 30 a 45 min | 40 min |
| Estouros avisados na janela | 100% | 100% |

A referência determinística é a autoridade do alerta. O modelo `stay-regression@1.0.0` roda em *shadow* (30% de FP, 33% de FN e 67% na janela) e não decide nada. Dados sintéticos: descrevem o simulador, não a operação de Suape.

### Segredos

Varredura do repositório sem credenciais, `.gitignore` cobrindo `.env*` (só `.env.example` liberado) e nenhuma variável `NEXT_PUBLIC_` com nome de segredo.

### Acesso e origens: lacunas conhecidas

O MVP é local e sem login. As sondas (`services/p10AccessService.js`) confirmam o que já é protegido **nas rotas que elas exercitam**: origem externa recusada em `/recommendations` e `/data-issues`; Host local e `application/json` nas sondas de `/recommendations`; identidade exigida nas três ações humanas; erros sem vazamento; `no-store`. As demais rotas **não foram sondadas** para Host/tipo de conteúdo; isso é uma limitação da sonda, não uma proteção. Nada abaixo foi corrigido nesta entrega.

| Id | Severidade | Situação | Correção sugerida |
| --- | --- | --- | --- |
| `origem-simulation-config` | média | `PUT /simulation/config` aceita origem externa (200) | guarda de origem em todas as rotas de escrita |
| `origem-simulation-stress` | média | `POST /simulation/stress` não recusa origem externa | idem |
| `origem-simulation-reset` | média | `POST /simulation/reset` aceita origem externa (200) | idem |
| `origem-events-telemetry` | média | `POST /events/telemetry` não recusa origem externa | idem |
| `origem-risk-alert-feedback` | média | feedback de alerta não recusa origem externa | idem |
| `origem-risk-extreme-decision` | média | decisão de cenário extremo não recusa origem externa | idem |
| `cors-leitura` | média | `Access-Control-Allow-Origin: *` nas leituras | restringir o CORS a uma lista de origens por ambiente |
| `cors-preflight` | média | preflight de PUT libera qualquer origem | idem |
| `cabecalho-x-powered-by` | baixa | resposta anuncia `Express` | `app.disable('x-powered-by')` no `server.js` |
| `identidade-recomendacao` | média | decisão da P8 não registra quem decidiu | incluir `actor` na decisão, como nas demais ações humanas |
| `autenticacao-papeis` | média | sem autenticação nem papéis (Mariana, Leandro, Rafael) | antes de publicar: autenticar e limitar cada ação ao papel |

A contagem de 11 não inclui Host/tipo de conteúdo nas rotas não sondadas; a sonda atual não os verifica. O `--strict` reprova se qualquer lacuna listada permanecer.

Ao corrigir uma lacuna, a sonda passa a marcá-la como OK; remova a linha desta tabela (o teste `p10-access` exige que toda lacuna aberta esteja documentada aqui).
