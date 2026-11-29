const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { writeJsonAtomic } = require('./storageService');
const { recommendations, reservedResources, optionResources, optionId } = require('./recommendationService');
const { getOperationalState } = require('./operationalStateService');

// Variável de ambiente permite que os testes HTTP usem arquivo temporário sem tocar o histórico real.
const DEFAULT_FILE = process.env.RECOMMENDATION_DECISIONS_FILE || path.join(__dirname,'../data/recommendation_decisions.json');

const actions = ['accept','ignore','reject','change','another'];
const outcomes = ['completed','not_applied','unsuccessful'];
const error = (status,message) => Object.assign(new Error(message),{status});

function createWorkflow({file = DEFAULT_FILE, evaluate = recommendations} = {}) {
  function read() {
    try {
      if (fs.statSync(file).size > 4_000_000) throw Error();
      const rows = JSON.parse(fs.readFileSync(file,'utf8'));
      if (!Array.isArray(rows) || rows.length > 500 || !rows.every(r => r && typeof r.id === 'string' &&
        typeof r.sessionId === 'string' && typeof r.subject === 'string' && typeof r.selected === 'string' &&
        actions.includes(r.action) && (r.outcome === null || outcomes.includes(r.outcome)) &&
        (r.resources === undefined || (Array.isArray(r.resources) && r.resources.every(x => typeof x === 'string'))))) throw Error();
      return rows;
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw error(503,'Histórico indisponível.');
    }
  }
  function save(rows) {
    if (Buffer.byteLength(JSON.stringify(rows,null,2)) > 4_000_000) throw error(503,'Arquivo de decisões atingiu o limite.');
    try { writeJsonAtomic(file,rows); } catch { throw error(503,'Falha ao registrar a decisão.'); }
  }
  function list() {
    const rows = read();
    return {...evaluate(rows), history:rows.slice().reverse()};
  }
  // Releitura, revalidação, reserva e gravação síncronas no único processo do simulador.
  function decide(body) {
    if (!body || !actions.includes(body.action) || ![body.subject,body.selected,body.version,body.sessionId]
      .every(s => typeof s === 'string' && s.length > 0 && s.length <= 128)) throw error(400,'Decisão inválida.');
    const rows = read();
    const view = evaluate(rows);
    const group = view.groups.find(g => g.id === body.subject);
    // `selected` pode ser o id da opção (plano dividido) ou o recurso, como o painel envia hoje.
    const option = group?.options.find(o => optionId(o) === body.selected || o.resource === body.selected);
    if (view.blocked || view.sessionId !== body.sessionId || group?.version !== body.version || !option)
      throw error(409,'Estado alterado. Atualize e revise as alternativas.');
    const selectsAlternative = optionId(group.options[0]) !== optionId(option);
    if (selectsAlternative !== (body.action === 'change'))
      throw error(400,'Use alterar para selecionar uma alternativa à primeira sugestão.');
    if (rows.length >= 500) throw error(503,'Histórico cheio. Arquive as decisões antes de continuar.');
    const row = {id:randomUUID(),sessionId:view.sessionId,subject:group.id,action:body.action,selected:optionId(option),resources:optionResources(option),
      strategy:view.strategy,inputs:group.inputs,alternatives:group.options,confidence:view.confidence,
      version:group.version,at:new Date().toISOString(),outcome:null};
    save([...rows,row]);
    return row;
  }
  function recordOutcome(id, value) {
    if (!outcomes.includes(value)) throw error(400,'Resultado inválido.');
    const rows = read();
    const row = rows.find(r => r.id === id);
    if (!row) throw error(404,'Decisão não encontrada.');
    if (!['accept','change'].includes(row.action) || row.outcome) throw error(409,'Esta decisão já está encerrada.');
    row.outcome = value;
    row.observedAt = new Date().toISOString();
    save(rows);
    return row;
  }
  // Recursos reservados pela P8 na sessão, com a mesma regra do motor.
  function reserved(sessionId) {
    return reservedResources(read(),sessionId);
  }
  return {list,decide,recordOutcome,reserved};
}
// Reserva da sessão atual para outros serviços (ex.: /containers/suggestions).
function currentReservations({file = DEFAULT_FILE, sessionId = getOperationalState().sessionId} = {}) {
  return createWorkflow({file}).reserved(sessionId);
}
module.exports = {createWorkflow,currentReservations};
