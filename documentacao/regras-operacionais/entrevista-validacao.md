# P1 — Entrevista e validação do problema

> Item 1 do card P1: realizar e documentar entrevista humana com data, função, respostas e conclusões.
> Status: **realizada**.

- **Data:** 01/10/2026
- **Entrevistado:** Gilvan de Souza
- **Função do entrevistado:** motorista de transporte de carga, com cerca de 20 anos na mesma empresa. Já atuou como encarregado e conferente.
- **Formato e registro:** entrevista por áudio, com as respostas transcritas para texto.
- **Objetivo da entrevista:** validar o problema identificado, compreender os impactos das falhas logísticas e identificar as necessidades dos profissionais da área. As respostas ajudam a definir requisitos para a plataforma, como a previsão de congestionamentos, a prevenção de atrasos em cascata e a melhoria da consolidação de cargas. Além disso, permitem estabelecer limites para a automação, garantindo que as recomendações respeitem a autonomia e a responsabilidade dos profissionais.

## 1. Descoberta dos pontos de dor

- **Espera na doca:** ao encostar na doca, o motorista fala com o vigilante, que repassa a outro responsável. A espera até o encarregado autorizar a descarga é de cerca de 30 minutos (pergunta 1).
- **Congestionamento imprevisível:** é pego de surpresa pelo trânsito cerca de duas vezes por semana por via, não doca (pergunta 2).
- **Atrasos em cascata:** em rotas de 3 a 4 entregas, se a primeira dá errado as seguintes ficam comprometidas e a carga pode voltar para a empresa (pergunta 3).
- **Contêiner incompleto:** a operação liga no meio da rota pedindo que o motorista volte para completar o carregamento (pergunta 4).
- **Pendência de nota fiscal:** qualquer falha na emissão ou no envio da nota inviabiliza a operação na rua (pergunta 4).
- **Ordens conflitantes:** depois que a operação está alinhada, surgem interferências de "vários chefes", o que quebra a confiança na função de quem executa (pergunta 6).

## 2. Validação do problema

**Problema definido na entrega 1.0:** "Operadores de doca não têm visibilidade preditiva sobre congestionamento e capacidade de carga, causando o envio de containers incompletos e atrasos em cascata entre diferentes entregas."

| Parte do problema | Evidência na entrevista | Resultado |
|---|---|---|
| Falta de previsibilidade sobre congestionamento | Pego de surpresa por trânsito cerca de 2 vezes por semana (via, não doca); espera de ~30 min na doca por autorização em cadeia, não por fila. | Parcialmente confirmado |
| Falta de previsibilidade sobre capacidade de carga | Na empresa dele o carregamento acontece mesmo com atraso; não há grandes gargalos com a carga | Não confirmado por este entrevistado |
| Containers incompletos | Retorno no meio da rota para completar o carregamento | Confirmado |
| Atrasos em cascata | Falha na primeira entrega compromete as 3 ou 4 seguintes | Confirmado |
| Valor da solução | "Gostaria muito que essa ferramenta existisse", principalmente em locais sem área de descarga | Confirmado |
| Limite da automação | Inegociável: alinhamento prévio, autonomia e responsabilidade de quem executa | Confirma o humano no controle (human-in-the-loop) do backlog |

## 3. Entrevista com humano

Realizada 1 entrevista com humano em 01/10/2026. O roteiro tem 3 blocos: contexto (perguntas 1 e 2), pontos de dor (3 e 4) e solução com IA/gêmeo digital (5 e 6).

**1. "Hoje, qual é a parte da sua rotina na doca que mais gera estresse ou imprevisibilidade?"**

Na minha opinião, a etapa das entregas que mais gera estresse é o recebimento. Nós encostamos na doca e nos dirigimos ao vigilante; o vigilante repassa a informação para outro responsável e, geralmente, aguardamos cerca de meia hora até que o encarregado chegue para autorizar e iniciar a descarga. Para mim, o maior problema é esse: a espera.

**2. "Quantas vezes por semana você é pego de surpresa por um congestionamento ou falta de capacidade de carga que não tinha como prever?"**

Somos pegos de surpresa pelo congestionamento no trânsito cerca de duas vezes por semana. Já em relação à capacidade de carga imprevisível, é mais difícil responder. Na empresa onde atuo, se eu enfrentar trânsito e atrasar, por exemplo, chegar às 8h em vez do horário previsto das 7h, eles realizam o carregamento da mesma forma. Por isso, não enfrentamos grandes gargalos com a carga em si.

