# P5 — Registro de inconsistências (H4)

**Versão: 1.0.0.** Item 1 do card P5: registrar entidade, evento de origem, tipo, gravidade, data e impacto de cada inconsistência. Persona: Rafael, analista SAP/AMS ([glossário](../regras-operacionais/glossario-sap-ams.md)). História: H4 do [mapa H1–H4](../regras-operacionais/mapa-historias-h1-h4.md).

> Status: **itens 1–5 implementados e cobertos por testes**: registro, consulta, tratamento com histórico e verificação dos bloqueios. A regra de gravidade da seção 4 permanece proposta da P5, sujeita à validação do squad e do instrutor.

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
  "status": "open",
  "version": 2,
  "history": []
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
| `status` | `open`, `analyzed`, `resolved` | Situação do tratamento; não é autorização para ignorar validação |
| `version` | inteiro ≥ 1 | Incrementado a cada detecção e ação; impede sobrescrever uma ficha desatualizada |
| `history` | array | Ações em ordem de gravação, com autoria declarada, horário do servidor e transição de status |

## 3. Origens

| `origin.kind` | Quando | `type` | `impact.blockedOperations` |
|---|---|---|---|
| `source_audit` | Na subida do backend, a auditoria da P2 sobre `data/data.json` | Código da P2 | O da P2 |
| `telemetry_rejected` | `POST /events/telemetry` recusado com 400, inclusive JSON malformado | `INVALID_TELEMETRY` | `["telemetry"]` |
| `telemetry_duplicate` | Telemetria com `eventId` já recebido (ignorada pela idempotência da P3) | `DUPLICATE_EVENT` | `[]` |
| `event_validation` | Evento gerado pelo simulador reprovado no `validateEvent` e não publicado | `INVALID_EVENT` | `["simulation"]` |

Um `eventId` externo só é guardado se for texto de até 128 caracteres; caso contrário fica `null`. Fonte com estrutura inválida continua impedindo a subida do backend (P2), antes de o registro ser gravado.

Na telemetria, `eventId` mantém a semântica idempotente da P3: uma nova requisição com ID já recebido é ignorada, mesmo que o conteúdo seja diferente. A P5 registra `DUPLICATE_EVENT`, sem comparar payloads nem classificar essa divergência como contradição. A cobertura de contradições do item 5 refere-se às regras operacionais da seção 10; comparação de conteúdo de reenvios requer definição adicional de contrato.

## 4. Gravidade

