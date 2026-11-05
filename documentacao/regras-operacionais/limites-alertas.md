# P1 — Limites dos alertas

Item 5 do card P1: fixar limites de persistência de picos, falsos positivos, confiança, dados mínimos e eventos extremos.
> Status: **validado** (retorno do cliente em 16/10/2026).

Base: casos de borda da entrega 1.0 e US3/US4 da entrega 2.0, que deixaram os valores em aberto ("X minutos", "X desvios-padrão").

Todos os tempos são em **minutos de operação** (minutos simulados). Na simulação padrão, 1 tick = 5 min. SLAs conforme a [definição dos SLAs](sla-definicoes.md).

## Resumo

| Limite | Valor proposto | Origem |
|---|---|---|
| Persistência mínima de um pico | 10 min (2 ticks) | US3 |
| Taxa máxima de falsos positivos | 20% | US3 |
| Taxa máxima de falsos negativos | 10% | H2, tarefa 9 |
| Confiança mínima para alertar | 0,5 | US1, casos de borda |
| Telemetria mínima por gate | stream de eventos conectado (a calibrar) | US1, casos de borda |
| Histórico mínimo por gate | 30 visitas concluídas | US1 |
| Evento extremo | fila > média + 3 desvios-padrão, 2 ou mais gates indisponíveis, ou telemetria perdida por mais de 15 min (a calibrar) | US4 |

## 1. Persistência de picos

- Um alerta de risco só é emitido se a condição se mantiver por **10 min (2 ticks seguidos)**.
- Exceção: `gate.unavailable` não é pico, então alerta na hora.
- Um alerta aberto por **gate + causa**. Um novo só sai se o nível subir ou depois que o anterior for fechado.

Por quê: o caso de borda "comboio que se dissolve rápido" (entrega 1.0). 10 min é o menor intervalo que ignora um único tick atípico.

Como testar (teste unitário): alimentar a regra com a sequência de risco [alto, baixo] e conferir que não sai alerta; com [alto, alto], conferir que o alerta sai no segundo tick. Para a exceção: `dock_down` num gate e conferir que o alerta sai na hora, sem esperar 2 ticks.

> A persistência vale só para o alerta preditivo (H2 completo). Eventos críticos (`queue.surge`, `gate.unavailable`) alertam na hora (entrega inicial, < 2 s).

## 2. Falsos positivos e falsos negativos
Falso negativo e antecedência valem **somente para o SLA-2** ((90 min, padrão do MVP)). No SLA-1 (30 min) não dá para alertar 30 min antes. O falso positivo vale para os dois.

| Métrica | Definição | Meta inicial |
|---|---|---|
| Falso positivo | Alerta emitido e o SLA (SLA-1 ou SLA-2, conforme o alerta) **não** estourou até o horário previsto + 15 min | ≤ 20% dos alertas |
| Falso negativo | SLA-2 estourou sem alerta emitido pelo menos 30 min antes | ≤ 10% dos estouros |
| Antecedência média | Média de (estouro real − hora do alerta), somente SLA-2 | Entre 30 e 45 min |

As metas são do MVP. Se a taxa passar do limite, ajusta-se a persistência (seção 1) antes de mexer no modelo.

## 3. Confiança

A confiança vai de 0 a 1 e acompanha toda previsão e recomendação.

| Faixa | Comportamento |
|---|---|
| ≥ 0,75 (alta) | Alerta ou recomendação normal |
| 0,5 a 0,75 (média) | Alerta normal, com aviso de confiança média na tela |
| < 0,5 (baixa) | **Não** emite alerta automático; mostra "baixa confiabilidade" |

Fatores que reduzem a confiança: dado faltando na janela, último evento antigo, pouco histórico do gate e uso do fallback determinístico.

## 4. Dados mínimos

Para prever o risco de um gate, é preciso ter:

- Stream de eventos conectado. Gate sem evento não é falha: pode estar ocioso
- Campos obrigatórios presentes: `eventId`, `eventType`, `occurredAt`, `gateId`, `queueSize` e, nos eventos de carga, `deliveryId` e `weight`
- **30 visitas concluídas** no gate para usar a média histórica. Com menos, usa só a regra determinística do S02 e a confiança fica abaixo de 0,75

Faltou algum item: "previsão indisponível / baixa confiabilidade" e nenhum alerta falso (caso de borda "perda de telemetria").

## 5. Eventos extremos

A situação é tratada como **fora do modelo** quando acontece qualquer um destes:

- Fila de um gate acima da **média + 3 desvios-padrão** do histórico desse gate
- **2 ou mais gates** indisponíveis ao mesmo tempo
- **Telemetria perdida por mais de 15 min**, medida em tempo real (relógio do sistema), não em minutos simulados: quando o motor para, o tempo simulado também para. Indício de blecaute ou parada de sistema

O que o sistema faz:
1. Suspende as recomendações automáticas
2. Notifica a coordenadora (Mariana) para decisão humana
3. Registra o evento para retreino do modelo

Como testar: dois `dock_down` em gates diferentes ao mesmo tempo, ou para a telemetria perdida, parar o backend e conferir que o painel mostra "Desconectado" (o limite de 15 min deve ser configurável, para permitir um valor curto no teste)

## Calibração pendente

Os valores acima são o padrão do MVP e ficam em `config/riskParameters.json` ([implementação da P6](../api-contracts/risk-reference-v1.md)). Falta calibrá-los com uma rodada longa da simulação (seed fixa), medindo falsos positivos e negativos.
