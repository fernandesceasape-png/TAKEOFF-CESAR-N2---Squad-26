const fs = require('fs');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { spawnSync } = require('child_process');

// P10: validação do produto completo.
// Uso: node scripts/validate-p10.js [--base http://localhost:3001] [--json caminho] [--strict] [--skip-resilience]
//   (sem --base)  sobe uma instância própria em 127.0.0.1, com arquivos temporários; nada do repositório é gravado
//   --base        roda o fluxo e a latência contra um backend já no ar (ele será reiniciado: use só em demonstração).
//                 Sondas de acesso e de recomendação exigem instância descartável e ficam de fora
//   --json        grava o relatório completo
//   --strict      lacunas de acesso também reprovam (por padrão só são listadas)
// Sai com 1 se alguma etapa, meta de latência/qualidade, segredo ou teste de resiliência falhar.

const args = process.argv.slice(2);
const hasFlag = flag => args.includes(flag);
const valueAfter = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-p10-'));
process.env.TELEMETRY_EVENTS_PATH = path.join(TEMP_DIR, 'telemetry_events.json');
process.env.RECOMMENDATION_DECISIONS_FILE = path.join(TEMP_DIR, 'recommendation_decisions.json');
process.env.SIMULATION_LOG = 'false';

const BACKEND_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BACKEND_ROOT, '../..');

const { runFullFlow, measureCriticalEventLatency, measureRestLatency } = require('../services/p10FlowService');
const { probeAccessPolicy } = require('../services/p10AccessService');
const { LATENCY_TARGET_MS, scanDirectoryForSecrets, checkEnvHygiene, findPublicEnvSecretNames } = require('../services/p10ValidationService');
const { runSuite } = require('../services/evaluationSuiteService');
const { parameters } = require('../services/riskParametersService');

const mark = passed => (passed ? 'OK    ' : 'FALHOU');
const ms = value => `${value.toFixed(1)} ms`;
const percent = value => (value === null ? '-' : `${(value * 100).toFixed(0)}%`);
const show = value => (typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value));

function printFlow(flow) {
  console.log('\n1) Fluxo completo: evento → validação → estado → previsão → alerta → recomendação → decisão');
  flow.stages.forEach((stage, index) => {
    const state = stage.skipped ? 'PULADA ' : mark(stage.passed);
    console.log(`  ${index + 1}. ${state} ${stage.title}${stage.elapsedMs ? ` (${stage.elapsedMs} ms)` : ''}`);
    if (stage.error) console.log(`       erro: ${stage.error}`);
    for (const [key, value] of Object.entries(stage.evidence ?? {})) console.log(`       ${key}: ${show(value)}`);
  });
  const { chain } = flow;
  console.log(`  Cadeia: evento ${chain.eventId ?? '-'} → ficha ${chain.issueId ?? '-'} → alerta ${chain.alertId ?? '-'} → decisão ${chain.decisionId ?? '-'}`);
}

function printLatency(critical, rest) {
  console.log(`\n3a) Latência (meta: pior caso < ${LATENCY_TARGET_MS} ms)`);
  const s = critical.summary;
  console.log(`  ${mark(critical.passed)} evento crítico, backend → cliente SSE (emittedAt → recebimento): ${s ? `${s.count} amostras, mín ${ms(s.minMs)}, média ${ms(s.avgMs)}, p95 ${ms(s.p95Ms)}, pior ${ms(s.maxMs)}` : 'sem amostras'}`);
  critical.failures.forEach(message => console.log(`       falha: ${message}`));
  for (const [route, item] of Object.entries(rest.byPath)) {
    console.log(`  ${mark(item.passed)} GET ${route.padEnd(18)} ${item.summary.count} amostras, média ${ms(item.summary.avgMs)}, p95 ${ms(item.summary.p95Ms)}, pior ${ms(item.summary.maxMs)}`);
  }
  console.log('  Fora desta medição: o tempo de pintura do alerta na tela, medido pelo dashboard (card "Tempo de resposta dos alertas").');
}

function printQuality(report) {
  const { reference, checks } = report.totals;
  const targets = parameters.evaluation.targets;
  console.log(`\n3b) Qualidade da previsão (catálogo ${report.identity.suiteVersion}, ${report.scenarios.length} cenários, referência ${report.identity.reference})`);
  const rows = [
    [reference.falsePositiveRate <= targets.maxFalsePositiveRate, `falso positivo ${reference.falsePositives}/${reference.alertsSettled} = ${percent(reference.falsePositiveRate)} (meta ≤ ${percent(targets.maxFalsePositiveRate)})`],
    [reference.falseNegativeRate <= targets.maxFalseNegativeRate, `falso negativo ${reference.falseNegatives}/${reference.sla2Breaches} = ${percent(reference.falseNegativeRate)} (meta ≤ ${percent(targets.maxFalseNegativeRate)})`],
    [reference.averageLeadMinutes >= targets.minLeadMinutes && reference.averageLeadMinutes <= targets.maxLeadMinutes, `antecedência média ${reference.averageLeadMinutes} min (meta ${targets.minLeadMinutes} a ${targets.maxLeadMinutes})`],
    [reference.leadInWindowRate === 1, `estouros avisados na janela: ${percent(reference.leadInWindowRate)} (meta: 100%)`],
    [checks.scenario.failed === 0 && checks.reference.failed === 0, `expectativas do catálogo: cenários ${checks.scenario.passed} ok, referência ${checks.reference.passed} ok, falhas ${checks.scenario.failed + checks.reference.failed}`],
  ];
  rows.forEach(([passed, text]) => console.log(`  ${mark(passed)} ${text}`));
  console.log('  Dados sintéticos do simulador: descrevem o simulador, não a operação de Suape.');
  return rows.every(([passed]) => passed);
}

