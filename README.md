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
└── documentacao/              # Documentação técnica e arquitetura
```

---

## ⚙️ Pré-requisitos e Instalação

### Pré-requisitos
- **Node.js** 24.22.1 ou superior (LTS 24; testado com v24.22.1)
- npm (incluso na instalação do Node)

### Instalação

Clone o repositório e instale as dependências de cada parte do projeto separadamente:

```bash
# Backend
cd simulation-engine/backend_logitwin_2
npm install

# Frontend
cd frontend-dashboard/frontend_logitwin_2
npm install
```

### Executando o projeto

**Backend** (porta `3001` por padrão):
```bash
cd simulation-engine/backend_logitwin_2
npm run dev
```

**Frontend** (porta `3000`):
```bash
cd frontend-dashboard/frontend_logitwin_2
npm run dev
```

Com os dois rodando, acesse o dashboard em `http://localhost:3000`.

### Testes (frontend)

```bash
cd frontend-dashboard/frontend_logitwin_2
node src/lib/simulation.test.mjs
```

Cobre o processamento de eventos, o cálculo de risco e o resumo de latência dos alertas. O teste importa `simulation.ts` diretamente, então exige um Node recente (testado com v24.22.1). O aviso `MODULE_TYPELESS_PACKAGE_JSON` pode ser ignorado.

### Variáveis de ambiente

O frontend utiliza duas variáveis de ambiente, ambas opcionais:

| Variável | Descrição | Padrão (se não definida) |
|---|---|---|
| `BACKEND_URL` | URL base do backend Express | `http://localhost:3001` |
| `NEXT_PUBLIC_SIMULATION_API_URL` | URL do backend acessada direto pelo navegador (SSE e snapshot) | `http://localhost:3001` |

Crie um arquivo `.env` em `frontend-dashboard/frontend_logitwin_2/` baseado no `.env.example`:

```bash
cp frontend-dashboard/frontend_logitwin_2/.env.example frontend-dashboard/frontend_logitwin_2/.env
```

> Como já existe um valor padrão no código, esse passo só é necessário se o backend rodar em um endereço diferente do localhost:3001.

> Variáveis com prefixo `NEXT_PUBLIC_` são embutidas no build: ao alterá-las, reinicie o `npm run dev`.

---

### Antes de publicar em domínio público

- Node.js 24.22.1+ (versão do `.nvmrc`).
- Next.js 16.4.3+; a versão 14 está EOL e não recebe correções.
- `npm audit --omit=dev` sem vulnerabilidades críticas/altas não tratadas.
- Backend atrás de proxy/HTTPS, sem expor a porta 3001 diretamente.

> O frontend ainda usa Next 14.2.35; o upgrade para 16.4.3 é um bloqueio para publicação pública.

## 🌿 Contribuição

Convenções de branches e commits e o passo a passo de Pull Request estão no [CONTRIBUTING.md](./CONTRIBUTING.md).