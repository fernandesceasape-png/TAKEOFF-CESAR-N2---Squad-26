const { createHash } = require('node:crypto');
const source = require('../data/data.json');
const layout = require('../config/recommendationLayout.json').gates;
const { validateOperationalData, canUse } = require('../validation/operational');
const { parameters } = require('./operationalParametersService');
const { getOperationalState } = require('./operationalStateService');
const { getRecommendationSuspension, getRiskState } = require('./riskMonitorService');
const { FORECAST_CAUSE } = require('./riskAlertService');

const STRATEGY = 'h3-regras-v3';
const AVAILABLE = ['not_arrived', 'queued'];
// Pré-saída: a carga está na doca ou já foi liberada. Antes disso não há saída a conferir.
const DEPARTING = ['loading', 'completed'];
function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Regra única de reserva da P8, reutilizada por /containers/suggestions.
// accept/change sem desfecho reservam; alocação de entrega concluída segue reservada na sessão.
function reservedResources(records, sessionId) {
  return new Set(records.filter(r => r.sessionId === sessionId && ['accept','change'].includes(r.action) &&
    (!r.outcome || (r.subject.startsWith('delivery:') && r.outcome === 'completed'))).map(r => r.selected));
}

// Previsão P7 lida no servidor no mesmo instante síncrono do snapshot: docas com alerta de antecedência
// do SLA-2 aberto e ainda não vencido. Risco de outra sessão ou de outro tick é descartado.
function serverForecast(state, risk) {
  if (!risk || risk.sessionId !== state.sessionId || risk.tick !== state.tick) return null;
  const atRiskGateIds = [...new Set((risk.alerts?.open ?? []).filter(a => a.cause === FORECAST_CAUSE &&
    a.status === 'open' && Number.isFinite(a.forecast?.predictedBreachTick) && a.forecast.predictedBreachTick >= state.tick)
    .map(a => a.gateId))].sort();
  return { sessionId: state.sessionId, revision: state.revision, tick: state.tick, atRiskGateIds };
}

function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

