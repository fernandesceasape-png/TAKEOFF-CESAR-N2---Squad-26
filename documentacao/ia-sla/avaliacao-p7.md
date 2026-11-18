# P7 — Antecedência, proteções, resposta humana e comparação com a referência

Itens 4 a 7 do card **P7 — Entregar o motor preditivo de SLA (H2)**. Os itens 1 a 3 (dados versionados, seleção de abordagem e saída da previsão) estão nos PRs #30, #33 e #32.

> Status: **entregue para revisão do squad.** Todos os números abaixo vêm de dados **sintéticos** do simulador e descrevem o simulador, não a operação de Suape.

Contrato da API: [risk-reference-v1.md, seção 9](../api-contracts/risk-reference-v1.md). Metas: [limites-alertas.md](../regras-operacionais/limites-alertas.md).

## Como reproduzir

```bash
cd simulation-engine/backend_logitwin_2
npm run evaluate:sla                       # tabela no terminal
node scripts/compare-sla-strategies.js --json relatorio.json   # relatório completo
node --test tests/sla-forecast.test.js     # os mesmos cenários como teste
```

O script roda o motor real, sem timer (`simulation.runTicks`), com seed fixa. A mesma versão do código produz sempre os mesmos números; o teste confere isso rodando a comparação duas vezes.

## 4. Antecedência de 30 a 45 min nos cenários de aceite

### O que mudou

A previsão da `1.1.0` olhava só a carga em operação e a próxima da fila. No cenário de 6 cargas de uma vez, o estouro da última só era previsto 20 min antes, fora da janela. A referência `1.2.0` simula a fila inteira, em ordem, com a fórmula de descarga e o tempo restante de doca fora. O teste confere que a permanência prevista por visita é igual à real no motor.

O alerta `sla2_forecast` abre quando faltam até 40 min para o estouro (`forecast.alertAtMinutesToBreach`), depois da persistência de 2 leituras. O estouro é detectado no primeiro tick acima de 90 min, então a antecedência medida fica em 40 min.

### Cenários de aceite (teste, seed 42)

| Cenário | O que acontece | Estouros do SLA-2 | Antecedência do alerta |
|---|---|---:|---|
| `fila-acumulada` | 6 cargas de uma vez no GATE_05, doca funcionando | 1 | 40 min |
| `doca-fora-com-fila` | GATE_02 fora por 60 min com 3 cargas | 2 | 40 e 40 min |
| `doca-cai-em-operacao` | GATE_03 cai por 70 min com uma carga em operação | 1 | 40 min |
| `pico-com-fluxo-normal` | Chegadas aleatórias (30% por tick) mais 5 cargas no GATE_04 | 2 | 40 e 40 min |
| `controle-fila-curta` | 2 cargas no GATE_01 | 0 | sem alerta (correto) |
| `controle-doca-volta-cedo` | GATE_01 fora por 20 min com 2 cargas | 0 | sem alerta (correto) |

Os 6 estouros tiveram aviso dentro da janela de 30 a 45 min, sem falso positivo. O monitor em execução registra a mesma antecedência em cada registro `breach` (`forecastLeadMinutes`) e em `GET /risk/comparison` (`averageLeadMinutes` e `leadInWindowRate`). A `leadInWindowRate` é sobre **todos** os estouros do SLA-2: um estouro sem aviso conta como fora da janela (3 avisados de 6 dão 50%, e não 100%).

### Cenário-limite (fora do total)

| Cenário | O que acontece | Resultado da referência |
|---|---|---|
| `limite-doca-cai-tarde` | GATE_02 com 3 cargas; a doca cai 60 min depois, por 60 min | Aviso com 25 min: **falso negativo** |

Nenhuma previsão avisa 30 min antes de uma falha que ainda não aconteceu. Ele fica no relatório para a meta não ser lida como garantia.

## 5. Proteções e contingência

Resumo (detalhe na seção 9 do contrato):

- Previsão incoerente ou com erro fica indisponível, com o motivo em `prediction.unavailableReason`. Risco, nível e confiança não mudam, e o alerta de antecedência não abre.
- A falha num gate não para os outros: aquele gate fica sem alerta automático no tick e a falha vai para o registro `contingency`.
- Se não dá para saber se o cenário é extremo, o alerta de antecedência fica suspenso (lado seguro).
- Em cenário extremo, nenhum alerta de antecedência novo abre; a coordenação decide (P6).
- Confiança abaixo de 0,5 ou telemetria parada, com erro ou perdida continuam bloqueando o alerta automático (P6).

## 6. Reconhecimento, descarte, ação humana e resultado posterior

- `POST /risk/alerts/:alertId/feedback` registra `acknowledged`, `dismissed` ou `action_taken` (com a ação descrita). `GET /risk/alerts/:alertId` mostra o alerta com as respostas e o desfecho.
- O desfecho vem depois: estouro confirma o alerta; sem estouro até o horário previsto + 15 min, ele vira falso positivo. O registro `alert_outcome` leva a resposta humana daquele momento.
- `GET /risk/comparison` cruza resposta e desfecho (`humanResponse.byResponse`) e destaca o descarte seguido de estouro (`dismissedButConfirmed`).
- O painel **Proteções da IA** mostra a previsão do SLA-2 por doca e, em cada alerta aberto, os botões Reconhecer, Descartar e Registrar ação, com a resposta e o resultado.

## 7. Modelo contra referência, com as métricas e os limites da P1

### Estratégias