**3. "Como você se sente quando um atraso em uma entrega acaba impactando outras entregas que nem tinham relação direta com o problema original?"**

Fico muito chateado, principalmente por ter 20 anos de empresa. Quando percebo que a operação já começa errada, sei que haverá um problema maior adiante. Na minha rotina, se saio para realizar de três a quatro entregas e a primeira dá errado, a tendência é que todas as subsequentes também fiquem comprometidas e a carga precise retornar à empresa. É uma situação frustrante. Por já ter atuado como encarregado, compreendo a gravidade do problema e o quanto é complicado para nós, pois atrasa toda a programação.

**4. "Você já perdeu tempo ou espaço útil porque um container saiu incompleto ou mal consolidado da doca?"**

Com certeza. Sair com o contêiner incompleto é extremamente complicado. Muitas vezes, quando já estamos no meio da rota, recebemos uma ligação da operação informando que o contêiner saiu incompleto e solicitando o nosso retorno para finalizar o carregamento. Isso atrasa toda a programação. Da mesma forma, se houver qualquer pendência na emissão ou no envio da nota fiscal, a nossa operação na rua fica completamente inviabilizada.

**5. "Se existisse uma ferramenta que antecipasse esses congestionamentos e recomendasse a melhor forma de consolidar as cargas antes de acontecer o problema, como isso mudaria sua rotina?"**

Gostaria muito que essa ferramenta existisse. A área de logística e entregas é extremamente complexa, e uma solução com esse potencial ajudaria imensamente a nossa rotina na rua, de quem atua diretamente com carga e descarga. Isso seria ainda mais valioso nos locais de entrega que não possuem área dedicada para descarregamento. Portanto, se essa ferramenta estivesse disponível, seria excelente para todos nós que vivemos do transporte de mercadorias.

**6. "Para você, o que é inegociável na hora de decidir como distribuir as operações? O que uma recomendação automática jamais poderia substituir no seu julgamento?"**

Para mim, o inegociável na hora de distribuir as operações é o diálogo transparente e o alinhamento prévio. Tudo precisa ser acertado antes de começar: "esta carga vai para tal lugar e você fica responsável por tal etapa". O meu maior descontentamento na logística ocorre quando a operação já está alinhada e, durante a execução, começam a surgir interferências e ordens conflitantes porque existem "vários chefes querendo mandar". No meu julgamento, o que foi combinado antes precisa ser respeitado. Falo por experiência própria de quando fui responsável e conferente na empresa. Em uma ocasião, recebemos uma carga de cerca de 60 paletes. Como eu era o conferente oficial, a responsabilidade de checar era minha. Porém, vi um e-mail em que a gerência pedia para outra pessoa fazer a minha conferência. Naquele momento, senti que a confiança na minha função havia sido quebrada. Fui até a diretoria, entreguei a chave do estabelecimento e informei que não abriria mais a empresa sob essa condição de desconfiança. O que nenhuma automação ou recomendação pode substituir é o respeito à autonomia e à responsabilidade do profissional de ponta. Se uma recomendação surge sem critérios claros ou atropela quem está executando, o processo se desorganiza e uma única falha de planejamento acaba comprometendo todas as entregas seguintes do dia.

**Complemento:** as entrevistas sintéticas com agentes de IA (Gemini, Claude e ChatGPT) estão na entrega 1.3 e servem só como validação preliminar. Não contam como entrevista com humano.

## Conclusão

Falhas no planejamento logístico, como a espera nas docas, os congestionamentos e o envio de contêineres incompletos, comprometem toda a programação de entregas. Uma plataforma capaz de antecipar problemas e recomendar ajustes pode reduzir atrasos e melhorar a eficiência operacional, desde que mantenha critérios claros e respeite a autonomia dos profissionais responsáveis pelas decisões.

**Limitação:** foi uma única entrevista, com um motorista, que vê a doca de fora. A falta de previsibilidade de capacidade de carga não foi confirmada por ele. Recomenda-se uma segunda entrevista com operador de doca ou coordenador logístico (personas Leandro e Mariana) para validar esse ponto e os limites dos alertas.
