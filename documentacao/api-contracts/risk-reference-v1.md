# P6 — Referência de risco e proteções da IA

Contrato `1.0.0`. Implementa os limites validados em [limites-alertas.md](../regras-operacionais/limites-alertas.md) e os SLAs de [sla-definicoes.md](../regras-operacionais/sla-definicoes.md). Os valores ficam em `simulation-engine/backend_logitwin_2/config/riskParameters.json`.

## 1. Referência de risco

`assessReference(input)` é uma função pura: mesma entrada e mesmos parâmetros produzem o mesmo resultado, sem relógio nem acaso. A entrada completa fica no registro, então qualquer resultado pode ser recalculado.

| Fator | Razão | Origem |
|---|---|---|
| `wait` | maior espera / `slaWaitMinutes` | S02, SLA-1 |
| `queue` | fila / `maxQueueSize` | S02, SLA-1 |
| `stay` | permanência projetada / `stayLimitMinutes` (90 min) | SLA-2 |
| `gate_unavailable` | 0,7 quando a doca está fora | S02 |

- `score` = pior razão × 100. `level`: `low` (< 0,7), `medium` (0,7 a 1) e `high` (> 1), como no S02.
- **Permanência projetada:** o tempo já decorrido mais o restante, considerando a carga em operação e a próxima da fila. Usa a fórmula de descarga do SLA-2.
- **Telemetria:** não muda o `score`. Fonte antiga reduz a confiança; pausada, com erro ou perdida torna a previsão indisponível.

## 2. Confiança e dados insuficientes

A confiança começa em 1 e perde pontos por fator: histórico abaixo de 30 visitas (0,3), telemetria antiga (0,3), permanência incalculável (0,2) e uso do fallback (0,1).

| `status` | Quando | `score` | Alerta automático | `notice` |
|---|---|---|---|---|
| `available` | confiança ≥ 0,75 | sim | sim | `null` |
| `available` | confiança de 0,5 a 0,75 | sim | sim | Confiança média |
| `low_confidence` | confiança < 0,5 | sim | não | Baixa confiabilidade |
| `unavailable` | medida inválida ou fonte pausada, com erro ou perdida | `null` | não | Previsão indisponível |

`confidence.reasons` traz os códigos: `INSUFFICIENT_HISTORY`, `STALE_TELEMETRY`, `MISSING_STAY_DATA`, `FALLBACK_STRATEGY`, `SOURCE_PAUSED`, `SOURCE_ERROR`, `TELEMETRY_LOST`, `TELEMETRY_UNKNOWN` e `INVALID_MEASURES`.

## 3. Alertas

- Um alerta por gate + causa (`wait`, `queue`, `stay`, `gate_unavailable`).
- **Abertura:** a condição precisa persistir por 10 min, e nunca menos de 2 ticks. `[alto, baixo]` não alerta; `[alto, alto]` alerta no segundo tick.
- **Repetição:** enquanto o alerta está aberto, só há novo aviso (`alert.escalated`) se o nível subir.
- **Fechamento:** exige a mesma persistência. Uma leitura baixa isolada não fecha o alerta. A doca que volta fecha `gate_unavailable` no tick seguinte.
- **Exceção:** `queue.surge` e `gate.unavailable` do motor alertam na hora (`trigger: critical_event`). Telemetria genérica com esses tipos não abre alerta, porque não movimenta a operação (P4).

## 4. Cenário extremo

A situação fica fora do modelo com qualquer uma destas causas:

| Código | Condição |
|---|---|
| `QUEUE_OUTLIER` | fila > média + 3 desvios-padrão do gate (exige 30 visitas e 30 amostras) e acima do SLA de fila |
| `MULTIPLE_GATES_UNAVAILABLE` | 2 ou mais gates indisponíveis |
| `TELEMETRY_LOST` | motor ligado e sem tick por 15 min em tempo real; a pausa pedida pelo operador não conta |

Com o cenário ativo:

1. `GET /containers/suggestions` deixa de gerar candidatos: `status: suspended_extreme_scenario`, `bestMatch: null`.
2. A coordenação é notificada pelo SSE (`extreme.opened`) e `humanDecision.status` fica `pending`.
3. O episódio e suas entradas vão para o registro.

A decisão humana fica registrada, mas não libera as sugestões. A suspensão termina quando as condições deixam de existir.

## 5. Adaptador de estratégia

Toda estratégia (a referência ou um modelo de IA) implementa:

```js
{ strategyId, strategyVersion, assess(input, { signal }) } // retorno síncrono ou Promise
```

Saída exigida:

```json
{ "contractVersion": "1.0.0", "strategyId": "exemplo", "strategyVersion": "1.0.0", "status": "available", "score": 80, "level": "medium", "confidence": 0.8, "reasons": ["fila crescente"] }
```

`runStrategy` aplica o timeout (1,5 s por padrão, com `signal` abortado), valida a saída e confere estratégia e versão. Só os campos do contrato são mantidos. Em caso de falha, usa a referência com o motivo em `fallback.reason`: `timeout`, `adapter_error`, `invalid_output` ou `strategy_mismatch`.

