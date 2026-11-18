const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATASET_VERSION = 'predictive-sla-1.0.0';
const DEFAULT_SPLIT = Object.freeze({ train: 0.6, calibration: 0.2, test: 0.2 });
const SPLIT_NAMES = Object.freeze(['train', 'calibration', 'test']);

// Contêineres acima da capacidade útil na auditoria P2: não entram em treino nem avaliação.
const QUARANTINED_CONTAINERS = Object.freeze(['CONT_998877', 'CONT_100123', 'CONT_100161', 'CONT_100162', 'CONT_100181']);

const sha256 = (content) => crypto.createHash('sha256').update(content).digest('hex');
// Hash da fonte com quebras de linha normalizadas: o mesmo arquivo gera o mesmo hash com CRLF (Windows) ou LF.
const sha256Normalized = (buffer) => sha256(buffer.toString('utf8').replace(/\r\n/g, '\n'));

// visitId se repete quando a simulação é reiniciada: um novo `gate.arrival` na mesma
// visita abre um novo ciclo, e a chave da visita passa a incluir o ciclo.
function groupVisits(events) {
  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);
  const cycles = new Map();
  const visits = [];

  for (const event of ordered) {
    const { visitId } = event.eventData;
    if (event.eventType === 'gate.arrival') {
      const cycle = (cycles.get(visitId) ?? -1) + 1;
      cycles.set(visitId, cycle);
      visits.push({ visitKey: `${visitId}#${cycle}`, visitId, cycle, events: {} });
    }
    const current = visits.findLast((visit) => visit.visitId === visitId);
    if (current) current.events[event.eventType] = event;
  }
  return visits;
}

function toRow(visit) {
  const arrival = visit.events['gate.arrival'];
  const started = visit.events['gate.loading_started'];
  const finished = visit.events['gate.loading_finished'];
  const data = arrival.eventData;
  const toMs = (event) => Date.parse(event.timestamps.occurredAt);

  return {
    visitKey: visit.visitKey,
    visitId: visit.visitId,
    gateId: data.gateId,
    orderId: data.orderId,
    deliveryId: data.deliveryId,
    containerId: data.containerId,
    material: data.material,
    weightTons: data.weight,
    scenario: data.scenario,
    arrivalAt: arrival.timestamps.occurredAt,
    loadingStartedAt: started.timestamps.occurredAt,
    loadingFinishedAt: finished.timestamps.occurredAt,
    queueSizeAtArrival: arrival.processingResult.queueSize,
    waitMinutes: started.processingResult.waitMinutes,
    operationRealSeconds: (toMs(finished) - toMs(started)) / 1000,
    synthetic: true,
    source: 'simulation-engine',
    sourceEventIds: [arrival.eventId, started.eventId, finished.eventId],
  };
}

function classify(visit) {
  const missing = ['gate.arrival', 'gate.loading_started', 'gate.loading_finished'].filter((type) => !visit.events[type]);
  if (missing.length > 0) return { reason: 'INCOMPLETE_VISIT', detail: `faltam: ${missing.join(', ')}` };
  const { containerId } = visit.events['gate.arrival'].eventData;
  if (containerId && QUARANTINED_CONTAINERS.includes(containerId)) return { reason: 'QUARANTINED_CONTAINER', detail: containerId };
  return null;
}

// Divisão cronológica por visita: tudo que chega depois fica em split posterior, e uma
// visita nunca aparece em dois splits. Embaralhar vazaria o futuro para o treino.
function splitChronologically(rows, ratios) {
  const total = rows.length;
  const trainEnd = Math.round(total * ratios.train);
  const calibrationEnd = trainEnd + Math.round(total * ratios.calibration);
  return {
    train: rows.slice(0, trainEnd),
    calibration: rows.slice(trainEnd, calibrationEnd),
    test: rows.slice(calibrationEnd),
  };
}

function countByGate(rows) {
  return rows.reduce((acc, row) => ({ ...acc, [row.gateId]: (acc[row.gateId] ?? 0) + 1 }), {});
}

function buildDatasets(events, { ratios = DEFAULT_SPLIT, sourceFile = 'telemetry_events.json', sourceSha256 = null } = {}) {
  const visits = groupVisits(events);
  const excluded = [];
  const rows = [];

  for (const visit of visits) {
    const problem = classify(visit);
    if (problem) excluded.push({ visitKey: visit.visitKey, ...problem });
    else rows.push(toRow(visit));
  }
  rows.sort((a, b) => a.arrivalAt.localeCompare(b.arrivalAt) || a.visitKey.localeCompare(b.visitKey));

  const splits = splitChronologically(rows, ratios);
  const files = Object.fromEntries(SPLIT_NAMES.map((name) => {
    const content = `${JSON.stringify(splits[name], null, 2)}\n`;
    return [name, { content, rows: splits[name] }];
  }));

  const manifest = {
    datasetVersion: DATASET_VERSION,
    source: { file: sourceFile, sha256: sourceSha256, sha256Normalization: 'line-endings-lf', events: events.length, kind: 'synthetic', generator: 'simulation-engine', seed: null },
    splitStrategy: { method: 'chronological-by-visit', ratios, orderedBy: 'arrivalAt', visitKey: 'visitId#cycle' },
    synthetic: { allRows: true, field: 'synthetic', note: 'Todos os registros vêm do motor de simulação; nenhum dado real de SAP ou telemetria.' },
    exclusionRules: { QUARANTINED_CONTAINERS, INCOMPLETE_VISIT: 'visita sem arrival, loading_started ou loading_finished' },
    splits: Object.fromEntries(SPLIT_NAMES.map((name) => [name, {
      file: `${name}.json`,
      rows: files[name].rows.length,
      byGate: countByGate(files[name].rows),
      firstArrivalAt: files[name].rows[0]?.arrivalAt ?? null,
      lastArrivalAt: files[name].rows.at(-1)?.arrivalAt ?? null,
      sha256: sha256(files[name].content),
    }])),
    excluded,
  };

  return { manifest, files };
}

// Grava só quando o conteúdo muda: reescrever bytes idênticos atualiza o mtime e deixa o
// `git status` sujo no Windows (core.autocrlf), mesmo com o conteúdo canônico em LF.
function writeIfChanged(filePath, content) {
  if (fs.existsSync(filePath)) {
    const current = fs.readFileSync(filePath, 'utf8');
    if (current.replace(/\r\n/g, '\n') === content) return false;
  }
  fs.writeFileSync(filePath, content);
  return true;
}

function writeDatasets(outDir, events, options) {
  const { manifest, files } = buildDatasets(events, options);
  fs.mkdirSync(outDir, { recursive: true });
  for (const name of SPLIT_NAMES) writeIfChanged(path.join(outDir, `${name}.json`), files[name].content);
  writeIfChanged(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (require.main === module) {
  const [sourcePath, outDir] = process.argv.slice(2);
  if (!sourcePath || !outDir) {
    console.error('uso: node scripts/build-predictive-datasets.js <telemetry_events.json> <pasta-de-saida>');
    process.exit(1);
  }
  const raw = fs.readFileSync(sourcePath);
  const manifest = writeDatasets(outDir, JSON.parse(raw), { sourceFile: path.basename(sourcePath), sourceSha256: sha256Normalized(raw) });
  console.log(`${manifest.datasetVersion}: ${SPLIT_NAMES.map((name) => `${name}=${manifest.splits[name].rows}`).join(' ')} excluídas=${manifest.excluded.length}`);
}

module.exports = { DATASET_VERSION, QUARANTINED_CONTAINERS, buildDatasets, groupVisits, sha256Normalized };
