# Simulation Engine (S02)

Motor local que gera eventos contínuos de movimentação de cargas nos gates, mantém a fila de cada gate e calcula o risco de SLA. Não usa SAP real nem dependência externa além de `express` e `cors`.

Contrato completo (campos, tipos de evento, endpoints, SLA): [documentacao/api-contracts/simulation-events.md](../../documentacao/api-contracts/simulation-events.md)

## Status do S02

| Item do card | Situação | Onde |
|---|---|---|
| 1. Eventos, entidades, horários, unidades e campos obrigatórios | Feito | Contrato (seções 1 e 2) e `EVENT_TYPES` |
| 2. SLA e cálculo mínimo de risco | Feito | `services/riskService.js` |
| 3. Documentar schemas, exemplos e endpoints | Feito | `documentacao/api-contracts/` |
| 4. Geração contínua local | Feito | `services/simulationService.js` |
| 5. Endpoint ou stream JSON com frequência configurável | Feito | `routes/events.js`, `routes/simulation.js` e `simulationService.js` (`getConfig`, `updateConfig`, `listEvents`) |
| 6. Acionar aumento de fila ou indisponibilidade de doca | Feito | `simulationService.js` (`triggerStress`, `resetSimulation`) e `routes/simulation.js` |
| 7. Expor dados e horários ao dashboard e à medição de latência | **Pendente** | Ver "Itens pendentes" |

## Rodando

```bash
cd simulation-engine/backend_logitwin_2
npm install
npm start
```

Cada evento é impresso no console, por exemplo `[simulation] EVT-000001 gate.arrival gate=GATE_02 entrega=0080099944 fila=1 risco=low`. O primeiro aparece em uns 5 segundos. Para silenciar: `SIMULATION_LOG=false` (PowerShell: `$env:SIMULATION_LOG="false"; npm start`).

## Como funciona

- Um **tick** é um passo da simulação (padrão: a cada 1 s). A cada tick: gates indisponíveis são restaurados quando chega a hora, pode chegar uma carga (30% de chance) e cada gate avança.
- **Gate (doca)** vem de `VBAK-VSTEL` (GATE_01 a GATE_05). Cada gate tem fila FIFO e carrega uma carga por vez: 10 min + 0,8 min por tonelada, em minutos simulados (5 min por tick).
- Cada passo relevante vira um **evento**, guardado num buffer de 500 e entregue aos assinantes.
- O **risco** é calculado a cada evento por `classifyRisk` (contrato, seção 3).
- **Determinismo:** a lógica depende só da seed (padrão 42) e da contagem de ticks. Dentro do tick, use `state.random()` e nunca `Math.random()` ou `Date.now()`.

Arquivos:

- `services/riskService.js`: SLA padrão e `classifyRisk`
- `services/simulationService.js`: catálogo de cargas (SAP), estado, tick, eventos e timer
- `server.js`: chama `startSimulation()` ao subir

## O que já existe no `simulationService.js` para a próxima parte

O estado é privado do módulo. As funções novas entram **neste arquivo** e são exportadas no final.

- `config`: objeto mutável (`running`, `frequencyMs`, `tickMinutes`, `arrivalProbability`, `slaWaitMinutes`, `maxQueueSize`, `seed`). `schedule()` relê `running` e `frequencyMs`.
- `state`: `tick`, `tickAt`, `sequence`, `events` (buffer) e `gates` (Map).
- Gate com `available` e `unavailableUntilTick`: `restoreGates()` já reativa o gate e emite `gate.restored`. Falta quem o derrube.
- `emit(tipo, gate, { visit, scenario, details })`, `registerArrival(gate, cargo, scenario)`, `pickRandomCargo(lista)`, `measureGate(gate)`, `createState(seed)`.
- `CARGO_CATALOG` (cargas do dump SAP) e `GATE_IDS`.
- Exports atuais: `startSimulation`, `stopSimulation`, `subscribe`, `EVENT_TYPES`, `GATE_IDS`.

## Itens pendentes

Siga o contrato: os formatos de resposta, limites e códigos de erro estão lá (seções 4 a 7).

### Item 5: endpoint ou stream com frequência configurável

No service:
- `getConfig()` devolve uma cópia do `config`
- `updateConfig(patch)` valida campos e limites (tabela da seção 4), lança erro 400 com `details` se inválido, faz `Object.assign(config, patch)` e chama `schedule()`. A `seed` só vale no próximo reset
- `listEvents({ after, limit, gateId, eventType })` filtra `state.events` e devolve `{ value, count, nextAfter }`. Com cursor, do mais antigo ao mais novo; sem cursor, os mais recentes. Se `after` for maior que `state.sequence`, trate como 0

