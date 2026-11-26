const { PROMPTS_PATH, loadPromptCatalog } = require('../services/llmPromptGovernanceService');

// P9, item 4: valida o catálogo versionado de prompts antes de usar uma LLM.
try {
  const catalog = loadPromptCatalog();
  console.log(`Catálogo de prompts ${catalog.catalogVersion} válido: ${catalog.prompts.length} prompt(s).`);
  for (const prompt of catalog.prompts) {
    console.log(`  - ${prompt.id}@${prompt.version} (${prompt.purpose})`);
  }
} catch (error) {
  console.error(`Catálogo de prompts inválido: ${error.message}`);
  console.error(`Arquivo: ${PROMPTS_PATH}`);
  process.exitCode = 1;
}
