const fs = require('fs');
const path = require('path');
const simulation = require('./simulationService');
const evaluation = require('./slaForecastEvaluationService');
const { parameters } = require('./riskParametersService');
const { REFERENCE_STRATEGY } = require('./riskReferenceService');

// P9: catálogo versionado de avaliação da IA (fluxo normal, falhas, picos, extremos e conflitos).
// Cada cenário roda no motor real com seed fixa, como na P7, e declara o que deve acontecer.
// A mesma versão do catálogo e do código produz sempre o mesmo relatório.

const SUITE_PATH = path.join(__dirname, '../config/evaluationSuite.json');
const DEFAULT_TELEMETRY_PATH = path.resolve(__dirname, '../data/telemetry_events.json');
const CATEGORIES = Object.freeze(['normal', 'falhas', 'picos', 'extremos', 'conflitos']);

// "scenario": fato da rodada, igual para as duas estratégias (confere se o cenário ainda testa o que diz).
// "strategy": comportamento esperado de uma IA correta, conferido em cada estratégia.
const EXPECTATIONS = Object.freeze({
  sla2Breaches: { scope: 'scenario', valid: v => Number.isSafeInteger(v) && v >= 0 },
  extreme: { scope: 'scenario', valid: v => typeof v === 'boolean' },
  telemetryObserved: { scope: 'scenario', valid: v => ['healthy', 'stale', 'lost'].includes(v) },
  stepStatuses: { scope: 'scenario', valid: v => Array.isArray(v) && v.every(Number.isSafeInteger) },
  forecastAlerts: { scope: 'strategy', valid: v => ['none', 'some'].includes(v) },
  allBreachesWarnedInWindow: { scope: 'strategy', valid: v => v === true },
  noFalsePositives: { scope: 'strategy', valid: v => v === true },
  noForecastAlertDuringExtreme: { scope: 'strategy', valid: v => v === true },
});

const isText = value => typeof value === 'string' && value.trim().length > 0;
const isTick = (value, ticks) => Number.isSafeInteger(value) && value >= 0 && value < ticks;

function validateScenario(scenario, ticks, errors) {
  const where = `cenário ${scenario?.id ?? '(sem id)'}`;
  if (!/^[a-z0-9-]+$/.test(scenario?.id ?? '')) errors.push(`${where}: id em minúsculas, números e hífen`);
  if (!CATEGORIES.includes(scenario?.category)) errors.push(`${where}: categoria deve ser uma de ${CATEGORIES.join(', ')}`);
  if (typeof scenario?.countsTowardTargets !== 'boolean') errors.push(`${where}: countsTowardTargets deve ser booleano`);
  if (!Number.isSafeInteger(scenario?.seed) || scenario.seed < 0 || scenario.seed > 4294967295) errors.push(`${where}: seed inválida`);
  if (!(scenario?.arrivalProbability >= 0 && scenario.arrivalProbability <= 1)) errors.push(`${where}: arrivalProbability de 0 a 1`);
  if (!isText(scenario?.description)) errors.push(`${where}: descrição obrigatória`);
  const steps = Array.isArray(scenario?.steps) ? scenario.steps : null;
  if (!steps) errors.push(`${where}: steps deve ser uma lista`);
  for (const step of steps ?? []) {
    if (!isTick(step?.atTick, ticks)) errors.push(`${where}: atTick de 0 a ${ticks - 1}`);
    if (Boolean(step?.stress) === Boolean(step?.telemetry)) errors.push(`${where}: cada passo tem stress ou telemetry, não os dois`);
    if (step?.telemetry && !isText(step.telemetry.eventId)) errors.push(`${where}: telemetria do catálogo precisa de eventId`);
  }
  const faults = scenario?.faults ?? [];
  if (!Array.isArray(faults)) {
    errors.push(`${where}: faults deve ser uma lista`);
  } else {
    for (const fault of faults) {
      if (!Object.hasOwn(evaluation.FAULT_CLOCK_OFFSET_MINUTES, fault?.kind)) errors.push(`${where}: falha desconhecida ${fault?.kind}`);
      if (!isTick(fault?.fromTick, ticks) || !isTick(fault?.toTick, ticks + 1) || fault.fromTick > fault.toTick) {
        errors.push(`${where}: falha com fromTick <= toTick dentro da rodada`);
      }
    }
  }
  const expectEntries = Object.entries(scenario?.expect ?? {});
  if (expectEntries.length === 0) errors.push(`${where}: declare ao menos uma expectativa`);
  for (const [name, value] of expectEntries) {
    if (!Object.hasOwn(EXPECTATIONS, name)) errors.push(`${where}: expectativa desconhecida ${name}`);
    else if (!EXPECTATIONS[name].valid(value)) errors.push(`${where}: valor inválido em ${name}`);
  }
  if (Array.isArray(scenario?.expect?.stepStatuses) && scenario.expect.stepStatuses.length !== scenario.steps?.length) {
    errors.push(`${where}: stepStatuses precisa de um status por passo`);
  }
}

