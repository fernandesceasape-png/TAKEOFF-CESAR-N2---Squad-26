# Evidências: testes, métricas e custos

Documento de vínculo entre **o que foi testado**, **o que foi medido** (com as metas da P1) e **quanto custa** rodar o LogiTwin. Local no repositório: `documentacao/validacao/evidencias-testes-metricas-custos.md`.

## Como ler

Cada afirmação usa um destes rótulos:

| Rótulo | Significa |
|---|---|
| **Implementado** | existe no código e tem teste |
| **Simulado** | funciona sobre dado ou ambiente sintético (simulador, dump SAP em JSON) |
| **Avaliado** | foi medido, com relatório reproduzível |
| **Proposto** | está só descrito, sem código |

**Todos os números abaixo descrevem o simulador, não a operação de Suape.** Os dados são sintéticos.

### Ambiente da execução registrada aqui

| Item | Valor |
|---|---|
| Data | 30/11/2026 |
| Node usado | 24.22.1 |
| Backend | `simulation-engine/backend_logitwin_2` |
| Frontend | `frontend-dashboard/frontend_logitwin_2` |

---

## 0. Entrevista que originou os requisitos

**Realizada** em 01/10/2026 com Gilvan de Souza (motorista de transporte de carga, com cerca de 20 anos na mesma empresa). A transcrição, as respostas e as conclusões estão em [`entrevista-validacao.md`](../regras-operacionais/entrevista-validacao.md). É a evidência de problema que sustenta as metas de antecedência, de recomendação e os limites de automação; os números desta página são do simulador e não substituem a entrevista.

## 1. Testes

### 1.1 Resultado das baterias

| Bateria | Comando | Resultado | Evidência |
|---|---|---|---|
| Backend, suíte completa | `npm test` | **282 de 282 passaram**, 0 falhas; 13,3 s nesta execução (34,9 s no log salvo; varia com a máquina) | `evidencias/npm-test-backend.txt` |
| Frontend, funções puras | `npm test` | **57 de 57 passaram**, 0 falhas; 4,3 s nesta execução | saída do comando |
| Validação do produto (P10) | `npm run validate:p10` | **Aprovada** (saída 0): fluxo 7/7, latência, qualidade, segredos e resiliência 13/13 contada pelo TAP do Node 24 | `evidencias/p10-relatorio.json` |
| Qualidade da previsão (P7) | `npm run evaluate:sla` | saída 0; referência dentro das 3 metas | seção 2.2 |
| Suíte de cenários (P9) | `npm run evaluate:suite -- --check` | saída 0; **0 regressões** contra a base de 23/11/2026 | seção 2.2 |
| Catálogo de prompts | `npm run prompts:check` | válido: 1 prompt (`sla-alert-explanation@1.0.0`) | saída do comando |
| Auditoria de dados | `npm run audit:data` | saída 1, **esperada**: 5 `OVER_CAPACITY` em cada uma das duas fontes (10 no total), confirmado nesta revisão | saída do comando |

### 1.2 O sistema suporta falhas? Cobertura por situação

| Situação | Teste que comprova | O que garante | Rótulo |
|---|---|---|---|
| **Fonte de dados com falha** (disco) | `p10-resilience.test.js` | disco indisponível devolve **503**, não publica nem consome sequência; o mesmo `eventId` vale depois da recuperação | Implementado |
| **Fonte com estrutura inválida** | `startup.test.js` | impede o boot antes de abrir a porta HTTP | Implementado |
| **Fonte/stream com falha** | `operational-stream-failure.test.js` | falha de snapshot/JSON, timer ou rajada encerra só o SSE e **permite reconexão** | Implementado |
| **Falha curta do motor** | `operational-failure-history.test.js` | a falha permanece no snapshot mesmo depois de o tick se recuperar | Implementado |
| **Telemetria perdida** | `p10-resilience.test.js`, `risk-guards.test.js`, `risk-monitor.test.js` | perda por mais de 15 min vira **evento extremo** e **suspende as recomendações** | Implementado |
| **Telemetria malformada** | `p10-resilience.test.js`, `risk-telemetry-guard.test.js` | JSON inválido dá 400, não vaza o conteúdo e o sistema segue aceitando eventos | Implementado |
| **Reinício lógico (recarga de módulos)** | `p10-resilience.test.js` | sessão nova reconstruída da seed, decisões antigas preservadas, sem reservar recursos da sessão nova | Implementado |
| **Reinício real de processo** | **nenhum teste** | a suíte recarrega módulos no mesmo processo Node; não há `spawn`/`kill` de um processo do sistema operacional | |
| **Reinício da simulação** | `p10-resilience.test.js` | sessão nova, buffer vivo limpo, histórico e idempotência preservados | Implementado |
| **Reconstrução** | `p10-resilience.test.js`, `reproducibility.test.js` | mesma seed reproduz eventos e docas; muda só o horário | Implementado |
| **Eventos extremos** | `p10-resilience.test.js`, suíte P9 (categoria extremos) | recomendações suspensas; decisão humana registrada | Implementado e avaliado (sintético) |
| **Capacidade excedida** | `p10-resilience.test.js`, `p5-quarantine.test.js` | registros acima do limite ficam em quarentena e não são sugeridos; limite exato testado | Implementado |
| **Conflitos** | `p10-resilience.test.js` | 409 para versão defasada, transição inválida e mesmo recurso em duas decisões; `eventId` repetido com o mesmo conteúdo é idempotente (200), não conflito | Implementado |
| **Backend indisponível (visto pelo dashboard)** | **nenhum teste automatizado** | não há teste que mostre o que o dashboard exibe com o backend parado | |

