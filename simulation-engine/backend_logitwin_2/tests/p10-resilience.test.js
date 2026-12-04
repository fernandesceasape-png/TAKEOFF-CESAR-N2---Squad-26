const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

// P10, item 2: falhas, reinício, reconstrução, capacidades e conflitos, pela API como o dashboard usa.
// Cada teste sobe o backend com módulos novos (como um reinício de processo); os arquivos ficam num diretório temporário.
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-p10-resilience-'));
const TELEMETRY_FILE = path.join(TEMP_DIR, 'telemetry_events.json');
process.env.TELEMETRY_EVENTS_PATH = TELEMETRY_FILE;
process.env.RECOMMENDATION_DECISIONS_FILE = path.join(TEMP_DIR, 'recommendation_decisions.json');
process.env.SIMULATION_LOG = 'false';

const BACKEND_ROOT = path.resolve(__dirname, '..');
const REAL_DATA_FILES = ['telemetry_events.json', 'recommendation_decisions.json'].map(name => path.join(BACKEND_ROOT, 'data', name));
const snapshot = () => REAL_DATA_FILES.map(file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null));
const realBefore = snapshot();

const { runFullFlow, waitFor } = require('../services/p10FlowService');

// Descarta os módulos do backend: o próximo require parte do zero, como um processo novo.
function purgeBackendModules() {
  for (const key of Object.keys(require.cache)) {
    const inBackend = key.startsWith(BACKEND_ROOT + path.sep);
    const ownedByTests = key.includes(`${path.sep}tests${path.sep}`) || key.includes(`${path.sep}node_modules${path.sep}`)
      || key.endsWith(`${path.sep}p10FlowService.js`) || key.endsWith(`${path.sep}p10ValidationService.js`);
    if (inBackend && !ownedByTests) delete require.cache[key];
  }
}

