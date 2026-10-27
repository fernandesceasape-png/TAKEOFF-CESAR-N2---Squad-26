# P5 — Registro de inconsistências (H4)

**Versão: 1.0.0.** Item 1 do card P5: registrar entidade, evento de origem, tipo, gravidade, data e impacto de cada inconsistência. Persona: Rafael, analista SAP/AMS ([glossário](../regras-operacionais/glossario-sap-ams.md)). História: H4 do [mapa H1–H4](../regras-operacionais/mapa-historias-h1-h4.md).

> Status: **registro implementado**. Consulta com filtros e painel (item 2) e análise/resolução (item 3) ainda pendentes. A regra de gravidade da seção 4 é proposta da P5 e precisa ser validada com o squad e o instrutor.

## 1. Relação com a P2

A [P2](operational-data-v1.md) **detecta** inconsistências e **bloqueia** dado inválido por operação (`blockedOperations`). `GET /data-quality` recalcula essa auditoria a cada chamada e não guarda histórico.

A P5 **registra** cada inconsistência numa ficha persistente, com identificador, gravidade, origem e datas. O registro é aditivo:

- `GET /data-quality` e o contrato da P2 não mudam.
- As regras de bloqueio continuam sendo da P2. A ficha registra o impacto, não o decide.
- Os códigos de tipo da P2 são reaproveitados; a P5 acrescenta apenas os tipos das origens novas (seção 3).

## 2. Ficha

```json
{
  "issueId": "ISS-95d60c01afbd",
  "fingerprint": "OVER_CAPACITY|data/data.json|vekp_units|CONT_998877|0|brgew|recommendation",
  "type": "OVER_CAPACITY",
  "severity": "medium",
  "entity": { "table": "vekp_units", "recordId": "CONT_998877", "index": 0, "field": "brgew" },
  "origin": { "kind": "source_audit", "source": "data/data.json", "eventId": null },
  "reason": "Peso bruto da carga acima da capacidade útil configurada de 30 t.",
  "details": null,
  "impact": {
    "blockedOperations": ["recommendation"],
    "description": "Fica fora de: sugestões de alocação de contêiner."
  },
  "firstDetectedAt": "2026-10-27T21:55:25.120Z",
  "lastDetectedAt": "2026-10-27T21:55:31.480Z",
  "occurrences": 2,
  "status": "open"
}
```

| Campo | Tipo | Significado |
|---|---|---|
| `issueId` | string | `ISS-` + 12 hexadecimais, derivado do `fingerprint`. O mesmo problema mantém o mesmo ID entre reinícios |
| `fingerprint` | string | Impressão digital usada para não duplicar fichas (seção 5) |
| `type` | string | Código da P2 (`OVER_CAPACITY`, `INVALID_REFERENCE`...) ou um dos tipos da seção 3 |
| `severity` | `low` \| `medium` \| `high` | Ver seção 4 |
| `entity` | objeto | `table`, `recordId`, `index` (base zero) e `field`. Campos podem ser `null` quando não há registro identificável |
| `origin` | objeto | `kind` (seção 3), `source` (arquivo ou rota) e `eventId` do evento que causou o problema, quando houver |
| `reason` | string | Motivo em português |
| `details` | array de strings \| `null` | Erros de validação, quando houver. **Nunca contém o payload recebido** |
| `impact` | objeto | `blockedOperations` (`orders`, `simulation`, `recommendation`, `telemetry`) e `description` legível |
| `firstDetectedAt` / `lastDetectedAt` | ISO 8601 UTC com ms | Primeira e última detecção. Exibição em `America/Recife` ([SLAs](../regras-operacionais/sla-definicoes.md)) |
| `occurrences` | inteiro ≥ 1 | Quantas vezes o mesmo problema foi detectado |
| `status` | `open` | Nesta versão toda ficha nasce e permanece `open`. O item 3 acrescenta análise e resolução |

## 3. Origens

| `origin.kind` | Quando | `type` | `impact.blockedOperations` |
|---|---|---|---|
| `source_audit` | Na subida do backend, a auditoria da P2 sobre `data/data.json` | Código da P2 | O da P2 |
| `telemetry_rejected` | `POST /events/telemetry` recusado com 400, inclusive JSON malformado | `INVALID_TELEMETRY` | `["telemetry"]` |
| `telemetry_duplicate` | Telemetria com `eventId` já recebido (ignorada pela idempotência da P3) | `DUPLICATE_EVENT` | `[]` |
| `event_validation` | Evento gerado pelo simulador reprovado no `validateEvent` e não publicado | `INVALID_EVENT` | `["simulation"]` |

Um `eventId` externo só é guardado se for texto de até 128 caracteres; caso contrário fica `null`. Fonte com estrutura inválida continua impedindo a subida do backend (P2), antes de o registro ser gravado.

## 4. Gravidade

Derivada do impacto, para acompanhar a P2 se o bloqueio de um código mudar. Três níveis, como o risco ([decisão do mapa H1–H4](../regras-operacionais/mapa-historias-h1-h4.md#decisão)).

| Gravidade | Regra | Exemplos |
|---|---|---|
| `high` | Bloqueia qualquer operação além da recomendação (consulta, simulação ou ingestão) | Entrega sem pedido (`INVALID_REFERENCE`), `DUPLICATE_ID`, `UNSUPPORTED_UNIT`, telemetria recusada, evento interno inválido |
| `medium` | Bloqueia apenas a recomendação | `OVER_CAPACITY`, `UNKNOWN_LOCATION`, `UNKNOWN_CONTAINER_TYPE` |
| `low` | Não bloqueia nenhuma operação | Telemetria duplicada |

## 5. Deduplicação

O mesmo problema detectado de novo não cria outra ficha: atualiza `lastDetectedAt` e soma 1 em `occurrences`. A auditoria roda a cada subida, então `occurrences` conta também as subidas em que o problema continuava na fonte.

| Origem | Fingerprint |
|---|---|
| `source_audit` | tipo, fonte, tabela, `recordId`, `index`, campo e operações bloqueadas. As operações separam a ambiguidade que a P2 registra uma vez para `orders` e outra para `recommendation` |
| `telemetry_rejected` | tipo e `eventId`; sem ID, o conjunto de erros |
| `telemetry_duplicate` | tipo e `eventId` |
| `event_validation` | tipo, `eventType` e campos violados. O ID do evento muda a cada tick e não entra |

## 6. Armazenamento

- Arquivo `data/data_issues.json` (array de fichas), com a mesma escrita atômica da telemetria da P3. Caminho alternativo pela variável `DATA_ISSUES_PATH`.
- Gerado em execução e ignorado no git; não é fixture.
- O registro grava em disco só depois de `initDataIssueRegistry()`, chamado na subida real (`npm start`). Testes que carregam o `server.js` não alteram o arquivo real.
- `POST /simulation/reset` **não** apaga as fichas: o histórico é mantido.
- Falha ao gravar não derruba a simulação nem a ingestão: a ficha fica em memória e o erro vai para o log.
- Arquivo ilegível ou com formato inválido na subida não é sobrescrito: a gravação é desativada e o erro vai para o log.

Ainda não há endpoint de consulta. `GET /data-issues`, com filtros por período, tipo, gravidade e entidade, é o item 2 do card.