### 1.3 Fluxo completo (P10)

Evento → validação → estado → previsão → alerta → recomendação → decisão, de ponta a ponta por HTTP, em instância própria. Cadeia gerada nesta execução:
`EVT-P10-1796069254098 → ficha ISS-7d11b46a1c2a → alerta ALR-000004 → decisão ee35f90a-cc9d-4f1f-8896-ec91cbf2ad6a` (desfecho `completed`).

### 1.4 Segurança e acesso

Varredura de segredos: 202 arquivos no relatório salvo (206 na execução atual, após novos documentos), 0 credenciais. O acesso tem **11 lacunas conhecidas**, todas documentadas em [`p10-validacao-produto.md`](./p10-validacao-produto.md): 10 de severidade média (origens externas aceitas em rotas de escrita, CORS `*`, falta de `actor` na decisão da P8, falta de autenticação e papéis) e 1 baixa (`x-powered-by`). **Nenhuma foi corrigida.** O MVP é local e sem login, então não está pronto para domínio público. As sondas de Host e `application/json` cobrem `/recommendations`; as demais rotas não foram sondadas para esses dois controles.

---

## 2. Métricas contra as metas da P1

### 2.1 Latência (SLA-4: pior caso < 2 s)

Medida de `emittedAt` até o recebimento no cliente SSE, 25 eventos críticos, e 30 amostras por rota de leitura.

| Medição | Média | p95 | Pior caso | Meta | Situação |
|---|---:|---:|---:|---|---|
| Evento crítico, backend → cliente SSE | 2,2 ms | 6,0 ms | 6,0 ms | < 2000 ms | **Atingida** |
| `GET /simulation/gates` | 1,9 ms | 5,2 ms | 6,9 ms | idem | Atingida |
| `GET /operations/state` | 2,6 ms | 7,0 ms | 7,6 ms | idem | Atingida |
| `GET /risk/state` | 2,6 ms | 5,9 ms | 13,9 ms | idem | Atingida |
| `GET /recommendations` | 5,5 ms | 10,6 ms | 36,4 ms | idem | Atingida |
| Cálculo da referência (`assessReference`, p50/p95/p99) | 0,0068 / 0,0177 / 0,0546 ms | | máx. 0,548 ms | n/a | Avaliado |

Observações:

- Esta medição **não inclui o tempo de pintura na tela**. Ele vem do card "Tempo de resposta dos alertas" do dashboard; capture um print numa sessão real e anexe.
- A fonte da latência é `evidencias/p10-relatorio.json`; os valores variam com o hardware. Esta medição é backend → cliente SSE e não inclui a pintura na tela.

### 2.2 Qualidade da previsão (SLA-2, suíte `p9-1.0.0`, 20 cenários que contam para as metas)

| Métrica | Meta (P1) | Referência determinística | Modelo leve (`stay-regression@1.0.0`) |
|---|---|---|---|
| Falso positivo | ≤ 20% | **0/10 = 0%** (atingida) | 3/10 = **30%** (não atingida) |
| Falso negativo | ≤ 10% | **0/15 = 0%** (atingida) | 5/15 = **33%** (não atingida) |
| Antecedência média | 30 a 45 min | **40 min**, 100% na janela (atingida) | 40 min, mas só **67%** na janela |

Pontos que não podem ficar escondidos:

- **Só a referência determinística entra no alerta.** O modelo roda em paralelo (*shadow*) e não decide nada.
- O modelo foi pior que a referência em 6 de 20 casos e melhor em 0. Falhou nos cenários `doca-fora-com-fila`, `doca-cai-em-operacao` e `conflito-doca-ja-parada`.
- Na bateria menor da P7 (6 cenários de aceite), a referência teve FP 0/4 e FN 0/6; o modelo, FP 2/4 e FN 3/6.
- O cenário-limite `limite-doca-cai-tarde` tem FN esperado: a falha não era previsível.
- Os dados são sintéticos, e o próprio `selecao-modelo.md` alerta que nenhuma meta de acerto pode ser prometida ao cliente com base neles.
- **LLM:** não há LLM conectada, então **não existe índice de acerto de IA generativa** para apresentar. `llmService` devolve `available: false`.

### 2.3 Versões que identificam estes números

