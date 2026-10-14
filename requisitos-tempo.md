# P1 — Requisitos de tempo

> Item 7 do card P1: documentar separadamente a latência inferior a 2 segundos e a antecedência preditiva de 30 a 45 minutos.
> Status: latência **atendida em localhost**; antecedência **pendente de implementação**.

São dois requisitos diferentes e não devem ser confundidos:

| | Latência | Antecedência preditiva |
|---|---|---|
| Pergunta | O alerta chega rápido na tela? | O alerta chega cedo o bastante para agir? |
| Unidade | Segundos, tempo real | Minutos de operação |
| Meta | < 2 s | 30 a 45 min antes do estouro |
| Quem mede | Dashboard (S03) | Motor de risco (backend) |

## 1. Latência inferior a 2 segundos

**Definição:** tempo entre o backend publicar um evento crítico (`emittedAt`) e o alerta aparecer na tela do operador. É o SLA-4 da [definição dos SLAs](sla-definicoes.md).

Eventos críticos: `gate.unavailable`, `queue.surge` e risco que passa a `high`.

**Meta:** pior caso abaixo de 2 s.

**Como é medido hoje** (contrato, seção 6):
- O dashboard calcula `momento em que o alerta é pintado na tela − emittedAt`
- O card "Evento crítico → alerta na tela" mostra último, média e pior
- Cada medição sai no console do navegador como `[latência] EVT-… alerta visível em X ms`
- Ficam fora da conta: eventos do replay e os recebidos com a aba em segundo plano

**Resultado em localhost:** de 22 a 37 ms ponta a ponta, com transporte de 1 a 2 ms. **Atende.**

**Pendente:**
- Medir fora do localhost (rede real), onde os relógios do servidor e do navegador precisam estar sincronizados
- Registrar o resultado com data e ambiente

## 2. Antecedência preditiva de 30 a 45 minutos

**Definição:** `horário previsto de estouro − horário do alerta`, em minutos de operação. O alerta deve sair quando esse valor estiver **entre 30 e 45 min**.

**Meta** (US1, critério de aceite): alerta emitido de 30 a 45 min antes do estouro previsto do SLA.

**Situação hoje: não atende.** O `riskService.js` do S02 calcula o risco **atual**, não o futuro:
- `high` só aparece quando o SLA já estourou
- `medium` aparece com 70% do SLA consumido; com SLA de espera de 30 min, isso dá cerca de **9 min** de antecedência

**Qual SLA:** a antecedência vale para o **SLA-2, permanência no gate (90 min)**, da [definição dos SLAs](sla-definicoes.md). Com o SLA-1 (espera de 30 min) a meta é impossível, porque a carga que chega tem no máximo 30 min até estourar.

**Proposta de implementação (para a história H2):**
1. Para cada carga na fila, estimar o fim do carregamento somando o tempo das cargas à frente e o dela (`10 min + 0,8 min × peso` cada)
2. Calcular `predictedBreachAt` = chegada + 90 min e comparar com o fim estimado
3. Emitir o alerta quando `predictedBreachAt − agora` estiver entre 30 e 45 min e a condição persistir (ver [limites dos alertas](limites-alertas.md))
4. Sem dados mínimos: "previsão indisponível / baixa confiabilidade"

**Como medir:**
- Por alerta: `antecedência = estouro real − hora do alerta`
- Indicadores: antecedência média e % de alertas dentro da janela de 30 a 45 min
- Teste reproduzível: seed fixa e `queue_surge` num gate, conferindo a hora do alerta contra a hora real do estouro
