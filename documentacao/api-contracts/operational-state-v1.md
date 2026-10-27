# P4 — Estado operacional consolidado (H1)

Versão do contrato: `1.0.0`. Consulta do estado atual do simulador, integrada ao dashboard por REST e SSE. Não representa uma conexão SAP real.

## Consulta

`GET /operations/state` retorna `200`, JSON e `Cache-Control: no-store`.

Filtros opcionais, combinados por **E**:

| Parâmetro | Valores |
|---|---|
| `gateId` | `GATE_01` a `GATE_05` |
| `unitId` | Unidade cadastrada, conforme `options.unitIds` |
| `status` | `not_arrived`, `queued`, `loading`, `completed` |

Valores vazios, desconhecidos, repetidos ou parâmetros não suportados retornam `400` com `error` e `details`. Sem filtros, retorna toda a operação. As opções de filtro permanecem completas mesmo quando o resultado está vazio.

Exemplo: `GET /operations/state?gateId=GATE_01&status=queued`.

## Campos e significado

| Campo | Significado |
|---|---|
| `sessionId` | Identificador novo a cada reinício/reset; delimita a sessão operacional |
| `revision`, `sequence`, `tick` | Revisão do estado, sequência dos eventos e ciclo da simulação |
| `generatedAt` | Horário real em que a consulta/snapshot foi gerada |
| `lastEventAt` | Horário do fato do último evento operacional do simulador; nulo antes do primeiro evento |
| `lastEmittedAt` | Horário real de publicação desse evento |
| `source` | Origem simulada, saúde do motor, último tick, erro público, histórico resumido de falhas e aviso de telemetria sem mapeamento |
| `config` | Configuração vigente do simulador e dos limites de risco |
| `options` | Docas, unidades e situações disponíveis para filtros |
| `summary` | Contagens de pedidos, cargas, contêineres, visitas em fila/carregamento/pátio, cargas liberadas e docas ocupadas/indisponíveis |
| `deliveries` | Cargas identificadas por `deliveryId`, com pedido, unidade, doca, material, peso, contêiner e situação |
| `visits` | Visitas ativas com `visitId` único, vínculos e espera; fila ou carregamento |
| `orders` | Pedidos presentes no recorte, com situação global e todas as entregas do pedido |
| `containers` | Contêineres vinculados às entregas do recorte, situação e elegibilidade para recomendação |
| `gates` | Estado das docas, fila, carga em atendimento, risco e indisponibilidade |
| `vehicles` | `count: null` e justificativa: a fonte atual não possui veículos identificados |

`lastEventAt` corresponde ao `occurredAt` do último evento operacional: no simulador atual é o horário do ciclo que originou o fato. A duração operacional avança em `tickMinutes`, separadamente desses timestamps. Não interpretar o intervalo entre eventos como atraso do transporte; para latência de alerta, usar `emittedAt` e o instante de exibição, como no S03/S04.

### Regras de consolidação

- Carga com visita em atendimento: `loading`; senão, com visita na fila: `queued`; senão, com liberação registrada na sessão: `completed`; demais: `not_arrived`.
- Uma mesma carga pode visitar a operação mais de uma vez. Pátio e fila contam **visitas**, não veículos distintos. Uma nova visita ativa prevalece sobre uma liberação anterior.
- Pedido com visita ativa: `active`; todas as suas cargas liberadas: `completed`; apenas parte liberada: `partial`; demais: `not_arrived`. Aplicar um filtro não transforma um pedido parcial em concluído.
- A fila e a ocupação vêm do estado do simulador ao final do ciclo. Consultar ou reconectar não adiciona visitas.
- Filtros de situação recortam cargas, visitas e contêineres; docas são recortadas por doca/unidade, mantendo sua situação geral. No dashboard, os cards de docas estão explicitamente separados como **visão geral**.
- Contêiner já vinculado mantém o vínculo mesmo quando está bloqueado para novas sugestões pela P2. A indicação de bloqueio permanece visível; esta entrega não altera peso, capacidade, fórmula ou quarentena.

## Atualização pelo SSE existente

