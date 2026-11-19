# P8 — Recomendações operacionais (H3)

No dashboard local, abra **Recomendações operacionais** abaixo das proteções de risco. Clique em **Atualizar sugestões** para consultar o instante atual. Expanda uma entrega ou visita para comparar recursos. O histórico permite informar o resultado de uma decisão anterior.

| Endpoint | Uso |
|---|---|
| GET /recommendations | Estado da sessão, bloqueio global, alternativas ordenadas, motivos, avisos antes da saída e histórico |
| POST /recommendations/decisions | Enviar os campos sessionId, subject (id do grupo), version, selected (recurso) e action da sugestão exibida |
| POST /recommendations/decisions/:id/outcome | Informar outcome: completed, not_applied ou unsuccessful |

**Decisões.** accept reserva a primeira opção. change reserva uma alternativa escolhida. ignore e reject encerram a oportunidade na sessão. another descarta a primeira opção e oferece a próxima viável, se houver. A API recalcula o conjunto e compara a versão antes de gravar, inclusive após reset e suspensão. Uma resposta 409 exige nova consulta. A reserva é consultiva, compartilhada entre operadores da P8 no processo local. O simulador continua dono dos movimentos físicos. Um resultado posterior é declarado pelo operador. O sucesso de uma alocação mantém o contêiner reservado na sessão para não reutilizar sua capacidade estática.

**Critérios do MVP.** Contêineres precisam de capacidade útil suficiente, localização válida, mesmo material e unidade, fonte aprovada pela P2 e estado anterior ao carregamento. A política conservadora pode deixar entregas sem candidato. A conferência pré-saída sinaliza divergência de peso, etapa incompleta ou alocação pendente. Espaço livre não mede falta de mercadoria. O dump não contém checklist físico de volumes.

**Docas.** Apenas visitas em fila podem ser redirecionadas. O risco atual vem do snapshot P4, calculado por riskService. Para a simulação, as docas cadastradas são de uso geral para a carga do catálogo. A alternativa precisa estar disponível, sem atendimento ativo, com menor ocupação e risco baixo. Ordenação por ocupação, distância no layout simulado e ID. As posições de recommendationLayout.json e a regra de compatibilidade precisam de confirmação antes de uso operacional real. buildRecommendations aceita, somente no servidor, forecast opcional com sessionId, revision e atRiskGateIds. Uma previsão de outra sessão/revisão é desconsiderada. A P8 funciona sem chave, P7 ou serviço externo. A confiança numérica permanece sem calibração.

**Operação local.** As rotas P8 restringem conexão e host a loopback, escritas a JSON e origens de navegador às URLs locais da porta 3000. O histórico local usa gravação atômica em data/recommendation_decisions.json (ignorado pelo Git), teto de 500 decisões e 4 MB. Ao atingir o teto, novas decisões falham sem apagar registros. Para arquivar, encerrar reservas e parar o processo primeiro. Reinícios preservam o histórico e uma nova sessão inicia suas próprias reservas. O desenho pressupõe um único processo. Implantação compartilhada exige identidade de operador e reserva transacional entre processos.
