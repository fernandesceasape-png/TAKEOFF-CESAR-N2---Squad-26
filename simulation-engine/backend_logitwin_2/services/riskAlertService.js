const { parameters } = require('./riskParametersService');

// P6: persistência mínima do pico e um único alerta aberto por gate + causa
// (limites-alertas.md, seção 1). Depende só das leituras recebidas, não do relógio.
const PREDICTIVE_CAUSES = Object.freeze(['wait', 'queue', 'stay']);
// P7: alerta de antecedência do SLA-2. Abre quando a previsão indica estouro em até
// `forecast.alertAtMinutesToBreach` minutos, com a mesma persistência dos outros alertas.
const FORECAST_CAUSE = 'sla2_forecast';
const LEVEL_ORDER = Object.freeze({ low: 0, medium: 1, high: 2 });
const MAX_CLOSED_ALERTS = 200;
// Um estouro de permanência (SLA-2) só é desfecho do alerta de permanência.
// Espera e fila pertencem ao SLA-1, então um estouro de qualquer um dos dois confirma os alertas do SLA-1.
const BREACH_CAUSES = Object.freeze({
  wait: Object.freeze(['wait', 'queue']),
  queue: Object.freeze(['wait', 'queue']),
  stay: Object.freeze(['stay', FORECAST_CAUSE]),
});

function alertCausesForBreach(kind) {
  return BREACH_CAUSES[kind] ?? [];
}

function requiredTicks(tickMinutes, params = parameters) {
  return Math.max(params.persistence.minTicks, Math.ceil(params.persistence.minMinutes / tickMinutes));
}

