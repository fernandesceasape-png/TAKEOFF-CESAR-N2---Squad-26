# P2 — Auditoria das amostras operacionais

Base revisada: commit `db71918` (PRs #19 e #20 integrados). Contrato aplicado: [P2 v1.0.0](../api-contracts/operational-data-v1.md).

Fontes preservadas, sem normalizar nem substituir valores:

- `simulation-engine/backend_logitwin_2/data/data.json` (consumida pelo backend).
- `data-samples/logitwin_sample_data.json` (amostra de referência).

Cada fonte contém 11 pedidos, 28 entregas e 12 contêineres. A auditoria encontrou as mesmas cinco incompatibilidades de peso/capacidade nas duas cópias:

| Contêiner | Peso bruto da carga, sem tara (t) | Capacidade útil configurada (t) | Tratamento |
|---|---:|---:|---|
| `CONT_998877` | 32 | 30 | Bloqueado para novas sugestões |
| `CONT_100123` | 36,8 | 30 | Bloqueado para novas sugestões |
| `CONT_100161` | 45,5 | 30 | Bloqueado para novas sugestões |
| `CONT_100162` | 38,2 | 30 | Bloqueado para novas sugestões |
| `CONT_100181` | 31 | 30 | Bloqueado para novas sugestões |

Os outros sete contêineres passam por essa validação; isso não significa que tenham espaço para qualquer entrega. As 28 cargas continuam aptas à simulação por peso. Não foram encontradas duplicatas, referências órfãs ou unidades incompatíveis nessas amostras.

As entregas `0080099887`, `0080099911`, `0080099961`, `0080099962` e `0080099981` continuam vinculadas aos cinco contêineres acima e, por isso, não aparecem como pendentes. A quarentena não desfaz a associação da fonte nem dispara realocação. As inconsistências seguem visíveis na auditoria e nas respostas de sugestões. O resultado atual é de 16 pendentes, 7 contêineres aptos e 11 sugestões com candidato.

As entregas `0080099901` e `0080099902` são casos distintos: estão pendentes e recebem `no_capacity` porque os candidatos válidos não têm espaço. Os cinco contêineres acima do limite também não comportariam novas cargas pela comparação atual, pois seu saldo de capacidade é negativo.

**Atualização após confirmação do cliente em 22/10/2026, às 20:52:** Tarcísio Fernandes esclareceu que, nos arquivos fornecidos, `brgew` inclui embalagem/palete da carga, mas não a tara do contêiner; a capacidade é carga útil máxima. Assim, `capacidade − brgew` compara valores na mesma base e não requer desconto de tara nem `NTGEW`. A definição e sua origem estão registradas no [contrato operacional](../api-contracts/operational-data-v1.md#base-de-peso-e-capacidade--confirmada-pelo-cliente).

Os cinco casos continuam acima da capacidade útil configurada e bloqueados para novas sugestões. A confirmação não altera pesos nem capacidades e não prova que as amostras foram criadas como testes deliberadamente inválidos. Permanece necessário esclarecer sua intenção ou eventual correção com os responsáveis pela fonte; não se aumenta a capacidade apenas para eliminar os alertas.

## Casos deliberadamente inválidos para testes

Ficam separados em `simulation-engine/backend_logitwin_2/tests/`. `fixtures/operational.js` cria uma amostra válida independente. Cada teste altera somente sua cópia, com nome indicando o defeito:

- peso ausente, `null`, vazio, textual, zero, negativo, infinito ou fora da faixa segura;
- unidade diferente de `TO`, local/tipo desconhecido, data impossível;
- identificadores duplicados, referências órfãs e associação ambígua;
- fonte malformada e parâmetros de descarga inválidos;
- evento com timestamp impossível ou campos incompatíveis com seu tipo;
- comandos HTTP inválidos, sem produzir eventos ou mudar configuração.

Não há edição temporária da amostra real para rodar os testes. Para reproduzir a auditoria, execute `npm run audit:data` na pasta do backend ou consulte `GET http://localhost:3001/data-quality`. O comando retorna código 1 enquanto houver inconsistências; a fonte original continua intacta.
