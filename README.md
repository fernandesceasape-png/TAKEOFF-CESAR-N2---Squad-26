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
│   └── frontend_logitwin_2/   # Interface do Dashboard (React / Vite)
├── simulation-engine/
│   └── backend_logitwin_2/    # Engine de Simulação e API Backend (Node.js)
├── data-samples/              # Amostras de dados e cenários logísticos
└── documentacao/              # Documentação técnica e arquitetura
```

## 🌿 Padrão de Branches e Commits

Para manter a organização e facilitar o onboarding do squad, seguimos os padrões abaixo:

### 1. Nomenclatura de Branches
Crie branches sempre a partir da `principal` usando o formato:
- `feature/nome-da-funcionalidade` (novas features)
- `fix/correcao-do-bug` (correções de bugs)
- `chore/ajuste-geral` (manutenções, configurações, dependências)
- `docs/atualizacao-documentacao` (melhorias em documentação)

### 2. Padrão de Commits (Conventional Commits)
Os commits devem seguir a estrutura: `<emoji> <tipo>(<escopo>): <descrição>`

- `feat:` Nova funcionalidade (ex: `:sparkles: feat(autenticação): adição do endpoint de login`)
- `fix:` Correção de bug (ex: `:bug: fix(engine): solução para o null point exception na simulação`)
- `chore:` Ajustes em configs, scripts, dependências (ex: `:wrench: chore(backend): adição do dev no script`)
- `docs:` Alterações em documentação (ex: `:books: docs: atualização do guia padrão`)
- `refactor:` Refatoração de código sem alterar regra de negócio.

Para outros emojis de tipos de commits buscar em: https://github.com/iuricode/padroes-de-commits