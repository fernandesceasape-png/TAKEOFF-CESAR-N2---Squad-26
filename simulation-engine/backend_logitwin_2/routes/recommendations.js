const express = require('express');
const {createWorkflow} = require('../services/recommendationDecisions');
const origins = new Set(['http://localhost:3000','http://127.0.0.1:3000']);

// A fábrica permite montar as mesmas rotas e proteções com outro workflow (testes com dados em memória).
function createRecommendationsRouter({workflow = createWorkflow()} = {}) {
  const router = express.Router();
  router.use((req,res,next) => {
    res.set('Cache-Control','no-store');
    if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        !['localhost','127.0.0.1','[::1]'].includes(req.hostname) ||
        (req.get('Origin') && !origins.has(req.get('Origin')))) return res.sendStatus(403);
    if (req.method === 'POST' && !req.is('application/json')) return res.sendStatus(415);
    next();
  });
  router.get('/', (_req,res) => res.json(workflow.list()));
  router.post('/decisions',(req,res) => res.status(201).json(workflow.decide(req.body)));
  router.post('/decisions/:id/outcome',(req,res) => res.json(workflow.recordOutcome(req.params.id,req.body?.outcome)));
  return router;
}

module.exports = createRecommendationsRouter();
module.exports.createRecommendationsRouter = createRecommendationsRouter;
