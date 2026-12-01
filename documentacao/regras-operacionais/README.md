# P1 — Regras operacionais e validação do problema

Card P1 do Trello: acordar regras operacionais e validar o problema. Reaproveita as definições do S02 ([contrato de eventos](../api-contracts/simulation-events.md)).

| Item do card | Arquivo | Situação |
|---|---|---|
| 1. Entrevista humana com data, função, respostas e conclusões | [entrevista-validacao.md](entrevista-validacao.md) | Realizada |
| 2. Início, término, entidade e fuso de cada SLA e prazo ausente | [sla-definicoes.md](sla-definicoes.md) | Validado |
| 3. Glossário e SAP/AMS | [glossario-sap-ams.md](glossario-sap-ams.md) | Validado |
| 4. H1–H4: entradas, saídas, falhas e cenários de aceite | [mapa-historias-h1-h4.md](mapa-historias-h1-h4.md) | Validado |
| 5. Persistência de picos, falsos positivos, confiança, dados mínimos e eventos extremos | [limites-alertas.md](limites-alertas.md) | Validado |
| 6. What-if completo e escopo | [escopo-what-if.md](escopo-what-if.md) | Validado |
| 7. Latência < 2 s e antecedência de 30 a 45 min | [requisitos-tempo.md](requisitos-tempo.md) | Latência: validada; antecedência: implementada e avaliada na P7/P9 (dados sintéticos), com o modelo leve em *shadow* |

"Validado" quer dizer que o cliente (Tarcísio Fernandes) revisou os arquivos e deu retorno por escrito em 16/10/2026, sem objeções, e que o líder (Andrews Queiroz) aprovou. O mentor (Matheus De La Barra) acompanhou a reunião, e os pontos que ele levantou (descarga, tipo de carga e volume/densidade) foram tratados com o cliente e registrados como evolução. Os pontos sem comentário foram tomados como aprovados.

## Decisões

| Decisão | Resultado | Onde |
|---|---|---|
| Tempo de operação por carga | Fórmula simplificada no MVP: `T = 10 min + 0,8 min × peso`, em uma função dedicada, com os parâmetros em configuração (não no código). Fator por tipo de carga (padrão 1,0) fica como evolução, com tabela provisória | [sla-definicoes.md](sla-definicoes.md) |
| Meta do SLA-2 | 90 min como padrão do MVP, configurável (vale para cargas de até cerca de 62 t; o dump atual vai até 40 t) | [sla-definicoes.md](sla-definicoes.md) |
| Nível de risco "crítico" | Manter 3 níveis (baixo, médio, alto), com o alto já significando SLA estourado | [mapa-historias-h1-h4.md](mapa-historias-h1-h4.md) |
| Valores dos limites dos alertas | Valores propostos mantidos como padrão do MVP; calibrar com a simulação | [limites-alertas.md](limites-alertas.md) |

## Feedback da reunião e escopo do MVP

Pontos levantados na reunião com o mentor (Matheus De La Barra): foco em descarga/recebimento, revisão do cálculo do SLA, entrada de dados de chegada, descarga interrompida, consolidação de containers e uso de volume/densidade.

**Retorno do cliente (Tarcísio Fernandes), por escrito em 16/10/2026**
- A estrutura e a documentação da P1 foram aprovadas.
- Para o MVP, usar a fórmula simplificada baseada no peso. O SAP raramente expõe paletização ou método de descarga (o peso vem de `BRGEW`/`NTGEW`).
- Requisito de arquitetura: encapsular a fórmula em uma função dedicada (ex.: `calculaTempoDescarga(peso)`) e manter os parâmetros em configuração, para plugar depois um fator por tipo de carga ou paletização sem alterar a lógica.
- Pode-se usar uma tabela provisória (valores padrão) de produtividade por tipo de carga; os valores reais serão refinados depois.

**Decisão do líder:** priorizar o MVP. Ficam fora do MVP: telas de cadastro de doca e de chegada prevista, tratamento de descarga interrompida, consolidação de containers por empacotamento e uso de volume/densidade no cálculo. O cliente orientou seguir com as próximas etapas do backlog e não pediu essas funcionalidades.