const bootedServers = [];
async function boot({ issuesFile = path.join(TEMP_DIR, `issues-${bootedServers.length}.json`) } = {}) {
  purgeBackendModules();
  const app = require('../server');
  const simulation = require('../services/simulationService');
  require('../services/dataIssueService').initDataIssueRegistry({ filePath: issuesFile });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const instance = {
    simulation,
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      simulation.stopSimulation();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
  bootedServers.push(instance);
  return instance;
}

async function call(base, route, { method = 'GET', body, headers = {}, raw } = {}) {
  const response = await fetch(base + route, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const telemetry = (overrides = {}) => ({ eventType: 'gate.arrival', gateId: 'GATE_01', occurredAt: '2026-11-20T12:00:00.000Z', ...overrides });
const stripTimes = ({ occurredAt, emittedAt, timestamps, ...rest }) => rest;

test.after(async () => {
  await Promise.all(bootedServers.map(instance => instance.close().catch(() => {})));
  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------
// Falhas
// ---------------------------------------------------------------------------------------------

test('falha: JSON malformado e telemetria inválida dão 400, não vazam o conteúdo e o sistema segue aceitando eventos', async () => {
  const { base } = await boot();
  const malformed = await call(base, '/events/telemetry', { method: 'POST', raw: '{"segredo":' });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.error, 'JSON inválido no corpo da requisição');
  assert.doesNotMatch(JSON.stringify(malformed.body), /segredo/);

  const invalid = await call(base, '/events/telemetry', { method: 'POST', body: telemetry({ eventId: 'EVT-P10-F1-BAD', gateId: 'GATE_99' }) });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.body.details.length > 0);

  const state = (await call(base, '/operations/state')).body;
  assert.equal(state.source.failures.find(item => item.kind === 'validation').count, 2, 'as duas recusas ficam no histórico da sessão');
  const published = (await call(base, '/events?limit=200')).body.value;
  assert.ok(!published.some(event => event.eventId === 'EVT-P10-F1-BAD'), 'evento inválido não pode ser publicado');

  const accepted = await call(base, '/events/telemetry', { method: 'POST', body: telemetry({ eventId: 'EVT-P10-F1-OK' }) });
  assert.equal(accepted.status, 201, 'um dado ruim não derruba a ingestão seguinte');
});

test('falha: disco indisponível devolve 503, não publica nem consome sequência, e o mesmo eventId vale depois da recuperação', async t => {
  const { base } = await boot();
  const before = (await call(base, '/events?limit=200')).body;
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('disco indisponível'); });
  const failed = await call(base, '/events/telemetry', { method: 'POST', body: telemetry({ eventId: 'EVT-P10-F2' }) });
  rename.mock.restore();

  assert.equal(failed.status, 503);
  assert.equal(failed.body.error, 'Erro interno do servidor');
  assert.doesNotMatch(JSON.stringify(failed.body), /disco|renameSync|\//, 'a causa interna não vai para o cliente');
  const after = (await call(base, '/events?limit=200')).body;
  assert.equal(after.count, before.count, 'nada foi publicado');
  assert.equal(after.nextAfter, before.nextAfter, 'a sequência não avançou');
  const failures = (await call(base, '/operations/state')).body.source.failures;
  assert.equal(failures.find(item => item.kind === 'persistence').count, 1);

  assert.equal((await call(base, '/events/telemetry', { method: 'POST', body: telemetry({ eventId: 'EVT-P10-F2' }) })).status, 201);
});

test('falha: telemetria perdida por mais de 15 min é cenário extremo e suspende as recomendações', async () => {
  const { simulation } = await boot();
  const monitor = require('../services/riskMonitorService');
  const { createRecommendationEvaluator } = require('../services/recommendationService');
  simulation.updateConfig({ running: true, frequencyMs: 60000, arrivalProbability: 0 });

  const normal = monitor.getRiskState();
  assert.equal(normal.extreme.active, false);
  assert.equal(normal.recommendations.suspended, false);

  const afterLoss = Date.now() + 16 * 60000;
  const lost = monitor.getRiskState(afterLoss);
  assert.equal(lost.telemetry.status, 'lost');
  assert.equal(lost.extreme.active, true);
  assert.deepEqual(lost.recommendations, { suspended: true, requiresHumanDecision: true });
  assert.ok(lost.gates.every(gate => gate.alertAllowed === false), 'sem telemetria não há alerta automático nem falso');

  const evaluate = createRecommendationEvaluator({ getSuspension: () => monitor.getRecommendationSuspension(afterLoss) });
  const view = evaluate([]);
  assert.equal(view.blocked, 'Recomendações suspensas por cenário extremo.');
  assert.ok(view.groups.every(group => group.options.length === 0), 'nenhuma alternativa é oferecida');
  simulation.updateConfig({ running: false });
});

// ---------------------------------------------------------------------------------------------
// Reinício
// ---------------------------------------------------------------------------------------------

test('reinício da simulação: sessão nova, buffer vivo limpo, histórico persistido e idempotência preservados', async () => {
  const { base } = await boot();
  await call(base, '/simulation/config', { method: 'PUT', body: { running: false } });
  const eventId = 'EVT-P10-R1';
  assert.equal((await call(base, '/events/telemetry', { method: 'POST', body: telemetry({ eventId }) })).status, 201);
  const before = (await call(base, '/operations/state')).body;

  assert.equal((await call(base, '/simulation/reset', { method: 'POST' })).status, 200);
  const after = (await call(base, '/operations/state')).body;
  assert.notEqual(after.sessionId, before.sessionId, 'o reset abre outra sessão');
  assert.equal(after.tick, 0);
  assert.equal(after.source.failures.length, 0, 'o histórico resumido de falhas é da sessão e zera');
  assert.ok(!(await call(base, '/events?limit=200')).body.value.some(event => event.eventId === eventId), 'o buffer vivo foi limpo');

  const persisted = JSON.parse(fs.readFileSync(TELEMETRY_FILE, 'utf8'));
  assert.ok(persisted.some(event => event.eventId === eventId), 'o histórico em disco não é apagado pelo reset');
  const repeated = await call(base, '/events/telemetry', { method: 'POST', body: telemetry({ eventId }) });
  assert.equal(repeated.status, 200, 'o mesmo eventId continua sendo duplicata depois do reset');
});

test('reinício do processo: sessão nova reconstruída da seed, decisões antigas preservadas e sem reservar recursos da sessão nova', { timeout: 90000 }, async () => {
  const first = await boot();
  const flow = await runFullFlow({ base: first.base });
  assert.equal(flow.passed, true, JSON.stringify(flow.stages.filter(stage => !stage.passed)));
  const { sessionId: oldSession, decisionRow, eventId } = flow.chain;
  await first.close();

  const second = await boot();
  const state = (await call(second.base, '/operations/state')).body;
  assert.notEqual(state.sessionId, oldSession, 'o processo novo abre outra sessão');
  assert.equal(state.tick, 0, 'o estado vivo é reconstruído da seed, não do histórico');
  assert.equal(state.config.seed, 42);
  assert.equal(state.summary.queued, 0, 'as filas da sessão anterior não voltam');

  const { history } = (await call(second.base, '/recommendations')).body;
  const persisted = history.find(row => row.id === decisionRow.id);
  assert.ok(persisted, 'a decisão humana sobrevive ao reinício');
  assert.equal(persisted.sessionId, oldSession, 'e continua ligada à sessão em que foi tomada');

  // A reserva é por sessão: a mesma decisão, ainda sem resultado, reserva o recurso só na sessão de origem.
  const { reservedResources } = require('../services/recommendationService');
  const pending = [{ ...persisted, outcome: null }];
  assert.ok(reservedResources(pending, oldSession).has(persisted.selected));
  assert.equal(reservedResources(pending, state.sessionId).size, 0, 'a reserva da sessão antiga não vale na nova');
  assert.equal(reservedResources(history, state.sessionId).size, 0);

  const repeated = await call(second.base, '/events/telemetry', { method: 'POST', body: telemetry({ eventId }) });
  assert.equal(repeated.status, 200, 'a idempotência vem do arquivo, então vale entre processos');
  assert.equal((await call(second.base, '/orders')).body.length, 11, 'a fonte operacional foi recarregada');
});

// ---------------------------------------------------------------------------------------------
// Reconstrução
// ---------------------------------------------------------------------------------------------

test('reconstrução: a mesma seed reproduz eventos e docas, mudando só os horários', async () => {
  const { base } = await boot();
  async function scenario() {
    await call(base, '/simulation/config', { method: 'PUT', body: { running: false, seed: 42, arrivalProbability: 0.3 } });
    await call(base, '/simulation/reset', { method: 'POST' });
    await call(base, '/simulation/stress', { method: 'POST', body: { type: 'queue_surge', gateId: 'GATE_02', size: 9 } });
    await call(base, '/simulation/stress', { method: 'POST', body: { type: 'dock_down', gateId: 'GATE_01', durationTicks: 20 } });
    const events = (await call(base, '/events?limit=100')).body.value.map(stripTimes);
    const gates = (await call(base, '/simulation/gates')).body.gates;
    return { events, gates };
  }
  const first = await scenario();
  const second = await scenario();
  assert.ok(first.events.length >= 3);
  assert.deepEqual(second.events.map(({ eventId, sequence, ...rest }) => rest), first.events.map(({ eventId, sequence, ...rest }) => rest));
  assert.deepEqual(second.gates, first.gates);
});

// ---------------------------------------------------------------------------------------------
// Capacidades
// ---------------------------------------------------------------------------------------------

test('capacidade: os registros acima do limite ficam em quarentena e nenhuma sugestão os oferece', async () => {
  const { base } = await boot();
  const { parameters } = require('../services/operationalParametersService');
  const source = require('../data/data.json').sap_data_dump;
  const overCapacity = source.vekp_units.filter(unit => unit.brgew > parameters.containerCapacityTon[unit.vhilm]).map(unit => unit.exidv).sort();
  assert.equal(overCapacity.length, 5, 'a amostra versionada tem cinco registros acima da capacidade útil');

  const quality = (await call(base, '/data-quality')).body;
  assert.deepEqual(quality.issues.filter(issue => issue.code === 'OVER_CAPACITY').map(issue => issue.recordId).sort(), overCapacity);
  assert.ok(quality.issues.filter(issue => issue.code === 'OVER_CAPACITY').every(issue => issue.blockedOperations.includes('recommendation')));

  const suggestions = (await call(base, '/containers/suggestions')).body.suggestions;
  const offered = suggestions.flatMap(item => item.candidates.map(candidate => candidate.containerId));
  assert.ok(offered.every(id => !overCapacity.includes(id)), 'registro em quarentena foi oferecido como candidato');
  assert.ok(suggestions.every(item => item.bestMatch === null || item.bestMatch.fits === true), 'bestMatch sempre comporta a carga');

  await call(base, '/simulation/config', { method: 'PUT', body: { running: true, frequencyMs: 500 } });
  const view = (await call(base, '/recommendations')).body;
  const recommended = view.groups.flatMap(group => group.options.map(option => option.resource));
  assert.ok(recommended.every(id => !overCapacity.includes(id)), 'recomendação ofereceu registro em quarentena');
});

test('capacidade: cabe com folga exata (capacidade − peso bruto ≥ carga) e, com 0,5 t a menos, só cabe dividindo', async () => {
  const { simulation } = await boot();
  simulation.updateConfig({ running: true, frequencyMs: 500 });
  const { buildRecommendations } = require('../services/recommendationService');
  const { getOperationalState } = require('../services/operationalStateService');
  const { parameters } = require('../services/operationalParametersService');

  const sample = structuredClone(require('../data/data.json'));
  const dump = sample.sap_data_dump;
  const delivery = dump.lips_items.find(item => item.vbeln_delivery === '0080099993');
  const donor = dump.lips_items.find(item => item.vbeln_delivery === '0080099888');
  const unit = dump.vekp_units.find(item => item.exidv === 'CONT_998878');
  Object.assign(delivery, { matnr: donor.matnr, werks: donor.werks, lfimg: 10 });
  const capacity = parameters.containerCapacityTon[unit.vhilm];
  const groupFor = () => buildRecommendations(getOperationalState(), { active: false }, [], null, sample).groups.find(group => group.id === 'delivery:0080099993');

  unit.brgew = capacity - 10;
  assert.deepEqual(groupFor().options.map(option => option.resource), ['CONT_998878'], 'folga exatamente igual à carga ainda cabe');

  unit.brgew = capacity - 10 + 0.5;
  const tight = groupFor();
  assert.equal(tight.options.length, 1, 'meia tonelada a menos de folga só cabe dividindo');
  assert.equal(tight.options[0].split, true);
  assert.deepEqual(tight.options[0].allocations, [
    { resource: 'CONT_998878', quantityTon: 9.5 },
    { resource: 'CONT_100163', quantityTon: 0.5 },
  ]);
  assert.match(tight.options[0].reason, /Plano dividido: 9,5 t em CONT_998878 e 0,5 t em CONT_100163\./);
});

test('capacidade: pico de fila e configuração fora da faixa são recusados sem alterar o estado', async () => {
  const { base } = await boot();
  await call(base, '/simulation/config', { method: 'PUT', body: { running: false } });
  await call(base, '/simulation/reset', { method: 'POST' });
  const before = (await call(base, '/simulation/gates')).body.gates;
  for (const body of [{ size: 0 }, { size: -3 }, { size: 1.5 }, { size: '8' }]) {
    assert.equal((await call(base, '/simulation/stress', { method: 'POST', body: { type: 'queue_surge', gateId: 'GATE_01', ...body } })).status, 400, JSON.stringify(body));
  }
  for (const body of [{ maxQueueSize: 0 }, { maxQueueSize: 101 }, { frequencyMs: 100 }, { arrivalProbability: 1.1 }, { tickMinutes: 61 }]) {
    assert.equal((await call(base, '/simulation/config', { method: 'PUT', body })).status, 400, JSON.stringify(body));
  }
  assert.deepEqual((await call(base, '/simulation/gates')).body.gates, before, 'pedido recusado não deixa rastro');
});

// ---------------------------------------------------------------------------------------------
// Conflitos
// ---------------------------------------------------------------------------------------------

test('conflito: o mesmo eventId com conteúdo diferente é duplicata e não altera o evento guardado', async () => {
  const { base } = await boot();
  const eventId = 'EVT-P10-C1';
  assert.equal((await call(base, '/events/telemetry', { method: 'POST', body: telemetry({ eventId, gateId: 'GATE_01' }) })).status, 201);
  const conflicting = await call(base, '/events/telemetry', { method: 'POST', body: telemetry({ eventId, gateId: 'GATE_05', eventType: 'gate.unavailable' }) });
  assert.equal(conflicting.status, 200);
  assert.equal(conflicting.body.event.gateId, 'GATE_01', 'vale o primeiro evento recebido');
  const stored = JSON.parse(fs.readFileSync(TELEMETRY_FILE, 'utf8')).filter(event => event.eventId === eventId);
  assert.equal(stored.length, 1);
  const duplicates = (await call(base, '/data-issues?origin=telemetry_duplicate&limit=50')).body.value;
  assert.ok(duplicates.some(issue => issue.origin.eventId === eventId), 'a duplicata fica registrada para análise');
});

test('conflito: doca já parada, decisão com versão antiga e mesmo recurso em duas decisões são recusados com 409', { timeout: 60000 }, async () => {
  const { base } = await boot();
  await call(base, '/simulation/config', { method: 'PUT', body: { running: false, arrivalProbability: 0, frequencyMs: 2000, tickMinutes: 5, seed: 42 } });
  await call(base, '/simulation/reset', { method: 'POST' });
  await call(base, '/simulation/config', { method: 'PUT', body: { running: true } });
  assert.equal((await call(base, '/simulation/stress', { method: 'POST', body: { type: 'dock_down', gateId: 'GATE_05', durationTicks: 50 } })).status, 200);
  assert.equal((await call(base, '/simulation/stress', { method: 'POST', body: { type: 'dock_down', gateId: 'GATE_05', durationTicks: 50 } })).status, 409, 'doca já parada');
  await call(base, '/simulation/stress', { method: 'POST', body: { type: 'queue_surge', gateId: 'GATE_01', size: 8 } });

  const visitGroups = view => view.groups.filter(group => group.id.startsWith('visit:') && group.options.length > 1);
  const view = await waitFor('dois grupos de redirecionamento com alternativas', async () => {
    const current = (await call(base, '/recommendations')).body;
    return current.blocked === null && visitGroups(current).length >= 2 ? current : null;
  }, { timeoutMs: 30000, intervalMs: 200 });
  const [first, second] = visitGroups(view);
  const shared = first.options[0].resource;
  assert.ok(second.options.some(option => option.resource === shared), 'os dois grupos disputam a mesma doca');
  const decide = (group, selected, extra = {}) => call(base, '/recommendations/decisions', {
    method: 'POST', body: { sessionId: view.sessionId, subject: group.id, version: group.version, selected, action: 'accept', ...extra },
  });

  assert.equal((await decide(first, shared, { version: 'versao-antiga' })).status, 409, 'versão antiga');
  assert.equal((await decide(first, shared, { sessionId: 'outra-sessao' })).status, 409, 'sessão antiga');

  // O estado muda a cada tick; a decisão legítima relê a visão e tenta de novo, como o painel ao pedir "Atualizar".
  async function acceptFresh(subjectPrefix, pick) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = (await call(base, '/recommendations')).body;
      const group = current.groups.find(item => item.id === subjectPrefix && item.options.length > 0);
      assert.ok(group, `grupo ${subjectPrefix} sumiu`);
      const selected = pick(group);
      const response = await call(base, '/recommendations/decisions', { method: 'POST', body: { sessionId: current.sessionId, subject: group.id, version: group.version, selected, action: selected === group.options[0].resource ? 'accept' : 'change' } });
      if (response.status !== 409) return { response, selected };
    }
    throw new Error('a decisão continuou recusada com a visão atualizada');
  }
  const accepted = await acceptFresh(first.id, group => group.options[0].resource);
  assert.equal(accepted.response.status, 201);

  const stale = await decide(second, accepted.selected, { action: 'change' });
  assert.equal(stale.status, 409, 'recurso já reservado pela primeira decisão');
  const fresh = (await call(base, '/recommendations')).body.groups.find(group => group.id === second.id);
  assert.ok(!fresh.options.some(option => option.resource === accepted.selected), 'a segunda visita deixou de ser oferecida para o recurso reservado');
  const other = await acceptFresh(second.id, group => group.options[0].resource);
  assert.equal(other.response.status, 201);
  assert.notEqual(other.selected, accepted.selected, 'duas decisões, dois recursos diferentes');
});

