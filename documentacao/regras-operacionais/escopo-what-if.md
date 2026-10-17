# P1 — Escopo do what-if

Item 6 do card P1: confirmar o what-if completo e formalizar seu escopo.
> Status: **validado** (retorno do cliente em 16/10/2026).

## O que é o what-if no LogiTwin

Rodar no gêmeo digital um cenário hipotético ("e se a doca 2 parar por 1 h?") e ver o impacto em filas, esperas e risco de SLA antes que aconteça na operação.

## Dentro do escopo (MVP)

Tudo abaixo já funciona no backend (S02), pelos endpoints do [contrato](../api-contracts/simulation-events.md).

| Cenário | Como acionar | Parâmetros |
|---|---|---|
| W1 — Pico de chegadas | `POST /simulation/stress` com `queue_surge` | `gateId`, `size` (1 a 50) |
| W2 — Doca indisponível | `POST /simulation/stress` com `dock_down` | `gateId`, `durationTicks` (1 a 1000; 1 h = 12 ticks) |
| W3 — Aumento de demanda | `PUT /simulation/config` | `arrivalProbability` (0 a 1) |
| W4 — Mudança de SLA | `PUT /simulation/config` | `slaWaitMinutes`, `maxQueueSize` |
| W5 — Combinação | Acionar W1 a W4 em sequência no mesmo tick | — |

**Como rodar um cenário de forma reproduzível**
1. Pausar (`running: false`)
2. Resetar (`POST /simulation/reset`)
3. Acionar o cenário
4. Retomar (`running: true`)

Com a mesma `seed`, o resultado se repete (só mudam os horários).
> Atenção: o reset não restaura a configuração. Depois de um cenário W3 ou W4, volte `arrivalProbability`, `slaWaitMinutes` e `maxQueueSize` aos padrões (0,3 / 30 / 6) antes de rodar a linha de base.

**Como comparar**
- A **linha de base** é a mesma `seed` rodada sem o cenário até aproximadamente o mesmo tick (leia tick em GET /simulation/gates).
- Indicadores comparados: fila máxima por gate, espera máxima, quantidade de eventos com risco `high` e tempo até o gate voltar a risco low

## Fora do escopo (MVP)

- **Simulação paralela (sandbox):** hoje o what-if roda na própria simulação, não numa cópia ao lado da operação.
- **Endpoint de comparação automática:** a comparação com a linha de base é feita lendo os eventos, sem um relatório pronto.
- **Testar uma recomendação antes de aplicar** ("e se eu mandar este caminhão para o gate 3?"): depende da H3.
- **Fatores externos:** clima, trânsito e greve.
- **SAP real** e mais de um porto.
- **Avançar N ticks de forma controlada:** hoje a comparação é aproximada.
- Interface no dashboard para acionar cenários (hoje só pela API).

## Ponto para o líder confirmar

O card fala em "what-if **completo**". Se "completo" significa comparar o cenário com a linha de base **lado a lado, sem parar a simulação principal**, falta:

1. Clonar o estado atual da simulação numa cópia isolada
2. Rodar o cenário na cópia por N ticks
3. Endpoint que devolve os indicadores das duas lado a lado (ex.: `POST /simulation/what-if`)

Se o MVP aceita o fluxo "pausar → resetar → cenário → retomar", o escopo acima já está atendido.

| Confirmado por | Data | Decisão |
|---|---|---|
| Andrews (líder) e Tarcísio (cliente) | 16/10/2026 | MVP: fluxo pausar → resetar → cenário → retomar. Sandbox e comparação lado a lado ficam como evolução. A confirmar com mentor e cliente. |
