const router = require('express').Router();
const data = require('../data/data.json');
const { validateOperationalData, publicReport } = require('../validation/operational');

router.get('/', (req, res) => {
  const report = publicReport(validateOperationalData(data));
  res.status(report.status === 'invalid_source' ? 503 : 200).json(report);
});
module.exports = router;
