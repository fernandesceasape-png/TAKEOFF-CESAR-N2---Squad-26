# P2 — Contratos e validação dos dados operacionais

**Versão: 1.0.0.** Complementa o [contrato S02](simulation-events.md). A decisão de produto é a fórmula simplificada por peso aprovada pelo cliente em 16/10/2026; os limites e a interpretação das amostras continuam explícitos abaixo.

## 1. Onde o contrato é aplicado

| Fronteira | Implementação | Comportamento |
|---|---|---|
| Fonte operacional | `validation/operational.js` | Valida estrutura, campos, unidades, datas, referências, duplicatas e capacidade |
| Pedidos | `services/dataService.js` | Usa registros aptos para consulta; não calcula com cargas inválidas |
| Catálogo do simulador | `services/cargoCatalogService.js` | Usa somente cargas aptas para simulação |
| Tempo de descarga | `services/handlingTimeService.js` | Fórmula por peso, sem conversão implícita de unidade |
| Eventos | `validation/events.js` | Valida cada evento antes de entrar no buffer ou SSE |
| Riscos | `services/riskService.js` | Recusa medidas/limites inválidos antes do cálculo |
| Recomendações | `services/containerSuggestionService.js` | Exclui candidatos inválidos e que não comportam a carga |
| Auditoria | `GET /data-quality` e `npm run audit:data` | Expõem inconsistências e operações impedidas |

Os caminhos de implementação desta tabela são relativos a `simulation-engine/backend_logitwin_2/`. Os validadores são executáveis, sem biblioteca adicional. Este documento descreve o contrato; não é um JSON Schema.

O cabeçalho HTTP `X-Contract-Version: 1.0.0` identifica as respostas, inclusive erros de JSON malformado, pois é definido antes do parser. Eventos, recomendações e auditorias também incluem `contractVersion`. `/orders` mantém a resposta como array para compatibilidade com o painel. Campos extras no dump operacional são tolerados, mas não alteram o cálculo; nos comandos de configuração/estresse, campos desconhecidos são rejeitados.

## 2. Contrato da fonte operacional

Envelope obrigatório: `{ "sap_data_dump": { "vbak_header": [], "lips_items": [], "vekp_units": [] } }`. Cada tabela é um array de objetos. Tabela ausente ou com tipo errado invalida a fonte inteira e impede a inicialização do backend antes de abrir a porta HTTP; registro inválido em uma estrutura válida fica em quarentena. Arrays vazios são distintos de tabelas ausentes. A fonte é carregada na inicialização; esta versão não possui recarga dinâmica nem endpoint de ingestão.

Identificadores são **strings**, com zeros iniciais preservados; não há coerção de número para texto. Campos textuais obrigatórios não aceitam ausência, `null`, vazio ou só espaços. Nomes de referências devem coincidir exatamente com os cadastros.

### VBAK — pedido

| Campo | Tipo / obrigatório | Regra |
|---|---|---|
| `vbeln` | string / sim | Chave única do pedido |
| `erdat` | string / sim | Data civil existente em `YYYY-MM-DD`; sem hora/fuso. Não confundir com timestamp do evento |
| `kunnr` | string / sim | Cliente da amostra |
| `vstel` | string / sim | Referência a `gateIds` configurados |
| `waerk` | string / sim | `BRL`, moeda suportada nesta versão do mock |

### LIPS — entrega/carga

| Campo | Tipo / obrigatório | Regra |
|---|---|---|
| `vbeln_delivery` | string / sim | Chave única **na amostra simplificada**, um registro por entrega |
| `vgbel_order` | string / sim | Referência inequívoca a `vbak_header.vbeln` |
| `matnr` | string / sim | Material |
| `lfimg` | number / sim | Peso operacional positivo, finito, sem coerção; unidade `TO` |
| `meins` | string / sim | `TO` = tonelada métrica; `KG` e demais unidades são bloqueadas, não convertidas |
| `werks` | string / sim | Referência a `unitIds` configuradas |
| `lgort` | string / para distância | Referência a `warehouseGrid`. Ausência/local desconhecido bloqueia recomendação; não bloqueia a fórmula por peso |

O mapeamento `LFIMG → peso` é específico desta amostra. Não é uma regra geral para qualquer exportação SAP. Uma integração real com múltiplos itens por entrega precisa de nova chave composta/versão do contrato e mapeamento explícito.

### VEKP — contêiner

