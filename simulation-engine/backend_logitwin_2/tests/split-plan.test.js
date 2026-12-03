const test = require('node:test');
const assert = require('node:assert/strict');
const { planSplit } = require('../services/splitPlanService');

const cont = (resource, free, distance = 0) => ({ resource, free, distance });
const sum = allocations => allocations.reduce((total, a) => total + Math.round(a.quantityTon * 1000), 0) / 1000;

test('cabe em um contêiner: não divide e lista os que comportam a carga, do mais próximo ao mais distante', () => {
  const plan = planSplit(12, [cont('CONT_C', 20, 9), cont('CONT_A', 12, 3), cont('CONT_B', 12, 3), cont('CONT_D', 11.9, 1)]);
  assert.equal(plan.kind, 'single');
  assert.deepEqual(plan.options.map(o => o.resource), ['CONT_A', 'CONT_B', 'CONT_C'], 'distância e depois ID; CONT_D não comporta');
  for (const option of plan.options) assert.equal(option.quantityTon, 12);
});

test('cabe em dois contêineres: exemplo do documento (12 t = 8 t + 4 t)', () => {
  const plan = planSplit(12, [cont('CONT_A', 4), cont('CONT_B', 8)]);
  assert.equal(plan.kind, 'split');
  assert.deepEqual(plan.allocations, [{ resource: 'CONT_B', quantityTon: 8 }, { resource: 'CONT_A', quantityTon: 4 }]);
  assert.equal(sum(plan.allocations), 12);
});

test('cabe em três contêineres e o último recebe só o que falta', () => {
  const plan = planSplit(10, [cont('CONT_A', 4), cont('CONT_B', 4), cont('CONT_C', 4)]);
  assert.equal(plan.kind, 'split');
  assert.deepEqual(plan.allocations, [
    { resource: 'CONT_A', quantityTon: 4 }, { resource: 'CONT_B', quantityTon: 4 }, { resource: 'CONT_C', quantityTon: 2 },
  ]);
  assert.equal(sum(plan.allocations), 10);
});

test('exemplo do cliente: 20 t com folgas de 4, 2, 10 e 12 t usa só dois contêineres', () => {
  const plan = planSplit(20, [cont('DOCA_A', 4), cont('DOCA_B', 2), cont('DOCA_C', 10), cont('DOCA_D', 12)]);
  assert.equal(plan.kind, 'split');
  assert.deepEqual(plan.allocations, [{ resource: 'DOCA_D', quantityTon: 12 }, { resource: 'DOCA_C', quantityTon: 8 }]);
});

test('total insuficiente: sem plano e informa quanto falta', () => {
  const plan = planSplit(20, [cont('CONT_A', 4), cont('CONT_B', 2), cont('CONT_C', 10)]);
  assert.equal(plan.kind, 'insufficient');
  assert.equal(plan.missingTon, 4);
  assert.equal(plan.totalFreeTon, 16);
  assert.equal(plan.allocations, undefined);
});

test('sem nenhum contêiner com folga: falta a carga inteira', () => {
  const plan = planSplit(5, [cont('CONT_A', 0), cont('CONT_B', -3), cont('CONT_C', Number.NaN)]);
  assert.equal(plan.kind, 'insufficient');
  assert.equal(plan.missingTon, 5);
  assert.equal(plan.totalFreeTon, 0);
});

test('arredondamento em 3 casas: nunca passa da folga e a soma fecha com tolerância de 0,001 t', () => {
  const plan = planSplit(10, [cont('CONT_A', 3.3333), cont('CONT_B', 3.3333), cont('CONT_C', 3.3334)]);
  assert.equal(plan.kind, 'split');
  const free = { CONT_A: 3.3333, CONT_B: 3.3333, CONT_C: 3.3334 };
  for (const a of plan.allocations) {
    assert.ok(a.quantityTon <= free[a.resource], `${a.resource} passou da folga`);
    assert.equal(a.quantityTon, Number(a.quantityTon.toFixed(3)), 'no máximo 3 casas');
  }
  assert.ok(Math.abs(10 - sum(plan.allocations)) <= 0.001 + 1e-12);
});

test('nunca aloca quantidade menor ou igual a zero nem repete contêiner', () => {
  const plan = planSplit(9, [cont('CONT_A', 5), cont('CONT_B', 0), cont('CONT_C', -1), cont('CONT_A', 5), cont('CONT_D', 4)]);
  assert.equal(plan.kind, 'split');
  assert.ok(plan.allocations.every(a => a.quantityTon > 0));
  assert.equal(new Set(plan.allocations.map(a => a.resource)).size, plan.allocations.length);
  assert.deepEqual(plan.allocations, [{ resource: 'CONT_A', quantityTon: 5 }, { resource: 'CONT_D', quantityTon: 4 }]);
});

test('empate de folga desempata por distância e depois por ID', () => {
  const plan = planSplit(15, [cont('CONT_C', 5, 1), cont('CONT_B', 5, 2), cont('CONT_A', 5, 2), cont('CONT_Z', 5, 9)]);
  assert.deepEqual(plan.allocations.map(a => a.resource), ['CONT_C', 'CONT_A', 'CONT_B']);
});

test('usa o menor número de contêineres (maior folga primeiro)', () => {
  const plan = planSplit(11, [cont('CONT_A', 1), cont('CONT_B', 1), cont('CONT_C', 10), cont('CONT_D', 9)]);
  assert.deepEqual(plan.allocations, [{ resource: 'CONT_C', quantityTon: 10 }, { resource: 'CONT_D', quantityTon: 1 }]);
});

test('não altera a lista recebida', () => {
  const candidates = [cont('CONT_A', 4), cont('CONT_B', 8)];
  const copy = structuredClone(candidates);
  planSplit(12, candidates);
  assert.deepEqual(candidates, copy);
});

test('peso inválido: não gera plano', () => {
  for (const weight of [0, -1, Number.NaN, Infinity, '12', null, undefined]) {
    assert.equal(planSplit(weight, [cont('CONT_A', 10)]).kind, 'invalid', String(weight));
  }
  assert.equal(planSplit(5, null).kind, 'invalid');
});

test('um contêiner a menos de 0,001 t da carga conta como alocação simples, não como divisão', () => {
  const plan = planSplit(12, [cont('CONT_A', 11.9996)]);
  assert.equal(plan.kind, 'single');
  assert.deepEqual(plan.options.map(o => [o.resource, o.quantityTon]), [['CONT_A', 11.999]]);
});