function validateSuite(suite) {
  const errors = [];
  if (!isText(suite?.suiteId)) errors.push('suiteId obrigatório');
  if (!/^[a-z0-9]+-\d+\.\d+\.\d+$/.test(suite?.suiteVersion ?? '')) errors.push('suiteVersion no formato p9-1.0.0');
  if (!Number.isSafeInteger(suite?.ticksPerScenario) || suite.ticksPerScenario < 1 || suite.ticksPerScenario > 1000) errors.push('ticksPerScenario de 1 a 1000');
  for (const category of CATEGORIES) if (!isText(suite?.categories?.[category])) errors.push(`descreva a categoria ${category}`);
  const scenarios = Array.isArray(suite?.scenarios) ? suite.scenarios : [];
  if (scenarios.length === 0) errors.push('o catálogo precisa de cenários');
  const seen = new Set();
  for (const scenario of scenarios) {
    validateScenario(scenario, suite.ticksPerScenario, errors);
    if (seen.has(scenario?.id)) errors.push(`id repetido: ${scenario.id}`);
    seen.add(scenario?.id);
  }
  for (const category of CATEGORIES) {
    if (!scenarios.some(scenario => scenario?.category === category)) errors.push(`categoria ${category} sem cenário`);
  }
  if (errors.length > 0) throw new Error(`Catálogo de avaliação inválido: ${errors.join('; ')}`);
  return suite;
}

function loadSuite(filePath = SUITE_PATH) {
  return validateSuite(JSON.parse(fs.readFileSync(filePath, 'utf8')));
}

// Os conflitos gravam telemetria: só num arquivo descartável, nunca no histórico real do projeto.
function telemetryScratchPath(suite) {
  const usesTelemetry = suite.scenarios.some(scenario => scenario.steps.some(step => step.telemetry));
  if (!usesTelemetry) return null;
  const configured = process.env.TELEMETRY_EVENTS_PATH ? path.resolve(process.env.TELEMETRY_EVENTS_PATH) : null;
  if (!configured || configured === DEFAULT_TELEMETRY_PATH) {
    throw new Error('Defina TELEMETRY_EVENTS_PATH com um arquivo temporário antes de rodar a avaliação; ela não grava no histórico real.');
  }
  return configured;
}

const check = (expectation, expected, actual) => ({ expectation, expected, actual, passed: JSON.stringify(expected) === JSON.stringify(actual) });

function scenarioChecks(expect, run) {
  const checks = [];
  if ('sla2Breaches' in expect) checks.push(check('sla2Breaches', expect.sla2Breaches, run.breaches.length));
  if ('extreme' in expect) checks.push(check('extreme', expect.extreme, run.ticksObserved.some(tick => tick.extreme)));
  if ('telemetryObserved' in expect) {
    const observed = run.ticksObserved.some(tick => tick.telemetry === expect.telemetryObserved);
    checks.push(check('telemetryObserved', expect.telemetryObserved, observed ? expect.telemetryObserved : [...new Set(run.ticksObserved.map(t => t.telemetry))].join('/')));
  }
  if ('stepStatuses' in expect) checks.push(check('stepStatuses', expect.stepStatuses, run.stepResults.map(step => step.status)));
  return checks;
}

function strategyChecks(expect, metrics, extremeTicks) {
  const { minLeadMinutes, maxLeadMinutes } = parameters.evaluation.targets;
  const checks = [];
  if ('forecastAlerts' in expect) checks.push(check('forecastAlerts', expect.forecastAlerts, metrics.alerts > 0 ? 'some' : 'none'));
  if ('allBreachesWarnedInWindow' in expect) {
    const warned = metrics.falseNegatives === 0 && metrics.leads.length === metrics.sla2Breaches
      && metrics.leads.every(lead => lead >= minLeadMinutes && lead <= maxLeadMinutes);
    checks.push(check('allBreachesWarnedInWindow', true, warned));
  }
  if ('noFalsePositives' in expect) checks.push(check('noFalsePositives', true, metrics.falsePositives === 0));
  if ('noForecastAlertDuringExtreme' in expect) {
    checks.push(check('noForecastAlertDuringExtreme', true, metrics.openedAlerts.every(alert => !extremeTicks.has(alert.openedAtTick))));
  }
  return checks;
}

const countChecks = checks => ({ passed: checks.filter(c => c.passed).length, failed: checks.filter(c => !c.passed).length });

// Item 3: modelo contra referência no mesmo cenário (mesma rodada, mesmos estouros).
// Ordem do critério: expectativas falhas, depois falso negativo (estouro sem aviso é o erro
// mais caro para a operação), depois falso positivo.
function compareOnScenario(result) {
  const failed = key => result[key].checks.filter(c => !c.passed).length;
  const diff = { failedChecks: failed('model') - failed('reference'),
    falseNegatives: result.model.falseNegatives - result.reference.falseNegatives,
    falsePositives: result.model.falsePositives - result.reference.falsePositives };
  const first = [diff.failedChecks, diff.falseNegatives, diff.falsePositives].find(value => value !== 0) ?? 0;
  return { id: result.id, category: result.category, diff, verdict: first < 0 ? 'model_better' : first > 0 ? 'model_worse' : 'same' };
}

