const { validateOperationalData, publicReport } = require('../validation/operational');
const sources = [
  ['data/data.json', require('../data/data.json')],
  ['data-samples/logitwin_sample_data.json', require('../../../data-samples/logitwin_sample_data.json')],
];
const reports = sources.map(([name, source]) => publicReport(validateOperationalData(source, name)));
console.log(JSON.stringify(reports, null, 2));
// Não altera as amostras. Inconsistências conhecidas também precisam ser sinalizadas.
if (reports.some(report => report.status !== 'valid')) process.exitCode = 1;
