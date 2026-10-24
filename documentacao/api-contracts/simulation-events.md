# Contrato da API — Eventos e Gargalos da Simulação (S02)

> Complemento P2: [contratos operacionais v1.0.0 e validação](operational-data-v1.md). Eventos incluem `contractVersion`; a fórmula de descarga usa parâmetros externos e as entradas são validadas antes do cálculo/publicação.

> Status: **contrato mínimo implementado**, a validar com o S03 antes do merge.
> Base URL local: `http://localhost:3001`

| Parte | Itens do card | Situação |
|---|---|---|
| Eventos, SLA/risco e geração contínua (seções 1 a 3) | 1 a 4 | Implementado |
| Endpoints, frequência, estresse e dados para o dashboard (seções 4 a 7) | 5 a 7 | Implementado |
| Ingestão de telemetria e persistência (P3) | P3 | Implementado |

Como rodar e testar: [simulation-engine/backend_logitwin_2/README.md](../../simulation-engine/backend_logitwin_2/README.md).

A geração roda ao subir o backend e imprime cada evento no console (`SIMULATION_LOG=false` desliga). Os eventos `simulation.reset`, `gate.unavailable`, `gate.restored` e `queue.surge` e o cenário `stress` ocorrem quando acionados pelos endpoints da seção 4.

## 1. Visão geral

O motor de simulação gera eventos contínuos de movimentação de cargas nos gates do pátio, mantém uma fila por gate e calcula o risco de SLA a cada evento. Tudo roda localmente, sem SAP real nem infraestrutura externa.

**Mapeamento com os dados SAP (`data.json`)**

| Conceito na simulação | Origem SAP | Observação |
|---|---|---|
| `gateId` (doca) | `VBAK-VSTEL` | GATE_01 a GATE_05 |
| `orderId` | `VBAK-VBELN` | Número do pedido |
| `deliveryId` | `LIPS-VBELN_DELIVERY` | "Número da Entrega" no painel |
| `containerId` | `VEKP-EXIDV` | `null` quando a entrega não tem container |
| `unitId` | `LIPS-WERKS` | Unidade/planta da entrega |
| `weight` / `weightUnit` | `LIPS-LFIMG` / `LIPS-MEINS` | Toneladas (`TO`) |

**Modelo:** a cada *tick* (intervalo configurável) pode chegar uma carga a um gate (`visitId` identifica a visita). Cada gate carrega uma carga por vez, em ordem de chegada. O tempo de carregamento é `10 min + 0,8 min × peso (t)`. Cada tick representa `tickMinutes` minutos simulados.

## 2. Evento

### Campos

| Campo | Tipo | Nulo | Descrição |
|---|---|---|---|
| `contractVersion` | string | não | Versão do contrato: `1.0.0` |
| `eventId` | string | não | `EVT-000123` na simulação; na telemetria, o ID externo informado |
| `sequence` | inteiro | não | Crescente a partir de 1; reinicia no reset. Serve de cursor e de `id` no SSE |
| `eventType` | string | não | Ver tabela de tipos |
| `occurredAt` | ISO 8601 UTC | não | Instante do tick que gerou o fato |
| `emittedAt` | ISO 8601 UTC | não | Instante em que o motor publicou o evento (base da medição de latência) |
| `gateId` | string | só em `simulation.reset` | Gate (doca) do evento |
| `visitId` | string | em eventos do gate | `VIS-000045` |
| `unitId` | string | em eventos do gate | Unidade da entrega |
| `orderId` | string | em eventos do gate | Pedido |
| `deliveryId` | string | em eventos do gate | Entrega |
| `containerId` | string | sim | Container da entrega, se houver |
| `material` | string | em eventos do gate | Material |
| `weight` | número | em eventos do gate | Peso da entrega |
| `weightUnit` | string | em eventos do gate | `TO` |
| `queueSize` | inteiro | só em `simulation.reset` | Cargas na fila do gate **após** o evento |
| `waitMinutes` | inteiro | em eventos do gate | Minutos simulados de espera na fila (0 na chegada) |
| `riskLevel` | `low` \| `medium` \| `high` | só em `simulation.reset` | Risco do gate após o evento |
| `riskScore` | inteiro | só em `simulation.reset` | % do SLA consumido (pode passar de 100) |
| `scenario` | `normal` \| `stress` \| `telemetry` | não | `stress` quando o evento é acionado por estresse; `telemetry` quando vem de `POST /events/telemetry` |
| `details` | objeto | sim | Dados extras do tipo de evento |

"Eventos do gate" = `gate.unavailable`, `gate.restored` e `queue.surge`. Eles e o `simulation.reset` não têm dados de visita/carga (campos nulos).

> **Blocos P3 (aditivos):** os eventos gerados pela P3 também carregam:
> - `timestamps`: `{ occurredAt, ingestedAt, emittedAt }`
> - `eventData`: dados estruturados do evento
> - `processingResult`: fila, espera, risco, status do gate e `processedSuccessfully`
>
> Os campos planos do P2 continuam existindo e não foram substituídos.

