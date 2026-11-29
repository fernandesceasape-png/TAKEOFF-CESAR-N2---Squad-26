const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// Nenhuma gravação deste arquivo pode tocar o histórico real do repositório.
process.env.RECOMMENDATION_DECISIONS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'p10-split-')), 'history.json');
const { buildRecommendations } = require('../services/recommendationService');
const { getOperationalState } = require('../services/operationalStateService');
const data = require('../data/data.json');

// Entrega 0080099901 passa a ser da SUAPE_P1, onde só CONT_998878 (6,5 t livres) e CONT_100163 (1,5 t livres) têm folga.
const DELIVERY = '0080099901';

function scenario(patch = {}) {
  const state = getOperationalState();
  state.source.status = 'healthy';
  const sample = structuredClone(data);
  const item = sample.sap_data_dump.lips_items.find(d => d.vbeln_delivery === DELIVERY);
  Object.assign(item, { werks: 'SUAPE_P1', lfimg: 7, ...patch });
  const run = (records = []) => buildRecommendations(state, { active: false }, records, null, sample);
  const group = records => run(records).groups.find(g => g.id === 'delivery:' + DELIVERY);
  return { state, run, group };
}

test('carga que não cabe em nenhum contêiner vira um plano dividido, com material de outro tipo', () => {
  const { group } = scenario();
  const g = group();
  assert.equal(g.options.length, 1);
  const [plan] = g.options;
  assert.equal(plan.split, true);
  assert.equal(plan.id, 'plan:CONT_100163+CONT_998878');
  assert.equal(plan.resource, 'CONT_998878 + CONT_100163');
  assert.deepEqual(plan.allocations, [{ resource: 'CONT_998878', quantityTon: 6.5 }, { resource: 'CONT_100163', quantityTon: 0.5 }]);
  assert.match(plan.reason, /Plano dividido: 6\.5 t em CONT_998878 e 0\.5 t em CONT_100163/);
  assert.equal(g.reason, null);
  assert.equal(plan.allocations.reduce((total, a) => total + a.quantityTon, 0), 7);
});

test('carga que cabe em um contêiner mantém o comportamento anterior: opção simples com id igual ao contêiner', () => {
  const g = scenario({ lfimg: 6 }).group();
  assert.ok(g.options.length >= 1);
  for (const option of g.options) {
    assert.equal(option.split, false);
    assert.equal(option.id, option.resource);
    assert.deepEqual(option.allocations, [{ resource: option.resource, quantityTon: 6 }]);
    assert.match(option.reason, /mesma unidade/);
  }
  assert.equal(g.options[0].resource, 'CONT_998878');
});

test('total insuficiente: sem opção e o motivo diz quanto falta', () => {
  const g = scenario({ lfimg: 20 }).group();
  assert.equal(g.options.length, 0);
  assert.match(g.reason, /faltam 12 t/);
  assert.match(g.reason, /mesmo somando 8 t livres em 2 contêineres/);
});

test('a unidade continua obrigatória: contêiner de outra unidade não entra no plano', () => {
  const g = scenario({ werks: 'SUAPE_P5' }).group();
  assert.equal(g.options.length, 0);
  assert.match(g.reason, /de outra unidade/);
});

test('contêiner reservado fica fora: sem os 6,5 t de CONT_998878 não há como fechar 7 t', () => {
  const { state, group } = scenario();
  const reservation = { sessionId: state.sessionId, subject: 'delivery:OUTRA', action: 'accept', selected: 'CONT_998878', outcome: null };
  const g = group([reservation]);
  assert.equal(g.options.length, 0);
  assert.match(g.reason, /já reservadas/);
});

test('plano nunca passa da folga nem repete contêiner', () => {
  const { group } = scenario({ lfimg: 7.9 });
  const [plan] = group().options;
  const free = { CONT_998878: 6.5, CONT_100163: 1.5 };
  assert.equal(new Set(plan.allocations.map(a => a.resource)).size, plan.allocations.length);
  for (const a of plan.allocations) {
    assert.ok(a.quantityTon > 0 && a.quantityTon <= free[a.resource], a.resource);
  }
  assert.ok(Math.abs(7.9 - plan.allocations.reduce((total, a) => total + a.quantityTon, 0)) <= 0.001 + 1e-12);
});

test('dump versionado: a entrega 0080099921 (7 t, SUAPE_P1) recebe o plano dividido de demonstração', () => {
  const state = getOperationalState();
  state.source.status = 'healthy';
  const group = buildRecommendations(state, { active: false }, []).groups.find(g => g.id === 'delivery:0080099921');
  assert.equal(group.options.length, 1);
  const [plan] = group.options;
  assert.equal(plan.split, true);
  assert.deepEqual(plan.allocations, [{ resource: 'CONT_998878', quantityTon: 6.5 }, { resource: 'CONT_100163', quantityTon: 0.5 }]);
  assert.match(plan.reason, /Plano dividido: 6\.5 t em CONT_998878 e 0\.5 t em CONT_100163/);
});

