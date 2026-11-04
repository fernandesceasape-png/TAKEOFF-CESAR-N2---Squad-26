const router = require('express').Router();
const { GATE_IDS, httpError } = require('../services/simulationService');
const { getRiskState, recordHumanDecision } = require('../services/riskMonitorService');
const { KINDS, MAX_RECORDS, queryRecords, getComparison } = require('../services/riskDecisionLogService');

function parseDecisionFilters({ kind, gateId, sessionId, limit }) {
  const errors = [];
  if (kind !== undefined && !KINDS.includes(kind)) errors.push(`kind deve ser um de: ${KINDS.join(', ')}`);
  if (gateId !== undefined && !GATE_IDS.includes(gateId)) errors.push(`gateId deve ser um de: ${GATE_IDS.join(', ')}`);
  if (sessionId !== undefined && typeof sessionId !== 'string') errors.push('sessionId deve ser um texto');
  const parsedLimit = limit === undefined ? 100 : Number(limit);
  if (limit !== undefined && (typeof limit !== 'string' || limit.trim() === '' || !Number.isInteger(parsedLimit)
    || parsedLimit < 1 || parsedLimit > MAX_RECORDS)) errors.push(`limit deve ser um inteiro entre 1 e ${MAX_RECORDS}`);
  if (errors.length > 0) throw httpError(400, 'Parâmetro inválido', errors);
  return { kind, gateId, sessionId, limit: parsedLimit };
}

router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

router.get('/state', (req, res) => {
  res.json(getRiskState());
});

router.get('/decisions', (req, res) => {
  res.json(queryRecords(parseDecisionFilters(req.query)));
});

router.get('/comparison', (req, res) => {
  const { sessionId } = req.query;
  if (sessionId !== undefined && typeof sessionId !== 'string') {
    throw httpError(400, 'Parâmetro inválido', ['sessionId deve ser um texto']);
  }
  res.json(getComparison({ sessionId }));
});

router.post('/extreme-episodes/:episodeId/decision', (req, res) => {
  res.status(201).json(recordHumanDecision(req.params.episodeId, req.body));
});

module.exports = router;
