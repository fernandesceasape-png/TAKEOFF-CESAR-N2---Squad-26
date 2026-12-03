# P1 — Mapa das histórias H1 a H4

Item 4 do card P1: mapear H1–H4 para entradas, saídas, falhas e cenários de aceite.
> Status: **validado** (retorno do cliente em 16/10/2026).

H1 a H4 são as Histórias 1 a 4 do backlog (entrega 2.0). Este mapa reaproveita o que já existe no S02 ([contrato de eventos](../api-contracts/simulation-events.md)) e os endpoints planejados na entrega 3.0/4.0.

| Sigla | História | Persona | Situação hoje |
|---|---|---|---|
| H1 | Monitoramento logístico em tempo real | Mariana (coordenadora) | Eventos, SSE e dashboard implementados (S02/S03) |
| H2 | Alertas antecipados de risco de SLA | Leandro (operador) e Mariana | Risco atual e previsão de SLA-2 implementados; a referência determinística atende às metas nos dados sintéticos (P7/P9) e o modelo leve roda em *shadow* |
| H3 | Recomendação de ações operacionais | Leandro | Sugestão de container existe (`/containers/suggestions`); redirecionamento de doca pendente |
| H4 | Inconsistências nos dados do SAP | Rafael (analista SAP/AMS) | P5: registro, consulta, análise/resolução com histórico e testes de bloqueio por operação implementados |

Termos conforme o [glossário](glossario-sap-ams.md) e SLAs conforme a [definição dos SLAs](sla-definicoes.md).

## H1 — Monitoramento logístico em tempo real

**Entradas**
- Eventos do simulador: `gate.arrival`, `gate.loading_started`, `gate.loading_finished`, `gate.unavailable`, `gate.restored`, `queue.surge`
- Dump SAP simulado: `VBAK` (pedidos), `LIPS` (entregas), `VEKP` (containers)
- Configuração da simulação (`GET/PUT /simulation/config`)

**Saídas**
- `GET /events` e `GET /events/stream` (SSE) com os eventos
- `GET /simulation/gates` com fila, espera, risco e status de cada gate
- Dashboard atualizado sem recarregar a página
- Consolidação P4: `GET /operations/state` e mensagem SSE `operations`, com filtros, horários separados e saúde da fonte. Ver [contrato, regras e limites](../api-contracts/operational-state-v1.md).

**Falhas**
- Evento duplicado, fora de ordem ou com campo obrigatório ausente
- Backend fora do ar ou stream interrompido
- Dado desatualizado na tela sem o usuário perceber

**Cenários de aceite**
1. Dado o backend rodando, quando um evento é emitido, então o dashboard atualiza sem recarregar a página; no caso de evento crítico, o alerta aparece em menos de 2 s (ver [requisitos de tempo](requisitos-tempo.md)).
2. Dado o stream caiu, quando o navegador reconecta, então os eventos perdidos são reenviados a partir do `Last-Event-ID`.
3. Dado o backend fora do ar, quando o dashboard tenta atualizar, então mostra o indicador de dados desatualizados ou indisponíveis.
4. Dado um evento com `eventId` já recebido, quando chega de novo, então não é contado duas vezes (ingestão idempotente da P3; snapshots da P4 substituem o estado, sem incrementar contadores por replay).

## H2 — Alertas antecipados de risco de SLA

**Entradas**
- Tempo de espera na fila e de permanência no gate
- Tamanho da fila e disponibilidade do gate
- Prazo restante do SLA: espera no gate (SLA-1) e permanência no gate (SLA-2)
- Histórico do gate (média de permanência)

**Saídas**
- Alerta com: carga afetada, causa provável, horário previsto de estouro, nível de risco, confiança e ação sugerida
- Estado do alerta: aberto, reconhecido ou descartado
- Histórico de alertas e decisões

**Falhas**
- Telemetria ausente ou insuficiente
- Modelo de IA indisponível (usa a regra determinística do S02 como fallback)
- Alerta repetido para o mesmo problema
- Falso positivo em pico passageiro (ver [limites dos alertas](limites-alertas.md))

**Cenários de aceite**
1. Dado um risco previsto no SLA-2, quando o estouro está entre 30 e 45 min à frente, então o alerta é emitido nessa janela.
2. Dado um gate sem telemetria suficiente, quando o motor avalia o risco, então não emite alerta e mostra "previsão indisponível / baixa confiabilidade".
3. Dado um alerta aberto para um gate e causa, quando o risco continua, então não é criado um segundo alerta igual.
4. Dado um alerta, quando o operador reconhece ou descarta, então a decisão fica registrada no histórico.

## H3 — Recomendação de ações operacionais

**Entradas**
- Capacidade, peso, localização, distância, tipo de carga, prazo de SLA e disponibilidade de doca
- Situação atual dos gates (`/simulation/gates`) e containers disponíveis (`/containers/suggestions`)

**Saídas**
- Lista ordenada de recomendações com justificativa, fatores usados e confiança
- Decisão humana registrada (aceitar, rejeitar ou alterar) e resultado posterior

**Falhas**
- Peso, capacidade ou localização inválidos ou desconhecidos
- Duas cargas recomendadas para o mesmo recurso ao mesmo tempo
- Container incompleto liberado para sair da doca

**Cenários de aceite**
1. Dado um gate com tendência de saturação, quando o operador consulta, então recebe ao menos uma doca alternativa com menor ocupação prevista.
2. Dado dados de peso, capacidade ou local inválidos, quando a recomendação seria gerada, então ela é bloqueada e o motivo aparece.
3. Dado uma recomendação, quando o operador aceita, rejeita ou altera, então a decisão é registrada e nada é executado sem ele.
4. Dado um container com carga incompleta, quando está para sair da doca, então é sinalizado antes da saída. (Dor confirmada na entrevista: retorno no meio da rota para completar o carregamento.)

## H4 — Inconsistências nos dados do SAP

**Entradas**
- Eventos e dump SAP (`VBAK`, `LIPS`, `VEKP`)

**Saídas**
- Lista de inconsistências com tipo, gravidade, entidade afetada, origem e data/hora (`GET /data-issues`)
- Status da inconsistência: aberta, analisada ou resolvida
- Histórico com responsável declarado, análise, resolução e referência da correção na fonte (`POST /data-issues/:issueId/actions`). Resolver não altera a fonte nem dispensa validação; recorrência reabre a ficha.

**Falhas**
- Pedido sem container, entrega sem pedido, local desconhecido
- Prazo ausente (ver [definição dos SLAs](sla-definicoes.md))
- Evento duplicado ou dado contraditório
- Dado inválido chegando à previsão ou à recomendação

**Cenários de aceite**
1. Dado uma entrega cujo pedido não existe em `VBAK`, quando é processada, então gera inconsistência "entrega sem pedido" e fica fora da previsão e da recomendação. (A P2 descarta essas entregas e a P5 registra a ficha; ver [registro de inconsistências](../api-contracts/data-issues-v1.md).)
2. Dado várias inconsistências, quando o analista filtra por período, tipo, gravidade ou entidade, então só as correspondentes aparecem.
3. Dado uma inconsistência, quando o analista marca como resolvida, então ela sai da lista de abertas e o histórico é mantido.

## Decisão

**Decisão do líder, validada:** manter 3 níveis (baixo, médio, alto = SLA estourado). O backlog (H2, tarefa 3) passa de 4 para 3 níveis. "Crítico" fica como evolução, se o cliente pedir.
