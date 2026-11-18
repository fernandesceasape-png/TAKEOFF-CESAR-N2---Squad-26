# P1 — Definição dos SLAs

Item 2 do card P1: definir início, término, entidade e fuso de cada SLA e o tratamento de prazo ausente.
> Status: **validado** (retorno do cliente em 16/10/2026): fórmula simplificada no MVP, com os parâmetros em configuração.

O projeto tem mais de um SLA. Cada um mede uma coisa diferente e tem a sua entidade:

| SLA | Entidade | Início | Término | Meta | Situação |
|---|---|---|---|---|---|
| SLA-1 — Espera no gate | Visita (`visitId`) num gate | `gate.arrival` (em ticks) | `gate.loading_started` (em ticks) | Espera ≤ 30 min e fila ≤ 6 cargas | Implementado (S02, `riskService.js`) |
| SLA-2 — Permanência no gate | Visita (`visitId`) num gate | `gate.arrival` (em ticks) | `gate.loading_finished` (em ticks) | ≤ 90 min (padrão do MVP, configurável) | Medido na referência de risco (P6, `riskReferenceService.js`); alerta com antecedência de 30 a 45 min na P7 (`sla2_forecast`) |
| SLA-3 — Idade do pedido | Pedido (`VBAK-VBELN`) | Criação do pedido (`VBAK-ERDAT`) | Pedido entregue | Atenção aos 7 dias, próximo do crítico aos 15, crítico aos 30 | A implementar |
| SLA-4 — Tempo de resposta da plataforma | Solicitação de simulação ou análise | Recebimento de uma solicitação válida | Resultado apresentado ao usuário | < 2 s | Medido no dashboard (ver [requisitos de tempo](requisitos-tempo.md)) |

> **Base de tempo na simulação:** o motor conta o tempo em minutos simulados (cada tick = `tickMinutes`, padrão 5 min). Por isso a espera do SLA-1 e a permanência do SLA-2 são medidas em `waitMinutes`/ticks, e não pela diferença entre os `occurredAt`, que são horários reais. Com dados reais (SAP/telemetria), os dois coincidem.

## SLA-1 — Espera no gate

Mede quanto a carga espera na fila antes de começar a ser carregada ou descarregada. É a dor principal da entrevista: espera de cerca de 30 min até o encarregado liberar a descarga.

- O risco é calculado pelo maior entre `espera / 30 min` e `fila / 6` (contrato do S02, seção 3).
- Os valores são configuráveis em `PUT /simulation/config` (`slaWaitMinutes`, `maxQueueSize`).

## SLA-2 — Permanência no gate

Mede o tempo total da carga no gate: espera e operação (carregamento ou descarga; os eventos `gate.loading_*` valem para os dois).

- O tempo da operação é estimado por uma fórmula simplificada baseada no peso: `T = 10 min + 0,8 min × peso (t)`. É a decisão do MVP, validada pelo cliente: evita depender de dados que o SAP raramente expõe, como paletização e método de descarga. Com as cargas do dump (3,4 t a 40 t), T vai de 13 a 42 min (15 a 45 min na simulação, porque o motor arredonda para ticks de 5 min).
- A fórmula fica numa função dedicada (ex.: `calculaTempoDescarga(peso)`) e seus parâmetros (10 min e 0,8 min/t) ficam em configuração, não no código. Assim, os valores reais podem ser ajustados depois sem mudar a lógica.
- Meta de 90 min (padrão do MVP, configurável): cobre 30 min de espera e a operação mais longa do dump, com folga. Com a espera no limite de 30 min, isso vale para cargas de até cerca de 62 t. Acima disso, o prazo precisa ser calculado por visita (T + espera máxima + folga).
- Evolução: o tempo real depende do tipo de carga (90 t de madeira e 90 t de banana não levam o mesmo tempo), da paletização e do método de descarga. Previsto um fator multiplicador por tipo de carga (padrão 1,0), numa tabela provisória que o cliente vai refinar, e, por sugestão do mentor, volume ou densidade além do peso.

## SLA-3 — Idade do pedido

Mede há quantos dias um pedido está pendente. Ainda não existe no dashboard (a implementar). Conta dias corridos:

| Idade | Nível |
|---|---|
| < 7 dias | Sem alerta |
| 7 a 14 dias | Atenção |
| 15 a 29 dias | Próximo do crítico |
| 30 dias ou mais | Crítico |

## SLA-4 — Tempo de resposta da plataforma

SLA técnico, não operacional: mede quanto a plataforma demora para responder.

- **Início:** a plataforma recebe uma solicitação válida de simulação ou análise logística.
- **Término:** o sistema apresenta o resultado ao usuário.
- **Entidade:** cada solicitação de simulação ou análise.
- **Meta:** < 2 s. No caso do alerta crítico, mede-se do `emittedAt` do evento até o alerta aparecer na tela.

## Fuso horário

- **Armazenamento:** UTC em ISO 8601 (ex.: `2026-10-14T12:00:00Z`), como os eventos do S02 já fazem.
- **Exibição:** horário de Brasília. Usar `America/Recife` (UTC−3, sem horário de verão), que é o fuso da operação em Suape. Hoje o deslocamento é o mesmo de `America/Sao_Paulo`.
- **Por que separar:** a conta de prazos fica em UTC e não depende do relógio do navegador. A idade do pedido (SLA-3) é calculada no navegador e deve usar `America/Recife` para não virar o dia errado.

## Prazo ausente

Quando uma entidade não tem prazo definido, o sistema:

1. **Não assume um prazo arbitrário.**
2. Deixa a entidade fora do cálculo de risco daquele SLA e mostra "prazo ausente" na tela.
3. Registra uma inconsistência do tipo "prazo ausente" (história H4), com entidade, origem e data/hora.
4. Pede a definição ao responsável (coordenadora logística).

Casos previstos:

| Caso | Exemplo | SLA afetado |
|---|---|---|
| Pedido sem data de criação | `VBAK-ERDAT` vazio | SLA-3 |
| Visita sem horário de chegada | Evento sem `occurredAt` | SLA-1 e SLA-2 |
| SLA não configurado (para integração futura) | `slaWaitMinutes` sem valor | SLA-1 |

## Decisões validadas

- Tempo da operação: fórmula simplificada no MVP (`T = 10 min + 0,8 min × peso`), numa função dedicada e com parâmetros em configuração
- Meta de 90 min do SLA-2 como padrão do MVP, configurável
- O SLA-3 conta dias corridos