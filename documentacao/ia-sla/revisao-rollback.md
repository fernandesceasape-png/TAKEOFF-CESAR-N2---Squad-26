# P9 — Gatilhos de revisão e critérios de rollback

> Status: **política implementada; rollback não é automático.** O serviço classifica a evidência, aponta a versão anterior elegível e exige decisão humana para trocar a autoridade.

## Escopo

A política cobre as versões avaliadas pela P9:

| Tipo | O que está sendo revisto | Papel usado no histórico |
|---|---|---|
| `model` | modelo preditivo | `model` |
| `rules` | regras da referência determinística | `reference` |
| `parameters` | parâmetros de risco | `reference` |
| `all` | pacote inteiro | `reference` + `model` |

Na arquitetura atual a **referência é a autoridade** e o modelo roda em shadow. Por isso, uma falha do modelo gera revisão, não rollback. Se o modelo for promovido, o chamador informa `authoritativeRole: "model"` e a mesma falha passa a exigir rollback.

## Gatilhos de revisão

| Código | Quando dispara | Ação padrão |
|---|---|---|
| `MISSING_EVIDENCE` | não há relatório de avaliação | revisão crítica |
| `STALE_EVIDENCE` | avaliação com mais de 30 dias ou sem data válida | revisão |
| `INVALID_SCENARIOS` | catálogo não validou os cenários | revisão crítica |
| `REFERENCE_FAILED` | referência falhou expectativas | rollback se a referência está no escopo (`rules`/`parameters`/`all`); senão revisão crítica |
| `MODEL_FAILED` | modelo falhou expectativas | revisão; rollback se for autoridade |
| `TARGETS_INVALID` | metas ausentes ou inválidas | revisão crítica |
| `TARGET_BREACH` | FP, FN ou antecedência fora da meta | rollback se o papel for autoridade; senão revisão |
| `REGRESSION` | métrica piorou contra a avaliação anterior | rollback se o papel for autoridade; senão revisão |
| `NO_BASELINE` | não há comparação válida com o histórico | revisão |
| `IDENTITY_INVALID` | identidade da avaliação incompleta | revisão crítica |
| `IDENTITY_MISMATCH` | versão avaliada difere da versão alvo | revisão crítica |
| `INCIDENT` | incidente operacional informado | crítico: rollback; warning: revisão |
| `MANUAL_REVIEW` | revisão pedida manualmente | revisão |
| `NO_ROLLBACK_TARGET` | rollback necessário, mas sem versão anterior elegível | revisão crítica |
| `PROMOTION_BLOCKED` | gate bloqueou sem gatilho mais específico | revisão |

Regressão em **falso negativo** ou em `allBreachesWarnedInWindow` é tratada como crítica: é o erro mais caro, porque o estouro do SLA-2 não foi avisado a tempo.

## Critérios de rollback

O rollback é recomendado quando qualquer um destes ocorre:

1. A **referência autoritativa** falha expectativas, sai das metas ou regride contra a versão anterior, quando ela está no escopo da revisão (`rules`, `parameters` ou `all`).
2. Um **modelo promovido** (`authoritativeRole: "model"`) falha expectativas, sai das metas ou regride.
3. Há **incidente crítico** informado pelo squad/operação.
4. O gate de promoção está bloqueado e a versão em uso não tem evidência válida.

O destino é a **versão anterior elegível mais recente** no histórico, com a mesma `suiteVersion`, versão diferente no campo revertido e avaliação anterior à atual. Ela precisa ter:

- `scenariosValid: true`;
- nenhuma expectativa falha;
- FP, FN e antecedência dentro das metas **atuais** de `config/riskParameters.json`.

Campos revertidos por tipo:

| Tipo | Campo da versão |
|---|---|
| `model` | `model` |
| `rules` | `reference` |
| `parameters` | `parametersVersion` |
| `all` | `model`, exigindo referência e modelo saudáveis |

Se não houver versão anterior elegível, o serviço **não inventa destino**: marca `NO_ROLLBACK_TARGET`, mantém a referência/fallback e escala para decisão humana.

## Como rodar

```bash
cd simulation-engine/backend_logitwin_2

# modelo em shadow: falha gera revisão, não rollback
npm run review:check -- --report ../../documentacao/ia-sla/avaliacoes/<relatorio>.json --type model

# regras/parâmetros: referência é a autoridade
npm run review:check -- --report ../../documentacao/ia-sla/avaliacoes/<relatorio>.json --type rules
npm run review:check -- --report ../../documentacao/ia-sla/avaliacoes/<relatorio>.json --type parameters

# modelo já promovido + incidente crítico
npm run review:check -- --report ../../documentacao/ia-sla/avaliacoes/<relatorio>.json \
  --type model --authoritative-role model \
  --incident critical --incident-note "falso negativo confirmado na operação"
```

O comando sai com código `1` quando a revisão ou o rollback é necessário. `--json` imprime os gatilhos, a severidade, a ação recomendada e o destino de rollback.

## Exemplo atual

Com o relatório `p9-1.0.0`:

```text
model -> REVISÃO NECESSÁRIA
  [MODEL_FAILED] modelo falhou expectativas do catálogo
  [TARGET_BREACH] FP 0.3 > 0.2; FN 0.3333 > 0.1

rules -> SEM AÇÃO
```

O modelo atual continua em shadow e **não** é promovido. O rollback da referência não é sugerido porque ela está dentro das metas e sem regressão.

## Limites

- Não há feed automático de incidentes de produção; `--incident` e `--manual-review` são entradas explícitas.
- A idade padrão da evidência é 30 dias; pode ser ajustada com `--max-age-days`.
- O rollback é uma recomendação com destino apontado. A troca de autoridade continua manual e exige aprovação do squad.
- O histórico precisa ter uma versão anterior saudável; sem ela, o serviço escala em vez de escolher uma versão qualquer.
