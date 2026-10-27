const router = require('express').Router();
const { getOperationalState } = require('../services/operationalStateService');
router.get('/state', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(getOperationalState(req.query));
});
module.exports = router;