| Campo | Tipo / obrigatório | Regra |
|---|---|---|
| `exidv` | string / sim | Chave única do contêiner |
| `vbeln_delivery` | string / sim | Referência à entrega associada; consulta e recomendação exigem associação utilizável inequívoca |
| `vhilm` | string / para capacidade | Tipo presente em `containerCapacityTon`; não recebe capacidade padrão |
| `brgew` | number / sim | Peso bruto da carga/mercadoria, incluindo embalagem/palete, sem a tara do contêiner; finito e não negativo, em `gewei`; zero é permitido para contêiner vazio |
| `gewei` | string / sim | `TO` |

Limites herdados, agora configuráveis: `CONT_20_STD = 28 t`, `CONT_40_STD = 30 t`, `CONT_40_HC = 30 t`. Peso acima do limite gera `OVER_CAPACITY` e bloqueia a **recomendação** desse contêiner. O dado permanece no arquivo e na consulta; o cálculo do tempo de uma carga com peso próprio válido pode continuar.

#### Base de peso e capacidade — confirmada pelo cliente

Tarcísio Fernandes confirmou no Discord em **22/10/2026, às 20:52**, em resposta à dúvida de Andrews (registro fornecido pela equipe), a interpretação dos arquivos usados neste projeto:

- `brgew` representa o peso bruto da **carga/mercadoria**, incluindo embalagem/palete, mas **excluindo a tara do contêiner**.
- `containerCapacityTon` representa a **carga útil máxima (payload)**, sem a tara da estrutura física.
- A capacidade disponível permanece `capacidade − brgew`, em toneladas (`TO`). Os dois valores estão na mesma base comparativa.
- Não se desconta tara nem se substitui `brgew` por `NTGEW` nessa validação.

Essa definição aplica-se aos arquivos fornecidos e ao contrato deste MVP; uma nova integração deve confirmar seu próprio mapeamento. A confirmação esclarece a base da comparação, sem corrigir os valores das amostras. Os limites configurados de 28/30 t são preservados, e os cinco registros acima deles continuam com `OVER_CAPACITY`, bloqueados para novas recomendações. A intenção ou eventual correção dessas amostras ainda precisa ser esclarecida com seus responsáveis.

### Ausência, zero e referências

| Situação | Resultado |
|---|---|
| Campo ausente | `MISSING_VALUE` |
| `null` explícito | `NULL_VALUE` |
| String vazia/espaços | `EMPTY_VALUE` |
| Peso operacional `0` | `ZERO_WEIGHT`: bloqueio conservador até definição operacional |
| Peso de contêiner `0` | Permitido; não substitui ausência |
| Fila/espera `0` | Permitidos no cálculo de risco |
| Local sem cadastro | `UNKNOWN_LOCATION`; nenhuma posição `(0,0)` é inventada |
| Tipo sem capacidade | `UNKNOWN_CONTAINER_TYPE`; nenhuma capacidade de 30 t é inventada |
| Identificador duplicado | `DUPLICATE_ID` em **todas** as ocorrências |
| Referência ausente/ambígua/inválida | `INVALID_REFERENCE`, com propagação do bloqueio pertinente |
| Mais de um contêiner utilizável por entrega | `AMBIGUOUS_ASSOCIATION` por operação (`orders` ou `recommendation`); sem escolher silenciosamente o primeiro |

Valores numéricos não podem exceder `Number.MAX_SAFE_INTEGER`. Isso é proteção numérica, não um limite comercial de carga. A fórmula também rejeita resultado fora da faixa numérica segura.

A ambiguidade considera somente contêineres aptos à operação avaliada. Um contêiner em `KG` ao lado de outro válido em `TO` permanece bloqueado por unidade, sem derrubar o válido nem a entrega. Se houver dois contêineres utilizáveis para consulta ou recomendação, essa operação fica bloqueada para os contêineres envolvidos e a entrega. A simulação pode continuar com o peso próprio da carga válido; se mais de um contêiner estiver apto à simulação para a mesma entrega, o catálogo usa `containerId: null`, sem escolher conforme a ordem dos registros.

## 3. Tempo de descarga e parâmetros

Arquivo: [`operationalParameters.json`](../../simulation-engine/backend_logitwin_2/config/operationalParameters.json).

```json
{ "baseMinutes": 10, "minutesPerTon": 0.8, "weightUnit": "TO" }
```

`tempoMinutos = baseMinutes + minutesPerTon × pesoToneladas`.

Exemplo: 20 t → 26 minutos estimados. Com ticks de 5 minutos, o motor executa `ceil(26 / 5) = 6` ticks, equivalentes a 30 minutos simulados de serviço. Não confundir tempo estimado, tempo discretizado e tempo real de apresentação.

