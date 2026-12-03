# P1 — Requisitos de tempo

Item 7 do card P1: documentar separadamente a latência inferior a 2 segundos e a antecedência preditiva de 30 a 45 minutos.
> Status: **validado** (retorno do cliente em 16/10/2026). Latência atendida em localhost. A antecedência de 30 a 45 min está **implementada e avaliada** na P7/P9 sobre dados sintéticos; a referência determinística atende às metas e o modelo leve roda em *shadow*. Ver [avaliação P7](../ia-sla/avaliacao-p7.md).

São dois requisitos diferentes e não devem ser confundidos:

| | Latência | Antecedência preditiva |
|---|---|---|
| Pergunta | O alerta chega rápido na tela? | O alerta chega cedo o bastante para agir? |
| Unidade | Segundos, tempo real | Minutos de operação |
| Meta | < 2 s | 30 a 45 min antes do estouro |
| Quem mede | Dashboard (S03) | Motor de risco (backend) |

Na simulação, “minutos de operação” são minutos simulados (1 tick = 5 min). Com 1 tick por segundo, 30 a 45 min simulados equivalem a cerca de 6 a 9 s de relógio. A latência é sempre em tempo real.

## 1. Latência inferior a 2 segundos

**Definição:** tempo entre o backend publicar um evento crítico (`emittedAt`) e o alerta aparecer na tela do operador. É o SLA-4 da [definição dos SLAs](sla-definicoes.md).

Eventos críticos: `gate.unavailable`, `queue.surge` e risco que passa a `high`.

**Meta:** pior caso abaixo de 2 s.

**Como é medido hoje** (contrato, seção 6):
- O dashboard calcula `momento em que o alerta é pintado na tela − emittedAt`
- O card "Tempo de resposta dos alertas" mostra último, média e pior
- Cada medição sai no console do navegador como `[latência] EVT-… alerta visível em X ms`
- Ficam fora da conta: eventos do replay e os recebidos com a aba em segundo plano

Navegador automatizado (Bruno, PR do S03): 22 a 37 ms. Medição manual (Andrews, 9 medições): último 13 ms, média 19 ms, pior 26 ms, transporte de 2 ms. Data: 08/10/2026. **Atende.**

**Pendente:**
- Medir fora do localhost (rede real), onde os relógios do servidor e do navegador precisam estar sincronizados

## 2. Antecedência preditiva de 30 a 45 minutos

**Definição:** `horário previsto de estouro − horário do alerta`, em minutos de operação. O alerta deve sair quando esse valor estiver **entre 30 e 45 min**.

**Meta** (US1, critério de aceite): alerta emitido de 30 a 45 min antes do estouro previsto do SLA.

**Situação hoje: atende na referência determinística.** O `riskService.js` do S02 calcula o risco **atual**, não o futuro: `high` só aparece quando o SLA já estourou e `medium` aparece com 70% do SLA consumido. Isso não é a previsão de antecedência. A previsão é feita pelo `riskReferenceService.js` (P7), que simula a fila inteira e emite `sla2_forecast` quando faltam até 40 min para o estouro.

**Qual SLA:** a antecedência vale para o **SLA-2, permanência no gate (90 min, padrão do MVP, configurável)**, da [definição dos SLAs](sla-definicoes.md). Com o SLA-1 (espera de 30 min) a meta é impossível, porque a carga que chega tem no máximo 30 min até estourar.

**Implementado na P7 (H2):**
1. Para cada carga na fila, estimar o fim da operação somando o tempo das cargas à frente e o dela (cada um por `T = 10 min + 0,8 min × peso`, pela função dedicada de tempo da operação)
2. Definir `predictedBreachAt` = chegada + prazo do SLA-2 (90 min, configurável) e comparar com o fim estimado. Há estouro previsto se o fim estimado for maior
3. Emitir o alerta quando houver estouro previsto, faltarem entre 30 e 45 min para o prazo e a condição persistir (ver [limites dos alertas](limites-alertas.md)). Se o estouro só for detectado quando faltarem menos de 30 min, alerta na hora e conta como fora da janela.
4. Sem dados mínimos: "previsão indisponível / baixa confiabilidade"

**Resultado avaliado (P7/P9, dados sintéticos):** a referência determinística teve 0/10 de falso positivo, 0/15 de falso negativo, antecedência média de 40 min e 100% dos estouros avisados na janela. O modelo `stay-regression@1.0.0` teve 30% de FP, 33% de FN e 67% na janela; por isso não entra no alerta e roda em *shadow*. Números do simulador, não da operação de Suape.

**Pendente:** validar com dados reais e medir o tempo de pintura na tela; 100% em 15 estouros sintéticos não prova a operação real.

**Como medir:**
- Por alerta: `antecedência = estouro real − hora do alerta`
- Indicadores: antecedência média e % de alertas dentro da janela de 30 a 45 min
- Teste reproduzível: seed fixa e `queue_surge` num gate, conferindo a hora do alerta contra a hora real do estouro
