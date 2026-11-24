const fs = require('fs');
const os = require('os');
const path = require('path');

// P9: roda o catálogo versionado de avaliação (config/evaluationSuite.json) com a referência e o modelo.
// Uso: node scripts/evaluate-suite.js [--json caminho] [--check] [--save] [--history]
//   --check   compara com a última avaliação do mesmo catálogo no histórico; sai com 1 se algo piorou
//   --save    grava o relatório em documentacao/ia-sla/avaliacoes/ e atualiza historico.json;
//             só grava avaliação válida e sem regressão
//   --history mostra as métricas de cada versão registrada
// Sai com código 1 se um cenário não testa mais o que diz ou se a referência (autoridade) falha.

// Os cenários de conflito gravam telemetria: usa um arquivo descartável, nunca o histórico real.
if (!process.env.TELEMETRY_EVENTS_PATH) {
  process.env.TELEMETRY_EVENTS_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-suite-')), 'telemetry_events.json');
}

const { runSuite } = require('../services/evaluationSuiteService');
const history = require('../services/evaluationHistoryService');

const percent = value => (value === null ? '-' : `${(value * 100).toFixed(0)}%`);
const minutes = value => (value === null ? '-' : `${value} min`);
const hasFlag = flag => process.argv.includes(flag);

function printTotals(label, metrics) {
  if (!metrics) return console.log(`  ${label.padEnd(10)} (sem cenários que contam para as metas)`);
  console.log(`  ${label.padEnd(10)} FP=${metrics.falsePositives}/${metrics.alertsSettled} (${percent(metrics.falsePositiveRate)})`
    + ` FN=${metrics.falseNegatives}/${metrics.sla2Breaches} (${percent(metrics.falseNegativeRate)})`
    + ` antecedência=${minutes(metrics.averageLeadMinutes)} na janela=${percent(metrics.leadInWindowRate)}`);
}

const checkLine = ({ passed, failed }) => `${passed} ok${failed ? `, ${failed} falharam` : ''}`;
const comparisonLine = c => `modelo melhor em ${c.modelBetter}, igual em ${c.same}, pior em ${c.modelWorse} de ${c.scenarios}`;

function printReport(report) {
  const { identity } = report;
  console.log(`Catálogo ${report.suite.id}@${identity.suiteVersion} (${report.scenarios.length} cenários, ${report.suite.ticksPerScenario} ticks cada)`);
  console.log(`Parâmetros ${identity.parametersVersion}; referência ${identity.reference}; modelo ${identity.model}\n`);

  for (const [category, summary] of Object.entries(report.categories)) {
    console.log(`${category.toUpperCase()} (${summary.scenarios} cenários): ${summary.description}`);
    for (const scenario of report.scenarios.filter(item => item.category === category)) {
      const mark = result => (result.checks.every(c => c.passed) ? 'ok' : 'FALHOU');
      console.log(`  - ${scenario.id}: cenário ${mark(scenario)}, referência ${mark(scenario.reference)}, modelo ${mark(scenario.model)}`);
    }
    printTotals('referência', summary.reference);
    printTotals('modelo', summary.model);
    console.log(`  ${comparisonLine(report.comparison.byCategory[category])}\n`);
  }

  console.log('Expectativas:');
  console.log(`  cenários   ${checkLine(report.totals.checks.scenario)}`);
  console.log(`  referência ${checkLine(report.totals.checks.reference)}`);
  console.log(`  modelo     ${checkLine(report.totals.checks.model)}`);
  for (const scenario of report.scenarios) {
    for (const [who, checks] of [['cenário', scenario.checks], ['referência', scenario.reference.checks], ['modelo', scenario.model.checks]]) {
      for (const failed of checks.filter(c => !c.passed)) {
        console.log(`    ${scenario.id} / ${who}: ${failed.expectation} esperado ${JSON.stringify(failed.expected)}, obtido ${JSON.stringify(failed.actual)}`);
      }
    }
  }
  console.log('\nTotal nos cenários que contam para as metas da P1:');
  printTotals('referência', report.totals.reference);
  printTotals('modelo', report.totals.model);
  console.log(`\nModelo contra referência nos mesmos casos: ${comparisonLine(report.comparison.summary)}`);
}

