import assert from "node:assert/strict";
import test from "node:test";

const simulation = await import("./simulation.ts").catch(() => ({}));

const snapshot = {
  generatedAt: "2026-10-07T12:00:00.000Z",
  tick: 1,
  running: true,
  gates: [{
    gateId: "GATE_01",
    status: "available",
    unavailableTicksLeft: 0,
    queueSize: 2,
    longestWaitMinutes: 5,
    loadingDeliveryId: null,
    riskLevel: "low",
    riskScore: 33,
  }],
};

const event = (eventType, overrides = {}) => ({
  eventId: "EVT-000002",
  sequence: 2,
  eventType,
  occurredAt: "2026-10-07T12:00:01.000Z",
  emittedAt: "2026-10-07T12:00:01.000Z",
  gateId: "GATE_01",
  queueSize: 8,
  riskLevel: "high",
  riskScore: 133,
  scenario: "stress",
  details: null,
  ...overrides,
});

test('replay crítico antes da primeira consulta não cria avisos antigos; evento ao vivo continua visível', () => {
  const initial = simulation.initialSimulationState();
  const critical = event('queue.surge');
  const replayed = simulation.applySimulationEvent(initial, critical, false);
  assert.equal(replayed.notices.length, 0);
  assert.equal(replayed.lastSequence, 0);
  assert.equal(simulation.hydrateSimulation(replayed, snapshot).notices.length, 0);
  const live = simulation.applySimulationEvent(initial, critical, true);
  assert.equal(live.gates[0].queueSize, 8);
  assert.equal(live.notices.length, 1);
});

test("um pico de fila atualiza a doca e produz um aviso sem recarregar dados", () => {
  const initial = simulation.hydrateSimulation?.(simulation.initialSimulationState?.(), snapshot);
  const updated = simulation.applySimulationEvent?.(initial, event("queue.surge"));

  assert.equal(updated?.gates[0].queueSize, 8);
  assert.equal(updated?.gates[0].riskLevel, "high");
  assert.match(updated?.notices[0].text ?? "", /fila|gargalo/i);
});

test('snapshot adiantado preserva aviso crítico ao vivo sem retroceder docas ou duplicar aviso', () => {
  const current = simulation.hydrateSimulation(simulation.initialSimulationState(), {
    ...snapshot, generatedAt: '2026-10-07T12:00:02.000Z',
    gates: [{ ...snapshot.gates[0], queueSize: 9 }],
  });
  const critical = event('queue.surge');
  const updated = simulation.applySimulationEvent(current, critical, true);
  assert.equal(updated.notices.length, 1);
  assert.equal(updated.gates[0].queueSize, 9);
  const reconciled = simulation.hydrateSimulation(updated, {
    ...snapshot, generatedAt: '2026-10-07T12:00:03.000Z',
  });
  assert.equal(simulation.applySimulationEvent(reconciled, critical, true).notices.length, 1);
  assert.equal(simulation.applySimulationEvent(current, critical).notices.length, 0);
});

test("indisponibilidade e restauração mudam o estado da doca", () => {
  const initial = simulation.hydrateSimulation?.(simulation.initialSimulationState?.(), snapshot);
  const down = simulation.applySimulationEvent?.(initial, event("gate.unavailable", {
    details: { durationTicks: 20 },
  }));
  const restored = simulation.applySimulationEvent?.(down, event("gate.restored", {
    eventId: "EVT-000003", sequence: 3, emittedAt: "2026-10-07T12:00:02.000Z",
    queueSize: 8, riskLevel: "high", riskScore: 133,
  }));

  assert.equal(down?.gates[0].status, "unavailable");
  assert.equal(restored?.gates[0].status, "available");
  assert.match(restored?.notices[0].text ?? "", /voltou|restaurada|disponível/i);
});

test("replay antigo é ignorado e um reset aceita nova sequência", () => {
  const initial = simulation.hydrateSimulation?.(simulation.initialSimulationState?.(), snapshot);
  const stale = simulation.applySimulationEvent?.(initial, event("queue.surge", {
    emittedAt: "2026-10-07T11:59:59.000Z",
  }));
  assert.equal(stale?.gates[0].queueSize, 2);

  const previous = simulation.applySimulationEvent?.(initial, event("queue.surge", { sequence: 200 }));
  const reset = simulation.applySimulationEvent?.(previous, event("simulation.reset", {
    eventId: "EVT-000001", sequence: 1, gateId: null, queueSize: null,
    riskLevel: null, riskScore: null,
  }));
  const afterReset = simulation.hydrateSimulation?.(reset, {
    ...snapshot, generatedAt: "2026-10-07T12:00:02.000Z", gates: snapshot.gates,
  });
  const next = simulation.applySimulationEvent?.(afterReset, event("gate.arrival", {
    sequence: 2, emittedAt: "2026-10-07T12:00:03.000Z", queueSize: 1,
    riskLevel: "low", riskScore: 17,
  }));
  assert.equal(next?.gates[0].queueSize, 1);
});

test("texto de risco aponta a causa dominante usando o SLA configurado", () => {
  const queueRisk = simulation.explainGateRisk?.({
    ...snapshot.gates[0], queueSize: 8, longestWaitMinutes: 10, riskLevel: "high",
  }, { maxQueueSize: 6, slaWaitMinutes: 30 });
  const waitRisk = simulation.explainGateRisk?.({
    ...snapshot.gates[0], queueSize: 2, longestWaitMinutes: 35, riskLevel: "high",
  }, { maxQueueSize: 6, slaWaitMinutes: 30 });

  assert.match(queueRisk ?? "", /fila.*8.*6/i);
  assert.match(waitRisk ?? "", /espera.*35.*30/i);
});

test("cálculo do risco mostra fila e espera e indica a doca parada", () => {
  const config = { maxQueueSize: 6, slaWaitMinutes: 30 };
  const busy = simulation.explainRiskCalculation?.({
    ...snapshot.gates[0], queueSize: 8, longestWaitMinutes: 10,
  }, config);
  assert.equal(busy?.queuePercent, 133);
  assert.equal(busy?.waitPercent, 33);
  assert.equal(busy?.dominant, "queue");
  assert.match(busy?.formula ?? "", /8\/6.*133%.*10\/30.*33%.*133%/);

  const down = simulation.explainRiskCalculation?.({
    ...snapshot.gates[0], status: "unavailable", queueSize: 1, longestWaitMinutes: 0,
  }, config);
  assert.equal(down?.dominant, "dock");
  assert.match(down?.formula ?? "", /doca parada.*70%/);
});

test("resumo da latência compara o pior caso com a meta de 2 s", () => {
  assert.equal(simulation.summarizeAlertLatency?.([]).withinTarget, null);

  const ok = simulation.summarizeAlertLatency?.([
    { eventId: "EVT-1", transportMs: 3, visibleMs: 40 },
    { eventId: "EVT-2", transportMs: 4, visibleMs: 80 },
  ]);
  assert.equal(ok?.worstMs, 80);
  assert.equal(ok?.averageMs, 60);
  assert.equal(ok?.last?.eventId, "EVT-2");
  assert.equal(ok?.withinTarget, true);

  const slow = simulation.summarizeAlertLatency?.([{ eventId: "EVT-3", transportMs: 5, visibleMs: 2000 }]);
  assert.equal(slow?.withinTarget, false);
});
