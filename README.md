# 🚛 LogiTwin 2026.2 - Gêmeo Digital Preditivo e Autônomo

**Residência Tecnológica do Porto Digital (Ciclo 2026.2)**  
**Instituição:** CESAR School | **Squad:** TAKEOFF-CESAR-N2 (Squad 26)  
**Mentoria:** Matheus De La Barra | **Instrutor Empresa:** Tarcísio Fernandes

## 👥 Equipe

Squad 26 — integrantes, áreas e contribuições em [AUTHORS.md](./AUTHORS.md).

## 📌 O que é?

O **LogiTwin** é uma plataforma de gêmeo digital para simular, monitorar e analisar a operação logística de um pátio. O MVP cobre o fluxo:

**evento → validação → estado → previsão → alerta → recomendação → decisão humana**

Os dados são sintéticos e simulam o SAP S/4HANA (VBAK, LIPS e VEKP); não há conexão SAP real. O modelo preditivo roda em paralelo (*shadow*) e não decide alertas: a referência determinística decide, e a decisão operacional é humana. Não há agente autônomo nem LLM conectada nesta entrega, e nenhuma chave de IA é necessária; “autônomo” no nome é visão de produto.

**SLA** significa *Service Level Agreement*. O projeto usa SLA-1 a SLA-4; definições e metas em [sla-definicoes.md](./documentacao/regras-operacionais/sla-definicoes.md). O papel **SAP/AMS** está no [glossário](./documentacao/regras-operacionais/glossario-sap-ams.md).

## 🛠️ Stack

| Camada | Tecnologia | Observações |
|---|---|---|
| Frontend | Next.js 14.2.35 (App Router), React 18, TypeScript, Tailwind CSS, Chart.js | Porta `3000`; Next.js EOL, atualização necessária antes de publicar |
| Backend | Node.js 24 + Express 5 | Porta `3001`; simulação, risco/SLA, recomendações e inconsistências |
| Dados | JSON locais (`data/`) | Simulam o dump SAP; sem SAP real |

## ▶️ Começando

Pré-requisitos: **Node.js 24.22.1 ou superior da série 24** (ver [.nvmrc](./.nvmrc)), npm e Git.

`npm ci` reproduz o `package-lock.json`; use `npm install` só se for alterar dependências.
O `npm ci` apaga o `node_modules` antes de reinstalar. Se a instalação for interrompida, o comando
`next` pode não existir mesmo com o pacote baixado; rode `npm install` para recriar os atalhos
(ou repita `npm ci` e aguarde terminar).

```bash
# Backend
cd simulation-engine/backend_logitwin_2
npm ci
npm start

# Frontend, em outro terminal
cd frontend-dashboard/frontend_logitwin_2
npm ci
npm run dev
```

Com os dois processos rodando, abra `http://localhost:3000`. O backend responde em `http://localhost:3001`; `GET /` lista as rotas e o primeiro evento aparece no console em cerca de 5 s.

Build de produção do frontend: `npm run build` e depois `npm start` (porta `3000`).

## 🔐 Variáveis de ambiente

O frontend usa duas variáveis opcionais:

| Variável | Descrição | Padrão |
|---|---|---|
| `BACKEND_URL` | URL base do backend Express | `http://localhost:3001` |
| `NEXT_PUBLIC_SIMULATION_API_URL` | URL do backend acessada pelo navegador (SSE e snapshot) | `http://localhost:3001` |

Se precisar alterar os valores, crie o `.env` a partir do exemplo:

```bash
cp frontend-dashboard/frontend_logitwin_2/.env.example frontend-dashboard/frontend_logitwin_2/.env
```

