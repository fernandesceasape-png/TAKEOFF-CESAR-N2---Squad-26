# Simulation Engine (S02)

Motor local que gera eventos contínuos de movimentação de cargas nos gates, mantém a fila de cada gate e calcula o risco de SLA. Não usa SAP real nem dependência externa além de `express` e `cors`. Os dados SAP (S/4HANA) são simulados por um dump JSON; as inconsistências desse dump são analisadas pela persona **SAP/AMS** (*Application Management Services*, sigla padrão do projeto; ver [glossário](../../documentacao/regras-operacionais/glossario-sap-ams.md)).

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
| 7. Expor dados e horários ao dashboard e à medição de latência | Feito | `simulationService.js` (`getGatesSnapshot`), `GET /simulation/gates` e `occurredAt`/`emittedAt` nos eventos |

## Rodando

```bash
cd simulation-engine/backend_logitwin_2
npm install
npm start
```

Cada evento é impresso no console, por exemplo `[simulation] EVT-000001 gate.arrival gate=GATE_02 entrega=0080099944 fila=1 risco=low`. O primeiro aparece em uns 5 segundos. Para silenciar: `SIMULATION_LOG=false` (PowerShell: `$env:SIMULATION_LOG="false"; npm start`).

`GET /` lista todos os endpoints disponíveis. A porta é fixa em `3001` e o backend não lê `.env`: variáveis opcionais (`SIMULATION_LOG`, `TELEMETRY_EVENTS_PATH`, `DATA_ISSUES_PATH`, `RECOMMENDATION_DECISIONS_FILE`) são definidas no shell. Use `npm ci` para instalar exatamente o `package-lock.json`. Requer Node.js 24.22.1 (série 24).

## Como funciona

- Um **tick** é um passo da simulação (padrão: a cada 1 s). A cada tick: gates indisponíveis são restaurados quando chega a hora, pode chegar uma carga (30% de chance) e cada gate avança.
- **Gate (doca)** vem de `VBAK-VSTEL` (GATE_01 a GATE_05). Cada gate tem fila FIFO e carrega uma carga por vez: 10 min + 0,8 min por tonelada, em minutos simulados (5 min por tick).
- Cada passo relevante vira um **evento**, guardado num buffer de 2000 e entregue aos assinantes (console e conexões SSE).
- O **risco** é calculado a cada evento por `classifyRisk` (contrato, seção 3). O snapshot de `/simulation/gates` usa a mesma função, então os dois nunca divergem.
- **Estresse** (`queue_surge`, `dock_down`) é acionado por `POST /simulation/stress` e roda fora do tick.
- **Determinismo:** a lógica depende só da seed (padrão 42) e da contagem de ticks. Dentro do tick, use `state.random()` e nunca `Math.random()` ou `Date.now()`.

Arquivos:

- `services/riskService.js`: SLA padrão e `classifyRisk`
- `services/simulationService.js`: catálogo de cargas (SAP), estado, tick, eventos, timer, configuração, estresse, reset e snapshot. O estado é privado do módulo; tudo que as rotas usam é exportado no final
- `routes/events.js`: `GET /events` (polling), `GET /events/stream` (SSE) e `POST /events/telemetry` (ingestão)
- `routes/simulation.js`: `GET /simulation/gates`, `GET`/`PUT /simulation/config`, `POST /simulation/stress` e `POST /simulation/reset`
- `server.js`: registra as rotas, o middleware de erro (`{ error, details? }`) e chama `startSimulation()` ao subir
- `services/storageService.js`: leitura, ordenação e gravação de `data/telemetry_events.json`
- `data/telemetry_events.json`: fixture e histórico persistido; não é o estado vivo da simulação
- `services/dataIssueService.js`: registro das inconsistências (P5), gravado em `data/data_issues.json`

## Endpoints

Formatos, limites e códigos de erro estão nos [contratos](../../documentacao/api-contracts/). A lista abaixo corresponde às rotas de `routes/*.js` e a `GET /`.

