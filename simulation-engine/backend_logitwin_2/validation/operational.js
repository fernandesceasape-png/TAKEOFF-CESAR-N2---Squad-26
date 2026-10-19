const { parameters } = require('../services/operationalParametersService');
const { calculateHandlingTime } = require('../services/handlingTimeService');
const { CONTRACT_VERSION, isObject, isText, isFiniteNumber, isDate, missingCode } = require('./primitives');

const OPERATIONS = ['orders', 'simulation', 'recommendation'];
const TABLES = {
  vbak_header: { id: 'vbeln', text: ['vbeln', 'kunnr', 'vstel', 'waerk'] },
  lips_items: { id: 'vbeln_delivery', text: ['vbeln_delivery', 'vgbel_order', 'matnr', 'meins', 'werks', 'lgort'] },
  vekp_units: { id: 'exidv', text: ['exidv', 'vbeln_delivery', 'vhilm', 'gewei'] },
};

// Quarentena por operação: localização não interfere no tempo de descarga,
// mas é obrigatória para qualquer recomendação baseada em distância.
function validateOperationalData(source, sourceName = 'data/data.json') {
  const report = { contractVersion: CONTRACT_VERSION, source: sourceName, validSource: true, entries: {}, issues: [] };
  function issue(entry, field, code, reason, operations = OPERATIONS) {
    const item = { code, entity: entry.entity, recordId: entry.id, index: entry.index, field,
      source: sourceName, reason, blockedOperations: [...operations] };
    entry.issues.push(item);
    entry.blockedOperations = [...new Set([...entry.blockedOperations, ...operations])];
    report.issues.push(item);
  }
  const dump = source?.sap_data_dump;
  for (const [table, spec] of Object.entries(TABLES)) {
    report.entries[table] = [];
    if (!isObject(dump) || !Array.isArray(dump[table])) {
      report.validSource = false;
      issue({ entity: table, id: null, index: null, issues: [], blockedOperations: [] }, table,
        'INVALID_SOURCE', 'A fonte deve conter esta tabela como uma lista.');
      continue;
    }
    report.entries[table] = dump[table].map((record, index) => {
      const entry = { entity: table, id: isText(record?.[spec.id]) ? record[spec.id] : null,
        index, record, issues: [], blockedOperations: [] };
      if (!isObject(record)) {
        issue(entry, '', 'INVALID_RECORD', 'O registro deve ser um objeto.');
        return entry;
      }
      for (const field of spec.text) {
        const operations = field === 'lgort' || field === 'vhilm' ? ['recommendation'] : OPERATIONS;
        const missing = missingCode(record[field]);
        if (missing || !isText(record[field])) {
          issue(entry, field, missing ?? 'INVALID_TYPE', 'Campo textual obrigatório, sem conversão automática.', operations);
        }
      }
      if (table === 'vbak_header') {
        if (!isDate(record.erdat)) issue(entry, 'erdat', missingCode(record.erdat) ?? 'INVALID_DATE', 'Data esperada: YYYY-MM-DD, existente no calendário.');
        if (isText(record.vstel) && !parameters.gateIds.includes(record.vstel)) issue(entry, 'vstel', 'INVALID_REFERENCE', 'Doca não cadastrada.');
        if (isText(record.waerk) && record.waerk !== 'BRL') issue(entry, 'waerk', 'UNSUPPORTED_CURRENCY', 'A amostra atual aceita BRL.');
      } else {
        const cargo = table === 'lips_items';
        const weightField = cargo ? 'lfimg' : 'brgew';
        const unitField = cargo ? 'meins' : 'gewei';
        const weight = record[weightField];
        const missing = missingCode(weight);
        if (missing || !isFiniteNumber(weight) || weight < 0 || weight > Number.MAX_SAFE_INTEGER) issue(entry, weightField, missing ?? 'INVALID_NUMBER', 'Peso deve ser um número finito não negativo dentro da faixa numérica segura.');
        else if (cargo && weight === 0) issue(entry, weightField, 'ZERO_WEIGHT', 'Peso zero de carga operacional aguarda validação; cálculo bloqueado.');
        else if (cargo && record[unitField] === 'TO') {
          try { calculateHandlingTime(weight, record[unitField]); }
          catch { issue(entry, weightField, 'INVALID_NUMBER', 'O peso e os parâmetros produzem um tempo fora da faixa numérica segura.'); }
        }
        if (isText(record[unitField]) && record[unitField] !== 'TO') issue(entry, unitField, 'UNSUPPORTED_UNIT', 'Apenas toneladas (TO) são aceitas; não há conversão implícita.');
        if (cargo) {
          if (isText(record.werks) && !parameters.unitIds.includes(record.werks)) issue(entry, 'werks', 'INVALID_REFERENCE', 'Unidade não cadastrada.');
          if (isText(record.lgort) && !Object.hasOwn(parameters.warehouseGrid, record.lgort)) issue(entry, 'lgort', 'UNKNOWN_LOCATION', 'Local sem coordenadas cadastradas.', ['recommendation']);
        } else {
          const capacity = isText(record.vhilm) && Object.hasOwn(parameters.containerCapacityTon, record.vhilm)
            ? parameters.containerCapacityTon[record.vhilm] : null;
          if (isText(record.vhilm) && capacity === null) issue(entry, 'vhilm', 'UNKNOWN_CONTAINER_TYPE', 'Tipo sem capacidade cadastrada.', ['recommendation']);
          if (capacity !== null && isFiniteNumber(weight) && record.gewei === 'TO' && weight > capacity) issue(entry, weightField, 'OVER_CAPACITY', `Peso acima da capacidade configurada de ${capacity} t; confirmar a semântica de peso/capacidade.`, ['recommendation']);
        }
      }
      return entry;
    });
    const groups = groupBy(report.entries[table].filter(e => e.id !== null), e => e.id);
    for (const group of groups.values()) if (group.length > 1) {
      for (const entry of group) issue(entry, spec.id, 'DUPLICATE_ID', 'Identificador duplicado; todas as ocorrências ficam em quarentena.');
    }
  }
  function reference(entry, field, targets, key) {
    if (!isText(entry.record?.[field])) return;
    const matches = targets.filter(target => target.record?.[key] === entry.record[field]);
    if (matches.length !== 1) {
      issue(entry, field, 'INVALID_REFERENCE', 'Referência inexistente ou ambígua.');
      return;
    }
    const blocked = matches[0].blockedOperations;
    if (blocked.length) issue(entry, field, 'INVALID_REFERENCE', 'Registro referenciado possui inconsistências.', blocked);
  }
  const { vbak_header: orders, lips_items: deliveries, vekp_units: containers } = report.entries;
  for (const entry of deliveries) reference(entry, 'vgbel_order', orders, 'vbeln');
  for (const entry of containers) reference(entry, 'vbeln_delivery', deliveries, 'vbeln_delivery');
  // Um registro já bloqueado não contamina os irmãos aptos àquela operação.
  // A simulação depende do peso da carga; o catálogo trata a identidade ambígua como null.
  for (const operation of ['orders', 'recommendation']) {
    const associations = groupBy(containers.filter(e => canUse(e, operation) && isText(e.record?.vbeln_delivery)), e => e.record.vbeln_delivery);
    for (const [deliveryId, group] of associations) {
      if (group.length < 2) continue;
      for (const entry of group) issue(entry, 'vbeln_delivery', 'AMBIGUOUS_ASSOCIATION', 'Mais de um contêiner utilizável associado à mesma entrega nesta operação.', [operation]);
      for (const entry of deliveries.filter(e => e.id === deliveryId)) issue(entry, 'vbeln_delivery', 'AMBIGUOUS_ASSOCIATION', 'Associação de contêiner ambígua nesta operação.', [operation]);
    }
  }
  return report;
}
function groupBy(entries, key) {
  const groups = new Map();
  for (const entry of entries) { const id = key(entry); if (!groups.has(id)) groups.set(id, []); groups.get(id).push(entry); }
  return groups;
}
function canUse(entry, operation) { return !entry.blockedOperations.includes(operation); }
function publicReport(report) {
  return { contractVersion: report.contractVersion, source: report.source,
    status: !report.validSource ? 'invalid_source' : report.issues.length ? 'issues_found' : 'valid',
    totals: Object.fromEntries(Object.entries(report.entries).map(([table, rows]) => [table, {
      records: rows.length, quarantined: rows.filter(e => e.issues.length).length,
    }])), issues: report.issues };
}
module.exports = { validateOperationalData, canUse, publicReport };