Os valores padrão já funcionam. Variáveis `NEXT_PUBLIC_` entram no build: reinicie o `npm run dev` após alterá-las. O backend também aceita variáveis opcionais no shell (`SIMULATION_LOG`, `TELEMETRY_EVENTS_PATH`, `DATA_ISSUES_PATH`, `RECOMMENDATION_DECISIONS_FILE`); ele não lê `.env` e a porta `3001` é fixa. Lista completa e detalhes de IA/publicação: [guia 1.3](./documentacao/entrega/2026-2/squad-26/1.3-guia-de-implantacao.md).

## 🏗️ Estrutura

```text
├── frontend-dashboard/frontend_logitwin_2/   # Dashboard Next.js
├── simulation-engine/backend_logitwin_2/     # API e motor de simulação
├── documentacao/                             # Contratos, IA/SLA, validação e entregas
├── data-samples/                             # Amostras de dados e cenários
├── CONTRIBUTING.md
└── TESTING.md
```

## 🔌 API

Todas as respostas trazem `X-Contract-Version: 1.0.0`. Contratos completos: [documentacao/api-contracts](./documentacao/api-contracts/).

| Área | Rotas principais |
|---|---|
| Simulação e eventos | `GET/PUT /simulation/config`, `POST /simulation/stress`, `GET /events/stream`, `POST /events/telemetry` |
| Operação | `GET /operations/state`, `GET /orders`, `GET /data-quality`, `GET /data-issues` |
| Risco e SLA | `GET /risk/state`, `GET /risk/comparison`, `POST /risk/alerts/:alertId/feedback` |
| Recomendações | `GET /recommendations`, `POST /recommendations/decisions` |

O frontend usa rotas `/api/*` do Next.js como proxy para o backend (`BACKEND_URL`). O SSE, `/operations/state` e `/recommendations` são acessados direto pelo navegador (`NEXT_PUBLIC_SIMULATION_API_URL`). Detalhes em [1.3](./documentacao/entrega/2026-2/squad-26/1.3-guia-de-implantacao.md).

## 🎬 Cenários

- **Estresse manual:** `POST /simulation/stress` com `queue_surge` ou `dock_down`; exemplos no [README do backend](./simulation-engine/backend_logitwin_2/README.md).
- **Suíte automática:** `npm run evaluate:suite -- --check` roda 20 cenários de normalidade, picos, falhas, extremos e conflitos. Detalhes em [avaliacao-p9.md](./documentacao/ia-sla/avaliacao-p9.md).

Checklist completo e comandos por área: [TESTING.md](./TESTING.md).

## 📝 Documentação

- [Entrega 1.2 — IA e prompt](./documentacao/entrega/2026-2/squad-26/1.2-documentacao-ia-e-prompt.md)
- [Entrega 1.3 — implantação e variáveis](./documentacao/entrega/2026-2/squad-26/1.3-guia-de-implantacao.md)
- [Validação do produto](./documentacao/validacao/)
- [Evidências de testes, métricas e custos](./documentacao/validacao/evidencias-testes-metricas-custos.md)
- [Contratos de API](./documentacao/api-contracts/)
- [IA, SLA e avaliações](./documentacao/ia-sla/)
- [Regras operacionais](./documentacao/regras-operacionais/)
- [README do backend](./simulation-engine/backend_logitwin_2/README.md)

## 🚀 Antes de publicar

- Node.js na última versão de segurança da série 24.
- Next.js 16.4.3 ou superior. Hoje o frontend usa 14.2.35 (EOL); após atualizar, rode `npm run type-check`, `npm test` e `npm run build`.
- `npm audit --omit=dev` sem vulnerabilidades críticas ou altas não tratadas.
- Backend atrás de proxy/HTTPS, sem expor a porta `3001`, com CORS restrito ao frontend e autenticação nas rotas de escrita.

O passo a passo de publicação está no [guia 1.3](./documentacao/entrega/2026-2/squad-26/1.3-guia-de-implantacao.md).

## 🤝 Contribuição

- Fluxo de branches, commits e PR: [CONTRIBUTING.md](./CONTRIBUTING.md).
- Dúvidas e comandos de teste: [TESTING.md](./TESTING.md).