function printAccess(policy) {
  console.log('\n3c) Acesso por papel, origens permitidas e exposição de dados (instância de teste)');
  for (const check of policy.checks.filter(item => item.status === 'ok')) console.log(`  OK     ${check.title}`);
  if (policy.lacunas.length === 0) return;
  console.log(`  Lacunas conhecidas do MVP local (${policy.lacunas.length}), sem reprovar a validação:`);
  for (const check of policy.lacunas) {
    console.log(`  LACUNA [${check.severity}] ${check.title} (não atendida)`);
    console.log(`         ${check.id}: ${show(check.evidence)}`);
    console.log(`         correção sugerida: ${check.fix}`);
  }
}

function runResilienceTests() {
  const result = spawnSync(process.execPath, ['--test', 'tests/p10-resilience.test.js'], { cwd: BACKEND_ROOT, encoding: 'utf8', timeout: 180000 });
  // Node 24 imprime o resumo TAP como "ℹ tests 13"; versões antigas usavam "# tests 13".
  const count = label => {
    const match = new RegExp(`^(?:#|ℹ)\\s*${label}\\s+(\\d+)`, 'm').exec(result.stdout || '');
    return match ? Number(match[1]) : NaN;
  };
  const tests = count('tests');
  const pass = count('pass');
  const fail = count('fail');
  const parsed = Number.isFinite(tests) && tests > 0 && Number.isFinite(pass) && Number.isFinite(fail);
  const passed = result.status === 0 && !result.error && parsed && fail === 0 && pass === tests;
  const outcome = { tests, pass, fail, passed };
  console.log('\n2) Falhas, reinício, reconstrução, capacidades e conflitos (tests/p10-resilience.test.js)');
  console.log(`  ${mark(outcome.passed)} ${outcome.pass} de ${outcome.tests} testes passaram`);
  if (!outcome.passed) {
    if (result.error) console.log(`  erro ao executar os testes: ${result.error.message}`);
    else console.log((result.stdout || '').split('\n').filter(line => /^not ok|^\s+error:/.test(line)).join('\n'));
  }
  return outcome;
}

(async () => {
  const external = valueAfter('--base');
  const results = { generatedAt: new Date().toISOString(), mode: external ? 'backend em execução' : 'instância própria' };
  let server = null;
  let simulation = null;
  let base = external;
  if (!external) {
    const app = require('../server');
    simulation = require('../services/simulationService');
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  }
  console.log(`P10 — validação do produto completo (${results.mode}: ${base})`);
  if (external) console.log('Atenção: o backend informado será reiniciado e receberá picos de teste.');

  try {
    results.flow = await runFullFlow({ base });
    printFlow(results.flow);
    results.criticalLatency = await measureCriticalEventLatency({ base });
    results.restLatency = await measureRestLatency({ base });
    printLatency(results.criticalLatency, results.restLatency);
    if (!external) {
      results.access = await probeAccessPolicy({ base, decisionRow: results.flow.chain.decisionRow });
    }
  } finally {
    if (server) {
      simulation.stopSimulation();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }

  results.quality = runSuite();
  const qualityPassed = printQuality(results.quality);
  if (results.access) printAccess(results.access);

  const secrets = scanDirectoryForSecrets(REPO_ROOT);
  const hygiene = checkEnvHygiene(REPO_ROOT);
  const publicNames = findPublicEnvSecretNames(path.join(REPO_ROOT, 'frontend-dashboard'));
  const secretsPassed = secrets.findings.length === 0 && hygiene.passed && publicNames.length === 0;
  results.secrets = { filesScanned: secrets.filesScanned, findings: secrets.findings, hygiene, publicNames };
  console.log('\n3d) Segredos');
  console.log(`  ${mark(secrets.findings.length === 0)} ${secrets.filesScanned} arquivos varridos, ${secrets.findings.length} credenciais encontradas`);
  secrets.findings.forEach(finding => console.log(`       ${finding.file}:${finding.line} (${finding.rule})`));
  console.log(`  ${mark(hygiene.passed)} .gitignore ignora .env* e libera só .env.example (${hygiene.exampleFiles.join(', ') || 'nenhum exemplo'}); exemplos sem segredo`);
  console.log(`  ${mark(publicNames.length === 0)} nenhuma variável NEXT_PUBLIC_ com nome de segredo`);

  results.resilience = hasFlag('--skip-resilience') ? null : runResilienceTests();

  const failures = [
    ['item 1 (fluxo completo)', results.flow.passed],
    ['item 3 (latência)', results.criticalLatency.passed && results.restLatency.passed],
    ['item 3 (qualidade)', qualityPassed],
    ['item 3 (segredos)', secretsPassed],
    ['item 2 (resiliência)', results.resilience === null || results.resilience.passed],
    ['item 3 (lacunas de acesso, --strict)', !hasFlag('--strict') || !results.access || results.access.lacunas.length === 0],
  ].filter(([, passed]) => !passed).map(([name]) => name);

  console.log('\nResumo');
  console.log(`  ${failures.length === 0 ? 'Validação aprovada' : `Reprovada em: ${failures.join(', ')}`}${results.access?.lacunas.length ? `; ${results.access.lacunas.length} lacunas de acesso documentadas` : ''}.`);
  const jsonPath = valueAfter('--json');
  if (jsonPath) fs.writeFileSync(jsonPath, JSON.stringify(results, null, 2));
  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  process.exit(failures.length === 0 ? 0 : 1);
})().catch(error => {
  console.error(`Validação interrompida: ${error.message}`);
  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  process.exit(1);
});