| Método | Rota | Uso |
|---|---|---|
| GET | `/events` | Eventos recentes; `?after=<nextAfter>` para polling sem perder eventos |
| GET | `/events/stream` | SSE em tempo real, com replay, `Last-Event-ID` e heartbeat de 15 s |
| POST | `/events/telemetry` | Recebe evento de telemetria, valida, processa e persiste no JSON; duplicata por `eventId` retorna `200` |
| GET | `/simulation/gates` | Situação atual de cada gate (status, fila, carga em carregamento, risco) |
| GET/PUT | `/simulation/config` | Lê ou altera frequência, SLA, seed; `{"running":false}` pausa |
| POST | `/simulation/stress` | `queue_surge` (pico de fila) ou `dock_down` (doca indisponível) |
| POST | `/simulation/reset` | Reinicia a partir da seed |
| GET | `/orders` | Pedidos enriquecidos (VBAK + LIPS + VEKP) |
| GET | `/sap/status` | Status da sincronização S/4HANA (simulada) |
| GET | `/containers/suggestions` | Sugestão de alocação de contêineres (exclui reservas da P8) |
| GET | `/operations/state` | Estado operacional consolidado (P4) |
| GET | `/data-quality` | Auditoria de inconsistências e operações bloqueadas (P2) |
| GET | `/data-issues` | Registro de inconsistências com filtros (análise SAP/AMS, P5) |
| POST | `/data-issues/:issueId/actions` | `analyze`, `resolve` ou `reopen`, com `expectedVersion` |
| GET | `/risk/state` | Risco, confiança, alertas abertos e cenário extremo por gate (P6) |
| GET | `/risk/decisions`, `/risk/comparison` | Registro de decisões e comparação entre estratégias |
| GET | `/risk/alerts/:alertId` | Alerta com a resposta humana e o desfecho |
| POST | `/risk/alerts/:alertId/feedback` | Reconhecimento, descarte ou ação humana sobre um alerta |
| POST | `/risk/extreme-episodes/:episodeId/decision` | Decisão humana sobre cenário extremo |
| GET | `/recommendations` | Alternativas de contêiner e doca, avisos de saída e histórico de decisões |
| POST | `/recommendations/decisions` | Registra a decisão humana (aceitar, ignorar, rejeitar, alterar, pedir outra) |
| POST | `/recommendations/decisions/:id/outcome` | Informa o resultado posterior de uma decisão aceita ou alterada |

`POST /events` também aceita ingestão (mesma rota de `/events/telemetry`), mas não aparece em `GET /`.

## Testando rápido (PowerShell)

```powershell
$B = "http://localhost:3001"
$json = @{ ContentType = "application/json" }

# cenário reproduzível: pausar, resetar, acionar estresse e conferir os gates
Invoke-RestMethod -Method Put  -Uri "$B/simulation/config" @json -Body '{"running":false}'
Invoke-RestMethod -Method Post -Uri "$B/simulation/reset"
Invoke-RestMethod -Method Post -Uri "$B/simulation/stress" @json -Body '{"type":"queue_surge","gateId":"GATE_02","size":9}'
Invoke-RestMethod -Method Post -Uri "$B/simulation/stress" @json -Body '{"type":"dock_down","gateId":"GATE_01","durationTicks":20}'
(Invoke-RestMethod "$B/simulation/gates").gates | Format-Table   # GATE_02 high (150), GATE_01 unavailable/medium (70)
Invoke-RestMethod -Method Put  -Uri "$B/simulation/config" @json -Body '{"running":true}'
```

Repetindo o bloco, os eventos (tipo, gate, `visitId`, `queueSize`, `waitMinutes`, `riskScore`) saem idênticos; só os horários mudam.

## Notas para o dashboard (S03)

- Conecte o SSE direto em `http://localhost:3001/events/stream` (CORS liberado). Por uma rota proxy do Next o stream pode chegar em blocos e distorcer a latência.
- O dashboard (Next.js) acessa o backend de duas formas: pelas rotas proxy `/api/*` do Next (`/orders`, `/sap/status`, `/containers/suggestions`, `/data-issues`, `/risk/state`, feedback de alertas e decisão de cenário extremo; destino definido por `BACKEND_URL`) e direto do navegador (`/events/stream`, `/operations/state`, `/recommendations`; destino definido por `NEXT_PUBLIC_SIMULATION_API_URL`). Mudou o caminho de uma rota? Atualize também `frontend-dashboard/frontend_logitwin_2/src/app/api/`.
- Fluxo sugerido: `GET /simulation/gates` ao abrir a tela e depois atualizar com o stream. Ao receber `simulation.reset`, buscar o snapshot de novo.
- Latência: `recebimento − emittedAt` (transporte) e `recebimento − occurredAt` (idade do dado). Em localhost a latência de transporte medida ficou em 3 a 4 ms.

