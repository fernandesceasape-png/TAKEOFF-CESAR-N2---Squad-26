const { createHash } = require('node:crypto');
const source = require('../data/data.json');
const layout = require('../config/recommendationLayout.json').gates;
const { validateOperationalData, canUse } = require('../validation/operational');
const { parameters } = require('./operationalParametersService');
const { getOperationalState } = require('./operationalStateService');
const { getRecommendationSuspension } = require('./riskMonitorService');

const STRATEGY = 'h3-regras-v1';
function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// O risco atual das docas vem de classifyRisk (riskService) pelo snapshot operacional.
// A previsão opcional pertence ao servidor e só é válida para o mesmo snapshot.
function buildRecommendations(state, suspension, records = [], forecast = null, data = source) {
  const audit = validateOperationalData(data);
  const current = records.filter(r => r.sessionId === state.sessionId);
  const reserved = new Set(current.filter(r => ['accept','change'].includes(r.action) &&
    (!r.outcome || (r.subject.startsWith('delivery:') && r.outcome === 'completed'))).map(r => r.selected));
  const blocked = !audit.validSource ? 'Fonte operacional inválida.' :
    suspension.active ? 'Recomendações suspensas por cenário extremo.' :
    state.source.status !== 'healthy' ? 'Fonte operacional indisponível ou pausada.' : null;
  const groups = [];
  const warnings = [];
  const deliveries = new Map(state.deliveries.map(d => [d.deliveryId, d]));
  const items = audit.entries.lips_items;
  const containers = audit.entries.vekp_units;
  const assigned = new Set(containers.map(c => c.record?.vbeln_delivery));
  const validItems = new Map(items.filter(e => canUse(e,'recommendation')).map(e => [e.id,e.record]));
  const operationalContainers = new Map(state.containers.map(c => [c.containerId,c]));
  function offer(id, label, inputs, options, reason) {
    const previous = current.filter(r => r.subject === id);
    if (previous.some(r => r.action !== 'another')) return;
    const skipped = new Set(previous.map(r => r.selected));
    const choices = blocked ? [] : options.filter(c => !reserved.has(c.resource) && !skipped.has(c.resource));
    const version = fingerprint([state.sessionId,id,inputs,choices,previous.length]);
    groups.push({ id, label, inputs, options: choices, version, reason: blocked || (choices.length ? null : reason) });
  }
  for (const c of state.containers) {
    const d = deliveries.get(c.deliveryId);
    const manifest = validItems.get(c.deliveryId);
    const cargo = containers.find(e => e.id === c.containerId)?.record;
    if (!d || !manifest || !cargo || !c.eligibleForRecommendation) {
      warnings.push(c.containerId + ': conferência indisponível; revisar os dados antes da saída.');
    } else if (cargo.brgew < manifest.lfimg) {
      warnings.push(c.containerId + ': possível carga incompleta. Peso bruto da mercadoria (' + cargo.brgew +
        ' t) abaixo da quantidade prevista para a entrega (' + manifest.lfimg + ' t). Conferir antes da saída.');
    } else if (d.status !== 'completed') {
      warnings.push(c.containerId + ': carregamento da entrega ' + d.deliveryId + ' ainda não concluído. Conferir antes da saída.');
    }
  }
  for (const r of current.filter(r => r.subject.startsWith('delivery:') && ['accept','change'].includes(r.action) && !r.outcome)) {
    warnings.push(r.selected + ': alocação aceita para ' + r.subject.slice(9) + ', sem confirmação de carregamento. Conferir antes da saída.');
  }
  for (const entry of items.filter(e => !assigned.has(e.id))) {
    const item = validItems.get(entry.id);
    const options = [];
    if (item && ['not_arrived','queued'].includes(deliveries.get(entry.id)?.status)) {
      for (const c of containers.filter(e => canUse(e,'recommendation'))) {
        const unit = c.record;
        const loaded = validItems.get(unit.vbeln_delivery);
        const op = operationalContainers.get(c.id);
        if (!loaded || !op?.eligibleForRecommendation || !['not_arrived','queued'].includes(op.status)) continue;
        // Política conservadora do MVP: só consolidar o mesmo material na mesma unidade.
        if (loaded.matnr !== item.matnr || loaded.werks !== item.werks) continue;
        const from = parameters.warehouseGrid[item.lgort], to = parameters.warehouseGrid[loaded.lgort];
        const free = parameters.containerCapacityTon[unit.vhilm] - unit.brgew;
        if (!from || !to || !Number.isFinite(free) || free < item.lfimg) continue;
        const distance = Math.hypot(from.x-to.x, from.y-to.y);
        options.push({ resource:c.id, distance, reason: free.toFixed(1) + ' t livres; mesmo material e unidade; deslocamento de ' + distance.toFixed(1) + ' unidades.' });
      }
    }
    options.sort((a,b) => a.distance-b.distance || a.resource.localeCompare(b.resource));
    offer('delivery:'+entry.id, 'Alocação da entrega '+entry.id, item ? {weight:item.lfimg, material:item.matnr, location:item.lgort} : {}, options,
      item ? 'Sem contêiner disponível e compatível com peso, material, unidade e local.' : 'Dados em quarentena.');
  }
  for (const visit of state.visits.filter(v => v.status === 'queued')) {
    const origin = state.gates.find(g => g.gateId === visit.gateId);
    if (!origin || !validItems.has(visit.deliveryId) || !layout[origin.gateId]) continue;
    if (containers.some(c => c.record?.vbeln_delivery === visit.deliveryId && !canUse(c,'recommendation'))) continue;
    const predicted = forecast?.sessionId === state.sessionId && forecast.revision === state.revision &&
      forecast.atRiskGateIds?.includes(origin.gateId);
    if (origin.riskLevel === 'low' && !predicted) continue;
    const occupancy = g => g.queueSize + Number(g.loadingDeliveryId !== null);
    const options = state.gates.filter(g => g.gateId !== origin.gateId && layout[g.gateId] &&
      g.status === 'available' && g.loadingDeliveryId === null && g.riskLevel === 'low' && occupancy(g) < occupancy(origin))
      .map(g => {
        const distance = Math.hypot(layout[g.gateId][0]-layout[origin.gateId][0],layout[g.gateId][1]-layout[origin.gateId][1]);
        return {resource:g.gateId, occupancy:occupancy(g), distance, reason:'Doca disponível; fila de '+g.queueSize+'; deslocamento simulado de '+distance+' unidades.'};
      }).sort((a,b) => a.occupancy-b.occupancy || a.distance-b.distance || a.resource.localeCompare(b.resource));
    offer('visit:'+visit.visitId, 'Redirecionar '+visit.visitId+' de '+origin.gateId, {delivery:visit.deliveryId,origin:origin.gateId,risk:origin.riskLevel,forecast:Boolean(predicted)},options,'Sem doca livre com menor ocupação e risco baixo.');
  }
  return {sessionId:state.sessionId,strategy:STRATEGY,confidence:'Regra determinística; probabilidade não calibrada.',blocked,groups,warnings};
}
function recommendations(records) {
  return buildRecommendations(getOperationalState(),getRecommendationSuspension(),records);
}
module.exports = { buildRecommendations, recommendations };