Edite a configuração e reinicie o backend para carregar os valores. Parâmetros inválidos impedem a inicialização, com erro explícito; não há fallback silencioso. `baseMinutes >= 0`, `minutesPerTon > 0`, capacidades positivas e cadastros sem IDs duplicados. Coordenadas devem ser finitas e ter módulo de no máximo `Number.MAX_SAFE_INTEGER / 4`, margem numérica para calcular distâncias sem overflow. O serviço expõe `calculateHandlingTime(weight, weightUnit)` e `calculateHandlingTicks(weight, weightUnit, tickMinutes)`.

Produtividade por tipo de carga, densidade e paletização **não são exigidas no MVP atual**. A função dedicada permite a evolução posterior. Esta fórmula foi aceita para o MVP; não é apresentada como fórmula oficial do SAP. Os SLAs de permanência/predição das próximas etapas não foram implementados pela P2.

## 4. Eventos e riscos

Os campos e exemplos completos permanecem no [contrato S02](simulation-events.md). A P2 acrescenta `contractVersion: "1.0.0"` e valida antes da publicação:

- `eventId` deve corresponder a `sequence` (inteiro positivo); a sequência ainda reinicia em reset.
- `occurredAt` e `emittedAt`: timestamps reais existentes em ISO UTC com milissegundos (`YYYY-MM-DDTHH:mm:ss.sssZ`). Não representam minutos acelerados da simulação.
- Eventos `gate.arrival`, `gate.loading_started`, `gate.loading_finished`: carga/visita obrigatórias, peso positivo em `TO`, espera inteira não negativa; `containerId` pode ser `null` quando não há associação utilizável.
- `gate.unavailable`, `gate.restored`, `queue.surge`: campos de carga/visita nulos; doca, fila e risco obrigatórios.
- `simulation.reset`: doca, carga, visita, fila e risco nulos; `details.seed` obrigatório.
- `gate.unavailable` exige `details.durationTicks`; `queue.surge` exige `details.injectedCount`; demais eventos têm `details: null`.
- `scenario`: `normal` ou `stress`. Gates/unidades devem estar cadastrados.

Risco: espera finita não negativa, tamanho de fila inteiro não negativo e disponibilidade booleana. Limites de SLA devem ser positivos. `riskLevel` admite `low`, `medium`, `high`; `riskScore` é inteiro não negativo e **pode ultrapassar 100**. Não é probabilidade/confiança de IA. A P2 não adiciona modelo preditivo nem deduplicação persistente de eventos (escopos posteriores).

Nos comandos de estresse, omitir `size`/`durationTicks` continua usando os defaults documentados no S02. Enviar `null`, valor inválido, campo desconhecido ou parâmetro de outro tipo de cenário retorna HTTP 400 antes de alterar a simulação.

## 5. Recomendações

`GET /containers/suggestions` conserva `generatedAt`, `totalPendingDeliveries`, `totalActiveContainers`, `suggestions` e acrescenta:

| Campo | Tipo | Significado |
|---|---|---|
| `contractVersion` | string | `1.0.0` |
| `status` | enum | `available` ou `invalid_source`; não significa ausência de inconsistências |
| `totalEligibleContainers` | inteiro ≥ 0 | Contêineres aptos ao cálculo após validação |
| `reservedContainers` | array de string | Contêineres reservados pela P8 na sessão atual; ficam fora dos candidatos |
| `issues` | array | Inconsistências de toda a fonte, inclusive registros já alocados |
| `recommendationSuspension` | objeto | P6: `active`, `causes`, `episodeId` e `humanDecision`; ver [referência de risco](risk-reference-v1.md) |

Cada sugestão contém `delivery`, `candidates`, `bestMatch`, `status`, `reason` e `issues`. A identificação da origem é `delivery.sourceIndex`, índice da linha em LIPS. `delivery.id/orderId/material/location/weight/weightUnit` podem ser nulos quando o dado original está ausente ou tem tipo impróprio. Um número inválido negativo/zero pode ser exibido como evidência, mas não entra no cálculo.

**Pendência e vínculo existente são conceitos distintos da elegibilidade do contêiner.** A entrega só entra nas sugestões quando não existe vínculo `VEKP.vbeln_delivery` na fonte, inclusive quando o contêiner vinculado está em quarentena. A quarentena impede novas recomendações, mas não desfaz a alocação registrada nem recoloca automaticamente a entrega como pendente. O problema continua visível em `issues` e `/data-quality`; corrigir ou realocar exige decisão explícita sobre a fonte. O painel não efetiva essa realocação.

| Status da sugestão | `bestMatch` | Significado |
|---|---|---|
| `recommended` | candidato válido | Há espaço suficiente e localização conhecida |
| `blocked_invalid_data` | `null` | A carga/referência não permite recomendação |
| `suspended_extreme_scenario` | `null` | Cenário extremo em andamento; a decisão é da coordenação (P6) |
| `no_capacity` | `null` | Há contêiner válido, mas nenhum comporta a carga |
| `no_valid_containers` | `null` | Não há contêiner apto para calcular |