## Convenções

- CommonJS, identificadores em inglês, mensagens de erro em português
- Sem dependência nova sem combinar com o squad
- Mudou formato de evento ou endpoint? Avise o S03 e atualize `simulation-events.md` no mesmo PR
- No SSE, limpe `subscribe` e intervalos em `res.on("close")` (não em `req.on("close")`, que pode disparar logo após ler a requisição)

## Validação de dados — P2

O backend valida a fonte operacional antes de usá-la nos pedidos, no simulador e nas recomendações. Consulte o [contrato v1.0.0](../../documentacao/api-contracts/operational-data-v1.md) e a [auditoria das amostras](../../documentacao/api-contracts/auditoria-fixtures-p2.md).

- `GET /data-quality`: lista registros inconsistentes, campos, motivos e operações bloqueadas.
- `npm test`: testes de dados, fórmula, riscos, HTTP e SSE; servidor temporário em loopback.
- `npm run audit:data`: audita as duas amostras sem alterá-las. Código de saída 1 sinaliza inconsistências, incluindo as cinco sobrecapacidades já identificadas em cada fonte.
- `config/operationalParameters.json`: parâmetros de descarga, capacidades e cadastros. Reinicie o backend após editar. Configuração inválida falha explicitamente.
- Estrutura de fonte inválida (por exemplo, tabela ausente): o backend encerra na inicialização, antes de abrir a porta HTTP. Não há resposta 503 nesse cenário. Rode `npm run audit:data`, corrija a fonte e reinicie. Inconsistências em registros de uma estrutura válida mantêm a API disponível e aparecem na auditoria.

Entregas já vinculadas na fonte não voltam automaticamente a pendentes quando seu contêiner entra em quarentena. O vínculo permanece, e a inconsistência aparece em `/data-quality` e no painel; uma realocação depende de decisão explícita.

