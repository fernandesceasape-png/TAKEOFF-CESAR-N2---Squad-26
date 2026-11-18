# P7 — Seleção de abordagem e modelo do motor preditivo de SLA

Item 2 do card P7. Decide qual abordagem prevê o estouro do SLA-2 (permanência no gate, 90 min) com a antecedência de 30 a 45 min, e registra custo, latência e a função de uma eventual LLM.

> Status: **proposta para validação do squad.** Medições feitas sobre os datasets `predictive-sla-1.0.0` (todos sintéticos) e sobre o código da referência `1.2.0`.

## 1. Decisão

| Camada | Abordagem | Papel |
|---|---|---|
| Motor de alerta | **A — Referência determinística estendida** (`deterministic-reference@1.2.0`) | Autoridade sobre previsão, alerta e suspensão |
| Comparação | **B — Modelo estatístico leve**, só em paralelo (`setShadowAdapter`) | Entra quando houver dados com variação real |
| Explicação | **C — LLM**, fora do caminho crítico | Só redige a causa em texto, depois que a referência decidiu |

A LLM **nunca** decide alerta, score ou nível. Isso já é regra do contrato (`risk-reference-v1.md`, seção 5): a referência é a autoridade e uma estratégia externa roda só em paralelo.

## 2. Opções avaliadas

### A — Referência determinística estendida

Calcula a permanência projetada pela fórmula `T = 10 min + 0,8 min × peso (t)`, soma o que falta na operação e na fila e compara com o prazo de 90 min. Desde a `1.2.0` simula a fila inteira, em ordem (`measures.stayForecast`), e não só a carga em operação e a próxima. Já devolve `prediction`, `confidence`, `primaryCause`, versão e `inputRef`.

- **Prós:** explicável, reproduzível (função pura), validada pelo cliente (fórmula simplificada no MVP, parâmetros em configuração), sem custo por chamada, sem dependência externa.
- **Contras:** não aprende. Se o tempo real de descarga diferir da fórmula (tipo de carga, paletização), o erro se repete até alguém ajustar os parâmetros.

### B — Modelo estatístico leve (regressão sobre fila, peso e doca)

Aprenderia o tempo de espera ou de operação a partir do histórico.

- **Prós:** corrigiria o viés da fórmula com dado real.
- **Contras:** os dados atuais não sustentam. Ver seção 3.

### C — LLM

- **Como previsor:** não recomendado. Resposta não determinística, latência fora do orçamento (seção 4) e sem reprodução por replay, o que quebra o registro de decisões da P6.
- **Como explicador:** viável. Recebe o resultado já calculado (causa, minutos para o estouro, confiança) e escreve a frase para a coordenação. Se falhar, o painel mostra o texto padrão da referência.

## 3. Medições

### 3.1 Latência da referência (A)

20 000 chamadas de `assessReference` com uma entrada típica, após aquecimento, em três execuções (faixa abaixo). Ambiente: Windows local, Node 24.16, com a referência `1.2.0` (que já inclui a previsão pela fila inteira). Para repetir: `node scripts/bench-risk-reference.js`. O script imprime a versão medida e **falha** se o adaptador cair no fallback, para nunca medir o caminho de erro no lugar do adaptador.

| Métrica | Valor |
|---|---|
| p50 | 0,011 ms |
| p95 | 0,021 a 0,022 ms |
| p99 | 0,050 a 0,056 ms |
| máximo | 0,7 a 1,7 ms |
| `runStrategy` completo (adaptador, validação, timeout), 2 000 chamadas | média 0,002 a 0,004 ms, máx. 1 a 2 ms |

Orçamento: o timeout do adaptador é 1 500 ms e a meta de alerta na tela é < 2 s (SLA-4). A referência usa menos de 0,1% do timeout.

### 3.2 Erro de previsão da espera: fórmula (A) contra regressão (B)

> Reprodução: estes números vieram de um cálculo à parte sobre os splits do PR #30. Ainda não há script versionado que os reproduza.

Alvo: `waitMinutes` da visita na chegada, a partir de `queueSizeAtArrival`. Treino com 85 visitas, avaliação em calibração (28) e teste (28). Erro absoluto médio em minutos:

| Previsor | Calibração | Teste |
|---|---:|---:|
| Constante (média do treino) | 12,24 | 6,20 |
| **A — fórmula `(fila − 1) × T médio`** | **6,80** | **2,81** |
| B — regressão linear sobre a fila | 7,23 | 4,65 |

A fórmula ficou à frente da regressão nos dois splits. **Não tire conclusão forte disso**, porque os dados são fracos:

- 67 das 85 visitas de treino têm espera 0 e 81 têm fila 1. A regressão foi ajustada, na prática, com 4 visitas de fila 2.
- Todos os registros são sintéticos e vêm de 19 minutos de relógio no cenário `normal`, sem `queue_surge` nem `dock_down`.
- A fórmula gerou os próprios dados do motor. Qualquer modelo treinado neles tende a só redescobri-la.

Conclusão honesta: **os dados atuais não permitem justificar B.** Reabrir a decisão quando houver cenários de estresse (fila ≥ 3, doca fora) e dados reais de operação.

### 3.3 O que não foi medido

Nenhuma LLM nem modelo externo está conectado, então **não há medição de custo ou latência** deles. Os números abaixo são premissas para o squad preencher quando testar.

| Item | Referência (A) | Modelo leve (B) | LLM explicadora (C) |
|---|---|---|---|
| Custo por avaliação | zero | zero (roda local) | `(tokens de entrada × preço de entrada) + (tokens de saída × preço de saída)`; a registrar |
| Latência esperada | < 0,1 ms (medida) | ordem de ms, a medir | em geral segundos; a medir. Passa do timeout de 1,5 s, então iria pelo caminho assíncrono |
| Determinismo | total | total, com seed e versão | não |
| Entra no alerta | sim | não (paralelo) | não |

## 4. Função da LLM e como não prejudicar o motor

1. A referência calcula e registra o resultado (`assessment`).
2. Se o squad quiser texto explicativo, um serviço **assíncrono** chama a LLM com o resultado já pronto e grava o texto como registro à parte (por exemplo, `explanation`), ligado ao `recordId` e ao `inputRef`.
3. O tick e o alerta **não esperam** essa chamada. Timeout, erro ou resposta fora do formato descartam o texto e mantêm a mensagem padrão.
4. Dados enviados: só os campos do resultado (gate, causa, minutos, confiança). Nada de pedido, material ou identificador de cliente.
5. A LLM não altera `score`, `level`, `primaryCause`, `confidence` nem `alertAllowed`.

## 5. Registro de custo e latência

Já existe: `GET /risk/comparison` resume por estratégia as avaliações, os fallbacks por motivo (`timeout`, `adapter_error`, `invalid_output`, `strategy_mismatch`), a concordância com a referência e a latência. Cada registro `shadow` guarda `latencyMs`.

Falta: **custo por chamada.** Proposta para o H2: campo opcional `costUsd` (ou tokens de entrada e saída) no registro `shadow`, preenchido pelo adaptador e agregado no `comparison`. Não está nesta entrega.

## 6. Critérios para trocar ou somar um modelo

Só promover B, ou qualquer estratégia externa, quando cumprir **todos**:

- histórico mínimo por gate (30 visitas completas e 30 amostras de fila, como na `riskParameters.json`) com cenários de estresse;
- falso negativo ≤ 10% e falso positivo ≤ 20% no `comparison`, com antecedência média de 30 a 45 min no SLA-2;
- concordância com a referência explicada nos desvios, sem fallback acima de um limite combinado com o squad;
- versão, parâmetros e dados de treino registrados (manifest `predictive-sla`).

## 7. Riscos

- **Dados sintéticos:** qualquer métrica atual descreve o simulador, não a operação de Suape. Nenhuma meta de acerto pode ser prometida ao cliente com base nela.
- **Fórmula simplificada:** o erro dela é desconhecido com dado real. O cliente validou a simplificação para o MVP, com fator por tipo de carga previsto.
- **Vazamento de dados:** os splits são cronológicos por visita justamente para o modelo não ver o futuro. Manter essa regra ao regerar.
- **Custo e privacidade da LLM:** só entram com decisão do squad e do cliente sobre o que pode sair do ambiente.
