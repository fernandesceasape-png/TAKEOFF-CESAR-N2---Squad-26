# P1 — Regras operacionais e validação do problema

Card P1 do Trello: acordar regras operacionais e validar o problema. Reaproveita as definições do S02 ([contrato de eventos](../api-contracts/simulation-events.md)).

| Item do card | Arquivo | Situação |
|---|---|---|
| 1. Entrevista humana com data, função, respostas e conclusões | [entrevista-validacao.md](entrevista-validacao.md) | Realizada |
| 2. Início, término, entidade e fuso de cada SLA e prazo ausente | [sla-definicoes.md](sla-definicoes.md) | Validado pelo líder |
| 3. Glossário e SAP/AMS | [glossario-sap-ams.md](glossario-sap-ams.md) | Proposto |
| 4. H1–H4: entradas, saídas, falhas e cenários de aceite | [mapa-historias-h1-h4.md](mapa-historias-h1-h4.md) | Proposto |
| 5. Persistência de picos, falsos positivos, confiança, dados mínimos e eventos extremos | [limites-alertas.md](limites-alertas.md) | Proposto |
| 6. What-if completo e escopo | [escopo-what-if.md](escopo-what-if.md) | Aguardando confirmação do líder |
| 7. Latência < 2 s e antecedência de 30 a 45 min | [requisitos-tempo.md](requisitos-tempo.md) | Latência atendida em localhost; antecedência pendente |

“Proposto” quer dizer que o valor ou a regra ainda precisa ser validado pelo líder (Andrews Queiroz), pelo mentor (Matheus De La Barra) e pelo cliente (Tarcísio Fernandes) antes de virar código.

## Decisões pendentes

| Decisão | Onde |
|---|---|
| Meta de 90 min do SLA de permanência no gate | [sla-definicoes.md](sla-definicoes.md) |
| Nível de risco "crítico" (o backlog pede 4 níveis; o sistema tem 3) | [mapa-historias-h1-h4.md](mapa-historias-h1-h4.md) |
| Valores dos limites dos alertas | [limites-alertas.md](limites-alertas.md) |
| What-if "completo" exige comparação lado a lado? | [escopo-what-if.md](escopo-what-if.md) |
