# 🚛 LogiTwin 2026.2 - Gêmeo Digital Preditivo e Autônomo

**Residência Tecnológica do Porto Digital (Ciclo 2026.2)**  
**Instituição:** CESAR School | **Squad:** TAKEOFF-CESAR-N2 (Squad 26)  
**Mentoria:** Matheus De La Barra | **Instrutor Empresa:** Tarcísio Fernandes

---

## 📌 Visão Geral do Produto

O **LogiTwin** é uma plataforma de Gêmeo Digital Preditivo projetada para simulação, monitoramento e análise de eventos logísticos em tempo real, com foco em previsibilidade e integração de processos.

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

Instale as dependências de cada parte separadamente:

```bash
# Backend
cd simulation-engine/backend_logitwin_2
npm install

# Frontend
cd frontend-dashboard/frontend_logitwin_2
npm install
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

---

## 🚀 Antes de publicar em domínio público

- Node.js na última versão de segurança da série (ver [Pré-requisitos](#pre-requisitos)).
- Next.js 16.4.3 ou superior. Hoje o frontend usa a 14.2.35 (EOL), que é um bloqueio para publicação pública.
- `npm audit --omit=dev` sem vulnerabilidades críticas ou altas não tratadas.
- Backend atrás de proxy/HTTPS, sem expor a porta `3001` diretamente.

---

## 🤝 Contribuição

- Fluxo de branches, commits e PR: [CONTRIBUTING.md](./CONTRIBUTING.md).

- Comandos de testes: [TESTING.md](./TESTING.md).