`p9-1.0.0` (suíte) · `deterministic-reference@1.2.0` · `stay-regression@1.0.0` · parâmetros `p7-2026.11.0` · prompt `sla-alert-explanation@1.0.0` · dataset `predictive-sla` v1. O relatório de referência está em `documentacao/ia-sla/avaliacoes/p9-1.0.0__deterministic-reference@1.2.0__stay-regression@1.0.0__p7-2026.11.0.json`.

---

## 3. Custos especulativos

> Só o item 3.1 é fato verificado. O restante é **especulação fundamentada**: usa preços de tabela consultados em 30/11/2026 e premissas de volume que **não foram medidas**. Nada disso foi cobrado ao projeto.

### 3.1 Custo realizado

| Item | Custo | Base |
|---|---|---|
| Chamadas de API de IA (tokens) | **R$ 0** | nenhuma LLM conectada; `llmService` sem cliente devolve `available: false` (`selecao-modelo.md`, seção 3.3) |
| Referência determinística | **zero por avaliação** | função pura, roda local |
| Modelo leve (regressão) | **zero por avaliação** | roda local, sem dependência externa |
| Bibliotecas (Node, Express, cors, Next.js, React) | **sem custo de licença** | código aberto |
| Hospedagem / nuvem | **nenhum registrado** | o projeto roda em máquina local; não há plano contratado no repositório |
| Tempo de máquina das baterias | ≈ 13,3 s (backend) + 4,3 s (frontend) | medido nesta execução; o log salvo registra 34,9 s para o backend |

### 3.2 Custo especulativo de IA (tokens)

Rótulo: **Proposto**. Não há LLM conectada, então tudo abaixo é estimativa.

**Fórmula** (a mesma de `selecao-modelo.md`):

```
custo_mensal = N_alertas × (T_entrada × preço_entrada + T_saída × preço_saída) / 1.000.000
```

**Premissas de volume** (estimativas, não medições):

| Variável | Valor | Origem |
|---|---|---|
| Uso da LLM | 1 explicação por alerta aberto, fora do caminho do alerta | `selecao-modelo.md`, seção 4 |
| `T_entrada` | ≈ 100 tokens | template de 194 caracteres (≈ 55 tokens) mais o contexto (gate, risco, causa, espera) |
| `T_saída` | ≈ 120 tokens | `summary` + `disclaimer` do `outputSchema` (faixa de 100 a 150) |
| Dados enviados | só gate, nível de risco, causa e espera | nenhum dado de pedido, material ou cliente |

### 3.3 Custo especulativo de hospedagem

Para publicar são necessários: um serviço Node para o backend, um serviço Node para o frontend Next.js e **disco persistente** (decisões, fichas e telemetria ficam em arquivos JSON). O plano gratuito da Render não anexa disco, então a hospedagem precisa ser paga. O HTTPS gerenciado vem incluso.

| Cenário | Composição | Total/mês |
|---|---|---:|
| Mínimo (demonstração) | 2 serviços Starter (2 × R$ 42) + disco de 1 GB (R$ 1,50) | **R$ 85,50** |
| Produção enxuta | workspace Pro (R$ 150) + 2 serviços Starter (R$ 84) + disco de 1 GB (R$ 1,50) | **R$ 235,50** |
| Produção folgada | workspace Pro (R$ 150) + 2 serviços Standard (2 × R$ 150) + disco de 5 GB (R$ 7,50) | **R$ 457,50** |

Referências usadas (em US$): Starter 7 (0,5 CPU, 512 MB), Standard 25 (1 CPU, 2 GB), disco 0,25 por GB, workspace Pro 25 por usuário. O workspace Hobby (grátis) é para projetos pessoais, por isso o cenário de produção usa o Pro. Confira os valores na página de preços do provedor antes de orçar.

### 3.4 Leitura dos números

- **A hospedagem pesa mais que a IA.** Exemplos: 1.000 alertas por mês com um modelo de maior capacidade e hospedagem mínima somam ≈ **R$ 93,90** (8,40 + 85,50); 10.000 alertas com um modelo de baixo custo e produção enxuta somam ≈ **R$ 240** (4,20 + 235,50). Os nomes e preços dos modelos são apenas exemplo; confirme a tabela do provedor.
- **Fora da conta:** impostos (como IOF em pagamento internacional), tráfego de saída acima do incluso no plano, domínio, monitoramento, backup, horas da equipe e a correção das 11 lacunas de acesso (seção 1.4), necessária antes de publicar.
- **Preços e câmbio mudam.** Os valores de IA são estimativas de tabela consultadas em 30/11/2026 e não foram verificados por script; revise antes de apresentar como orçamento.
- **Controle de custo ainda não implementado.** O campo `costUsd` por chamada é **proposta para o H2**. Hoje `GET /risk/comparison` agrega latência e fallbacks, mas não custo.

---

## 4. Como reproduzir

```bash
cd simulation-engine/backend_logitwin_2
npm test
npm run validate:p10 -- --json p10-relatorio.json
npm run evaluate:sla
npm run evaluate:suite -- --check
npm run prompts:check

cd ../../frontend-dashboard/frontend_logitwin_2
npm test
npm run type-check
npm run build
```