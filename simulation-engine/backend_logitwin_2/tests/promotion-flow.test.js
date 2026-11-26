const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const history = require('../services/evaluationHistoryService');
const promotion = require('../services/promotionService');
const { evaluateReview } = require('../services/reviewPolicyService');
const { parameters } = require('../services/riskParametersService');
const { REFERENCE_STRATEGY } = require('../services/riskReferenceService');

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-promotion-test-'));
const suite = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/evaluationSuite.json'), 'utf8'));
const identity = {
  suiteVersion: suite.suiteVersion,
  parametersVersion: parameters.parametersVersion,
  reference: `${REFERENCE_STRATEGY.id}@${REFERENCE_STRATEGY.version}`,
};

// Usa a avaliação versionada do repositório, mas com um histórico só dela: a base
// de comparação é a própria avaliação, então o teste mede o gate, não o merge.
const official = promotion.findLatestEvaluationForIdentity(identity);
const historyPath = path.join(TEMP_DIR, 'historico.json');
const reportPath = official ? path.join(history.AVALIACOES_DIR, official.reportFile) : null;

if (official) fs.writeFileSync(historyPath, JSON.stringify([official]));

test.after(() => fs.rmSync(TEMP_DIR, { recursive: true, force: true }));

test('há avaliação salva para a versão atual de parâmetros e referência', () => {
  assert.ok(official, 'salve a avaliação com npm run evaluate:suite -- --save');
  assert.ok(fs.existsSync(reportPath), `relatório ausente: ${reportPath}`);
});

test('recalibrar parâmetros/regras é liberado com a referência atual dentro das metas', () => {
  const result = promotion.evaluatePromotion({
    reportPath,
    historyPath,
    promotionType: 'parameters',
  });
  assert.equal(result.allowed, true, result.reasons.join('; '));
  assert.deepEqual(result.roles, ['reference']);
  assert.equal(result.baseline.identity.suiteVersion, suite.suiteVersion);
});

test('promover o modelo atual é bloqueado: ele não passou nas expectativas e metas', () => {
  const result = promotion.evaluatePromotion({
    reportPath,
    historyPath,
    promotionType: 'model',
  });
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.some(r => /modelo falhou expectativas/i.test(r)));
  assert.ok(result.reasons.some(r => /(falso positivo|falso negativo).*modelo/i.test(r)));
});

test('applyPromotion só executa a aplicação depois que o gate libera', async () => {
  let applied = null;
  const result = await promotion.applyPromotion({
    reportPath,
    historyPath,
    promotionType: 'parameters',
    apply: gate => {
      applied = gate;
      return 'autoridade-trocada';
    },
  });
  assert.equal(result.allowed, true);
  assert.equal(result.applied, 'autoridade-trocada');
  assert.equal(applied.allowed, true);

  await assert.rejects(
    () => promotion.applyPromotion({
      reportPath,
      historyPath,
      promotionType: 'model',
      apply: () => {
        throw new Error('não deveria aplicar');
      },
    }),
    /Promoção\/recalibração bloqueada/
  );
});

test('registro de promoção guarda a decisão e os motivos', () => {
  const result = promotion.evaluatePromotion({
    reportPath,
    historyPath,
    promotionType: 'parameters',
  });
  const logPath = path.join(TEMP_DIR, 'promotions.json');
  const entry = promotion.recordPromotionDecision(result, {
    filePath: logPath,
    actor: 'squad-ia',
    note: 'recalibração aprovada no teste',
  });

  assert.equal(entry.allowed, true);
  assert.equal(entry.promotionType, 'parameters');
  assert.equal(entry.actor, 'squad-ia');
  assert.deepEqual(promotion.loadPromotionLog(logPath), [entry]);
});

test('relatório ausente falha com caminho explícito', () => {
  const missing = path.join(TEMP_DIR, 'nao-existe.json');
  assert.throws(() => promotion.loadReport({ reportPath: missing }), /Relatório de avaliação não encontrado/);
});

test('política de revisão classifica o modelo atual como revisão, não rollback', () => {
  const loaded = promotion.loadReport({ reportPath });
  const entries = history.loadHistory(historyPath);
  const evaluatedAt = loaded.report.evaluatedAt ?? new Date().toISOString();
  const current = history.summarizeForHistory(loaded.report, evaluatedAt);
  const baseline = history.findBaseline(entries, current.identity);
  const comparison = baseline ? history.compareEvaluations(baseline, current) : null;
  const result = evaluateReview({
    report: loaded.report,
    comparison,
    history: entries,
    promotionType: 'model',
    now: new Date(evaluatedAt),
  });

  assert.equal(result.reviewRequired, true);
  assert.equal(result.rollbackRequired, false);
  assert.equal(result.recommendedAction, 'review');
});