`GET /events/stream` preserva os eventos anteriores (`id` e `data`, recebidos em `onmessage`) e acrescenta mensagens nomeadas:

```text
event: operations
data: { ...snapshot operacional completo... }

```

O exemplo acima representa a estrutura do frame; o corpo real é o objeto descrito neste contrato. Consumir com `addEventListener('operations', ...)`.

- Envio inicial, após rajadas de eventos e a cada segundo, inclusive durante pausa.
- O snapshot é **global**, mesmo quando o consumidor usa filtros `gateId`/`eventType` no stream. Esses filtros continuam limitando apenas os eventos individuais.
- Mensagens `operations` não possuem `id`; não mudam o cursor `Last-Event-ID`. O replay continua pertencendo aos eventos individuais, limitado ao buffer vivo. O snapshot inicial permite recuperar o estado atual mesmo além da janela de replay.
- Frontend rejeita snapshots com horário anterior, revisão menor ou sequência inferior ao último evento SSE observado na mesma sessão. O cursor é atualizado de forma síncrona, antes das atualizações React: REST atrasado não sobrescreve uma doca já atualizada pelo SSE.
- Reset troca a sessão e substitui os contadores. Consultas REST iniciadas antes da mudança/reset são descartadas; uma nova sessão pode começar com uma sequência menor. Enquanto o reset está pendente, o primeiro snapshot da nova sessão também deve cobrir a última sequência já recebida nela: evento 2 seguido de snapshot 1 não retrocede a operação.
- Um snapshot que chega antes do evento ao vivo não elimina seu aviso crítico; a notificação é deduplicada sem retroceder o estado das docas. Replay histórico recebido antes do primeiro snapshot é ignorado para não criar avisos antigos; eventos ao vivo continuam sendo processados. Replay anterior à conexão não entra na medição de latência.
- O cliente valida os campos do contrato antes de atualizar a interface, incluindo configuração, telemetria sem mapeamento, indicadores e pedidos. Respostas malformadas preservam os últimos dados válidos e exibem aviso.
- Falha ao gerar/serializar/escrever qualquer frame SSE encerra apenas aquela conexão, removendo timers e assinatura. Não publica detalhes internos; o navegador tenta reconectar. A proteção cobre `retry`, replay, eventos ao vivo, snapshots e heartbeat.
- REST no carregamento/reconexão e a cada 5 segundos reconcilia o estado; timeout de 4 segundos. A via principal de atualização é o SSE.

## Saúde e recuperação

- `healthy`: motor ativo com tick recente.
- `paused`: pausa explícita; não significa falha.
- `stale`: sem tick por pelo menos `max(10000, 3 × frequencyMs)` milissegundos enquanto ativo.
- `error`: falha capturada no processamento do simulador.
- No navegador, interrupção/reconexão do SSE, resposta inválida e falha da consulta têm avisos próprios. Ausência de snapshot válido ou de sinal **do SSE** por 6 segundos também indica atraso, mesmo com REST funcionando.
- Durante a tentativa automática, cabeçalho e bloco consolidado indicam **Reconectando**. Após 10 segundos sem recuperar a conexão, indicam interrupção; os últimos dados permanecem visíveis nos dois casos.
- Últimos dados permanecem visíveis com aviso de possível desatualização. EventSource tenta reconectar automaticamente após queda; o botão **Reconectar e consultar novamente** reinicia fluxo e consulta, inclusive para fluxo silenciosamente travado.
- Recuperação válida remove o aviso de falha atual. O histórico resumido descrito abaixo permanece. Reinício do servidor cria outra sessão; não mistura contadores antigos com novos.

### Falhas registradas na sessão

`source.failures` é uma extensão aditiva: o backend retorna um array, e o frontend aceita snapshots anteriores sem esse campo. Há no máximo três registros, um por `kind`, com `message` pública fixa, `count` (ocorrências) e `lastAt` (ISO UTC). Nenhum payload rejeitado, caminho de arquivo ou stack é enviado ao painel.

| `kind` | O que registra |
|---|---|
| `validation` | Rejeição `400` pela validação da ingestão e JSON malformado em `POST /events` ou `POST /events/telemetry` |
| `persistence` | Falha de leitura, formato ou escrita do histórico durante a ingestão, retornando `503` |
| `simulation` | Exceção capturada no tick do motor, mesmo que o tick seguinte recupere antes do próximo snapshot |

