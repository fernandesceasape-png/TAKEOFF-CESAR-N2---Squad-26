const { parameters } = require('./operationalParametersService');
const { isObject, isFiniteNumber } = require('../validation/primitives');

function calculateHandlingTime(weight, weightUnit, settings = parameters.handlingTime) {
  if (!isFiniteNumber(weight) || weight <= 0 || weightUnit !== 'TO') {
    throw new Error('Tempo indisponível: o peso deve ser positivo e estar em toneladas (TO).');
  }
  if (!isObject(settings) || settings.weightUnit !== 'TO' ||
      !isFiniteNumber(settings.baseMinutes) || settings.baseMinutes < 0 ||
      !isFiniteNumber(settings.minutesPerTon) || settings.minutesPerTon <= 0) {
    throw new Error('Parâmetros inválidos para o tempo de descarga.');
  }
  const minutes = settings.baseMinutes + settings.minutesPerTon * weight;
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > Number.MAX_SAFE_INTEGER) throw new Error('Tempo calculado fora da faixa numérica segura.');
  return minutes;
}
function calculateHandlingTicks(weight, weightUnit, tickMinutes) {
  if (!Number.isInteger(tickMinutes) || tickMinutes < 1 || tickMinutes > 60) throw new Error('tickMinutes deve ser um inteiro entre 1 e 60.');
  return Math.max(1, Math.ceil(calculateHandlingTime(weight, weightUnit) / tickMinutes));
}
module.exports = { calculateHandlingTime, calculateHandlingTicks };