const ROLE_LABEL = { reference: 'referência', model: 'modelo' };
const describeChange = change => `${ROLE_LABEL[change.strategy]} / ${change.scope} / ${change.metric}: ${JSON.stringify(change.before)} → ${JSON.stringify(change.after)}`;

function printCheck(result) {
  console.log('\nComparação com a versão anterior:');
  if (!result.comparable) return console.log(`  ${result.reason}`);
  const base = result.baseline.identity;
  console.log(`  base: ${base.reference} + ${base.model} (${base.parametersVersion}), avaliada em ${result.baseline.evaluatedAt}`);
  for (const change of result.identityChanges) console.log(`  versão mudou: ${change.field} ${change.before} → ${change.after}`);
  if (result.identityChanges.length === 0) console.log('  mesmas versões da base');
  console.log(`  ${result.regressions.length} regressão(ões), ${result.improvements.length} melhoria(s)`);
  for (const change of result.regressions) console.log(`  PIOROU   ${describeChange(change)}`);
  for (const change of result.improvements) console.log(`  melhorou ${describeChange(change)}`);
}

function printHistory(entries) {
  console.log('\nHistórico de métricas por versão (cenários que contam para as metas):');
  if (entries.length === 0) return console.log('  vazio');
  for (const entry of entries) {
    const { identity } = entry;
    console.log(`  ${entry.evaluatedAt}  catálogo ${identity.suiteVersion}  parâmetros ${identity.parametersVersion}`);
    for (const role of ['reference', 'model']) {
      const totals = entry.strategies[role].totals;
      const checks = entry.strategies[role].checks;
      console.log(`    ${identity[role].padEnd(32)} FP ${totals.falsePositives}/${totals.alertsSettled}  FN ${totals.falseNegatives}/${totals.sla2Breaches}`
        + `  antecedência ${minutes(totals.averageLeadMinutes)}  expectativas ${checks.passed} ok / ${checks.failed} falharam`);
    }
  }
}

function main() {
  const report = runSuite();
  printReport(report);

  const jsonIndex = process.argv.indexOf('--json');
  if (jsonIndex !== -1) {
    const target = process.argv[jsonIndex + 1];
    if (!target) throw new Error('informe o caminho depois de --json');
    fs.writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\nRelatório completo em ${target}`);
  }

  const evaluatedAt = new Date().toISOString();
  const entry = history.summarizeForHistory(report, evaluatedAt);
  let entries = history.loadHistory();

  // A comparação acontece antes de gravar: a base é sempre a avaliação anterior.
  // `--save` também compara: gravar uma regressão apagaria a evidência e faria o portão do npm test passar.
  let regressed = false;
  let comparison = null;
  if (hasFlag('--check') || hasFlag('--save')) {
    comparison = history.compareEvaluations(history.findBaseline(entries, report.identity), entry);
    regressed = comparison.comparable && comparison.regressions.length > 0;
    if (hasFlag('--check') || regressed) printCheck(comparison);
  }

  const valid = report.verdict.scenariosValid && report.verdict.referencePassed;
  const missingBaseline = Boolean(comparison) && !comparison.comparable;
  if (hasFlag('--check') && missingBaseline && !hasFlag('--save')) {
    console.error(`\nSem base para comparar: ${comparison.reason} Rode --save para criar a primeira avaliação deste catálogo.`);
    process.exitCode = 1;
  }

  if (hasFlag('--save')) {
    if (!valid) {
      const reason = !report.verdict.scenariosValid ? 'cenário não testa mais o que diz' : 'a referência falhou uma expectativa';
      console.error(`\nAvaliação NÃO gravada: ${reason}.`);
      process.exitCode = 1;
    } else if (regressed) {
      console.error('\nAvaliação NÃO gravada: regressão detectada. Corrija a IA ou revise o histórico antes de salvar.');
      process.exitCode = 1;
    } else {
      fs.mkdirSync(history.AVALIACOES_DIR, { recursive: true });
      const target = path.join(history.AVALIACOES_DIR, history.reportFileName(report.identity));
      fs.writeFileSync(target, `${JSON.stringify({ evaluatedAt, ...report }, null, 2)}\n`);
      entries = history.upsertHistory(entries, entry);
      history.saveHistory(entries);
      console.log(`\nAvaliação gravada em ${path.relative(process.cwd(), target)} e no histórico.`);
    }
  }

  if (hasFlag('--history')) printHistory(entries);

  if (!valid || regressed) process.exitCode = 1;
}

main();
