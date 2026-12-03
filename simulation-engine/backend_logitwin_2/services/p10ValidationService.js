const fs = require('node:fs');
const path = require('node:path');

// P10: funções puras da validação do produto completo (latência e segredos).
// Nada aqui abre porta, grava arquivo ou depende do estado da simulação.

// SLA-4 (requisitos-tempo.md): o alerta crítico precisa chegar em menos de 2 s no pior caso.
const LATENCY_TARGET_MS = 2000;

function percentile(sorted, share) {
  // Posto mais próximo: o p95 de 100 amostras é a 95ª, nunca uma média entre vizinhas.
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)];
}

function summarizeLatency(samples) {
  if (!Array.isArray(samples)) throw new TypeError('samples deve ser uma lista de milissegundos');
  if (samples.some(value => !Number.isFinite(value) || value < 0)) throw new RangeError('amostra inválida: use milissegundos finitos e não negativos');
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    count: sorted.length,
    minMs: sorted[0],
    avgMs: Number((sum / sorted.length).toFixed(3)),
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted.at(-1),
  };
}

// Sem medição não há aprovação: um resumo nulo reprova.
function checkLatencyTarget(summary, targetMs = LATENCY_TARGET_MS) {
  const worstMs = summary ? summary.maxMs : null;
  return { passed: worstMs !== null && worstMs < targetMs, targetMs, worstMs };
}

const IGNORE_MARKER = 'p10-secret-scan:ignore';
const PLACEHOLDER = /^(?:<.*>|\$\{.*\}|x{4,}|\*{4,}|change-?me.*|your[-_ ].*|example.*|placeholder.*|dummy.*)$/i;
const ASSIGNED_NAMES = 'api[_-]?key|secret|token|credential';
const quotedAssignment = names => new RegExp(`(?:${names})[A-Za-z0-9_]*["']?\\s*[:=]\\s*["']([^"'\\s]{8,})["']`, 'i');

// Cada regra devolve só o nome e a linha. O valor encontrado nunca vai para o relatório.
const SECRET_RULES = [
  { rule: 'chave privada', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { rule: 'chave de acesso AWS', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { rule: 'token do GitHub', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/ },
  { rule: 'token do Slack', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { rule: 'token JWT', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { rule: 'token Bearer', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/ },
  { rule: 'credencial em URL', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@[^\s/]+/i },
  { rule: 'senha atribuída', pattern: quotedAssignment('passw(?:or)?d'), captured: true },
  { rule: 'credencial atribuída', pattern: quotedAssignment(ASSIGNED_NAMES), captured: true },
];
// Arquivos .env guardam o valor sem aspas; só entram nesta regra os que se parecem com um segredo.
const ENV_ASSIGNMENT = /^\s*(?:export\s+)?[A-Z0-9_]*(?:KEY|SECRET|PASSWORD|PASSWD|TOKEN|CREDENTIAL)[A-Z0-9_]*\s*=\s*["']?([^\s"']{8,})/;

function findSecrets(text, { envFile = false } = {}) {
  const findings = [];
  String(text).split(/\r?\n/).forEach((line, index) => {
    if (line.includes(IGNORE_MARKER)) return;
    const hit = SECRET_RULES.find(({ pattern, captured }) => {
      const match = pattern.exec(line);
      return match !== null && !(captured && PLACEHOLDER.test(match[1]));
    });
    if (hit) return findings.push({ rule: hit.rule, line: index + 1 });
    if (!envFile) return;
    const env = ENV_ASSIGNMENT.exec(line);
    if (env && !PLACEHOLDER.test(env[1]) && !/^https?:\/\/(?:localhost|127\.0\.0\.1)/.test(env[1])) {
      findings.push({ rule: 'segredo em arquivo de ambiente', line: index + 1 });
    }
  });
  return findings;
}

const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', '.next', 'coverage', 'dist', 'build']);
const SKIPPED_FILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']);
const BINARY_EXTENSIONS = new Set(['.pdf', '.mp4', '.gif', '.png', '.jpg', '.jpeg', '.ico', '.webp', '.woff', '.woff2', '.zip', '.gz']);
const MAX_FILE_BYTES = 2_000_000;
const toPosix = value => value.split(path.sep).join('/');
const isEnvFile = name => name.startsWith('.env') && name !== '.env.example';

function walk(root, visit, directory = root) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(root, visit, full);
    } else if (entry.isFile()) {
      visit(full, toPosix(path.relative(root, full)), entry.name);
    }
  }
}

// `.env` real é local e fica fora do Git (checkEnvHygiene confere a regra); o scan olha só o que vai para o repositório.
function scanDirectoryForSecrets(root) {
  const findings = [];
  let filesScanned = 0;
  walk(root, (full, relative, name) => {
    if (SKIPPED_FILES.has(name) || isEnvFile(name) || BINARY_EXTENSIONS.has(path.extname(name).toLowerCase())) return;
    if (fs.statSync(full).size > MAX_FILE_BYTES) return;
    filesScanned += 1;
    for (const finding of findSecrets(fs.readFileSync(full, 'utf8'), { envFile: name === '.env.example' })) {
      findings.push({ file: relative, ...finding });
    }
  });
  return { findings, filesScanned };
}

function gitignoreCovers(lines, pattern, alternatives = []) {
  return lines.some(line => line === pattern || alternatives.includes(line));
}

// O Git precisa ignorar `.env*` com exceção explícita para `.env.example`, e o exemplo não pode trazer segredo.
function checkEnvHygiene(root) {
  const gitignorePath = path.join(root, '.gitignore');
  const lines = fs.existsSync(gitignorePath)
    ? fs.readFileSync(gitignorePath, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
    : [];
  const ignoresEnv = gitignoreCovers(lines, '.env*', ['.env', '**/.env*', '**/.env']);
  const keepsExample = gitignoreCovers(lines, '!.env.example', ['!**/.env.example']);
  const exampleFiles = [];
  const exampleFindings = [];
  walk(root, (full, relative, name) => {
    if (name !== '.env.example') return;
    exampleFiles.push(relative);
    for (const finding of findSecrets(fs.readFileSync(full, 'utf8'), { envFile: true })) exampleFindings.push({ file: relative, ...finding });
  });
  exampleFiles.sort();
  const gitignoreCoversEnv = ignoresEnv && keepsExample;
  return { gitignoreCoversEnv, exampleFiles, exampleFindings, passed: gitignoreCoversEnv && exampleFindings.length === 0 };
}

// Tudo com prefixo NEXT_PUBLIC_ é embutido no JavaScript do navegador: nome de segredo ali é vazamento garantido.
const PUBLIC_SECRET_NAME = /\bNEXT_PUBLIC_[A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]*/g;

function findPublicEnvSecretNames(root) {
  const found = [];
  walk(root, (full, relative, name) => {
    if (SKIPPED_FILES.has(name) || isEnvFile(name) || BINARY_EXTENSIONS.has(path.extname(name).toLowerCase())) return;
    if (fs.statSync(full).size > MAX_FILE_BYTES) return;
    fs.readFileSync(full, 'utf8').split(/\r?\n/).forEach((line, index) => {
      if (line.includes(IGNORE_MARKER)) return;
      for (const match of line.matchAll(PUBLIC_SECRET_NAME)) found.push({ file: relative, line: index + 1, name: match[0] });
    });
  });
  return found;
}

module.exports = {
  LATENCY_TARGET_MS,
  summarizeLatency,
  checkLatencyTarget,
  findSecrets,
  scanDirectoryForSecrets,
  checkEnvHygiene,
  findPublicEnvSecretNames,
};