test('conflito: ficha desatualizada, transição inválida, resposta ao alerta e decisão de episódio repetidas viram 409', async () => {
  const { base, simulation } = await boot();
  await call(base, '/simulation/config', { method: 'PUT', body: { running: false } });
  await call(base, '/simulation/reset', { method: 'POST' });

  // Ficha de inconsistência: duas pessoas analisando a mesma versão.
  await call(base, '/events/telemetry', { method: 'POST', body: telemetry({ eventId: 'EVT-P10-C3', gateId: 'GATE_77' }) });
  const issue = (await call(base, '/data-issues?origin=telemetry_rejected&limit=50')).body.value.find(item => item.origin.eventId === 'EVT-P10-C3');
  const action = (kind, expectedVersion, extra = {}) => call(base, `/data-issues/${issue.issueId}/actions`, { method: 'POST', body: { action: kind, expectedVersion, author: 'analista-p10', analysis: 'Conferido na fonte.', ...extra } });
  assert.equal((await action('analyze', issue.version)).status, 200);
  assert.equal((await action('analyze', issue.version)).status, 409, 'versão antiga da ficha');
  const resolved = await action('resolve', issue.version + 1, { resolution: 'Corrigido.', sourceCorrection: { reference: 'CHG-1', description: 'Gate corrigido na fonte.' } });
  assert.equal(resolved.status, 200);
  assert.equal((await action('analyze', issue.version + 2)).status, 409, 'não se analisa ficha já resolvida');

  // Alerta: dock_down abre alerta crítico na hora; respostas fora da ordem são recusadas.
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_03', durationTicks: 50 });
  const alert = (await call(base, '/risk/state')).body.alerts.open.find(item => item.gateId === 'GATE_03');
  assert.ok(alert, 'o dock_down abre alerta imediatamente');
  const feedback = (kind, extra = {}) => call(base, `/risk/alerts/${alert.alertId}/feedback`, { method: 'POST', body: { action: kind, actor: 'operador-p10', ...extra } });
  assert.equal((await feedback('acknowledged')).status, 201);
  assert.equal((await feedback('dismissed')).status, 201);
  assert.equal((await feedback('action_taken', { note: 'Redirecionado.' })).status, 409, 'alerta descartado não aceita ação');

  // Dois gates parados abrem cenário extremo; a decisão humana é única.
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_04', durationTicks: 50 });
  const { extreme } = (await call(base, '/risk/state')).body;
  assert.equal(extreme.active, true);
  const decide = () => call(base, `/risk/extreme-episodes/${extreme.episode.episodeId}/decision`, { method: 'POST', body: { decidedBy: 'coordenacao-p10', decision: 'Manter operação manual.' } });
  assert.equal((await decide()).status, 201);
  assert.equal((await decide()).status, 409, 'o episódio já tem decisão');
});

test('a validação de resiliência não gravou nos arquivos reais de dados', () => {
  assert.deepEqual(snapshot(), realBefore);
});
