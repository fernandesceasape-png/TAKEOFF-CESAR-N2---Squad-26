const router = require('express').Router();
const { queryDataIssues } = require('../services/dataIssueService');

router.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(queryDataIssues(req.query));
});
module.exports = router;