| | Referência (A) | Modelo (B) |
|---|---|---|
| Identificação | `deterministic-reference@1.2.0` | `stay-regression@1.0.0` |
| Como prevê | Simula a fila com a fórmula de descarga e o tempo de doca fora | Regressão linear da permanência sobre fila na chegada e peso |
| Coeficientes | Parâmetros do SLA-2 (10 min + 0,8 min/t) | `1,48 + 17,19 × fila + 0,88 × peso` (min) |
| Dados | Não treina | 50 visitas de 4 cenários de treino (seeds 7, 11 e 13); erro médio no treino de 11,0 min |

Treino e teste não se misturam: seeds e cenários diferentes (o teste confere que nenhum cenário de aceite está no treino). As duas estratégias passam pela mesma regra de alerta (gatilho de 40 min e persistência) e são medidas contra os mesmos estouros reais.

### Resultado nos cenários de aceite

| Métrica (meta P1) | Referência | Modelo |
|---|---:|---:|
| Alertas de antecedência | 4 | 4 |
| Falso positivo (≤ 20%) | **0%** (0 de 4) | 50% (2 de 4) |
| Falso negativo (≤ 10%) | **0%** (0 de 6) | 50% (3 de 6) |
| Antecedência média (30 a 45 min) | **40 min** | 40 min (só nos 3 avisados) |
| Estouros avisados na janela | 6 de 6 | 3 de 6 |
| Dentro das metas | FP, FN e antecedência | só antecedência |

O modelo acerta quando a doca funciona (`fila-acumulada`, `pico-com-fluxo-normal`) e erra quando ela cai. Ele não sabe que a doca está parada: prevê permanência abaixo de 90 min e só percebe o estouro quando ele já aconteceu (no tick 19, nos dois cenários de doca). O alerta abre depois do estouro, então conta como falso negativo e, por não cobrir nenhum estouro, também como falso positivo. A referência previu os mesmos estouros desde o tick 1 ou 2.

### Como ler esse resultado

- **A referência gera os próprios dados.** O simulador usa a mesma fórmula de descarga que ela, e ela conhece a duração da parada da doca. Contra o simulador ela é quase um limite superior. Com operação real, o erro da fórmula vai aparecer.
- **A duração da parada vem do evento.** O `dock_down` informa quantos ticks a doca fica fora. Na operação real essa duração pode ser desconhecida, e a previsão fica pior.
- **Poucos cenários.** 6 estouros nos cenários de aceite. Uma taxa de 0% em 6 casos não prova que o modelo real ficará abaixo de 10%.
- **Conclusão:** mantém a decisão do item 2 (PR #33). A referência segue como motor de alerta; o modelo só roda em paralelo, quando houver dados reais com variação. A comparação já está pronta para rodar de novo com esses dados.

## Decisão registrada: o modelo fica em paralelo (shadow)

O backlog (História 2, tarefa técnica 2) pede um motor de IA/ML com regras determinísticas como fallback. Nesta entrega a ordem está **invertida de propósito**: a referência determinística decide os alertas e o modelo (`stay-regression@1.0.0`) só roda em `npm run evaluate:sla` e nos testes. LLM não foi implementada: o backlog fala em "LLMs e/ou modelos preditivos" e nenhum critério de aceite a exige.

**Por quê.** O modelo tem 50% de falso positivo e 50% de falso negativo contra as metas de 20% e 10%. Promovê-lo para cumprir a arquitetura pioraria o alerta e quebraria o limite de falso positivo da US3. O aceite é sobre a qualidade do alerta, não sobre a tecnologia.

**Critério de promoção** (todos, medidos por `npm run evaluate:sla` e `GET /risk/comparison`):

1. Falso positivo ≤ 20% e falso negativo ≤ 10%.
2. Antecedência média de 30 a 45 min no SLA-2.
3. Treino e avaliação em dados com estouros e variação (cenários de estresse e, quando houver, dados reais), com os desvios em relação à referência explicados.
4. Fallback abaixo do limite combinado com o squad, e versão, parâmetros e dados de treino registrados.

**Como promover.** Empacotar o modelo como estratégia pelo contrato de adaptador da P6 (`setShadowAdapter`), rodar a comparação e só então trocar a autoridade, com aprovação do squad. A referência continua como fallback.

**Limite atual.** O modelo é treinado em 50 visitas de cenários do simulador (seeds 7, 11 e 13), e não nos datasets versionados `predictive-sla-1.0.0` (PR #30), que ainda não têm estouro de SLA. Antes de promover, alinhar essas duas fontes.

## Decisões que precisam de validação

1. **Gatilho de 40 min.** Fica no meio da janela de 30 a 45 min. A configuração recusa valores que, descontada a persistência, saiam da meta.
2. **Antecedência medida pelo alerta de previsão.** `averageLeadMinutes` passou a usar o alerta `sla2_forecast`, e não o primeiro alerta qualquer do gate, que media espera e fila (SLA-1) e dava antecedência cedo demais. O falso negativo continua aceitando qualquer alerta do gate com 30 min de antecedência (regra da P6).
3. **Duração conhecida da parada.** A previsão usa a duração informada no `dock_down`. Validar com o cliente se a parada real tem previsão de retorno.
4. **Descartar encerra a resposta.** Depois de `dismissed` nada mais é aceito, para o descarte não ser apagado por uma ação posterior. Validar se a coordenação precisa reabrir.

## Limites

- Dados sintéticos e cenários curtos (60 ticks, 5 h simuladas). Nenhuma meta deve ser prometida ao cliente com base neles.
- Custo e latência de LLM continuam sem medição: nenhum modelo externo está conectado.
- Resposta humana com identidade declarada, sem autenticação, como na P5.
