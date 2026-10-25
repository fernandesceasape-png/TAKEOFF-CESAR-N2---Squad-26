# P1 — Glossário e SAP/AMS

Item 3 do card P1: padronizar glossário e SAP/AMS ou SAP/MAS.
> Status: **validado** (retorno do cliente em 16/10/2026).

## Decisão: SAP/AMS

O padrão é **SAP/AMS**. O backlog (entrega 2.0) usa "SAP/MAS" na persona Rafael. É o mesmo papel e deve ser corrigido para SAP/AMS nos próximos documentos.

**SAP/AMS (Application Management Services):** sustentação das aplicações SAP. Cuida de monitorar as integrações, tratar incidentes e corrigir erros de interface e de dados. No LogiTwin, o analista SAP/AMS (Rafael) usa o painel de inconsistências (história H4) para separar erro de integração de problema operacional.

## 1. Plataforma e conceitos

| Termo | Definição |
|---|---|
| LogiTwin | Plataforma de gêmeo digital voltada ao monitoramento, à previsão de riscos e à recomendação de melhorias nas operações logísticas |
| Gêmeo digital | Representação virtual de uma operação física, usada para acompanhar seu comportamento e simular cenários |
| Telemetria | Coleta e transmissão de dados sobre o estado e o funcionamento de uma operação |
| Congestionamento | Acúmulo de veículos ou operações que pode comprometer o fluxo logístico. No LogiTwin, refere-se à fila nas docas, não ao trânsito nas vias |
| Consolidação de cargas | Organização das mercadorias para otimizar o carregamento e o transporte |
| Atraso em cascata | Efeito em que um atraso inicial compromete as etapas e entregas seguintes |
| What-if | Simulação de cenários hipotéticos para avaliar como mudanças nas condições operacionais afetam os resultados (ver [escopo do what-if](escopo-what-if.md)) |

## 2. Operação

| Termo | Definição |
|---|---|
| Doca / Gate | Local de carregamento e descarregamento de mercadorias. No sistema os dois são o mesmo: `gateId` (GATE_01 a GATE_05). Nos textos, usar "doca"; no código e na API, `gate` |
| Visita | Passagem de uma carga por um gate, da chegada à saída (`visitId`) |
| Fila | Cargas que chegaram ao gate e esperam o carregamento ou a descarga |
| Tick | Passo da simulação. Por padrão, 1 tick = 5 min de operação |
| Minutos de operação | Tempo simulado da operação, usado nos SLAs e limites. Diferente do tempo real da tela |
| Cenário de estresse | Situação provocada na simulação: pico de fila (`queue_surge`) ou doca indisponível (`dock_down`) |
| Tipo de carga | Categoria da mercadoria (ex.: madeira, banana). No dump SAP é identificado pelo material (`matnr` na entrega, `material` nos eventos). Muda o tempo da operação: o mesmo peso de tipos diferentes não leva o mesmo tempo. No MVP o tipo ainda não altera o cálculo (evolução) |
| Produtividade | Quanto peso uma doca processa por unidade de tempo (ex.: toneladas por hora) para um tipo de carga. Evolução: no MVP vale a fórmula única do tempo da operação; a produtividade entra depois como fator multiplicador por tipo (padrão 1,0), numa tabela provisória que o cliente vai refinar |
| Tempo esperado da operação | Tempo estimado para carregar ou descarregar uma visita. No MVP: T = 10 min + 0,8 min × peso (t), numa função dedicada com parâmetros em configuração. Base do SLA-2 |
| Volume | Espaço ocupado pela carga (ex.: m³). Junto com o peso, define se a carga cabe no container. Evolução, sugerida pelo mentor |
| Densidade | Peso dividido pelo volume. Cargas leves e volumosas enchem o container por volume antes do limite de peso. Evolução |

## 3. Dados SAP

