# 🚛 LogiTwin 2026.2 - Gêmeo Digital Preditivo e Autônomo

> **Residência Tecnológica do Porto Digital (Ciclo 2026.2)**  
> **Instituição:** CESAR School | **Squad:** TAKEOFF-CESAR-N2 (Squad 26)  
> **Mentoria:** Matheus De La Barra | **Instrutor Empresa:** Tarcísio Fernandes  

---

## 🎯 Visão Geral do Produto

O **LogiTwin** é uma plataforma de **Gêmeo Digital (Digital Twin)** voltada para a gestão inteligente de pátios, frotas e docas logísticas.

No ciclo **2026.2**, a solução evolui de um painel descritivo para um **sistema reativo, preditivo e prescritivo**, capaz de antecipar gargalos operacionais, simular imprevistos em tempo real e sugerir ações de mitigação antes do estouro de SLAs.

---

## 🏗️ Pilares da Arquitetura (2026.2)

1. **Motor de Simulação de Eventos ("SAP-Ready"):** Backend leve responsável por emitir fluxos contínuos de dados de pátio no padrão JSON/OData.
2. **Dashboard Reativo & Analytics Preditivo:** Interface gráfica com indicadores dinâmicos de SLA, alertas visuais de retenção e simulação de cenários ("What-If").
3. **Automação em Loop Fechado (*Closed-Loop*):** Sistema de gatilhos reativos e Webhooks para notificação instantânea de operadores e motoristas.

---

## 📂 Estrutura de Diretórios

```text
logitwin-2026.2/
├── backend/             # Motor de simulação de eventos e APIs
├── frontend/            # Dashboard do Gêmeo Digital (UI Reativa)
├── docs/                # Documentação do projeto
│   ├── api-contracts/   # Schemas OData e contratos de API
│   └── architecture/    # Diagramas de processo e arquitetura
├── .gitignore           # Regras de exclusão para Git (Node/Python)
└── README.md            # Documentação principal# TAKEOFF-CESAR-N2---Squad-26
4º Período (Takeoff) — CESAR
