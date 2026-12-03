const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  LATENCY_TARGET_MS,
  summarizeLatency,
  checkLatencyTarget,
  findSecrets,
  scanDirectoryForSecrets,
  checkEnvHygiene,
  findPublicEnvSecretNames,
} = require('../services/p10ValidationService');

test('meta de latência é a do SLA-4: abaixo de 2 s', () => {
  assert.equal(LATENCY_TARGET_MS, 2000);
});

test('summarizeLatency calcula mínimo, média, percentis e pior caso', () => {
  const samples = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.deepEqual(summarizeLatency(samples), { count: 100, minMs: 1, avgMs: 50.5, p50Ms: 50, p95Ms: 95, maxMs: 100 });
});

test('summarizeLatency não depende da ordem e não altera a lista recebida', () => {
  const samples = [30, 10, 20];
  assert.deepEqual(summarizeLatency(samples), { count: 3, minMs: 10, avgMs: 20, p50Ms: 20, p95Ms: 30, maxMs: 30 });
  assert.deepEqual(samples, [30, 10, 20]);
});

test('summarizeLatency recusa amostra vazia ou inválida em vez de inventar número', () => {
  assert.equal(summarizeLatency([]), null);
  assert.throws(() => summarizeLatency([10, Number.NaN]), /amostra inválida/);
  assert.throws(() => summarizeLatency([10, -1]), /amostra inválida/);
});

test('checkLatencyTarget usa o pior caso e reprova na meta exata', () => {
  assert.deepEqual(checkLatencyTarget(summarizeLatency([10, 1999])), { passed: true, targetMs: 2000, worstMs: 1999 });
  assert.equal(checkLatencyTarget(summarizeLatency([10, 2000])).passed, false);
  assert.equal(checkLatencyTarget(null).passed, false, 'sem medição não é aprovação');
});

test('findSecrets reconhece chaves e tokens conhecidos sem devolver o valor', () => {
  const cases = {
    'chave privada': '-----BEGIN RSA PRIVATE KEY-----\nabc', // p10-secret-scan:ignore
    'chave de acesso AWS': 'aws = "AKIAABCDEFGHIJKLMNOP"', // p10-secret-scan:ignore
    'token do GitHub': `t=${'ghp_'}${'a'.repeat(36)}`, // p10-secret-scan:ignore
    'token JWT': 'x = eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', // p10-secret-scan:ignore
    'credencial atribuída': 'const apiKey = "sk-live-1234567890abcdef";', // p10-secret-scan:ignore
    'senha atribuída': "password: 'hunter2hunter2'", // p10-secret-scan:ignore
    'credencial em URL': 'postgres://admin:s3nh4forte@db.interno:5432/logitwin', // p10-secret-scan:ignore
    'token Bearer': 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789', // p10-secret-scan:ignore
  };
  for (const [label, text] of Object.entries(cases)) {
    const found = findSecrets(text);
    assert.deepEqual(found.map(f => f.rule), [label], label);
    assert.ok(found.every(f => !JSON.stringify(f).includes('hunter2') && !JSON.stringify(f).includes('s3nh4forte')), // p10-secret-scan:ignore
      'o relatório não pode repetir o segredo');
    assert.equal(found[0].line, text.split('\n').findIndex(line => line.length > 0) + 1);
  }
});

test('findSecrets ignora variável de ambiente, valor curto e URL de exemplo', () => {
  const harmless = [
    'const key = process.env.API_KEY;',
    'const token = req.get("authorization");',
    "{ secretToken: 'abc' }",
    'BACKEND_URL=http://localhost:3001',
    'fetch("http://localhost:3001/orders")',
    'password: ""',
  ];
  for (const text of harmless) assert.deepEqual(findSecrets(text), [], text);
});

test('scanDirectoryForSecrets informa arquivo e linha, pula node_modules, binários e lockfile', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p10-scan-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    fs.mkdirSync(path.join(root, 'node_modules'));
    fs.writeFileSync(path.join(root, 'src', 'config.js'), 'ok\nconst secret = "valor-secreto-123456";\n'); // p10-secret-scan:ignore
    fs.writeFileSync(path.join(root, 'node_modules', 'lib.js'), 'const secret = "valor-secreto-123456";'); // p10-secret-scan:ignore
    fs.writeFileSync(path.join(root, 'package-lock.json'), '{"integrity":"password: \'valor-secreto-123456\'"}'); // p10-secret-scan:ignore
    fs.writeFileSync(path.join(root, 'video.mp4'), Buffer.from('password: "valor-secreto-123456"')); // p10-secret-scan:ignore
    const result = scanDirectoryForSecrets(root);
    assert.deepEqual(result.findings.map(f => [f.file, f.line, f.rule]), [['src/config.js', 2, 'credencial atribuída']]);
    assert.equal(result.filesScanned, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('checkEnvHygiene exige .env* no .gitignore, exceção só para .env.example e exemplo sem segredo', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p10-env-'));
  try {
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
    fs.writeFileSync(path.join(root, '.env.example'), 'BACKEND_URL=http://localhost:3001\n');
    const bad = checkEnvHygiene(root);
    assert.equal(bad.gitignoreCoversEnv, false);
    assert.equal(bad.passed, false);

    fs.writeFileSync(path.join(root, '.gitignore'), '.env*\n!.env.example\n');
    assert.deepEqual(checkEnvHygiene(root), { gitignoreCoversEnv: true, exampleFiles: ['.env.example'], exampleFindings: [], passed: true });

    fs.writeFileSync(path.join(root, '.env.example'), 'API_TOKEN="abcdef1234567890"\n'); // p10-secret-scan:ignore
    const leaked = checkEnvHygiene(root);
    assert.equal(leaked.passed, false);
    assert.equal(leaked.exampleFindings.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('findPublicEnvSecretNames acusa variável NEXT_PUBLIC_ com nome de segredo, que vai para o navegador', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p10-public-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'api.ts'), [
      'const url = process.env.NEXT_PUBLIC_SIMULATION_API_URL;',
      'const key = process.env.NEXT_PUBLIC_MAPS_API_KEY;', // p10-secret-scan:ignore
      'const server = process.env.BACKEND_TOKEN;',
    ].join('\n'));
    fs.writeFileSync(path.join(root, '.env.example'), 'NEXT_PUBLIC_ADMIN_PASSWORD=x\n'); // p10-secret-scan:ignore
    const found = findPublicEnvSecretNames(root);
    assert.deepEqual(found.map(f => [f.file, f.line, f.name]).sort(), [
      ['.env.example', 1, 'NEXT_PUBLIC_ADMIN_PASSWORD'], // p10-secret-scan:ignore
      ['src/api.ts', 2, 'NEXT_PUBLIC_MAPS_API_KEY'], // p10-secret-scan:ignore
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