O painel mostra **Falhas registradas nesta sessão**, separado da saúde atual do motor. Uma requisição válida ou tick recuperado não apaga esse histórico. `POST /simulation/reset` ou reinício do servidor limpa os registros em memória; eles não constituem um log durável de auditoria. Os filtros operacionais não ocultam essas falhas globais. O snapshot periódico SSE as publica em até um ciclo de envio quando a conexão está funcionando; REST também permite consultá-las.

Telemetria aceita **sem mapeamento** continua em `source.unmappedTelemetry`: é uma limitação diferente de rejeição/persistência. A ingestão nova só publica no SSE e no buffer vivo após gravar o arquivo. Falha de armazenamento não responde `201`, não consome a sequência e permite repetir o mesmo `eventId`. A gravação usa arquivo temporário e substituição no mesmo diretório; histórico ilegível/corrompido não é convertido silenciosamente em uma lista vazia. A recuperação do armazenamento exige corrigir sua causa e repetir a requisição.

## Limites da fonte atual

O catálogo deriva do dump validado da P2. A operação representa o simulador em memória nesta sessão; o histórico JSON da P3 não é reprocessado para restaurar filas após reinício. `POST /simulation/reset` limpa o estado vivo, sem apagar o histórico persistido.

A ingestão genérica da P3 não fornece um contrato de visita/carga suficiente para movimentar filas ou reconstruir vínculos. Registros `scenario: telemetry` continuam persistidos e publicados, mas não são interpretados como movimentos físicos pelo dashboard. `source.unmappedTelemetry` informa o último registro dessa natureza na sessão, e a interface mostra a limitação. Uma integração externa operacional exige contrato e mapeamento próprios.

Veículos identificados e integração SAP real dependem de dados/conectores futuros. Não há placas ou quantidades de caminhões inventadas. A P4 não implementa previsão de H2, realocação de H3 nem modifica parâmetros aprovados pelo cliente.

**Ressalva de aceite — veículos (27/10/2026):** o checklist do Trello menciona derivar veículos, mas não existe identificador de veículo/placa na fonte disponível. `vehicles.count: null` não atende à derivação literal e não significa zero veículos. A limitação está documentada para decisão da equipe/cliente: aceitar explicitamente este recorte ou fornecer identificação e vínculo de veículos para uma evolução. Até essa decisão, não considerar esse trecho do aceite como integralmente atendido. Esta nota não altera a validação anterior da P1 nem registra aprovação nova do cliente.

## Verificação local

1. Iniciar backend e frontend conforme o README. Abrir `http://localhost:3000` e localizar **Operação consolidada**.
2. Pausar e reiniciar a simulação; injetar `queue_surge` em uma doca. Conferir visitas no pátio/fila e filtrar doca, unidade e situação.
3. Retomar os ciclos. Conferir `loading`, posterior liberação e redução de visitas ativas, sem atualizar a página.
4. Injetar `dock_down`; observar risco/aviso e a medição de latência existente. A meta local para alerta crítico permanece inferior a 2 segundos.
5. Parar somente o backend de teste. Confirmar aviso e preservação dos últimos dados. Reiniciar e confirmar recuperação/reset de sessão.
6. Em uma sessão de demonstração, enviar `POST /events/telemetry` com JSON `{}`: conferir `400` e o histórico de rejeição no painel. Deixar ciclos válidos ocorrerem: o histórico deve permanecer. Reiniciar a simulação e conferir sua limpeza. Falhas de disco são verificadas por injeção controlada nos testes, sem alterar permissões ou corromper o arquivo real.
7. Restaurar configuração normal e limpar filtros. Eventos e configuração de teste são locais; não editar os arquivos de amostras.

Testes automatizados: `npm test` no backend; `npm run type-check` e `node --test src/lib/*.test.mjs` no frontend. A suíte P3 escreve temporariamente o histórico de testes; executar sem outra instância usando esse arquivo, ou em cópia isolada do backend com os mesmos módulos.
