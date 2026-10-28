const router = require('express').Router();
const { queryDataIssues, recordIssueAction } = require('../services/dataIssueService');

router.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(queryDataIssues(req.query));
});
router.post('/:issueId/actions', (req, res) => {
  res.set('Cache-Control', 'no-store');
  // MVP local: impede escrita por páginas de outras origens. Não substitui autenticação.
  const origin = req.get('origin');
  if (origin && !['http://localhost:3000', 'http://127.0.0.1:3000'].includes(origin)) {
    return res.status(403).json({ error: 'Origem não autorizada.' });
  }
  res.json(recordIssueAction(req.params.issueId, req.body));
});
module.exports = router;