| Termo | Definição |
|---|---|
| SAP S/4HANA | Sistema de gestão de onde vêm os pedidos e entregas. No projeto é simulado por um dump em JSON |
| OData | Padrão de API usado pelo SAP. Os eventos do LogiTwin usam o envelope `{ "value": [...] }`, no estilo OData |
| VBAK | Tabela de cabeçalho do pedido de venda. Campos usados: `VBELN` (pedido), `ERDAT` (data de criação), `VSTEL` (gate) |
| LIPS | Tabela de itens da entrega. Campos usados: `VBELN` (entrega), `WERKS` (unidade), `LGORT` (depósito), `LFIMG` (quantidade entregue; no dump, em toneladas e usada como peso), `MEINS` (unidade de medida). No SAP real, o peso viria de `BRGEW` (bruto) e `NTGEW` (líquido) |
| VEKP | Tabela de unidades de manuseio (containers). Campo usado: `EXIDV` (container) |
| `brgew` nos arquivos fornecidos | Peso bruto da carga/mercadoria, com embalagem/palete, sem a tara do contêiner. Definição confirmada por Tarcísio Fernandes em 22/10/2026, às 20:52 |
| Tara do contêiner | Peso da estrutura vazia. Não integra `brgew` nem a capacidade útil na comparação adotada neste MVP |
| Capacidade útil (payload) | Peso máximo da carga admitido pelo parâmetro `containerCapacityTon`. A disponibilidade é `capacidade − brgew`, sem desconto de tara nem substituição por `NTGEW`; ver [definição confirmada e escopo](../api-contracts/operational-data-v1.md#base-de-peso-e-capacidade--confirmada-pelo-cliente) |
| Pedido | Ordem de venda (`VBAK`). Um pedido tem uma ou mais entregas |
| Entrega | Item a ser carregado ou descarregado (`LIPS`). Tem no máximo um container no dump atual |

## 4. SLA, risco e IA

| Termo | Definição |
|---|---|
| SLA (Service Level Agreement) | Acordo de nível de serviço que estabelece metas de desempenho e prazos (ver [definição dos SLAs](sla-definicoes.md)) |
| Prazo ausente | Entidade sem prazo definido. O sistema não assume um prazo e sinaliza |
| Nível de risco | Classificação do risco de estouro de SLA: baixo, médio e alto (SLA estourado) |
| Predição | Análise de dados para estimar a possibilidade de um evento futuro |
| Antecedência preditiva | Tempo entre o alerta e o estouro previsto do SLA. Meta: 30 a 45 min, somente SLA-2 |
| Latência | Tempo entre uma solicitação, ou evento, e a apresentação da resposta na tela. Meta: < 2 s |
| Confiança | Grau de certeza de uma previsão ou recomendação, de 0 a 1 |
| Baixa confiabilidade | Estado em que faltam dados para prever. O sistema não emite alerta e avisa o usuário |
| Recomendação prescritiva | Sugestão de ação para melhorar a operação ou reduzir um risco identificado |
| Falso positivo | Situação em que o sistema identifica um risco que não se confirma |
| Falso negativo | Situação em que um risco se confirma sem que o sistema tenha alertado a tempo |
| Evento extremo (fora do modelo) | Situação fora do padrão histórico, como blecaute ou greve. As recomendações automáticas são suspensas |
| Fallback | Mecanismo alternativo usado quando o recurso principal falha ou fica indisponível |
| Human-in-the-loop | A IA auxilia nas decisões, mas a decisão operacional final fica com uma pessoa responsável |
| Seed | Semente da simulação. Com a mesma seed, os mesmos passos geram os mesmos eventos |
| SSE | Stream de eventos em tempo real do backend para o dashboard (`/events/stream`) |
| Linha de base | Rodada da simulação sem o cenário hipotético, usada para comparar com o what-if |
| Persistência de pico | Tempo mínimo que uma condição de risco precisa durar para gerar alerta preditivo |
| Evento crítico | Evento que gera aviso imediato: `gate.unavailable`, `queue.surge` ou risco que passa a alto. É uma categoria de aviso, não um nível de risco (os níveis são baixo, médio e alto)|

## 5. Personas

| Persona | Papel |
|---|---|
| Leandro | Operador de Docas e Movimentação de Cargas |
| Mariana | Coordenadora de Operações Logísticas e Pátio |
| Rafael | Analista SAP/AMS |
| Carlos | Comerciante (beneficiário indireto, não usa a plataforma) |
