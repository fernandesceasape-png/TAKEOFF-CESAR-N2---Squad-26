const { parameters } = require('../services/operationalParametersService');
const { CONTRACT_VERSION, isObject, isText, isFiniteNumber, isTimestamp } = require('./primitives');
const EVENT_TYPES = Object.freeze({
  RESET: 'simulation.reset', ARRIVAL: 'gate.arrival', LOADING_STARTED: 'gate.loading_started',
  LOADING_FINISHED: 'gate.loading_finished', GATE_UNAVAILABLE: 'gate.unavailable',
  GATE_RESTORED: 'gate.restored', QUEUE_SURGE: 'queue.surge',
});
function validateEvent(event) {
  const errors = [];
  const check = (condition, field, reason) => { if (!condition) errors.push({ field, reason }); };
  if (!isObject(event)) return [{ field: '', reason: 'Evento deve ser um objeto.' }];
  check(event.contractVersion === CONTRACT_VERSION, 'contractVersion', 'Versão não suportada.');
  check(Object.values(EVENT_TYPES).includes(event.eventType), 'eventType', 'Tipo de evento desconhecido.');
  check(Number.isSafeInteger(event.sequence) && event.sequence > 0, 'sequence', 'Sequência deve ser um inteiro positivo.');
  check(event.eventId === `EVT-${String(event.sequence).padStart(6, '0')}`, 'eventId', 'ID incompatível com a sequência.');
  for (const field of ['occurredAt', 'emittedAt']) check(isTimestamp(event[field]), field, 'Timestamp deve ser ISO UTC válido com milissegundos.');
  check(['normal', 'stress'].includes(event.scenario), 'scenario', 'Cenário desconhecido.');
  const reset = event.eventType === EVENT_TYPES.RESET;
  const cargo = [EVENT_TYPES.ARRIVAL, EVENT_TYPES.LOADING_STARTED, EVENT_TYPES.LOADING_FINISHED].includes(event.eventType);
  check(reset ? event.gateId === null : parameters.gateIds.includes(event.gateId), 'gateId', 'Gate inválido para este tipo de evento.');
  for (const field of ['queueSize', 'riskScore']) check(reset ? event[field] === null : Number.isSafeInteger(event[field]) && event[field] >= 0, field, 'Inteiro não negativo; nulo apenas no reset.');
  check(reset ? event.riskLevel === null : ['low', 'medium', 'high'].includes(event.riskLevel), 'riskLevel', 'Nível de risco inválido.');
  for (const field of ['visitId', 'unitId', 'orderId', 'deliveryId', 'material']) check(cargo ? isText(event[field]) : event[field] === null, field, 'Campo obrigatório na carga e nulo nos eventos sem carga.');
  check(cargo ? event.containerId === null || isText(event.containerId) : event.containerId === null, 'containerId', 'Contêiner deve ser um identificador ou nulo.');
  check(cargo ? isFiniteNumber(event.weight) && event.weight > 0 : event.weight === null, 'weight', 'Peso positivo somente nos eventos de carga.');
  check(cargo ? event.weightUnit === 'TO' : event.weightUnit === null, 'weightUnit', 'Peso em TO somente nos eventos de carga.');
  check(cargo ? Number.isSafeInteger(event.waitMinutes) && event.waitMinutes >= 0 : event.waitMinutes === null, 'waitMinutes', 'Espera em minutos simulados, nula sem carga.');
  if (cargo) check(parameters.unitIds.includes(event.unitId), 'unitId', 'Unidade não cadastrada.');
  const detailField = reset ? 'seed' : event.eventType === EVENT_TYPES.GATE_UNAVAILABLE ? 'durationTicks' : event.eventType === EVENT_TYPES.QUEUE_SURGE ? 'injectedCount' : null;
  if (detailField) {
    const value = event.details?.[detailField];
    check(isObject(event.details) && Number.isSafeInteger(value) && value >= (reset ? 0 : 1), 'details', 'Detalhes obrigatórios ausentes ou inválidos.');
  } else check(event.details === null, 'details', 'Este evento não possui detalhes.');
  return errors;
}
module.exports = { EVENT_TYPES, validateEvent };
