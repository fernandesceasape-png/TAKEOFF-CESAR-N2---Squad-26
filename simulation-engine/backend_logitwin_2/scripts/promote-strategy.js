const {
  PROMOTION_LOG_PATH,
  evaluatePromotion,
  recordPromotionDecision,
} = require('../services/promotionService');

// P9, item 3: porta operacional para promover ou recalibrar modelo/regras/parâmetros.
// Uso:
//   node scripts/promote-strategy.js --report <arquivo> --type model
//   node scripts/promote-strategy.js --report <arquivo> --type parameters --record
// Tipos: model, rules, parameters, all.
// A promoção só é liberada com avaliação válida, sem regressão, identidade alinhada
// e metas de FP/FN/antecedência cumpridas. O script NÃO troca a autoridade sozinho:
// ele libera (ou bloqueia) a mudança e pode registrar a decisão em data/promotions.json.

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
  console.log(`Uso: node scripts/promote-strategy.js --report <arquivo> [opções]

  --report <arquivo>       relatório salvo em documentacao/ia-sla/avaliacoes/
  --type <tipo>            model (padrão), rules, parameters ou all
  --target-suite <versão>  confere a versão do catálogo avaliado
  --target-parameters <v>  confere a versão dos parâmetros avaliados
  --target-reference <v>   confere a versão da referência avaliada
  --target-model <v>       confere a versão do modelo avaliado
  --record [arquivo]       registra a decisão (padrão: ${PROMOTION_LOG_PATH})
  --actor <nome>           autor da decisão, quando --record for usado
  --note <texto>           observação, quando --record for usado
  --json                   imprime o resultado completo em JSON

Sai com código 1 quando a promoção/recalibração é bloqueada.`);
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
  const targetIdentity = {};
  for (const [flag, field] of Object.entries(TARGET_FLAGS)) {
    const value = valueAfter(flag);
    if (value) targetIdentity[field] = value;
  }

  const result = evaluatePromotion({
    reportPath,
    promotionType,
    targetIdentity: Object.keys(targetIdentity).length > 0 ? targetIdentity : null,
  });

  if (hasFlag('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Promoção/recalibração (${result.promotionType}): ${result.allowed ? 'LIBERADA' : 'BLOQUEADA'}`);
    console.log(`Avaliação: ${result.reportFile}`);
    console.log(`Identidade: ${result.identity.reference} + ${result.identity.model} (${result.identity.parametersVersion})`);
    if (result.reasons.length > 0) {
      for (const reason of result.reasons) console.log(`  - ${reason}`);
    }
  }

  if (hasFlag('--record')) {
    const recordPath = valueAfter('--record') ?? PROMOTION_LOG_PATH;
    const entry = recordPromotionDecision(result, {
      filePath: recordPath,
      actor: valueAfter('--actor'),
      note: valueAfter('--note'),
    });
    console.log(`Decisão registrada em ${recordPath} (${entry.decidedAt}).`);
  }

  if (!result.allowed) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`Erro: ${error.message}`);
  process.exitCode = 1;
}
