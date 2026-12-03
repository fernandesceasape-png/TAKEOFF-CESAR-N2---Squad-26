const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// Nenhuma gravação deste arquivo pode tocar o histórico real do repositório.
process.env.RECOMMENDATION_DECISIONS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'p10-dec-env-')), 'history.json');
const { buildRecommendations, reservedResources } = require('../services/recommendationService');
const { createWorkflow } = require('../services/recommendationDecisions');
const { getOperationalState } = require('../services/operationalStateService');
const data = require('../data/data.json');

const PLAN_DELIVERY = '0080099901';  // 7 t na SUAPE_P1: só cabe dividida (CONT_998878 6,5 t + CONT_100163 0,5 t)
const OTHER_DELIVERY = '0080099993'; // 6,4 t na SUAPE_P1: caberia em CONT_998878

function setup(t) {
  const state = getOperationalState();
  state.source.status = 'healthy';
  const sample = structuredClone(data);
  Object.assign(sample.sap_data_dump.lips_items.find(d => d.vbeln_delivery === PLAN_DELIVERY), { werks: 'SUAPE_P1', lfimg: 7 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p10-dec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history.json');
  const evaluate = rows => buildRecommendations(state, { active: false }, rows, null, sample);
  const flow = createWorkflow({ file, evaluate });
  const group = id => flow.list().groups.find(g => g.id === 'delivery:' + id);
  const request = (g, action, selected) => ({ sessionId: state.sessionId, subject: g.id, version: g.version, action, selected });
  return { state, flow, file, group, request, evaluate };
}

test('aceitar um plano reserva todos os contêineres e grava a lista de recursos', t => {
  const { state, flow, group, request } = setup(t);
  const g = group(PLAN_DELIVERY);
  const [plan] = g.options;
  assert.equal(plan.split, true);
  const row = flow.decide(request(g, 'accept', plan.resource));
  assert.equal(row.selected, plan.id, 'a decisão aponta para o id da opção');
  assert.deepEqual(row.resources, ['CONT_998878', 'CONT_100163']);
  assert.deepEqual([...flow.reserved(state.sessionId)].sort(), ['CONT_100163', 'CONT_998878']);
});

test('a decisão também aceita o id do plano como selected', t => {
  const { flow, group, request } = setup(t);
  const g = group(PLAN_DELIVERY);
  const row = flow.decide(request(g, 'accept', g.options[0].id));
  assert.equal(row.selected, g.options[0].id);
});

test('com o plano aceito, outra entrega não reusa nenhum dos contêineres reservados', t => {
  const { flow, group, request } = setup(t);
  assert.ok(group(OTHER_DELIVERY).options.some(o => o.resource === 'CONT_998878'), 'antes: caberia em CONT_998878');
  const g = group(PLAN_DELIVERY);
  flow.decide(request(g, 'accept', g.options[0].resource));
  const other = group(OTHER_DELIVERY);
  assert.equal(other.options.length, 0);
  assert.match(other.reason, /já reservadas/);
  assert.equal(group(PLAN_DELIVERY), undefined, 'a oportunidade aceita sai da lista');
});

test('resultado "não aplicado" libera todos os contêineres do plano; "concluído" mantém a reserva', t => {
  const { state, flow, group, request } = setup(t);
  const g = group(PLAN_DELIVERY);
  const row = flow.decide(request(g, 'accept', g.options[0].resource));
  flow.recordOutcome(row.id, 'completed');
  assert.deepEqual([...flow.reserved(state.sessionId)].sort(), ['CONT_100163', 'CONT_998878']);

  const second = setup(t);
  const g2 = second.group(PLAN_DELIVERY);
  const row2 = second.flow.decide(second.request(g2, 'accept', g2.options[0].resource));
  second.flow.recordOutcome(row2.id, 'not_applied');
  assert.equal(second.flow.reserved(second.state.sessionId).size, 0);
});

test('"outra sugestão" num plano descarta o plano: não sobra alternativa', t => {
  const { flow, group, request } = setup(t);
  const g = group(PLAN_DELIVERY);
  flow.decide(request(g, 'another', g.options[0].resource));
  const after = group(PLAN_DELIVERY);
  assert.equal(after.options.length, 0);
  assert.match(after.reason, /já reservadas ou descartadas/);
});

test('histórico antigo, sem `resources`, continua válido e reserva o contêiner de `selected`', t => {
  const { state, file, flow } = setup(t);
  const legacy = { id: 'legacy-1', sessionId: state.sessionId, subject: 'delivery:' + OTHER_DELIVERY, action: 'accept',
    selected: 'CONT_998878', strategy: 'h3-regras-v3', inputs: {}, alternatives: [], confidence: 'x', version: 'v', at: new Date().toISOString(), outcome: null };
  fs.writeFileSync(file, JSON.stringify([legacy]));
  const view = flow.list();
  assert.equal(view.history.length, 1);
  assert.deepEqual([...reservedResources([legacy], state.sessionId)], ['CONT_998878']);
});

test('`resources` malformado no histórico torna o arquivo inválido (503), sem reservar nada', t => {
  const { state, file, flow } = setup(t);
  const bad = { id: 'bad-1', sessionId: state.sessionId, subject: 'delivery:X', action: 'accept', selected: 'CONT_998878', resources: 'CONT_998878', outcome: null };
  fs.writeFileSync(file, JSON.stringify([bad]));
  assert.throws(() => flow.list(), { status: 503 });
});

test('aviso de plano aceito nomeia os contêineres, não o id do plano', t => {
  const { flow, group, request } = setup(t);
  const g = group(PLAN_DELIVERY);
  flow.decide(request(g, 'accept', g.options[0].id));
  const warnings = flow.list().warnings.filter(w => w.includes('alocação aceita'));
  assert.deepEqual(warnings, ['CONT_998878 + CONT_100163: alocação aceita para ' + PLAN_DELIVERY +
    ' (plano dividido), sem confirmação de carregamento. Conferir antes da saída.']);
  assert.ok(!warnings[0].includes('plan:'));
});
