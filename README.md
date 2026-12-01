# 🚛 LogiTwin 2026.2 - Gêmeo Digital Preditivo e Autônomo

**Residência Tecnológica do Porto Digital (Ciclo 2026.2)**  
**Instituição:** CESAR School | **Squad:** TAKEOFF-CESAR-N2 (Squad 26)  
**Mentoria:** Matheus De La Barra | **Instrutor Empresa:** Tarcísio Fernandes

---

## 📌 Visão Geral do Produto

O **LogiTwin** é uma plataforma de Gêmeo Digital Preditivo projetada para simulação, monitoramento e análise de eventos logísticos em tempo real, com foco em previsibilidade e integração de processos.

> **Escopo do MVP:** “autônomo” no nome é a visão do produto. Nesta entrega não há agente autônomo nem LLM decidindo: as decisões são humanas e o modelo preditivo roda em paralelo (*shadow*). O que está **implementado**, **simulado**, **avaliado** ou **proposto** está rotulado em [evidências de testes, métricas e custos](./documentacao/validacao/evidencias-testes-metricas-custos.md).

### Stack

| Camada | Tecnologia | Observações |
|---|---|---|
| Frontend | **Next.js 14.2.35** (App Router), React 18, TypeScript, Tailwind CSS, Chart.js | Porta `3000`. Rotas `/api/*` do Next fazem proxy para o backend (ver [API](#api)). A atualização do Next.js é pré-requisito de publicação |
| Backend | Node.js 24 + Express 5 | Porta `3001` (fixa). Simulação, risco/SLA, recomendações e registro de inconsistências |
| Dados | JSON locais (`data/`) | Dump que **simula o SAP S/4HANA** (VBAK, LIPS, VEKP). Não há conexão SAP real |

### Sigla SLA

**SLA** é *Service Level Agreement* (acordo de nível de serviço). O projeto usa SLA-1 (espera no gate), SLA-2 (permanência no gate), SLA-3 (idade do pedido) e SLA-4 (latência do alerta); as definições, metas e entidades estão em [definição dos SLAs](./documentacao/regras-operacionais/sla-definicoes.md).

### Sigla SAP/AMS

O padrão do projeto é **SAP/AMS** (*Application Management Services*, sustentação das aplicações SAP), validado com o cliente em 16/10/2026. O backlog da entrega 2.0 usava "SAP/MAS", que é o mesmo papel e deve ser escrito **SAP/AMS** em qualquer documento novo. No LogiTwin, o analista SAP/AMS (persona Rafael) usa o painel *Inconsistências de dados* para separar erro de integração de problema operacional. Definição completa: [glossário](./documentacao/regras-operacionais/glossario-sap-ams.md).

---

## 🏗️ Estrutura do Repositório

```text
├── frontend-dashboard/
│   └── frontend_logitwin_2/   # Interface do Dashboard (Next.js / React)
├── simulation-engine/
│   └── backend_logitwin_2/    # Engine de Simulação e API Backend (Node.js)
├── data-samples/              # Amostras de dados e cenários logísticos
├── documentacao/              # Documentação técnica e arquitetura
├── CONTRIBUTING.md            # Fluxo de branches, commits e Pull Requests
└── TESTING.md                 # Comandos e resultados esperados dos testes
```

---

<a id="pre-requisitos"></a>

## ⚙️ Pré-requisitos

- **Node.js 24.22.1 ou superior da série 24** (ver [.nvmrc](.nvmrc))
- npm, incluído na instalação do Node
- Git

---

## 📦 Instalação

Instale as dependências de cada parte separadamente (a partir da raiz do repositório). `npm ci` reproduz exatamente o `package-lock.json`; use `npm install` só se for alterar dependências:

```bash
# Backend
cd simulation-engine/backend_logitwin_2
npm ci

# Frontend (em outro terminal, a partir da raiz)
cd frontend-dashboard/frontend_logitwin_2
npm ci
```

---

## 🔐 Variáveis de ambiente

O frontend utiliza duas variáveis opcionais:

| Variável | Descrição | Padrão |
|---|---|---|
| `BACKEND_URL` | URL base do backend Express | `http://localhost:3001` |
| `NEXT_PUBLIC_SIMULATION_API_URL` | URL do backend acessada pelo navegador (SSE e snapshot) | `http://localhost:3001` |

Se precisar alterar os valores, crie o `.env` a partir do exemplo:

```bash
cp frontend-dashboard/frontend_logitwin_2/.env.example frontend-dashboard/frontend_logitwin_2/.env
```

> Os valores padrão já funcionam; o `.env` só é necessário se o backend rodar em outro endereço. Variáveis `NEXT_PUBLIC_` são incorporadas no build: reinicie o npm run dev após alterá-las.

O backend usa variáveis opcionais, definidas no shell (ele **não** lê `.env`; a porta `3001` é fixa e não existe `PORT`):

| Variável | Descrição | Padrão |
|---|---|---|
| `SIMULATION_LOG` | `false` silencia o log de cada evento no console | logs ligados |
| `TELEMETRY_EVENTS_PATH` | Arquivo do histórico de telemetria | `data/telemetry_events.json` |
| `DATA_ISSUES_PATH` | Arquivo do registro de inconsistências | `data/data_issues.json` |
| `RECOMMENDATION_DECISIONS_FILE` | Arquivo das decisões de recomendação | `data/recommendation_decisions.json` |

Mais detalhes em [1.3 — Guia de implantação](./documentacao/entrega/2026-2/squad-26/1.3-guia-de-implantacao.md).

---

## ▶️ Executando o projeto

**Backend** — porta `3001`:

```bash
cd simulation-engine/backend_logitwin_2
npm start
```

**Frontend** — porta `3000`:

```bash
cd frontend-dashboard/frontend_logitwin_2
npm run dev
```

Com os dois processos rodando, acesse `http://localhost:3000`.

**Conferindo que subiu:** `GET http://localhost:3001/` retorna o serviço e a lista de endpoints (PowerShell: `Invoke-RestMethod http://localhost:3001/`; bash: `curl http://localhost:3001/`). O primeiro evento da simulação aparece no console do backend em cerca de 5 s.

**Build de produção do frontend:** `npm run build` e depois `npm start` (porta `3000`), na pasta do frontend.

---

<a id="api"></a>

## 🔌 API

Todas as respostas do backend trazem o cabeçalho `X-Contract-Version: 1.0.0`. Formatos, campos e erros estão em [documentacao/api-contracts](./documentacao/api-contracts/); `GET /` lista as rotas em tempo de execução.

### Backend Express (`http://localhost:3001`)

| Grupo | Método e rota | Uso | Contrato |
|---|---|---|---|
| Pedidos / SAP | `GET /orders` | Pedidos enriquecidos (VBAK + LIPS + VEKP) | [operational-data-v1](./documentacao/api-contracts/operational-data-v1.md) |
| | `GET /sap/status` | Status da sincronização S/4HANA (simulada) | [operational-data-v1](./documentacao/api-contracts/operational-data-v1.md) |
| | `GET /containers/suggestions` | Sugestão de alocação de contêineres | [operational-data-v1](./documentacao/api-contracts/operational-data-v1.md) |
| Estado operacional | `GET /operations/state` | Pedidos, cargas, contêineres, visitas, filas e docas; aceita filtros | [operational-state-v1](./documentacao/api-contracts/operational-state-v1.md) |
| Simulação | `GET /simulation/gates` | Situação de cada doca (status, fila, risco) | [simulation-events](./documentacao/api-contracts/simulation-events.md) |
| | `GET` / `PUT /simulation/config` | Lê ou altera frequência, SLA e seed; `{"running":false}` pausa | |
| | `POST /simulation/stress` | `queue_surge` ou `dock_down` | |
| | `POST /simulation/reset` | Reinicia a partir da seed | |
| Eventos | `GET /events` | Eventos recentes; `?after=<nextAfter>` para polling | |
| | `GET /events/stream` | **SSE** em tempo real (replay, `Last-Event-ID`, heartbeat de 15 s) | |
| | `POST /events/telemetry` | Ingestão de telemetria (idempotente por `eventId`) | |
| Qualidade de dados (SAP/AMS) | `GET /data-quality` | Auditoria de inconsistências e operações bloqueadas | [operational-data-v1](./documentacao/api-contracts/operational-data-v1.md) |
| | `GET /data-issues` | Registro de inconsistências, com filtros | [data-issues-v1](./documentacao/api-contracts/data-issues-v1.md) |
| | `POST /data-issues/:issueId/actions` | `analyze`, `resolve` ou `reopen` (exige `expectedVersion`) | |
| Risco / SLA | `GET /risk/state` | Risco, confiança, alertas abertos e cenário extremo por doca | [risk-reference-v1](./documentacao/api-contracts/risk-reference-v1.md) |
| | `GET /risk/decisions`, `GET /risk/comparison` | Registro de decisões e comparação entre estratégias | |
| | `GET /risk/alerts/:alertId` | Alerta com resposta humana e desfecho | |
| | `POST /risk/alerts/:alertId/feedback` | Reconhecimento, descarte ou ação sobre um alerta | |
| | `POST /risk/extreme-episodes/:episodeId/decision` | Decisão humana sobre cenário extremo | |
| Recomendações | `GET /recommendations` | Alternativas de contêiner e doca, avisos de saída e histórico | [recommendations-v1](./documentacao/api-contracts/recommendations-v1.md) |
| | `POST /recommendations/decisions` | Registra a decisão humana | |
| | `POST /recommendations/decisions/:id/outcome` | Informa o resultado posterior de uma decisão | |

### Rotas do Next.js (`http://localhost:3000/api/*`)

O Next.js expõe rotas que repassam a chamada ao backend (`BACKEND_URL`), de modo que o navegador não precisa conhecer o endereço dele:

| Rota do Next.js | Backend |
|---|---|
| `GET /api/orders` | `GET /orders` |
| `GET /api/sap/sync-status` | `GET /sap/status` |
| `GET /api/containers/suggestions` | `GET /containers/suggestions` |
| `GET /api/data-issues` (repassa a query string) | `GET /data-issues` |
| `POST /api/data-issues/[issueId]/actions` | `POST /data-issues/:issueId/actions` |
| `GET /api/risk/state` | `GET /risk/state` |
| `POST /api/risk/alerts/[alertId]/feedback` | `POST /risk/alerts/:alertId/feedback` |
| `POST /api/risk/extreme-episodes/[episodeId]/decision` | `POST /risk/extreme-episodes/:episodeId/decision` |

Alguns recursos são acessados **direto do navegador** ao backend, usando `NEXT_PUBLIC_SIMULATION_API_URL`: o stream SSE `/events/stream`, o snapshot `/operations/state` e o painel de `/recommendations`. O SSE não passa pelo proxy do Next porque o stream pode chegar em blocos e distorcer a medição de latência. Por isso o CORS do backend precisa liberar a origem do frontend.

---

<a id="cenarios"></a>

## 🎬 Cenários

### Cenários de estresse (manuais)

Com a simulação rodando, é possível provocar situações na operação e ver o painel reagir. Exemplo em bash (para PowerShell, veja o [README do backend](./simulation-engine/backend_logitwin_2/README.md#testando-rápido-powershell)):

```bash
B=http://localhost:3001
H='Content-Type: application/json'

# cenário reproduzível: pausar e voltar à seed
curl -X PUT  $B/simulation/config -H "$H" -d '{"running":false}'
curl -X POST $B/simulation/reset

# pico de fila na doca 2 e doca 1 indisponível por 20 ticks
curl -X POST $B/simulation/stress -H "$H" -d '{"type":"queue_surge","gateId":"GATE_02","size":9}'
curl -X POST $B/simulation/stress -H "$H" -d '{"type":"dock_down","gateId":"GATE_01","durationTicks":20}'

curl $B/simulation/gates      # GATE_02 em risco alto; GATE_01 indisponível, risco médio
curl -X PUT $B/simulation/config -H "$H" -d '{"running":true}'
```

Com a mesma seed (padrão `42`), os eventos saem idênticos; só os horários mudam. Um tick equivale a 5 minutos de operação.

### Suíte de avaliação da IA (automática)

O catálogo [`config/evaluationSuite.json`](./simulation-engine/backend_logitwin_2/config/evaluationSuite.json) (versão `p9-1.0.0`) tem **20 cenários** que verificam se a previsão do SLA-2 avisa com 30 a 45 min de antecedência, sem falsos alarmes:

| Categoria | Cenários | O que verifica |
|---|---|---|
| `normal` | 4 | Operação do dia a dia (seeds 42, 99 e 7): sem alerta indevido |
| `picos` | 3 | Filas acumuladas: todo estouro de SLA-2 é avisado na janela |
| `falhas` | 7 | Doca que cai e telemetria perdida, parada ou recuperada |
| `extremos` | 2 | Fora do modelo: sem novo alerta de antecedência; decisão humana |
| `conflitos` | 4 | Sinais duplicados, inválidos ou contraditórios não movem a previsão |

```bash
cd simulation-engine/backend_logitwin_2
npm run evaluate:suite -- --check   # compara com a última versão salva; código 1 se piorou
```

`--save` grava o relatório em `documentacao/ia-sla/avaliacoes/`. Detalhes em [avaliacao-p9.md](./documentacao/ia-sla/avaliacao-p9.md) e [TESTING.md](./TESTING.md).

---

<a id="antes-de-publicar"></a>

## 🚀 Antes de publicar em domínio público

- Node.js na última versão de segurança da série (ver [Pré-requisitos](#pre-requisitos)).
- Next.js 16.4.3 ou superior. Hoje o frontend usa a 14.2.35 (`package-lock.json`; o `package.json` declara `^14.2.5`), versão EOL e bloqueio para publicação pública. Após atualizar, rode `npm run type-check`, `npm test` e `npm run build`, e confira as rotas `/api/*`.
- `npm audit --omit=dev` sem vulnerabilidades críticas ou altas não tratadas.
- Backend atrás de proxy/HTTPS, sem expor a porta `3001` diretamente, com CORS restrito ao domínio do frontend e autenticação nas rotas de escrita.

---

## 🤝 Contribuição

- Fluxo de branches, commits e PR: [CONTRIBUTING.md](./CONTRIBUTING.md).

- Comandos de testes: [TESTING.md](./TESTING.md).