### Tipos

| `eventType` | Quando ocorre | `details` |
|---|---|---|
| `simulation.reset` | Após `POST /simulation/reset` | `{ "seed": 42 }` |
| `gate.arrival` | Carga chega e entra na fila do gate | — |
| `gate.loading_started` | Gate começa a carregar a carga | — |
| `gate.loading_finished` | Carregamento termina e a carga sai | — |
| `gate.unavailable` | Gate fica indisponível (estresse) | `{ "durationTicks": 20 }` |
| `gate.restored` | Gate volta a operar | — |
| `queue.surge` | Pico de fila injetado (estresse) | `{ "injectedCount": 8 }` |
| `telemetry.ingested` | Evento genérico recebido pela ingestão P3 | payload de telemetria |

### Exemplo

```json
{
  "contractVersion": "1.0.0",
  "eventId": "EVT-000025",
  "sequence": 25,
  "eventType": "gate.loading_started",
  "occurredAt": "2026-10-07T15:06:22.209Z",
  "emittedAt": "2026-10-07T15:06:22.209Z",
  "gateId": "GATE_03",
  "visitId": "VIS-000005",
  "unitId": "SUAPE_P6",
  "orderId": "0010023464",
  "deliveryId": "0080099971",
  "containerId": null,
  "material": "TITANIO_ESPONJA_GRAU_2",
  "weight": 5.8,
  "weightUnit": "TO",
  "queueSize": 9,
  "waitMinutes": 5,
  "riskLevel": "high",
  "riskScore": 150,
  "scenario": "stress",
  "details": null
}
```

> Exemplo do contrato P2. Os eventos gerados pelo backend a partir da P3 também incluem os blocos `timestamps`, `eventData` e `processingResult`.

## 3. SLA e cálculo de risco

SLA padrão (configurável): **espera máxima de 30 min** e **fila máxima de 6 cargas** por gate.

```
razaoEspera = esperaDaCargaMaisAntigaNaFila / slaWaitMinutes
razaoFila   = queueSize / maxQueueSize
razao       = max(razaoEspera, razaoFila)      // gate indisponível: razao >= 0,7
riskScore   = round(razao * 100)
```

| `riskLevel` | Regra | Cor no dashboard |
|---|---|---|
| `low` | razão < 0,7 | verde |
| `medium` | 0,7 ≤ razão ≤ 1 | amarelo |
| `high` | razão > 1 (SLA estourado) | vermelho |

Mesma lógica de cores do alerta por idade de pedido (7 dias amarelo, 30 dias vermelho).

## 4. Endpoints

### `POST /events/telemetry`

Recebe um evento externo de telemetria, valida, processa e persiste. Não usa SAP real.

```text
Content-Type: application/json

{
  "eventId": "EVT-TELEMETRY-0001",
  "eventType": "gate.arrival",
  "gateId": "GATE_02",
  "occurredAt": "2026-10-23T12:00:00.000Z",
  "details": { "source": "telemetria" }
}
```

Resposta `201`:

```json
{
  "message": "Evento de telemetria recebido com sucesso",
  "event": { "...": "evento" }
}
```

Resposta `200` para duplicata:

```json
{
  "message": "Evento duplicado ignorado (idempotente)",
  "event": { "...": "evento existente" }
}
```

- `eventId` é a chave de idempotência, inclusive após reset/reinício.
- `eventType` deve ser um dos tipos conhecidos; `telemetry.ingested` também é aceito.
- `gateId` é obrigatório.
- `occurredAt` é opcional; sem ele, usa o horário da ingestão.
- O evento é ordenado por `occurredAt`.
- O evento é persistido em `data/telemetry_events.json`.

Erros de validação retornam `400` com `{ "error": "...", "details": [...] }`.

### `GET /events`
Lista eventos recentes (buffer de 2000). Resposta no formato `{ "value": [...] }`, estilo OData.

| Query | Padrão | Descrição |
|---|---|---|
| `limit` | 50 | 1 a 200 |
| `after` | 0 | Cursor: devolve eventos com `sequence` maior, do mais antigo ao mais novo. Sem cursor, devolve os `limit` mais recentes |
| `gateId` | — | Filtra por gate |
| `eventType` | — | Filtra por tipo |

```json
{ "value": [ { "...": "evento" } ], "count": 3, "nextAfter": 27 }
```

Para polling sem perder eventos, use `after=<nextAfter anterior>`. Se o cursor ficar maior que a sequência atual (após reset ou reinício do servidor), a API trata como sem cursor.

`GET /events` lê o buffer em memória (`state.events`), que é limpo no reset. O arquivo `data/telemetry_events.json` é o histórico persistido e **não** é carregado nesse buffer. Não há endpoint de histórico/replay nesta entrega.

### `GET /events/stream` (SSE)
Stream em tempo real. Cada evento chega como mensagem `data:` com o JSON do evento e `id:` igual a `sequence`.