// O risco atual das docas vem de classifyRisk (riskService) pelo snapshot operacional.
// A previsão opcional pertence ao servidor e só é válida para o mesmo snapshot.
function buildRecommendations(state, suspension, records = [], forecast = null, data = source) {
  const audit = validateOperationalData(data);
  const current = records.filter(r => r.sessionId === state.sessionId);
  const reserved = reservedResources(records, state.sessionId);
  const blocked = !audit.validSource ? 'Fonte operacional inválida.' :
    suspension.active ? 'Recomendações suspensas por cenário extremo.' :
    state.source.status !== 'healthy' ? 'Fonte operacional indisponível ou pausada.' : null;
  const validForecast = forecast?.sessionId === state.sessionId && forecast.revision === state.revision ? forecast : null;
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
    const emptyReason = options.length ? 'Alternativas viáveis já reservadas ou descartadas nesta sessão.' : reason;
    groups.push({ id, label, inputs, options: choices, version, reason: blocked || (choices.length ? null : emptyReason) });
  }

  // Conferência pré-saída: só para carga na doca/liberada ou alocação aceita na P8 sem confirmação.
  const pendingAllocations = current.filter(r => r.subject.startsWith('delivery:') && ['accept','change'].includes(r.action) && !r.outcome);
  for (const c of state.containers) {
    const d = deliveries.get(c.deliveryId);
    if (!DEPARTING.includes(d?.status)) continue;
    const manifest = validItems.get(c.deliveryId);
    const cargo = containers.find(e => e.id === c.containerId)?.record;
    if (!manifest || !cargo || !c.eligibleForRecommendation) {
      warnings.push(c.containerId + ': conferência indisponível com a carga ' + (d.status === 'loading' ? 'na doca' : 'liberada') +
        '; revisar os dados antes da saída.');
    } else if (cargo.brgew < manifest.lfimg) {
      warnings.push(c.containerId + ': possível carga incompleta. Peso bruto da mercadoria (' + cargo.brgew +
        ' t) abaixo da quantidade prevista para a entrega (' + manifest.lfimg + ' t). Conferir antes da saída.');
    } else if (d.status === 'loading') {
      // Peso suficiente, mas a etapa de carregamento ainda não terminou. O texto não usa "possível carga incompleta"
      // para não cair no alerta vermelho da tela: é conferência pendente, não divergência de peso.
      warnings.push(c.containerId + ': carregamento da entrega ' + d.deliveryId + ' em andamento; etapa incompleta. Conferir antes da saída.');
    }
  }
  for (const r of pendingAllocations) {
    warnings.push(r.selected + ': alocação aceita para ' + r.subject.slice(9) + ', sem confirmação de carregamento. Conferir antes da saída.');
  }

  // Política conservadora do MVP: mesmo material (matnr) e mesma unidade (werks), capacidade útil, local válido,
  // estado anterior ao carregamento e aprovação P2. Entrega sem candidato informa o filtro que eliminou cada contêiner.
  for (const entry of items.filter(e => !assigned.has(e.id))) {
    const item = validItems.get(entry.id);
    const status = deliveries.get(entry.id)?.status;
    const options = [];
    let reason;
    if (!item) reason = 'Dados da entrega em quarentena (P2).';
    else if (!AVAILABLE.includes(status)) reason = 'Entrega em ' + (status ?? 'estado desconhecido') + '; alocação só antes do carregamento.';
    else if (!parameters.warehouseGrid[item.lgort]) reason = 'Local da entrega (' + item.lgort + ') fora do grid do armazém.';
    else {
      const rejected = { quarantine:0, status:0, unit:0, material:0, location:0, capacity:0 };
      let bestFree = null;
      for (const c of containers) {
        const unit = c.record;
        const loaded = validItems.get(unit?.vbeln_delivery);
        const op = operationalContainers.get(c.id);
        if (!canUse(c,'recommendation') || !loaded || !op?.eligibleForRecommendation) { rejected.quarantine++; continue; }
        if (!AVAILABLE.includes(op.status)) { rejected.status++; continue; }
        if (loaded.werks !== item.werks) { rejected.unit++; continue; }
        if (loaded.matnr !== item.matnr) { rejected.material++; continue; }
        const from = parameters.warehouseGrid[item.lgort], to = parameters.warehouseGrid[loaded.lgort];
        if (!to) { rejected.location++; continue; }
        const free = parameters.containerCapacityTon[unit.vhilm] - unit.brgew;
        if (!Number.isFinite(free) || free < item.lfimg) {
          rejected.capacity++;
          if (Number.isFinite(free)) bestFree = Math.max(bestFree ?? free, free);
          continue;
        }
        const distance = Math.hypot(from.x-to.x, from.y-to.y);
        options.push({ resource:c.id, distance,
          reason: free.toFixed(1) + ' t livres; mesmo material e unidade; deslocamento de ' + distance.toFixed(1) + ' unidades.' });
      }
      const parts = [];
      if (rejected.capacity) parts.push(plural(rejected.capacity,'sem capacidade útil','sem capacidade útil') +
        (bestFree !== null ? ' (maior folga ' + Math.max(0, bestFree).toFixed(1) + ' t)' : ''));
      if (rejected.material) parts.push(plural(rejected.material,'de outro material','de outro material'));
      if (rejected.unit) parts.push(plural(rejected.unit,'de outra unidade','de outra unidade'));
      if (rejected.status) parts.push(plural(rejected.status,'já em carregamento ou concluído','já em carregamento ou concluídos'));
      if (rejected.location) parts.push(plural(rejected.location,'com local fora do grid','com local fora do grid'));
      if (rejected.quarantine) parts.push(plural(rejected.quarantine,'em quarentena P2','em quarentena P2'));
      reason = 'Nenhum contêiner viável para ' + item.lfimg + ' t em ' + item.werks + ': ' +
        (parts.length ? parts.join('; ') : 'nenhum contêiner cadastrado') + '.';
    }
    options.sort((a,b) => a.distance-b.distance || a.resource.localeCompare(b.resource));
    offer('delivery:'+entry.id, 'Alocação da entrega '+entry.id, item ? {weight:item.lfimg, material:item.matnr, unit:item.werks, location:item.lgort} : {}, options, reason);
  }

  for (const visit of state.visits.filter(v => v.status === 'queued')) {
    const origin = state.gates.find(g => g.gateId === visit.gateId);
    if (!origin || !validItems.has(visit.deliveryId) || !layout[origin.gateId]) continue;
    if (containers.some(c => c.record?.vbeln_delivery === visit.deliveryId && !canUse(c,'recommendation'))) continue;
    const predicted = Boolean(validForecast?.atRiskGateIds?.includes(origin.gateId));
    if (origin.riskLevel === 'low' && !predicted) continue;
    const occupancy = g => g.queueSize + Number(g.loadingDeliveryId !== null);
    const options = state.gates.filter(g => g.gateId !== origin.gateId && layout[g.gateId] &&
      g.status === 'available' && g.loadingDeliveryId === null && g.riskLevel === 'low' && occupancy(g) < occupancy(origin))
      .map(g => {
        const distance = Math.hypot(layout[g.gateId][0]-layout[origin.gateId][0],layout[g.gateId][1]-layout[origin.gateId][1]);
        return {resource:g.gateId, occupancy:occupancy(g), distance, reason:'Doca disponível; fila de '+g.queueSize+'; deslocamento simulado de '+distance+' unidades.'};
      }).sort((a,b) => a.occupancy-b.occupancy || a.distance-b.distance || a.resource.localeCompare(b.resource));
    offer('visit:'+visit.visitId, 'Redirecionar '+visit.visitId+' de '+origin.gateId, {delivery:visit.deliveryId,origin:origin.gateId,risk:origin.riskLevel,forecast:predicted},options,'Sem doca livre com menor ocupação e risco baixo.');
  }
  return {sessionId:state.sessionId,strategy:STRATEGY,confidence:'Regra determinística; probabilidade não calibrada.',blocked,
    forecast: validForecast ? {available:true, revision:validForecast.revision, atRiskGateIds:validForecast.atRiskGateIds} : {available:false},
    groups,warnings};
}

// Caminho de produção (GET/POST /recommendations). Sem previsão confiável a P8 segue só com o risco P4.
function createRecommendationEvaluator({
  getState = getOperationalState,
  getSuspension = getRecommendationSuspension,
  getRisk = getRiskState,
  getForecast = state => serverForecast(state, getRisk()),
  data = source,
} = {}) {
  return records => {
    const state = getState();
    let forecast = null;
    try { forecast = getForecast(state); } catch { forecast = null; }
    return buildRecommendations(state, getSuspension(), records, forecast, data);
  };
}
const recommendations = createRecommendationEvaluator();
module.exports = { buildRecommendations, recommendations, createRecommendationEvaluator, serverForecast, reservedResources };