Um candidato inclui `containerId`, `type`, `currentLocation` (strings), `remainingCapacity` (toneladas), `distanceUnits` (unidades da grade, **não metros**), `score` (distância para ordenação) e `fits: true`. Os três candidatos de menor distância são apresentados, desempate por ID. Nenhum candidato sem capacidade pode se tornar `bestMatch`. Este endpoint não reserva espaço nem efetiva alocação: sugestões são independentes, não um plano simultâneo de várias entregas. Contêineres reservados pela P8 na sessão atual (accept/change sem desfecho ou alocação concluída, incluindo todos os de um plano dividido) ficam fora dos candidatos; se o histórico da P8 estiver ilegível, o endpoint responde normalmente, sem considerar reservas.

O painel mostra o motivo do bloqueio, o número de contêineres aptos e a contagem de recomendações efetivamente disponíveis. Uma lista vazia com inconsistências não é apresentada como “todas as entregas estão alocadas”.

## 6. Inconsistências, rejeição e quarentena

```json
{
  "code": "OVER_CAPACITY",
  "entity": "vekp_units",
  "recordId": "CONT_998877",
  "index": 0,
  "field": "brgew",
  "source": "data/data.json",
  "reason": "Peso bruto da carga acima da capacidade útil configurada de 30 t.",
  "blockedOperations": ["recommendation"]
}
```

Todos esses campos são obrigatórios; `recordId`/`index` podem ser nulos se não houver registro identificável. `index` é baseado em zero. `blockedOperations` admite `orders`, `simulation`, `recommendation`. Os códigos adicionais são `INVALID_SOURCE`, `INVALID_RECORD`, `INVALID_TYPE`, `INVALID_NUMBER`, `INVALID_DATE`, `UNSUPPORTED_UNIT`, `UNSUPPORTED_CURRENCY`, além dos códigos da seção 2.

`GET /data-quality` retorna `contractVersion`, `source`, `status` (`valid`, `issues_found`, `invalid_source`), `totals` por tabela (`records`, `quarantined`) e `issues`. Contagem de quarentena significa registros com alguma operação bloqueada, não necessariamente bloqueados em todas as operações.

- Requisição HTTP inválida: rejeição antes da mutação, HTTP 400, formato existente `{ "error": "...", "details": ["..."] }`.
- Fonte com estrutura inválida no arquivo carregado: o catálogo rejeita a fonte durante a inicialização, o processo encerra com erro explícito e a porta HTTP não é aberta. Portanto, não há promessa de HTTP 503 nesses casos. Os validadores e serviços isolados ainda identificam `invalid_source`/rejeitam a entrada, mas suas respostas defensivas não significam que uma API foi iniciada com fonte inválida. Use `npm run audit:data` para diagnosticar tabelas ausentes ou de tipo errado antes de iniciar; JSON ilegível/sintaticamente inválido também impede o carregamento. Corrija a fonte e reinicie o backend.
- Registro inválido: permanece na fonte e no relatório; sai apenas das operações que dependem dele. Quarentena é lógica/em memória, não um banco persistente nem exclusão do arquivo.
- Localização com tipo impróprio: `/orders` devolve `local: null` para a consulta continuar funcionando; a fonte original e a inconsistência permanecem na auditoria e a recomendação fica bloqueada. Não se inventa uma coordenada.
- Evento interno inválido: não é publicado, erro fica no log. Não existe endpoint novo de ingestão nesta entrega.

## 7. Verificação e revisão

No backend:

```powershell
npm test
npm run audit:data
npm start
```

`npm test` inclui casos inválidos isolados, serviço real de recomendação, fórmula, riscos, catálogo, exemplo de evento da documentação e teste HTTP/SSE com porta temporária em loopback. Cobre também a inicialização em processo separado com estrutura de fonte inválida, sem editar a amostra real, e o cabeçalho de versão em erro de JSON. `audit:data` lê ambas as amostras e retorna código 1 quando encontra inconsistências — atualmente as cinco sobrecapacidades conhecidas em cada cópia. Não é falha da suíte de testes; não deve ser mascarado como auditoria limpa.

No frontend: `npm run type-check` e `node src/lib/simulation.test.mjs`. Com ambos os servidores, abra o painel, vá a “Sugestões de Alocação de Contentores”, expanda “inconsistências nos dados” e abra uma entrega sem capacidade para conferir seu motivo.

Consulte a [auditoria das amostras](./auditoria-fixtures-p2.md). A revisão da squad e o double check de contratos pelo mentor seguem o `CONTRIBUTING.md` antes do merge.