- `replay` (0 a 200, padrão 20): quantos eventos recentes enviar ao conectar
- `gateId` e `eventType`: mesmos filtros do `GET /events`
- Reconexão: o navegador envia `Last-Event-ID` e o servidor reenvia o que foi perdido (até 200)
- Heartbeat (`: heartbeat`) a cada 15 s

```js
const stream = new EventSource("http://localhost:3001/events/stream?replay=10");
stream.onmessage = (msg) => {
  const event = JSON.parse(msg.data);
  const latencyMs = Date.now() - Date.parse(event.emittedAt);
};
```

### `GET /simulation/gates`
Situação atual de cada gate para o dashboard.

```json
{
  "generatedAt": "2026-10-07T15:06:30.000Z",
  "tick": 40,
  "running": true,
  "gates": [
    {
      "gateId": "GATE_01",
      "status": "available",
      "unavailableTicksLeft": 0,
      "queueSize": 2,
      "longestWaitMinutes": 10,
      "loadingDeliveryId": "0080099887",
      "riskLevel": "low",
      "riskScore": 33
    }
  ]
}
```

### `GET /simulation/config` e `PUT /simulation/config`
`PUT` aceita qualquer subconjunto dos campos abaixo e aplica na hora (exceto `seed`, que vale a partir do próximo reset).

| Campo | Padrão | Limites | Descrição |
|---|---|---|---|
| `running` | `true` | boolean | Pausa e retoma a geração |
| `frequencyMs` | 1000 | 250 a 60000 | Intervalo entre ticks |
| `tickMinutes` | 5 | 1 a 60 | Minutos simulados por tick |
| `arrivalProbability` | 0.3 | 0 a 1 | Chance de chegada de carga por tick |
| `slaWaitMinutes` | 30 | 1 a 1440 | SLA de espera na fila |
| `maxQueueSize` | 6 | 1 a 100 | Fila máxima do SLA |
| `seed` | 42 | 0 a 4294967295 | Semente da simulação |

### `POST /simulation/stress`
Aciona um cenário de estresse.

```json
{ "type": "queue_surge", "gateId": "GATE_02", "size": 8 }
```
```json
{ "type": "dock_down", "gateId": "GATE_02", "durationTicks": 20 }
```

| `type` | Parâmetros | Efeito |
|---|---|---|
| `queue_surge` | `gateId`, `size` (1 a 50, padrão 8) | Injeta `size` chegadas de uma vez no gate |
| `dock_down` | `gateId`, `durationTicks` (1 a 1000, padrão 20) | Gate para de carregar até passarem `durationTicks` ticks |

### `POST /simulation/reset`
Zera filas e eventos e reinicia a partir da `seed`. Retorna `{ "seed": 42, "tick": 0, "sequence": 1 }`.

## 5. Reprodutibilidade

A simulação depende só da `seed` e da contagem de ticks. Com a mesma `seed` e o mesmo estresse acionado no mesmo tick, a sequência de eventos é idêntica (só os horários mudam).

Como o tick avança sozinho, a forma garantida de repetir um cenário é pausar, resetar, acionar o estresse e retomar:

```bash
curl -X PUT  localhost:3001/simulation/config -H "Content-Type: application/json" -d '{"running":false}'
curl -X POST localhost:3001/simulation/reset
curl -X POST localhost:3001/simulation/stress -H "Content-Type: application/json" -d '{"type":"queue_surge","gateId":"GATE_02","size":8}'
curl -X POST localhost:3001/simulation/stress -H "Content-Type: application/json" -d '{"type":"dock_down","gateId":"GATE_01","durationTicks":20}'
curl -X PUT  localhost:3001/simulation/config -H "Content-Type: application/json" -d '{"running":true}'
```

## 6. Medição de latência (dashboard)

- Latência de transporte: `horaDeRecebimento − emittedAt`
- Idade do dado: `horaDeRecebimento − occurredAt`

Os dois relógios (servidor e navegador) precisam estar sincronizados; em `localhost` já estão.

O dashboard (S03) mede o caso crítico de ponta a ponta: do `emittedAt` de um evento que gera aviso crítico (`gate.unavailable`, `queue.surge` ou risco que passa a `high`) até o aviso pintado na tela. A meta é ficar abaixo de 2 s. O resultado (último, média e pior) aparece no card "Evento crítico → alerta na tela" e cada medição sai no console do navegador como `[latência] EVT-… alerta visível em X ms`. Eventos do replay e os recebidos com a aba em segundo plano não entram na conta. Medido em localhost: de 22 a 37 ms, com transporte de 1 a 2 ms.

## 7. Erros

Respostas de erro seguem o formato `{ "error": "mensagem", "details": ["..."] }` (`details` é opcional).

| Status | Quando |
|---|---|
| 400 | Parâmetro, corpo ou JSON inválido |
| 404 | Rota inexistente |
| 409 | `dock_down` em gate que já está indisponível |
| 500 | Erro interno |