Nas rotas:
- `routes/events.js`: `GET /events` e `GET /events/stream` (SSE: `Content-Type: text/event-stream`, `res.flushHeaders()`, `id: <sequence>` e `data: <json>`, `retry: 3000`, replay inicial ou `Last-Event-ID`, heartbeat de 15 s e limpeza do `subscribe` e do intervalo em `res.on("close")`; `req.on("close")` pode disparar logo após ler a requisição no Node atual)
- `routes/simulation.js`: `GET` e `PUT /simulation/config`

No `server.js`: `app.use(express.json())` logo após `cors()`, registrar `/events` e `/simulation`, listar os endpoints novos no `GET /` e adicionar no fim (depois do 404) um middleware de erro que responde `{ error, details? }` usando `err.status`.

Como validar:
- `GET /events?limit=5` retorna `{ value, count, nextAfter }`
- `PUT /simulation/config` com `{"frequencyMs":250}` faz o `tick` avançar ~8 vezes em 2 s; com `{"frequencyMs":10}` retorna 400
- `{"running":false}` congela o `tick`; `{"running":true}` retoma

### Item 6: acionar estresse de forma reproduzível

No service:
- `triggerStress({ type, gateId, size, durationTicks })`
  - `queue_surge`: `size` (1 a 50, padrão 8) chamadas de `registerArrival(gate, carga, "stress")`, sorteando a carga entre as do gate com `state.random()`; depois `emit(EVENT_TYPES.QUEUE_SURGE, gate, { scenario: "stress", details: { injectedCount } })`
  - `dock_down`: `durationTicks` (1 a 1000, padrão 20); erro 409 se o gate já estiver indisponível; `gate.available = false`, `gate.unavailableUntilTick = state.tick + durationTicks` e `emit(EVENT_TYPES.GATE_UNAVAILABLE, ...)` com `details: { durationTicks }`
  - Antes de emitir fora do tick, faça `state.tickAt = new Date()`; senão `occurredAt` sai com o horário do último tick
- `resetSimulation()`: `Object.assign(state, createState(config.seed))`, `emit(EVENT_TYPES.RESET, null, { details: { seed: config.seed } })` e `schedule()`

Nas rotas: `POST /simulation/stress` e `POST /simulation/reset`.

Como validar:
- `queue_surge` de 9 cargas num gate leva o gate a `riskLevel: "high"`
- `dock_down` deixa o gate em `medium` na hora e, passados os ticks, emite `gate.restored`
- Reprodutibilidade: pausar (`running:false`), `reset`, acionar o estresse e retomar. Repetindo duas vezes, os eventos (tipo, gate, `visitId`, `queueSize`, `waitMinutes`, `riskScore`) saem idênticos; só os horários mudam

### Item 7: expor dados e horários ao dashboard e à latência

- `getGatesSnapshot()` e `GET /simulation/gates`, no formato da seção 4: por gate, `status`, `unavailableTicksLeft`, `queueSize`, `longestWaitMinutes`, `loadingDeliveryId`, `riskLevel` e `riskScore` (use `measureGate` e `classifyRisk`)
- `occurredAt` e `emittedAt` já vão em todos os eventos; a fórmula de latência está na seção 6 do contrato
- Se o front consumir via rota proxy do Next, lembre que SSE precisa de streaming; o mais simples é o navegador conectar direto em `http://localhost:3001/events/stream` (CORS já liberado)

## Para entregar a próxima parte

1. Espere a parte 1 ser mesclada na `principal` e atualize: `git checkout principal` e `git pull origin principal`. Se começar antes, haverá conflito em `server.js` e `simulationService.js`
2. Branch no padrão do [CONTRIBUTING.md](../../CONTRIBUTING.md), por exemplo `feature/s02-endpoints-e-estresse`
3. Rode back e front antes do commit
4. Atualize a tabela de status deste README e a do contrato, marcando os itens feitos
5. PR como Draft, revisão de outra pessoa do squad e instrutor ou mentor marcado se o contrato mudar

## Convenções

- CommonJS, identificadores em inglês, mensagens de erro em português
- Sem dependência nova sem combinar com o squad
- Mudou formato de evento ou endpoint? Avise o S03 e atualize `simulation-events.md` no mesmo PR
