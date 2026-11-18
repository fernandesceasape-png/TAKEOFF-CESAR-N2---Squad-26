const fs = require('fs');
const { compareStrategies } = require('../services/slaForecastEvaluationService');

// P7: demonstra a antecedência nos cenários de aceite e compara o modelo com a referência
// determinística usando as métricas e os limites da P1.
// Uso: node scripts/compare-sla-strategies.js [--json caminho/do/relatorio.json]

const percent = value => (value === null ? '-' : `${(value * 100).toFixed(0)}%`);
const minutes = value => (value === null ? '-' : `${value} min`);
const verdict = value => (value === null ? 'sem dado' : value ? 'dentro' : 'fora');

function printMetrics(label, metrics) {
  console.log(`  ${label.padEnd(12)} alertas=${metrics.alerts} FP=${metrics.falsePositives} (${percent(metrics.falsePositiveRate)})`
    + ` estouros=${metrics.sla2Breaches} FN=${metrics.falseNegatives} (${percent(metrics.falseNegativeRate)})`
    + ` antecedência=${minutes(metrics.averageLeadMinutes)} na janela=${percent(metrics.leadInWindowRate)}`);
}

function main() {
  const jsonIndex = process.argv.indexOf('--json');
  const report = compareStrategies();
  const { targets } = report;

  console.log(`Parâmetros ${report.parametersVersion}; referência ${report.strategies.reference.id}@${report.strategies.reference.version};`
    + ` modelo ${report.strategies.model.id}@${report.strategies.model.version} (treino: ${report.strategies.model.training.visits} visitas sintéticas)`);
  console.log(`Metas P1: FP <= ${percent(targets.maxFalsePositiveRate)}, FN <= ${percent(targets.maxFalseNegativeRate)}, antecedência ${targets.minLeadMinutes} a ${targets.maxLeadMinutes} min\n`);

  for (const [title, list] of [['Cenários de aceite', report.scenarios], ['Cenários-limite (fora do total)', report.limitScenarios]]) {
    console.log(`${title}:`);
    for (const scenario of list) {
      console.log(`- ${scenario.id}: ${scenario.description}`);
      printMetrics('referência', scenario.reference);
      printMetrics('modelo', scenario.model);
    }
    console.log('');
  }

  console.log('Total dos cenários de aceite:');
  for (const [label, totals] of [['referência', report.totals.reference], ['modelo', report.totals.model]]) {
    printMetrics(label, totals);
    const within = totals.withinTargets;
    console.log(`  ${''.padEnd(12)} FP ${verdict(within.falsePositiveRate)}, FN ${verdict(within.falseNegativeRate)}, antecedência ${verdict(within.averageLeadMinutes)} da meta`);
  }

  if (jsonIndex !== -1) {
    const target = process.argv[jsonIndex + 1];
    if (!target) throw new Error('informe o caminho depois de --json');
    fs.writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\nRelatório completo em ${target}`);
  }
}

main();
