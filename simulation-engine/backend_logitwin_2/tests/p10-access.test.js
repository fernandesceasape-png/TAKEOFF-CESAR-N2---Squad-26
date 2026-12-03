const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

// P10, item 3: qualidade, acesso por papel, origens permitidas e segredos.
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-p10-access-'));
process.env.TELEMETRY_EVENTS_PATH = path.join(TEMP_DIR, 'telemetry_events.json');
process.env.RECOMMENDATION_DECISIONS_FILE = path.join(TEMP_DIR, 'recommendation_decisions.json');
process.env.SIMULATION_LOG = 'false';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const REPORT_DOC = path.join(REPO_ROOT, 'documentacao/validacao/p10-validacao-produto.md');

const app = require('../server');
const simulation = require('../services/simulationService');
const { runFullFlow } = require('../services/p10FlowService');
const { probeAccessPolicy } = require('../services/p10AccessService');
const { scanDirectoryForSecrets, checkEnvHygiene, findPublicEnvSecretNames } = require('../services/p10ValidationService');
const { runSuite } = require('../services/evaluationSuiteService');
const { parameters } = require('../services/riskParametersService');

let server;
let policy;

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  // A decisão real da P8 entra na sonda de identidade: o que ela grava é o que vale.
  const flow = await runFullFlow({ base });
  assert.equal(flow.passed, true, JSON.stringify(flow.stages.filter(stage => !stage.passed)));
  policy = await probeAccessPolicy({ base, decisionRow: flow.chain.decisionRow });
});

test.after(async () => {
  simulation.stopSimulation();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
});

const statusOf = id => policy.checks.find(check => check.id === id)?.status;

test('origens: gravação em /recommendations e /data-issues recusa origem externa, Host não local e tipo de conteúdo errado', () => {
  for (const id of ['origem-recommendations-decisions', 'origem-data-issues-actions', 'host-recommendations', 'tipo-conteudo-recommendations']) {
    assert.equal(statusOf(id), 'ok', id);
  }
});

test('identidade: ação humana sem responsável é recusada em alerta, cenário extremo e ficha de inconsistência', () => {
  for (const id of ['identidade-alerta', 'identidade-episodio', 'identidade-ficha']) {
    assert.equal(statusOf(id), 'ok', id);
  }
});

test('respostas: erros não vazam pilha, caminho nem o conteúdo enviado, e o estado não fica em cache', () => {
  assert.equal(statusOf('erros-sem-vazamento'), 'ok');
  assert.equal(statusOf('cache-no-store'), 'ok');
});

test('toda verificação termina em ok ou lacuna, e cada lacuna traz severidade e correção sugerida', () => {
  assert.ok(policy.checks.length >= 15);
  for (const check of policy.checks) {
    assert.ok(['ok', 'lacuna'].includes(check.status), `${check.id}: ${check.status}`);
    if (check.status === 'lacuna') {
      assert.ok(['alta', 'media', 'baixa'].includes(check.severity), check.id);
      assert.ok(check.fix.length > 20, `${check.id} sem correção sugerida`);
    }
  }
  assert.equal(policy.ok + policy.lacunas.length, policy.checks.length);
});

test('lacunas de acesso conhecidas estão documentadas na validação do P10', () => {
  const document = fs.readFileSync(REPORT_DOC, 'utf8');
  const undocumented = policy.lacunas.map(check => check.id).filter(id => !document.includes(`\`${id}\``));
  assert.deepEqual(undocumented, [], 'lacuna nova na API precisa entrar no documento (ou ser corrigida)');
});

test('segredos: nenhuma credencial no repositório e .env fora do Git, com exceção só para o .env.example', () => {
  const { findings, filesScanned } = scanDirectoryForSecrets(REPO_ROOT);
  assert.ok(filesScanned > 100, `só ${filesScanned} arquivos varridos; a raiz está certa?`);
  assert.deepEqual(findings, []);
  const hygiene = checkEnvHygiene(REPO_ROOT);
  assert.equal(hygiene.gitignoreCoversEnv, true, '.gitignore precisa ignorar .env* e liberar só o .env.example');
  assert.ok(hygiene.exampleFiles.length >= 1);
  assert.deepEqual(hygiene.exampleFindings, []);
});

test('segredos: nenhuma variável NEXT_PUBLIC_ com nome de segredo (iria para o navegador)', () => {
  assert.deepEqual(findPublicEnvSecretNames(path.join(REPO_ROOT, 'frontend-dashboard')), []);
});

test('qualidade: a referência cumpre as metas da P1 em todo o catálogo e nenhuma expectativa falha', () => {
  const report = runSuite();
  const { reference, checks } = report.totals;
  const targets = parameters.evaluation.targets;

  assert.equal(checks.scenario.failed, 0, 'algum cenário deixou de testar o que diz');
  assert.equal(checks.reference.failed, 0, 'a referência falhou uma expectativa do catálogo');
  assert.ok(reference.alertsSettled > 0 && reference.sla2Breaches > 0, 'sem alertas e estouros medidos, a taxa não prova nada');
  assert.ok(reference.falsePositiveRate <= targets.maxFalsePositiveRate, `falso positivo ${reference.falsePositiveRate}`);
  assert.ok(reference.falseNegativeRate <= targets.maxFalseNegativeRate, `falso negativo ${reference.falseNegativeRate}`);
  assert.ok(reference.averageLeadMinutes >= targets.minLeadMinutes && reference.averageLeadMinutes <= targets.maxLeadMinutes,
    `antecedência média ${reference.averageLeadMinutes} min`);
  assert.equal(reference.leadInWindowRate, 1, 'todo estouro avisado dentro da janela de 30 a 45 min');
});