A referência é a autoridade sobre alertas e suspensão. Uma estratégia externa roda só em paralelo (`setShadowAdapter`), para comparação, e sua falha não afeta o tick. **Nenhum modelo externo está conectado nesta entrega.**

## 6. Registro e comparação

`GET /risk/decisions` aceita `kind`, `gateId`, `sessionId` e `limit`. Tipos de registro:

| `kind` | Conteúdo |
|---|---|
| `assessment` | Entrada e resultado, gravados quando status, nível, faixa de confiança ou causa mudam |
| `shadow` | Resultado da estratégia externa, ligado à avaliação por `decisionRecordId` |
| `alert` | Abertura, escalonamento e fechamento |
| `alert_outcome` | `confirmed` ou `false_positive` |
| `breach` | Estouro de SLA, antecedência do alerta e `falseNegative` |
| `visit_outcome` | Espera e permanência reais de cada visita |
| `extreme` | Abertura, mudança e fechamento do episódio |
| `human_decision` | Quem decidiu, o quê e quando |

`GET /risk/comparison` resume por estratégia (avaliações, fallbacks, concordância com a referência e latência) e por desfecho, comparando com as metas:

- **Falso positivo:** alerta preditivo fechado sem estouro de SLA no gate, passados 15 min do fechamento. Meta ≤ 20%. O registro continua usando o fechamento. A referência já calcula o horário previsto de estouro (seção 8), mas avaliar o falso positivo por esse horário fica para o H2.
- **Falso negativo:** SLA-2 estourado sem alerta aberto pelo menos 30 min antes. Meta ≤ 10%.
- **Antecedência média:** meta de 30 a 45 min, somente SLA-2.

A retenção é de 2000 registros; `log.droppedRecords` informa o descarte. Arquivo corrompido é preservado, e o registro segue em memória (`mode: degraded`).

## 7. Limites desta entrega

- Sem alerta de antecedência dedicado de 30 a 45 min nem reconhecimento de alertas: esses itens pertencem ao H2.
- O painel de sugestões mostra a suspensão; o painel **Proteções da IA** mostra a referência por doca, os alertas abertos e o formulário de decisão humana. A decisão continua disponível também pela API e pelo SSE.
- A decisão humana fica registrada, mas não libera as sugestões: a suspensão termina quando as condições do cenário extremo deixam de existir.
- Decisão humana com identidade declarada, sem autenticação, como na P5.
- Limites ainda sem calibração em rodada longa.

## 8. Previsão de estouro e referência às entradas (P7)

Estratégia `deterministic-reference` na versão `1.1.0`. O `contractVersion` continua `1.0.0`, porque os campos abaixo são aditivos e o adaptador (seção 5) segue com a mesma saída. A previsão não altera `score`, `level`, `primaryCause`, `status`, `confidence` nem `alertAllowed`.

### `prediction` (SLA-2, permanência)

| Campo | Conteúdo |
|---|---|
| `slaId` | Sempre `SLA-2`. A antecedência de 30 a 45 min só vale para ele. |
| `breachPredicted` | `true` se a permanência projetada passa do prazo (`stayLimitMinutes`), `false` se não, `null` sem dado de permanência |
| `minutesToBreach` | Prazo menos o tempo já decorrido da visita que define a projeção, nunca abaixo de 0. É a antecedência em minutos de operação. |
| `predictedBreachTick` | `tick` atual mais `minutesToBreach` arredondado para cima em ticks |
| `predictedBreachAt` | Data em UTC, só quando a entrada traz `operationClock` (ISO). Sem ele, `null`. A função não lê o relógio. |
| `leadWindow` | `in_window` (30 a 45 min), `too_early` (acima de 45) ou `too_late` (abaixo de 30, inclusive prazo já estourado). Metas em `evaluation.targets`. |

Quando faltam dados (`projectedStayElapsedMinutes` ausente, permanência incalculável ou previsão indisponível), os campos de horário ficam `null`. Nenhum horário é inventado.

A entrada ganha o campo `measures.projectedStayElapsedMinutes`: o tempo já decorrido da visita que define `projectedStayMinutes`. O motor o preenche.

### `inputRef` e `lastAssessmentRecordId`

- `inputRef` = `{ algorithm: "sha256-canonical-json", hash }`. O hash é do JSON da entrada com as chaves ordenadas, então a mesma entrada gera o mesmo hash, inclusive após serializar. Quem tem a entrada gravada em `GET /risk/decisions` recalcula `assessReference` e confere o `inputRef`.
- `lastAssessmentRecordId` (só em `GET /risk/state`, por gate) traz o `recordId` do último registro `assessment` do gate. O registro só é gravado quando status, nível, faixa de confiança ou causa mudam, então ele pode ser anterior ao tick atual. O `inputRef` do resultado atual diz se a entrada mudou desde então.

### Limites

- Sem relógio de operação, o horário previsto fica em ticks e minutos. A simulação usa minutos simulados (1 tick = 5 min) e os horários dos eventos são de relógio real.
- O alerta de antecedência de 30 a 45 min continua pertencendo ao H2: aqui a referência só informa a janela.