**Base de comparação confirmada pelo cliente em 22/10/2026:** nos arquivos fornecidos, `brgew` é o peso bruto da carga com embalagem/palete, sem a tara do contêiner; os limites de 28/30 t representam capacidade útil máxima (payload). A conta `capacidade - brgew` permanece válida, sem descontar tara ou usar `NTGEW`. Os cinco registros acima do limite continuam bloqueados para novas sugestões; seus valores não foram corrigidos por essa confirmação. Consulte o [registro da definição no contrato](../../documentacao/api-contracts/operational-data-v1.md#base-de-peso-e-capacidade--confirmada-pelo-cliente).

**Notas para o dashboard (P2):** `bestMatch` agora só contém candidato que comporta a carga; caso contrário é `null`. Use `status`, `reason` e `issues` para distinguir dado inválido de falta de capacidade. O painel atualizado mostra esses motivos. Eventos continuam no SSE com os campos anteriores e ganham `contractVersion`.

## Estado operacional — P4

`GET /operations/state` consolida pedidos, cargas, contêineres, visitas no pátio, filas e docas. Aceita filtros de doca, unidade e situação. O SSE existente acrescenta o evento nomeado `operations` com snapshots globais e sinal periódico; eventos anteriores e replay continuam disponíveis.

Consulte o [contrato e roteiro de verificação da P4](../../documentacao/api-contracts/operational-state-v1.md) para campos, filtros, saúde, recuperação e limites. Veículos não estão identificados na fonte; a conexão SAP é simulada. Telemetria genérica da P3 não movimenta filas sem um mapeamento operacional explícito.

O painel mantém um histórico resumido de rejeições de ingestão, falhas de persistência e falhas do motor em `source.failures`, mesmo após a recuperação. Ele é limitado a uma entrada por categoria e limpo no reset/reinício. A derivação de veículos permanece como ressalva de aceite a confirmar com equipe/cliente; não equivale à contagem de visitas.

## Referência determinística e proteções — P6

Calcula a referência de risco com SLA, permanência, fila, disponibilidade e telemetria, e aplica as proteções de `limites-alertas.md`. Contrato e decisões: [risk-reference-v1.md](../../documentacao/api-contracts/risk-reference-v1.md).

- `GET /risk/state`: risco, confiança, alertas abertos e cenário extremo por gate.
- `GET /risk/decisions` e `GET /risk/comparison`: entradas, resultados e desfechos; métricas por estratégia.
- `POST /risk/extreme-episodes/:episodeId/decision`: registra a decisão humana.
- SSE: evento nomeado `risk` para alertas e cenários extremos.
- `config/riskParameters.json`: limites. Reinicie o backend após editar; valor inválido impede a subida.
- `data/risk_decisions.json`: registro gravado só em `npm start` e ignorado no git.
- `/simulation/gates` continua com a regra do S02; a permanência entra apenas em `/risk/state`.

## Avaliação versionada da IA — P9

Catálogo de cenários em `config/evaluationSuite.json` (versão `p9-1.0.0`: 20 cenários, sendo 4 normais, 3 de picos, 7 de falhas, 2 extremos e 4 de conflitos), com versão própria e o que deve acontecer em cada cenário. Detalhes e resultado: [avaliacao-p9.md](../../documentacao/ia-sla/avaliacao-p9.md).

- `npm run evaluate:suite`: roda o catálogo com a referência e o modelo; sai com código 1 se um cenário deixou de testar o que diz ou se a referência falhou.
- `npm run evaluate:suite -- --check`: compara com a última versão gravada e sai com código 1 se a referência ou o modelo piorou, ou se não houver base para comparar (sem `--save`).
- `npm run evaluate:suite -- --save`: grava o relatório em `documentacao/ia-sla/avaliacoes/` e atualiza `historico.json`; só grava avaliação válida e sem regressão; `--history` mostra as métricas por versão.
- O `npm test` falha se a avaliação atual regredir em relação ao histórico versionado.
- Roda em processo próprio (reseta a simulação). A telemetria dos conflitos vai para um arquivo temporário, nunca para `data/telemetry_events.json`.
- `npm run promote:check -- --report <arquivo> --type model|rules|parameters|all`: porta obrigatória para promover modelo ou recalibrar regras/parâmetros. Usa as metas de `config/riskParameters.json`, exige identidade alinhada, ausência de regressão e `modelPassed` quando o tipo é `model`; `--record` grava a decisão em `data/promotions.json`.
- O `npm test` também exige uma avaliação salva para a versão atual de parâmetros/referência; mudar `config/riskParameters.json` sem rodar `evaluate:suite -- --save` reprova.
- `config/prompts.json` guarda os prompts oficiais versionados; `npm run prompts:check` valida o catálogo. O ponto único para uma chamada de LLM é `services/llmService.js`, que valida contexto e saída pelo schema antes de devolver a resposta. Enquanto não houver provedor, ele responde `available: false`. Detalhes: [prompts-llm.md](../../documentacao/ia-sla/prompts-llm.md).
- `npm run review:check -- --report <arquivo> --type model|rules|parameters|all`: classifica gatilhos de revisão e rollback, aponta a versão anterior elegível e sai com código 1 quando exige ação. Detalhes: [revisao-rollback.md](../../documentacao/ia-sla/revisao-rollback.md).

## Ingestão de telemetria e histórico persistido — P3

`POST /events/telemetry` recebe um evento externo, valida, processa e persiste o resultado. O `eventId` é a chave de idempotência: o mesmo evento não altera o estado duas vezes.

### Requisição

```json
{
  "eventId": "EVT-TELEMETRY-0001",
  "eventType": "gate.arrival",
  "gateId": "GATE_02",
  "occurredAt": "2026-10-23T12:00:00.000Z",
  "details": { "source": "telemetria" }
}
```

- `eventId`: use sempre; sem ele o servidor gera um ID e não há deduplicação.
- `eventType`: precisa ser um tipo conhecido (`gate.arrival`, `gate.unavailable`, `queue.surge`, `telemetry.ingested` etc.).
- `gateId`: obrigatório e validado contra `GATE_01` a `GATE_05`.
- `occurredAt`: horário do fato; se omitido, o servidor usa o instante da ingestão.
- `details`: dados adicionais do payload, quando houver.

### Respostas

- `201`: evento novo persistido e publicado no buffer vivo/SSE.
- `200`: `eventId` já existe; retorna o evento existente e não persiste de novo.
- `400`: payload inválido, com `{ error, details }`.
- `503`: falha de leitura/formato/escrita do armazenamento; evento novo não é publicado. A resposta mantém a mensagem genérica de erro do servidor; `source.failures` informa a categoria pública. Corrija a causa e repita o mesmo `eventId`.

### Armazenamento — decisão da P3

- **Agora:** JSON local em `data/telemetry_events.json`, usado como fixture e histórico de desenvolvimento/testes.
- **Evolução:** PostgreSQL, conforme o desenho técnico; não é dependência desta entrega.
- O JSON é ordenado por `timestamps.occurredAt` (o `occurredAt` do evento).
- Escrita em temporário com substituição do arquivo somente após sucesso. Erros são propagados à ingestão, sem confirmar sucesso ou sobrescrever histórico corrompido. O armazenamento continua local e síncrono, previsto para uma instância de desenvolvimento, sem garantia de concorrência entre processos.
- O JSON **não** é carregado em `state.events` no start nem no reset. Ele serve para idempotência e como histórico persistido para consulta manual/offline.

### Horários e ordenação

- `occurredAt`: horário do fato.
- `timestamps.ingestedAt`: horário em que o backend recebeu/processou o evento.
- `emittedAt`: horário em que o evento foi publicado no estado vivo/SSE.
- Evento atrasado entra ordenado por `occurredAt`, não pela ordem de chegada.

O evento gerado mantém os campos planos do contrato P2 e adiciona os blocos `timestamps`, `eventData` e `processingResult`. Em eventos de telemetria, `scenario` é `"telemetry"`.

### Estado vivo x histórico

- `GET /events` retorna apenas o buffer vivo (`state.events`).
- `POST /simulation/reset` limpa esse buffer, mas não apaga `telemetry_events.json`.
- O JSON é o histórico persistido; não existe endpoint separado de replay/histórico nesta entrega.

## Registro de inconsistências — P5

Cada inconsistência vira uma ficha com tipo, gravidade, entidade, origem, impacto e datas, gravada em `data/data_issues.json` (ignorado no git). Contrato: [data-issues-v1.md](../../documentacao/api-contracts/data-issues-v1.md).

- Origens: auditoria da fonte na subida, telemetria recusada, telemetria duplicada e evento interno inválido.
- O mesmo problema não duplica: atualiza `lastDetectedAt` e `occurrences`. O reset da simulação não apaga as fichas.
- Só grava em disco na subida real (`npm start`); os testes usam arquivos temporários.
- `GET /data-quality` (P2) não muda.
- `GET /data-issues`: consulta com filtros `from`, `to`, `type`, `severity`, `table`, `recordId`, `origin`, `status` e `limit`. Exibida no painel "Inconsistências de dados" do dashboard.
- Em **Detalhes**, registrar análise ou resolução, responsável e referência/descrição da correção na fonte. Fichas resolvidas continuam acessíveis pelo filtro de status e podem ser reabertas.
- `POST /data-issues/:issueId/actions`: registra `analyze`, `resolve` ou `reopen`, com `expectedVersion`. Versão antiga/transição inválida retorna `409`; erro de gravação retorna `503` sem confirmar a ação.
- O histórico é administrativo: não altera SAP/dump nem libera dados em quarentena. Corrigir a fonte e reiniciar para recarregar/auditar; se o problema persistir, a ficha resolvida reabre automaticamente.
- `registry.status` informa persistência normal, somente memória ou falha. Arquivo corrompido é preservado e bloqueia ações até recuperação. Identidade do responsável é declarada, sem autenticação neste MVP local; não publicar a API de escrita como serviço aberto.
- Testes de aceite: `tests/data-issue-workflow.test.js` (histórico, persistência e concorrência) e `tests/p5-quarantine.test.js` (consumidores reais de risco/recomendação com dados ausentes, duplicados, referências inválidas e contradições).

## Validação do produto — P10

- `npm run validate:p10`: sobe uma instância própria em loopback, com arquivos temporários, e valida fluxo completo, resiliência, latência, qualidade, segredos e acesso. Sai com código 1 se uma etapa, meta, segredo ou teste de resiliência falhar.
- `npm run validate:p10 -- --strict`: também reprova pelas lacunas de acesso conhecidas. Sem `--strict`, elas são listadas e documentadas em [p10-validacao-produto.md](../../documentacao/validacao/p10-validacao-produto.md).
- `npm run validate:p10 -- --json p10.json`: grava o relatório completo. As evidências salvas estão em [evidencias-testes-metricas-custos.md](../../documentacao/validacao/evidencias-testes-metricas-custos.md).
- Limite atual: o “reinício” da suíte recarrega módulos no mesmo processo Node; reinício real de processo do sistema operacional ainda não tem teste.