const { CONTRACT_VERSION, isObject, isText, isFiniteNumber } = require('../validation/primitives');

function validateParameters(input) {
  const fail = field => { throw new Error(`Parâmetros operacionais inválidos: ${field}`); };
  if (!isObject(input) || input.contractVersion !== CONTRACT_VERSION) fail('contractVersion');
  const handling = input.handlingTime;
  if (!isObject(handling) || !isFiniteNumber(handling.baseMinutes) || handling.baseMinutes < 0 ||
      !isFiniteNumber(handling.minutesPerTon) || handling.minutesPerTon <= 0 || handling.weightUnit !== 'TO') fail('handlingTime');
  for (const field of ['gateIds', 'unitIds']) {
    const ids = input[field];
    if (!Array.isArray(ids) || !ids.length || !ids.every(isText) || new Set(ids).size !== ids.length) fail(field);
  }
  if (!isObject(input.containerCapacityTon) || !Object.keys(input.containerCapacityTon).length ||
      !Object.values(input.containerCapacityTon).every(v => isFiniteNumber(v) && v > 0)) fail('containerCapacityTon');
  // Reserva margem para subtração, hipotenusa e arredondamento da distância.
  const safeCoordinate = value => isFiniteNumber(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER / 4;
  if (!isObject(input.warehouseGrid) || !Object.keys(input.warehouseGrid).length ||
      !Object.values(input.warehouseGrid).every(p => isObject(p) && safeCoordinate(p.x) && safeCoordinate(p.y))) fail('warehouseGrid');
  return input;
}
function freezeDeep(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freezeDeep); Object.freeze(value); }
  return value;
}
const parameters = freezeDeep(validateParameters(require('../config/operationalParameters.json')));
module.exports = { parameters, validateParameters, freezeDeep };