Derivada do impacto, para acompanhar a P2 se o bloqueio de um código mudar. Três níveis, como o risco ([decisão do mapa H1–H4](../regras-operacionais/mapa-historias-h1-h4.md#decisão)).

| Gravidade | Regra | Exemplos |
|---|---|---|
| `high` | Bloqueia qualquer operação além da recomendação (consulta, simulação ou ingestão) | Entrega sem pedido (`INVALID_REFERENCE`), `DUPLICATE_ID`, `UNSUPPORTED_UNIT`, telemetria recusada, evento interno inválido |
| `medium` | Bloqueia apenas a recomendação | `OVER_CAPACITY`, `UNKNOWN_LOCATION`, `UNKNOWN_CONTAINER_TYPE` |
| `low` | Não bloqueia nenhuma operação | Telemetria duplicada |

## 5. Deduplicação

O mesmo problema detectado de novo não cria outra ficha: atualiza `lastDetectedAt` e soma 1 em `occurrences`. A auditoria roda a cada subida, então `occurrences` conta também as subidas em que o problema continuava na fonte.

Uma nova detecção de ficha **resolvida** a reabre automaticamente. Uma entrada `reopen`, de autoria `Sistema`, preserva o histórico anterior e explica a recorrência. A análise ainda em andamento (`analyzed`) é mantida. O fingerprint inclui o índice da linha: reordenar a fonte pode gerar outra ficha; não há reconciliação por identidade global entre arquivos diferentes.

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
- Falha ao gravar uma **detecção automática** não derruba a simulação nem a ingestão: a ficha fica em memória e o registro sinaliza `degraded` na consulta/painel.
- Uma **ação humana** só altera a memória e retorna sucesso depois da gravação atômica. Falha de escrita retorna `503`; não confirma análise/resolução.
- Arquivo ilegível ou com formato inválido na subida não é sobrescrito: a gravação é desativada, o erro vai para o log e o painel avisa que o histórico pode estar incompleto. Recuperar o arquivo e reiniciar para reativar.
- Fichas antigas `open`, sem `version`/`history`, são migradas para versão 1 e histórico vazio. Não se fabricam ações passadas. Históricos inválidos ou fichas duplicadas impedem a carga do arquivo.
- Persistência local em arquivo para **um processo de backend**. Não oferece transação entre múltiplos servidores nem autenticação de analistas.

## 7. Consulta: `GET /data-issues`

Item 2 do card. Atende o cenário 2 da H4: filtrar por período, tipo, gravidade e entidade. Resposta com `Cache-Control: no-store`.

### Filtros

Opcionais, combinados por **E**. Parâmetro desconhecido, vazio, repetido ou fora da regra retorna `400` com `error` e `details`, como na [P4](operational-state-v1.md).

| Parâmetro | Regra | Filtra por |
|---|---|---|
| `from` / `to` | Timestamp ISO UTC com milissegundos; `from <= to`; limites inclusivos | Período (abaixo) |
| `type` | Código em maiúsculas, como `OVER_CAPACITY` | `type` |
| `severity` | `high`, `medium`, `low` | `severity` |
| `table` | Nome em minúsculas, como `vekp_units` | `entity.table` |
| `recordId` | Texto exato, até 128 caracteres | `entity.recordId` |
| `origin` | Um dos `origin.kind` da seção 3 | `origin.kind` |
| `status` | `open`, `analyzed`, `resolved` | Situação atual do tratamento; omitido consulta todas |
| `limit` | Inteiro de 1 a 200; padrão 100 | Tamanho da lista |

`type` e `table` são validados pelo formato, não por uma lista fixa: um código bem formado sem fichas no momento devolve lista vazia.

**Período = ativo no período.** A ficha aparece se começou antes do fim e ainda foi vista depois do início: `firstDetectedAt <= to` e `lastDetectedAt >= from`. Um problema detectado em 20/10 e ainda presente em 27/10 aparece ao filtrar o dia 25/10. A API recebe UTC; o painel converte o dia escolhido em `America/Recife` (UTC−3) para o intervalo `D T03:00:00.000Z` a `D+1 T02:59:59.999Z`.

### Resposta

```json
{
  "contractVersion": "1.0.0",
  "registry": { "status": "persistent", "writable": true },
  "generatedAt": "2026-10-27T22:09:30.000Z",
  "total": 6,
  "matched": 1,
  "count": 1,
  "summary": { "high": 1, "medium": 0, "low": 0 },
  "options": {
    "types": ["INVALID_TELEMETRY", "OVER_CAPACITY"],
    "severities": ["high", "medium", "low"],
    "tables": ["telemetry_events", "vekp_units"],
    "origins": ["source_audit", "telemetry_rejected"]
  },
  "value": [ { "...": "fichas da seção 2, sem fingerprint" } ]
}
```

| Campo | Significado |
|---|---|
| `registry` | `persistent`, `memory` ou `degraded`; `writable` indica se ações podem tentar gravar. `degraded` não significa fonte sem problemas. Uma falha transitória pode permitir nova tentativa; arquivo corrompido desabilita escrita |
| `total` | Fichas registradas, sem filtro |
| `matched` | Fichas que atendem aos filtros |
| `count` | Fichas devolvidas em `value` (`matched` cortado por `limit`) |
| `summary` | Contagem por gravidade dentro do filtro (antes do `limit`) |
| `options` | Valores existentes em **todas** as fichas, para montar os filtros mesmo quando o recorte está vazio |
| `value` | Mais recente primeiro (`lastDetectedAt`), depois por gravidade. **Sem `fingerprint`**, que é detalhe interno |

## 8. Painel

Seção "Inconsistências de dados" no fim do dashboard, para a persona Rafael (analista SAP/AMS). O frontend usa o proxy `/api/data-issues`, como os outros painéis de dados SAP, e atualiza a cada 60 s.

- Cartões por gravidade; clicar num cartão filtra por ela.
- Filtros de período (dias de Recife), tipo, gravidade, tabela, registro, origem e status, com "Limpar filtros".
- Tabela com uma linha por ficha e detalhes expansíveis: motivo, impacto, primeira detecção, fonte e evento de origem, identificador da ficha e erros de validação.
- Horários sempre em `America/Recife`, independentemente do fuso do navegador.
- Estados distintos para "nenhuma inconsistência registrada", "nenhuma com estes filtros" e "não foi possível consultar". Erro nunca aparece como lista vazia.
- Em **Detalhes**, consultar o histórico e registrar análise, resolução ou reabertura. A resolução exige responsável, análise, resolução e referência/descrição da correção na fonte.
- Formulário preservado ao falhar; versão desatualizada solicita atualizar e conferir o histórico. Não há reenvio automático de ações.

## 9. Tratamento: `POST /data-issues/:issueId/actions`

Registra evidência do tratamento feito pelo analista. **Não escreve no SAP nem altera `data/data.json`.** A autoria é informada pelo analista, não identidade autenticada. Uso no ambiente local confiável; acesso compartilhado em produção requer autenticação, autorização e armazenamento apropriado.

Exemplo de resolução (substituir a versão pela devolvida na consulta):

```json
{
  "action": "resolve",
  "expectedVersion": 2,
  "author": "Analista responsável",
  "analysis": "Conferido o peso da carga na fonte de origem.",
  "resolution": "Valor corrigido na fonte e conferido pelo responsável.",
  "sourceCorrection": {
    "reference": "CHG-123 / revisão da fonte",
    "description": "Descrição da alteração efetivamente aplicada na fonte."
  }
}
```

| Ação | Transição | Campos |
|---|---|---|
| `analyze` | aberta/analisada → analisada | `expectedVersion`, `author`, `analysis` |
| `resolve` | aberta/analisada → resolvida | campos acima + `resolution`, `sourceCorrection.reference`, `sourceCorrection.description` |
| `reopen` | analisada/resolvida → aberta | `expectedVersion`, `author`, `analysis` (motivo) |

Limites: responsável 120 caracteres; análise/resolução/descrição 2000; referência 300. Texto vazio, campos inesperados e tipos inválidos são recusados. Horário e status final são definidos pelo servidor. Os campos da ficha original não podem ser editados por esta rota.

Retorna `200` com a ficha pública atualizada (sem fingerprint), `400` para entrada inválida, `404` para ficha inexistente, `409` para versão/transição incompatível e `503` se não conseguiu gravar. Todas as respostas usam `no-store`. O frontend aplica timeout de 5 s no proxy e 8 s no formulário. Se houver timeout, **consultar o histórico antes de tentar novamente**, pois a gravação pode ter terminado.

Requisições de páginas externas são rejeitadas: proxy exige a mesma origem; backend permite navegador local em `http://localhost:3000` ou `http://127.0.0.1:3000`. Clientes locais sem `Origin` continuam permitidos; isso não equivale a autenticação.

## 10. Bloqueios e cenários de aceite

O status da ficha é administrativo. **Resolver não remove quarentena**: catálogo da simulação e sugestões passam pelo validador da P2 independentemente do histórico. A fonte é carregada ao iniciar o processo; depois de corrigir o arquivo de origem, reiniciar o backend para recarregar e auditar. Se o problema persistir, a ficha é reaberta. Se desaparecer, apenas uma ação humana registrada fecha a ficha.

| Cenário | Resultado verificado |
|---|---|
| Peso ausente/nulo, unidade vazia, entrega sem pedido, pedido com doca inválida | Ficha rastreável; entrega excluída do catálogo que alimenta o risco; nenhuma sugestão viável |
| ID repetido com pesos divergentes | Todas as ocorrências em quarentena, sem escolher arbitrariamente uma delas |
| Dois contêineres utilizáveis para a mesma entrega | Recomendação bloqueada; identidade do contêiner fica `null` na simulação |
| Peso da carga acima da capacidade útil ou local desconhecido | Contêiner fora dos candidatos; não há capacidade padrão nem coordenada (0,0) inventada |
| Fonte sem estrutura obrigatória ou medidas de risco ausentes/inválidas | Erro/indisponibilidade; não se produz risco normal a partir de valor inválido |
| Resolução sem corrigir fonte | O bloqueio continua; nova auditoria reabre a ficha |
| Gravação falha, versão antiga, histórico corrompido | Sem confirmação falsa e sem sobrescrever histórico |

Os bloqueios são **por operação**: localização e capacidade do contêiner não invalidam por si o peso válido da entrega usado para simular descarga. Mantêm-se a fórmula validada pelo cliente e a comparação `capacidade útil - brgew` (peso bruto da carga, sem tara do contêiner). Não se inventa igualdade entre `lfimg` e `brgew`, nem se implementa o motor preditivo da P7 nesta entrega.

Testes: `tests/data-issue-workflow.test.js`, `tests/p5-quarantine.test.js`, `tests/data-issues.test.js` e `src/lib/issueWorkflow.test.mjs`. Procedimento completo em [TESTING.md](../../TESTING.md).
