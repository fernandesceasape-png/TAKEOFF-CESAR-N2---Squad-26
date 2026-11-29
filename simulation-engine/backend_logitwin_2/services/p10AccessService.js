const http = require('node:http');

// P10: confere acesso, origens e exposição de dados da API de uma instância de teste.
// Cada verificação termina em `ok` (a proteção existe) ou `lacuna` (limitação conhecida do MVP local, com a
// correção sugerida). Lacuna não reprova a validação; ela precisa estar documentada (ver o teste de acesso).
// Use só em instância descartável: algumas sondas executam a rota (por exemplo, o reset da simulação).

const FOREIGN_ORIGIN = 'http://site-externo.invalid';

function request(base, { method = 'GET', path, headers = {}, body }) {
  const url = new URL(path, base);
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request(url, {
      method, headers: { ...(payload !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { /* corpo não JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, body: json });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

const ok = (id, title, evidence) => ({ id, title, status: 'ok', evidence });
const lacuna = (id, title, evidence, severity, fix) => ({ id, title, status: 'lacuna', severity, evidence, fix });
const verdict = (passed, id, title, evidence, severity, fix) => (passed ? ok(id, title, evidence) : lacuna(id, title, evidence, severity, fix));

// Rotas de escrita sondadas com corpo vazio ou inválido: se a origem externa passar, o erro vem da validação (400/404), não de 403.
const WRITE_ROUTES = Object.freeze([
  { id: 'recommendations-decisions', method: 'POST', path: '/recommendations/decisions', body: {} },
  { id: 'data-issues-actions', method: 'POST', path: '/data-issues/ISS-000000000000/actions', body: {} },
  { id: 'simulation-config', method: 'PUT', path: '/simulation/config', body: {} },
  { id: 'simulation-stress', method: 'POST', path: '/simulation/stress', body: {} },
  { id: 'simulation-reset', method: 'POST', path: '/simulation/reset' },
  { id: 'events-telemetry', method: 'POST', path: '/events/telemetry', body: {} },
  { id: 'risk-alert-feedback', method: 'POST', path: '/risk/alerts/ALR-INEXISTENTE/feedback', body: {} },
  { id: 'risk-extreme-decision', method: 'POST', path: '/risk/extreme-episodes/EXT-INEXISTENTE/decision', body: {} },
]);

const OPEN_WRITE_FIX = 'Aplicar a mesma guarda de origem já usada em /recommendations e /data-issues (lista fixa de origens, configurável por ambiente) a todas as rotas de escrita, e restringir o CORS a essa lista.';

async function probeOrigins(base) {
  const checks = [];
  for (const route of WRITE_ROUTES) {
    const response = await request(base, { ...route, headers: { Origin: FOREIGN_ORIGIN } });
    const blocked = response.status === 403;
    checks.push(verdict(blocked, `origem-${route.id}`, `${route.method} ${route.path} recusa origem externa`,
      { status: response.status, origin: FOREIGN_ORIGIN }, 'media', OPEN_WRITE_FIX));
  }
  const read = await request(base, { path: '/simulation/gates', headers: { Origin: FOREIGN_ORIGIN } });
  const allowed = read.headers['access-control-allow-origin'];
  checks.push(verdict(allowed === undefined || (allowed !== '*' && allowed !== FOREIGN_ORIGIN), 'cors-leitura',
    'GET não libera leitura para origem externa (CORS)', { 'access-control-allow-origin': allowed ?? null }, 'media', OPEN_WRITE_FIX));
  const preflight = await request(base, { method: 'OPTIONS', path: '/simulation/config', headers: {
    Origin: FOREIGN_ORIGIN, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type',
  } });
  const preflightAllowed = preflight.headers['access-control-allow-origin'];
  checks.push(verdict(preflightAllowed === undefined || (preflightAllowed !== '*' && preflightAllowed !== FOREIGN_ORIGIN), 'cors-preflight',
    'Preflight de PUT não autoriza origem externa', { status: preflight.status, 'access-control-allow-origin': preflightAllowed ?? null }, 'media', OPEN_WRITE_FIX));
  return checks;
}

async function probeHostAndTransport(base) {
  const checks = [];
  const rebinding = await request(base, { path: '/recommendations', headers: { Host: 'dominio-externo.invalid' } });
  checks.push(verdict(rebinding.status === 403, 'host-recommendations', 'GET /recommendations recusa Host que não é local (DNS rebinding)', { status: rebinding.status }, 'media',
    'Validar o cabeçalho Host nas demais rotas, como já é feito em /recommendations.'));
  const wrongType = await request(base, { method: 'POST', path: '/recommendations/decisions', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  checks.push(verdict(wrongType.status === 415, 'tipo-conteudo-recommendations', 'POST /recommendations/decisions exige application/json', { status: wrongType.status }, 'baixa',
    'Exigir application/json nas demais rotas de escrita.'));
  const root = await request(base, { path: '/' });
  checks.push(verdict(root.headers['x-powered-by'] === undefined, 'cabecalho-x-powered-by', 'Resposta não anuncia a tecnologia do servidor',
    { 'x-powered-by': root.headers['x-powered-by'] ?? null }, 'baixa', "Chamar app.disable('x-powered-by') no server.js."));
  return checks;
}

async function probeIdentityAndRoles(base, { decisionRow = null } = {}) {
  const checks = [];
  const required = [
    ['identidade-alerta', 'Resposta a alerta exige quem respondeu (actor)', '/risk/alerts/ALR-INEXISTENTE/feedback', { action: 'acknowledged' }],
    ['identidade-episodio', 'Decisão de cenário extremo exige quem decidiu (decidedBy)', '/risk/extreme-episodes/EXT-INEXISTENTE/decision', { decision: 'Manter operação manual.' }],
    ['identidade-ficha', 'Tratamento de inconsistência exige o responsável (author)', '/data-issues/ISS-000000000000/actions', { action: 'analyze', expectedVersion: 1, analysis: 'Conferido.' }],
  ];
  for (const [id, title, path, body] of required) {
    const response = await request(base, { method: 'POST', path, body });
    checks.push(verdict(response.status === 400, id, title, { status: response.status }, 'media', 'Registrar a identidade em toda ação humana.'));
  }
  if (decisionRow) {
    const fields = Object.keys(decisionRow);
    const records = ['actor', 'author', 'decidedBy', 'user', 'userId'].some(field => fields.includes(field));
    checks.push(verdict(records, 'identidade-recomendacao', 'Decisão sobre recomendação registra quem decidiu', { fields }, 'media',
      'Incluir o responsável (actor) na decisão da P8, como nas demais ações humanas.'));
  }
  // Qualquer texto vale como identidade: o servidor chega à busca do alerta sem autenticar nem checar o papel.
  const anonymous = await request(base, { method: 'POST', path: '/risk/alerts/ALR-INEXISTENTE/feedback', body: { action: 'acknowledged', actor: 'visitante-anonimo' } });
  checks.push(verdict([401, 403].includes(anonymous.status), 'autenticacao-papeis',
    'Ações humanas exigem autenticação e papel (Mariana, Leandro, Rafael)', { status: anonymous.status, actor: 'visitante-anonimo' }, 'media',
    'Antes de publicar: autenticar o usuário e limitar cada ação ao seu papel (coordenação decide cenário extremo, operador responde alertas, analista SAP/AMS trata fichas).'));
  return checks;
}

async function probeResponses(base) {
  const checks = [];
  const leaky = /node_modules|\/home\/|\/Users\/|[A-Z]:\\|\bat\s+\S+\s+\(|"stack"/;
  const malformed = await request(base, { method: 'POST', path: '/events/telemetry', body: '{"senha":' });
  const unknown = await request(base, { path: '/rota-que-nao-existe' });
  checks.push(verdict(![malformed, unknown].some(response => leaky.test(response.text) || /senha/.test(response.text)), 'erros-sem-vazamento',
    'Respostas de erro não trazem pilha, caminho de arquivo nem o conteúdo enviado', { malformed: malformed.status, unknown: unknown.status }, 'alta',
    'Manter mensagens públicas fixas, como no middleware de erro do server.js.'));
  const noStore = [];
  for (const path of ['/risk/state', '/operations/state', '/recommendations', '/data-issues']) {
    const response = await request(base, { path });
    if (!/no-store/.test(response.headers['cache-control'] ?? '')) noStore.push(path);
  }
  checks.push(verdict(noStore.length === 0, 'cache-no-store', 'Estado operacional, risco, recomendações e fichas não ficam em cache', { semNoStore: noStore }, 'baixa',
    'Enviar Cache-Control: no-store nessas rotas.'));
  return checks;
}

async function probeAccessPolicy({ base, decisionRow = null }) {
  const checks = [
    ...await probeOrigins(base),
    ...await probeHostAndTransport(base),
    ...await probeIdentityAndRoles(base, { decisionRow }),
    ...await probeResponses(base),
  ];
  return {
    checks,
    ok: checks.filter(check => check.status === 'ok').length,
    lacunas: checks.filter(check => check.status === 'lacuna'),
  };
}

module.exports = { FOREIGN_ORIGIN, WRITE_ROUTES, request, probeAccessPolicy };
