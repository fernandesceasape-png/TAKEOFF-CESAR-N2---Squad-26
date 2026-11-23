const fs = require('fs');
const os = require('os');
const path = require('path');

// P9: roda o catálogo versionado de avaliação (config/evaluationSuite.json) com a referência e o modelo.
// Uso: node scripts/evaluate-suite.js [--json caminho/do/relatorio.json] [--save]
//   --save grava a avaliação em documentacao/ia-sla/avaliacoes/<versão do catálogo>.json
// Sai com código 1 se um cenário não testa mais o que diz ou se a referência (autoridade) falha.

// Os cenários de conflito gravam telemetria: usa um arquivo descartável, nunca o histórico real.
if (!process.env.TELEMETRY_EVENTS_PATH) {
  process.env.TELEMETRY_EVENTS_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-suite-')), 'telemetry_events.json');
}

const { runSuite } = require('../services/evaluationSuiteService');

const SAVE_DIR = path.resolve(__dirname, '../../../documentacao/ia-sla/avaliacoes');
const percent = value => (value === null ? '-' : `${(value * 100).toFixed(0)}%`);
const minutes = value => (value === null ? '-' : `${value} min`);

function printTotals(label, metrics) {
  if (!metrics) return console.log(`  ${label.padEnd(10)} (sem cenários que contam para as metas)`);
  console.log(`  ${label.padEnd(10)} FP=${metrics.falsePositives}/${metrics.alertsSettled} (${percent(metrics.falsePositiveRate)})`
    + ` FN=${metrics.falseNegatives}/${metrics.sla2Breaches} (${percent(metrics.falseNegativeRate)})`
    + ` antecedência=${minutes(metrics.averageLeadMinutes)} na janela=${percent(metrics.leadInWindowRate)}`);
}

const checkLine = ({ passed, failed }) => `${passed} ok${failed ? `, ${failed} falharam` : ''}`;

function main() {
  const jsonIndex = process.argv.indexOf('--json');
  const report = runSuite();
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
    console.log('');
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

  if (jsonIndex !== -1) {
    const target = process.argv[jsonIndex + 1];
    if (!target) throw new Error('informe o caminho depois de --json');
    fs.writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\nRelatório completo em ${target}`);
  }
  if (process.argv.includes('--save')) {
    fs.mkdirSync(SAVE_DIR, { recursive: true });
    const target = path.join(SAVE_DIR, `${identity.suiteVersion}.json`);
    fs.writeFileSync(target, `${JSON.stringify({ evaluatedAt: new Date().toISOString(), ...report }, null, 2)}\n`);
    console.log(`\nAvaliação versionada em ${path.relative(process.cwd(), target)}`);
  }

  if (!report.verdict.scenariosValid || !report.verdict.referencePassed) process.exitCode = 1;
}

main();
