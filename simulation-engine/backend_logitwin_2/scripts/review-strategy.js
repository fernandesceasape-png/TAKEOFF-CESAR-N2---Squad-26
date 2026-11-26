const { loadReport } = require('../services/promotionService');
const history = require('../services/evaluationHistoryService');
const {
  DEFAULT_MAX_EVIDENCE_AGE_DAYS,
  evaluateReview,
} = require('../services/reviewPolicyService');

// P9, item 5: classifica gatilhos de revisão e critérios de rollback.
// Uso:
//   node scripts/review-strategy.js --report <arquivo> --type model
//   node scripts/review-strategy.js --report <arquivo> --type parameters --manual-review
// Sai com código 1 quando a versão exige revisão ou rollback. Não troca autoridade.

const TARGET_FLAGS = Object.freeze({
  '--target-suite': 'suiteVersion',
  '--target-parameters': 'parametersVersion',
  '--target-reference': 'reference',
  '--target-model': 'model',
});

function valueAfter(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return null;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : null;
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function printHelp() {
  console.log(`Uso: node scripts/review-strategy.js --report <arquivo> [opções]

  --report <arquivo>              relatório salvo em documentacao/ia-sla/avaliacoes/
  --type <tipo>                   model (padrão), rules, parameters ou all
  --authoritative-role <papel>    reference (padrão) ou model
  --target-suite <versão>         confere a versão do catálogo avaliado
  --target-parameters <v>         confere a versão dos parâmetros avaliados
  --target-reference <v>          confere a versão da referência avaliada
  --target-model <v>              confere a versão do modelo avaliado
  --max-age-days <n>              idade máxima da evidência (padrão: ${DEFAULT_MAX_EVIDENCE_AGE_DAYS})
  --incident <warning|critical>   incidente operacional que dispara revisão/rollback
  --incident-note <texto>         descrição do incidente
  --manual-review                 força uma revisão mesmo sem gatilho automático
  --json                          imprime o resultado completo em JSON

Sai com código 1 quando a revisão ou o rollback é necessário.`);
}

function parsePositiveNumber(value, label) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${label} deve ser um número positivo.`);
  return parsed;
}

function main() {
  if (hasFlag('--help') || hasFlag('-h')) {
    printHelp();
    return;
  }

  const reportPath = valueAfter('--report');
  if (!reportPath) {
    printHelp();
    throw new Error('--report é obrigatório.');
  }

  const promotionType = valueAfter('--type') ?? 'model';
  const authoritativeRole = valueAfter('--authoritative-role') ?? 'reference';
  if (!['reference', 'model'].includes(authoritativeRole)) {
    throw new Error('--authoritative-role deve ser reference ou model.');
  }

  const targetIdentity = {};
  for (const [flag, field] of Object.entries(TARGET_FLAGS)) {
    const value = valueAfter(flag);
    if (value) targetIdentity[field] = value;
  }

  const maxAgeRaw = valueAfter('--max-age-days');
  const maxEvidenceAgeDays = maxAgeRaw === null
    ? DEFAULT_MAX_EVIDENCE_AGE_DAYS
    : parsePositiveNumber(maxAgeRaw, '--max-age-days');

  const incidentSeverity = valueAfter('--incident');
  const incidents = [];
  if (incidentSeverity !== null) {
    if (!['warning', 'critical'].includes(incidentSeverity)) {
      throw new Error('--incident deve ser warning ou critical.');
    }
    incidents.push({ severity: incidentSeverity, description: valueAfter('--incident-note') ?? undefined });
  }

  const loaded = loadReport({ reportPath });
  const entries = history.loadHistory();
  const evaluatedAt = loaded.report.evaluatedAt ?? new Date().toISOString();
  const current = history.summarizeForHistory(loaded.report, evaluatedAt);
  const baseline = history.findBaseline(entries, current.identity);
  const comparison = baseline ? history.compareEvaluations(baseline, current) : null;

  const result = evaluateReview({
    report: loaded.report,
    comparison,
    history: entries,
    promotionType,
    targetIdentity: Object.keys(targetIdentity).length > 0 ? targetIdentity : null,
    authoritativeRole,
    maxEvidenceAgeDays,
    incidents,
    manualReview: hasFlag('--manual-review'),
  });

  if (hasFlag('--json')) {
    console.log(JSON.stringify({ ...result, reportFile: loaded.reportPath }, null, 2));
  } else {
    const label = result.rollbackRequired
      ? 'ROLLBACK NECESSÁRIO'
      : result.reviewRequired
        ? 'REVISÃO NECESSÁRIA'
        : 'SEM AÇÃO';
    console.log(`Revisão (${result.promotionType}): ${label}`);
    console.log(`Severidade: ${result.severity}`);
    console.log(`Ação recomendada: ${result.recommendedAction}`);
    console.log(`Avaliação: ${loaded.reportPath}`);
    for (const trigger of result.triggers) {
      console.log(`  - [${trigger.code}] ${trigger.message}`);
    }
    if (result.rollbackTarget) {
      console.log(`Rollback para: ${result.rollbackTarget.identity.model} / ${result.rollbackTarget.identity.reference}`
        + ` (${result.rollbackTarget.identity.parametersVersion}, avaliado em ${result.rollbackTarget.evaluatedAt})`);
    }
  }

  if (result.reviewRequired) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`Erro: ${error.message}`);
  process.exitCode = 1;
}