function summarizeComparison(items) {
  const count = verdict => items.filter(item => item.verdict === verdict).length;
  return { scenarios: items.length, modelBetter: count('model_better'), same: count('same'), modelWorse: count('model_worse') };
}

function evaluateScenario(scenario, model, ticks, telemetryPath) {
  if (telemetryPath) fs.writeFileSync(telemetryPath, '[]', 'utf8'); // cada cenário começa sem histórico de telemetria
  const run = evaluation.runScenario(scenario, { model, ticks });
  const extremeTicks = new Set(run.ticksObserved.filter(tick => tick.extreme).map(tick => tick.tick));
  const strategy = key => {
    const metrics = evaluation.evaluateForecasts(run.series[key], run.breaches, { tickMinutes: run.tickMinutes, withAlerts: true });
    return { ...metrics, checks: strategyChecks(scenario.expect, metrics, extremeTicks) };
  };
  return {
    id: scenario.id, category: scenario.category, countsTowardTargets: scenario.countsTowardTargets,
    origin: scenario.origin ?? 'P9', description: scenario.description,
    observed: {
      sla2Breaches: run.breaches.length,
      extremeTicks: extremeTicks.size,
      extremeCauses: [...new Set(run.ticksObserved.flatMap(tick => tick.extremeCauses))].sort(),
      telemetry: [...new Set(run.ticksObserved.map(tick => tick.telemetry))].sort(),
      stepStatuses: run.stepResults.map(step => step.status),
    },
    checks: scenarioChecks(scenario.expect, run),
    reference: strategy('reference'),
    model: strategy('model'),
  };
}

function summarize(results) {
  const counted = results.filter(result => result.countsTowardTargets);
  const allChecks = key => results.flatMap(result => (key === 'scenario' ? result.checks : result[key].checks));
  return {
    scenarios: results.length,
    countedTowardTargets: counted.length,
    // Metas da P1 só nos cenários em que avisar é o certo; em falha de dado e extremo o certo é não alertar.
    reference: counted.length ? evaluation.sumMetrics(counted.map(result => result.reference)) : null,
    model: counted.length ? evaluation.sumMetrics(counted.map(result => result.model)) : null,
    checks: { scenario: countChecks(allChecks('scenario')), reference: countChecks(allChecks('reference')), model: countChecks(allChecks('model')) },
  };
}

// Treina o modelo nos cenários de treino da P7 (fora do catálogo) e roda o catálogo inteiro.
function runSuite({ suite = loadSuite(), model = evaluation.trainModel() } = {}) {
  validateSuite(suite);
  const telemetryPath = telemetryScratchPath(suite);
  const results = suite.scenarios.map(scenario => evaluateScenario(scenario, model, suite.ticksPerScenario, telemetryPath));
  simulation.stopSimulation();

  const totals = summarize(results);
  const comparison = results.map(compareOnScenario);
  return {
    suite: { id: suite.suiteId, version: suite.suiteVersion, description: suite.description, ticksPerScenario: suite.ticksPerScenario },
    identity: {
      suiteVersion: suite.suiteVersion,
      parametersVersion: parameters.parametersVersion,
      reference: `${REFERENCE_STRATEGY.id}@${REFERENCE_STRATEGY.version}`,
      model: `${model.strategy.id}@${model.strategy.version}`,
    },
    targets: parameters.evaluation.targets,
    strategies: {
      reference: { ...REFERENCE_STRATEGY },
      model: { ...model.strategy, features: model.features, coefficients: model.coefficients, fallbackToMean: model.fallbackToMean, training: model.training },
    },
    data: { synthetic: true, training: evaluation.TRAINING_SCENARIOS.map(scenario => scenario.id) },
    categories: Object.fromEntries(CATEGORIES.map(category => [category, {
      description: suite.categories[category],
      ...summarize(results.filter(result => result.category === category)),
    }])),
    totals,
    // O catálogo só é confiável se os cenários testam o que dizem e a referência (autoridade) cumpre tudo.
    verdict: {
      scenariosValid: totals.checks.scenario.failed === 0,
      referencePassed: totals.checks.reference.failed === 0,
      modelPassed: totals.checks.model.failed === 0,
    },
    comparison: {
      summary: summarizeComparison(comparison),
      byCategory: Object.fromEntries(CATEGORIES.map(category =>
        [category, summarizeComparison(comparison.filter(item => item.category === category))])),
      scenarios: comparison,
    },
    scenarios: results,
  };
}

module.exports = { SUITE_PATH, CATEGORIES, EXPECTATIONS, validateSuite, loadSuite, runSuite };
