const { CONTRACT_VERSION, isObject, isText, isFiniteNumber } = require('../validation/primitives');
const { freezeDeep } = require('./operationalParametersService');

const isPositive = value => isFiniteNumber(value) && value > 0;
const isPositiveInteger = value => Number.isSafeInteger(value) && value > 0;
const isShare = value => isFiniteNumber(value) && value >= 0 && value <= 1;

function validateRiskParameters(input) {
  const fail = field => { throw new Error(`Parâmetros de risco inválidos: ${field}`); };
  if (!isObject(input) || input.contractVersion !== CONTRACT_VERSION) fail('contractVersion');
  if (!isText(input.parametersVersion)) fail('parametersVersion');
  if (!isPositive(input.stayLimitMinutes)) fail('stayLimitMinutes');

  const { persistence, confidence, minimumData, extreme, adapter, forecast, evaluation } = input;
  // Um tick isolado nunca confirma um pico: a persistência exige ao menos duas leituras.
  if (!isObject(persistence) || !isPositive(persistence.minMinutes) ||
      !Number.isSafeInteger(persistence.minTicks) || persistence.minTicks < 2) fail('persistence');

  if (!isObject(confidence) || !isShare(confidence.highThreshold) || !isShare(confidence.minimumThreshold) ||
      confidence.minimumThreshold >= confidence.highThreshold) fail('confidence');
  const { penalties } = confidence;
  if (!isObject(penalties) || !['insufficientHistory', 'staleTelemetry', 'missingData', 'fallbackStrategy']
    .every(key => isShare(penalties[key]))) fail('confidence.penalties');
  // limites-alertas.md, seção 4: sem histórico mínimo a confiança fica abaixo da faixa alta.
  if (1 - penalties.insufficientHistory >= confidence.highThreshold) fail('confidence.penalties.insufficientHistory');

  if (!isObject(minimumData) || !isPositiveInteger(minimumData.completedVisitsPerGate) ||
      !isPositiveInteger(minimumData.queueSamplesPerGate)) fail('minimumData');
  if (!isObject(extreme) || !isPositive(extreme.queueStdDevs) || !isPositiveInteger(extreme.unavailableGates) ||
      !isPositive(extreme.telemetryLossMinutes)) fail('extreme');
  if (!isObject(adapter) || !isPositiveInteger(adapter.timeoutMs)) fail('adapter');

  if (!isObject(evaluation) || !isPositive(evaluation.falsePositiveGraceMinutes) ||
      !isPositive(evaluation.falseNegativeMinLeadMinutes) || !isObject(evaluation.targets)) fail('evaluation');
  const { targets } = evaluation;
  if (!isShare(targets.maxFalsePositiveRate) || !isShare(targets.maxFalseNegativeRate) ||
      !isPositive(targets.minLeadMinutes) || !isPositive(targets.maxLeadMinutes) ||
      targets.minLeadMinutes > targets.maxLeadMinutes) fail('evaluation.targets');
  // P7: o alerta de antecedência abre quando faltam no máximo estes minutos para o estouro do SLA-2.
  // Somada a persistência (seção 1), a antecedência real precisa continuar dentro da meta.
  if (!isObject(forecast) || !isPositive(forecast.alertAtMinutesToBreach) ||
      forecast.alertAtMinutesToBreach > targets.maxLeadMinutes ||
      forecast.alertAtMinutesToBreach - persistence.minMinutes < targets.minLeadMinutes) fail('forecast');
  return input;
}

const parameters = freezeDeep(validateRiskParameters(require('../config/riskParameters.json')));
module.exports = { parameters, validateRiskParameters };
