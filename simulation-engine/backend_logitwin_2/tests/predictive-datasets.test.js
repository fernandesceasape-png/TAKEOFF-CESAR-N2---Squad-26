const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { buildDatasets, groupVisits, sha256Normalized } = require('../scripts/build-predictive-datasets');

const telemetry = require('../data/telemetry_events.json');
const sha256 = (content) => crypto.createHash('sha256').update(content).digest('hex');
const DATASET_DIR = path.join(__dirname, '../../../data-samples/predictive-sla/v1');
const SOURCE_FILE = path.join(__dirname, '../data/telemetry_events.json');
const SPLIT_NAMES = ['train', 'calibration', 'test'];

function visitEvents(visitId, gateId, start, { containerId = null, finish = true } = {}) {
  const base = (type, offset, sequence) => ({
    eventId: `EVT-${sequence}`,
    sequence,
    eventType: type,
    timestamps: { occurredAt: new Date(Date.parse('2026-10-22T03:00:00Z') + (start + offset) * 1000).toISOString() },
    eventData: { gateId, visitId, orderId: 'O', deliveryId: 'D', containerId, material: 'M', weight: 10, weightUnit: 'TO', scenario: 'normal' },
    processingResult: { queueSize: 1, waitMinutes: 5 },
  });
  const events = [base('gate.arrival', 0, start * 10 + 1), base('gate.loading_started', 1, start * 10 + 2)];
  if (finish) events.push(base('gate.loading_finished', 3, start * 10 + 3));
  return events;
}

test('visitId reaproveitado após reinício vira outra visita', () => {
  const events = [...visitEvents('VIS-1', 'GATE_01', 0), ...visitEvents('VIS-1', 'GATE_01', 100)];
  const keys = groupVisits(events).map((visit) => visit.visitKey);
  assert.deepEqual(keys, ['VIS-1#0', 'VIS-1#1']);
});

test('visita incompleta e contêiner em quarentena ficam fora, com motivo', () => {
  const events = [
    ...visitEvents('VIS-1', 'GATE_01', 0),
    ...visitEvents('VIS-2', 'GATE_01', 10, { finish: false }),
    ...visitEvents('VIS-3', 'GATE_01', 20, { containerId: 'CONT_100123' }),
  ];
  const { manifest } = buildDatasets(events);
  const reasons = Object.fromEntries(manifest.excluded.map((item) => [item.visitKey, item.reason]));
  assert.deepEqual(reasons, { 'VIS-2#0': 'INCOMPLETE_VISIT', 'VIS-3#0': 'QUARANTINED_CONTAINER' });
});

test('mesma entrada gera manifest e arquivos idênticos', () => {
  const first = buildDatasets(telemetry);
  const second = buildDatasets(telemetry);
  assert.deepEqual(second.manifest, first.manifest);
  assert.deepEqual(second.files, first.files);
});

test('nenhuma visita aparece em mais de um split e a ordem é cronológica', () => {
  const { files } = buildDatasets(telemetry);
  const seen = new Set();
  for (const name of ['train', 'calibration', 'test']) {
    for (const row of files[name].rows) {
      assert.ok(!seen.has(row.visitKey), `${row.visitKey} repetida`);
      seen.add(row.visitKey);
    }
  }
  const lastTrain = files.train.rows.at(-1).arrivalAt;
  const firstCalibration = files.calibration.rows[0].arrivalAt;
  const lastCalibration = files.calibration.rows.at(-1).arrivalAt;
  const firstTest = files.test.rows[0].arrivalAt;
  assert.ok(lastTrain <= firstCalibration);
  assert.ok(lastCalibration <= firstTest);
});

test('todo registro é marcado como sintético e o hash do manifest confere', () => {
  const { manifest, files } = buildDatasets(telemetry);
  for (const name of ['train', 'calibration', 'test']) {
    assert.ok(files[name].rows.every((row) => row.synthetic === true));
    assert.equal(manifest.splits[name].sha256, sha256(files[name].content));
  }
});

test('o manifest versionado no repositório bate com os dados atuais', () => {
  const stored = require(path.join(DATASET_DIR, 'manifest.json'));
  const sourceSha256 = sha256Normalized(fs.readFileSync(SOURCE_FILE));
  const { manifest } = buildDatasets(telemetry, { sourceFile: stored.source.file, sourceSha256 });
  assert.deepEqual(stored, manifest);
});

test('os arquivos de split versionados batem com o manifest e com o build atual', () => {
  const stored = require(path.join(DATASET_DIR, 'manifest.json'));
  const sourceSha256 = sha256Normalized(fs.readFileSync(SOURCE_FILE));
  const { files } = buildDatasets(telemetry, { sourceFile: stored.source.file, sourceSha256 });

  for (const name of SPLIT_NAMES) {
    const content = fs.readFileSync(path.join(DATASET_DIR, `${name}.json`), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(sha256(content), stored.splits[name].sha256, `${name}.json divergente do manifest`);
    assert.deepEqual(JSON.parse(content), files[name].rows, `${name}.json divergente do build atual`);
    assert.equal(stored.splits[name].rows, files[name].rows.length, `${name}.json com contagem divergente`);
  }
});
