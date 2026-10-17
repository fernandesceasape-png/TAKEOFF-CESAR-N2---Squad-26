# P1 — Regras operacionais e validação do problema

Card P1 do Trello: acordar regras operacionais e validar o problema. Reaproveita as definições do S02 ([contrato de eventos](../api-contracts/simulation-events.md)).

| Item do card | Arquivo | Situação |
|---|---|---|
| 1. Entrevista humana com data, função, respostas e conclusões | [entrevista-validacao.md](entrevista-validacao.md) | Realizada |
| 2. Início, término, entidade e fuso de cada SLA e prazo ausente | [sla-definicoes.md](sla-definicoes.md) | Em revisão (feedback da reunião) |
| 3. Glossário e SAP/AMS | [glossario-sap-ams.md](glossario-sap-ams.md) | Validado pelo líder |
| 4. H1–H4: entradas, saídas, falhas e cenários de aceite | [mapa-historias-h1-h4.md](mapa-historias-h1-h4.md) | Proposto |
| 5. Persistência de picos, falsos positivos, confiança, dados mínimos e eventos extremos | [limites-alertas.md](limites-alertas.md) | Proposto |
| 6. What-if completo e escopo | [escopo-what-if.md](escopo-what-if.md) | Validada pelo líder |
| 7. Latência < 2 s e antecedência de 30 a 45 min | [requisitos-tempo.md](requisitos-tempo.md) | Latência: validado pelo líder. Antecedência: proposta, depende da revisão do SLA-2. |

“Proposto” quer dizer que o valor ou a regra ainda precisa ser validado pelo líder (Andrews Queiroz), pelo mentor (Matheus De La Barra) e pelo cliente (Tarcísio Fernandes) antes de virar código.
> * “Validado pelo líder” quer dizer que o líder aprovou e que o mentor e o cliente ainda vão confirmar.
> * "Em revisão" quer dizer que o item foi validado antes e voltou para ajuste por causa do feedback da reunião.

## Decisões pendentes

| Decisão | Onde |
|---|---|
| Nível de risco "crítico" (o backlog pede 4 níveis; o sistema tem 3) | [mapa-historias-h1-h4.md](mapa-historias-h1-h4.md) |
| Valores dos limites dos alertas | [limites-alertas.md](limites-alertas.md) |
| Meta de 90 min do SLA-2 (reaberta: foi calculada só para carregamento e precisa considerar descarga) | [sla-definicoes.md](sla-definicoes.md) |
| Foco em descarga (recebimento) além de carga, e tempo por tipo de carga | [sla-definicoes.md](sla-definicoes.md) |

## Feedback da reunião e escopo do MVP

Pontos levantados na reunião com o mentor (Matheus De La Barra): foco em descarga/recebimento, revisão do cálculo do SLA, entrada de dados de chegada, descarga interrompida e consolidação de containers.

**Decisão do líder:** priorizar o MVP. Entram agora a revisão do SLA e o foco em descarga. Ficam fora do MVP, a confirmar com o cliente (Tarcísio Fernandes): telas de cadastro de doca e de chegada prevista, tratamento de descarga interrompida e consolidação de containers por empacotamento.

Aguardando retorno escrito do mentor e do cliente.
