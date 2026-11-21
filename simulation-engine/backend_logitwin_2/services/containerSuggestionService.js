const data = require('../data/data.json');
const { parameters: { containerCapacityTon, warehouseGrid } } = require('./operationalParametersService');
const { CONTRACT_VERSION, isText, isFiniteNumber } = require('../validation/primitives');
const { validateOperationalData, canUse } = require('../validation/operational');

const NO_SUSPENSION = Object.freeze({ active: false, causes: [], episodeId: null, humanDecision: null });

// Carregado sob demanda: evita acoplar o import deste serviço ao motor de simulação.
// Histórico da P8 corrompido ou ilegível não derruba o endpoint legado: segue sem considerar reservas.
function p8Reservations() {
  try {
    return require('./recommendationDecisions').currentReservations();
  } catch (error) {
    console.warn('[containers] histórico da P8 indisponível; sugestões sem considerar reservas:', error.message);
    return new Set();
  }
}

function getContainerSuggestions(source = data, { suspension = NO_SUSPENSION, reserved = p8Reservations() } = {}) {
  const audit = validateOperationalData(source);
  const { lips_items: deliveries, vekp_units: containers } = audit.entries;
  // Quarentena impede novos candidatos, mas não desfaz uma associação da fonte.
  // Recolocar essas entregas como pendentes implicaria realocação não autorizada.
  const assigned = new Set(containers.map(e => e.record?.vbeln_delivery).filter(isText));
  const pending = deliveries.filter(e => !assigned.has(e.id));
  const usableContainers = containers.filter(e => canUse(e, 'recommendation'));
  // P8: contêiner reservado na sessão atual não volta a ser sugerido aqui.
  const freeContainers = usableContainers.filter(e => !reserved.has(e.id));
  const deliveryById = new Map(deliveries.map(e => [e.id, e.record]));
  const suggestions = audit.validSource ? pending.map(entry => {
    const item = entry.record ?? {};
    const blocked = !canUse(entry, 'recommendation');
    // P6: em cenário extremo nenhuma sugestão automática é gerada; a decisão passa a ser humana.
    const suspended = suspension.active && !blocked;
    const ranked = blocked || suspended ? [] : freeContainers.flatMap(({ record: container }) => {
      const remaining = containerCapacityTon[container.vhilm] - container.brgew;
      if (remaining < item.lfimg) return [];
      const location = deliveryById.get(container.vbeln_delivery).lgort;
      const a = warehouseGrid[location]; const b = warehouseGrid[item.lgort];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      return [{ containerId: container.exidv, type: container.vhilm, currentLocation: location,
        remainingCapacity: Number(remaining.toFixed(2)), distanceUnits: Number(distance.toFixed(1)),
        fits: true, score: Number(distance.toFixed(2)) }];
    }).sort((a, b) => a.score - b.score || a.containerId.localeCompare(b.containerId)).slice(0, 3);
    const status = blocked ? 'blocked_invalid_data' : suspended ? 'suspended_extreme_scenario' : ranked.length ? 'recommended' :
      freeContainers.length ? 'no_capacity' : 'no_valid_containers';
    const reasons = {
      blocked_invalid_data: 'Dados da entrega precisam de correção antes do cálculo.',
      suspended_extreme_scenario: 'Cenário extremo em andamento: sugestão suspensa até a decisão da coordenação.',
      no_capacity: 'Nenhum contêiner válido comporta o peso desta entrega.',
      no_valid_containers: 'Nenhum contêiner válido está disponível para o cálculo.',
      recommended: null,
    };
    const reason = status === 'no_valid_containers' && usableContainers.length
      ? 'Os contêineres válidos estão reservados por decisões da P8 nesta sessão.' : reasons[status];
    return { delivery: { id: entry.id, sourceIndex: entry.index,
      orderId: isText(item.vgbel_order) ? item.vgbel_order : null,
      material: isText(item.matnr) ? item.matnr : null,
      weight: isFiniteNumber(item.lfimg) ? item.lfimg : null,
      weightUnit: isText(item.meins) ? item.meins : null,
      location: isText(item.lgort) ? item.lgort : null },
      candidates: ranked, bestMatch: ranked[0] ?? null, status, reason, issues: entry.issues };
  }) : [];
  return { contractVersion: CONTRACT_VERSION, generatedAt: new Date().toISOString(),
    status: audit.validSource ? 'available' : 'invalid_source',
    totalPendingDeliveries: pending.length, totalActiveContainers: containers.length,
    totalEligibleContainers: usableContainers.length, reservedContainers: [...reserved].filter(id => usableContainers.some(e => e.id === id)).sort(),
    issues: audit.issues,
    recommendationSuspension: suspension, suggestions };
}
module.exports = { getContainerSuggestions };
