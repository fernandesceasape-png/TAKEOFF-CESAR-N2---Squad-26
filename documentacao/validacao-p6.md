# P6 — verificação do checklist e lacuna corrigida

> Auditoria feita em 05/11/2026 na branch `feature/p6-referencia-deterministica-ia`.
> Referência do checklist: descrição do PR #28.

## Resultado por item

| Item do checklist | Situação | Evidência |
|---|---|---|
| Calcular referência de risco com SLA, permanência, fila, disponibilidade e telemetria | **Implementado** | `riskReferenceService.js`; `risk-reference.test.js` |
| Aplicar persistência mínima do pico e evitar alertas repetidos | **Implementado** | `riskAlertService.js`; `risk-guards.test.js` |
| Sinalizar previsão indisponível ou baixa confiança com dados insuficientes | **Implementado** | `riskReferenceService.js`; `risk-reference.test.js` |
| Criar contrato do adaptador com timeout, validação, versão e identificação | **Implementado** | `riskAdapterService.js`; `risk-adapter.test.js` |
| Registrar entradas, resultados e desfechos para comparação | **Implementado** | `riskDecisionLogService.js`; `risk-monitor.test.js` |
| Detectar cenário extremo, suspender recomendações e encaminhar decisão humana | **Implementado nesta rodada** | backend já detectava/suspendia; faltava a tela para visualizar alertas e registrar a decisão. Novo `RiskProtectionPanel.tsx`, `useRiskState.ts` e proxies `/api/risk/*` |

## Por que o último item estava desmarcado

O backend já tinha `riskGuardService.js`, `riskMonitorService.js`, `POST /risk/extreme-episodes/:episodeId/decision`
e notificação por SSE. O painel existente só mostrava a suspensão nas sugestões; alertas e decisão
estavam disponíveis apenas por API/SSE. Faltava o **encaminhamento visual para a decisão humana**.
A tabela do PR dizia “implementado”, mas o checkbox estava desmarcado — a lacuna era de UI, não de detecção.

## Correções feitas durante a auditoria

1. **Desfecho de alerta por SLA correto.** Um estouro de permanência (SLA-2) não confirma mais
   um alerta de espera/fila (SLA-1) do mesmo gate. `alertCausesForBreach` em `riskAlertService.js`
   e uso em `riskMonitorService.js`; teste novo em `risk-monitor.test.js`.
2. **Falso positivo não serve como aviso prévio.** Alertas já marcados como `false_positive`
   não contam como antecedência para um estouro posterior de SLA-2.
3. **Modo do registro de decisões.** Falha de gravação agora aparece como `degraded`, e não
   como `persistent`, em `getLogStatus()`.
4. **Suspensão visível mesmo sem entregas pendentes.** `ContainerSuggestionsPanel` não mostra
   mais “todas as entregas alocadas” quando o cenário extremo está ativo.
5. **Nova tela de proteções da IA.** Mostra telemetria, referência por doca, alertas abertos,
   episódio extremo e formulário de decisão humana. A decisão fica registrada, mas não libera
   as sugestões automaticamente.

## Limites que continuam valendo

- Sem alerta dedicado de antecedência de 30 a 45 min (H2).
- Sem reconhecimento de alertas (H2).
- Decisão humana com identidade declarada, sem autenticação (como na P5).
- Nenhum modelo externo conectado; a referência determinística é a autoridade.
- A suspensão termina quando as condições do cenário extremo deixam de existir, não pela decisão.

## Verificação executada

- Backend: `npm test` — **137/137**.
- Frontend: `node --test src/lib/*.test.mjs` — **42/42**.
- Frontend: `npm run type-check` — sem erros.
- Frontend: `npm run build` — compilação concluída.
- Smoke test: `GET /api/risk/state`, `GET /api/containers/suggestions`, `POST /api/risk/extreme-episodes/:id/decision`
  e submissão do formulário no navegador.