function createAlertTracker({ params = parameters, onChange = () => {} } = {}) {
  const tracks = new Map();
  const closed = [];
  let sequence = 0;

  const trackFor = (gateId, cause) => {
    const key = `${gateId}:${cause}`;
    if (!tracks.has(key)) tracks.set(key, { activeStreak: 0, highStreak: 0, clearStreak: 0, alert: null });
    return tracks.get(key);
  };

  function open(track, { gateId, cause, level, tick, confidence, trigger, forecast = null }) {
    sequence += 1;
    track.alert = {
      alertId: `ALR-${String(sequence).padStart(6, '0')}`,
      gateId, cause, level, trigger, status: 'open', confidence,
      openedAtTick: tick, escalatedAtTick: null, closedAtTick: null,
      // Eventos críticos são fatos observados; só o alerta preditivo entra na taxa de falso positivo.
      outcome: trigger === 'persistence' ? 'pending' : 'not_applicable',
      // Só no alerta de antecedência: o horário previsto na abertura, que define o falso positivo.
      ...(forecast && { forecast }),
      humanResponse: { status: 'none', entries: [] },
    };
    onChange('opened', structuredClone(track.alert));
  }

  function escalate(track, tick) {
    track.alert.level = 'high';
    track.alert.escalatedAtTick = tick;
    onChange('escalated', structuredClone(track.alert));
  }

  function close(track, tick) {
    const { alert } = track;
    alert.status = 'closed';
    alert.closedAtTick = tick;
    track.alert = null;
    closed.push(alert);
    if (closed.length > MAX_CLOSED_ALERTS) closed.shift();
    onChange('closed', structuredClone(alert));
  }

  function observeCause(gateId, cause, factor, assessment, tick, required, forecast = null) {
    const track = trackFor(gateId, cause);
    const level = factor?.level ?? 'low';
    if (level === 'low') {
      track.activeStreak = 0;
      track.highStreak = 0;
      if (track.alert) {
        track.clearStreak += 1;
        // A mesma persistência para fechar: uma leitura isolada não fecha e reabre o alerta.
        if (track.clearStreak >= required) close(track, tick);
      }
      return;
    }
    track.clearStreak = 0;
    track.activeStreak += 1;
    track.highStreak = level === 'high' ? track.highStreak + 1 : 0;
    const sustainedLevel = track.highStreak >= required ? 'high' : 'medium';
    if (!track.alert && track.activeStreak >= required) {
      open(track, { gateId, cause, level: sustainedLevel, tick, confidence: assessment.confidence.value, trigger: 'persistence', forecast });
    } else if (track.alert && sustainedLevel === 'high' && track.alert.level !== 'high') {
      escalate(track, tick);
    }
  }

  function resetStreaks(track) {
    track.activeStreak = 0;
    track.highStreak = 0;
    track.clearStreak = 0;
  }

  // Previsão dentro do gatilho conta como leitura "alta"; fora dele, ou indisponível, como baixa.
  function observeForecast(gateId, assessment, tick, required, suspended) {
    const track = trackFor(gateId, FORECAST_CAUSE);
    const prediction = assessment.prediction;
    const due = prediction?.breachPredicted === true && Number.isFinite(prediction.minutesToBreach)
      && prediction.minutesToBreach <= params.forecast.alertAtMinutesToBreach;
    // Cenário extremo fica fora do modelo: não abre alerta novo de antecedência, mas o já aberto segue.
    if (suspended && !track.alert) {
      resetStreaks(track);
      return;
    }
    const forecast = due ? {
      minutesToBreach: prediction.minutesToBreach,
      predictedBreachTick: prediction.predictedBreachTick,
      leadWindow: prediction.leadWindow,
      visitsAtRisk: prediction.visitsAtRisk,
    } : null;
    observeCause(gateId, FORECAST_CAUSE, { level: due ? 'high' : 'low' }, assessment, tick, required, forecast);
  }

  // Uma leitura por tick. Sem avaliação confiável o alerta automático fica retido e a contagem recomeça.
  function observe(gateId, assessment, tick, tickMinutes, { forecastSuspended = false } = {}) {
    const required = requiredTicks(tickMinutes, params);
    const downTrack = trackFor(gateId, 'gate_unavailable');
    if (downTrack.alert && assessment.factors && assessment.factors.gate_unavailable === null) close(downTrack, tick);

    if (!assessment.alertAllowed) {
      for (const cause of [...PREDICTIVE_CAUSES, FORECAST_CAUSE]) resetStreaks(trackFor(gateId, cause));
      return;
    }
    for (const cause of PREDICTIVE_CAUSES) {
      observeCause(gateId, cause, assessment.factors[cause], assessment, tick, required);
    }
    observeForecast(gateId, assessment, tick, required, forecastSuspended);
  }

  // queue.surge e gate.unavailable alertam na hora: não são picos a confirmar.
  function raiseCritical(gateId, cause, assessment, tick) {
    const level = assessment.factors?.[cause]?.level ?? 'low';
    if (level === 'low') return;
    const track = trackFor(gateId, cause);
    track.clearStreak = 0;
    if (!track.alert) {
      // A confiança qualifica previsões; aqui o fato já foi observado.
      open(track, { gateId, cause, level, tick, confidence: null, trigger: 'critical_event' });
    } else if (LEVEL_ORDER[level] > LEVEL_ORDER[track.alert.level]) {
      escalate(track, tick);
    }
  }

  const openAlerts = () => [...tracks.values()].filter(track => track.alert).map(track => track.alert);

  return {
    observe,
    raiseCritical,
    openAlerts: () => openAlerts().map(alert => structuredClone(alert)),
    closedAlerts: () => closed.map(alert => structuredClone(alert)),
    // Referências internas: o monitor anota o desfecho do alerta depois de comparar com o SLA.
    trackedAlerts: () => [...openAlerts(), ...closed],
  };
}

// Tick limite para o alerta virar falso positivo: o estouro previsto (alerta de previsão) ou o
// fechamento (demais, P6). Alerta de previsão sem `forecast` (estado antigo ou incompleto) não tem
// prazo e fica pendente, em vez de derrubar o tick.
function settlementDeadlineTick(alert) {
  return alert.cause === FORECAST_CAUSE ? (alert.forecast?.predictedBreachTick ?? null) : alert.closedAtTick;
}

module.exports = { PREDICTIVE_CAUSES, FORECAST_CAUSE, alertCausesForBreach, requiredTicks, createAlertTracker, settlementDeadlineTick };
