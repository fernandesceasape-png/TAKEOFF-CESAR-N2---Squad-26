const { isObject, isTimestamp } = require('./primitives');

const STATUSES = ['open', 'analyzed', 'resolved'];
const text = (value, max) => typeof value === 'string' && value.trim().length > 0
  && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
const correction = value => isObject(value) && text(value.reference, 300) && text(value.description, 2000)
  && Object.keys(value).every(key => ['reference', 'description'].includes(key));

function validateIssueAction(body) {
  const errors = [];
  if (!isObject(body)) return ['O corpo deve ser um objeto JSON.'];
  if (!['analyze', 'resolve', 'reopen'].includes(body.action)) errors.push('Ação deve ser analyze, resolve ou reopen.');
  if (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1) errors.push('Versão da ficha inválida.');
  if (!text(body.author, 120)) errors.push('Informe o responsável (até 120 caracteres).');
  if (!text(body.analysis, 2000)) errors.push('Informe a análise ou motivo (até 2000 caracteres).');
  if (body.action === 'resolve') {
    if (!text(body.resolution, 2000)) errors.push('Informe a resolução (até 2000 caracteres).');
    if (!correction(body.sourceCorrection)) errors.push('Informe referência (até 300 caracteres) e descrição da correção na fonte (até 2000).');
  } else if (body.resolution !== undefined || body.sourceCorrection !== undefined) {
    errors.push('Resolução e correção na fonte pertencem apenas à ação resolve.');
  }
  if (Object.keys(body).some(key => !['action', 'expectedVersion', 'author', 'analysis', 'resolution', 'sourceCorrection'].includes(key))) {
    errors.push('A requisição contém campos não suportados.');
  }
  return errors;
}

function validHistoryEntry(entry) {
  if (!isObject(entry) || !isTimestamp(entry.at) || !STATUSES.includes(entry.fromStatus)
    || !STATUSES.includes(entry.toStatus)) return false;
  const { at, fromStatus, toStatus, ...action } = entry;
  const payload = { ...action, expectedVersion: 1 };
  if (validateIssueAction(payload).length) return false;
  return (action.action === 'analyze' && fromStatus !== 'resolved' && toStatus === 'analyzed')
    || (action.action === 'resolve' && fromStatus !== 'resolved' && toStatus === 'resolved')
    || (action.action === 'reopen' && fromStatus !== 'open' && toStatus === 'open');
}

function validWorkflow(issue) {
  // Compatibilidade exclusivamente com o formato anterior, sempre aberto.
  if (issue.version === undefined && issue.history === undefined) return issue.status === 'open';
  if (!Number.isSafeInteger(issue.version) || issue.version < 1 || !Array.isArray(issue.history)
    || issue.history.some(entry => !validHistoryEntry(entry))) return false;
  let status = 'open';
  for (const entry of issue.history) {
    if (entry.fromStatus !== status) return false;
    status = entry.toStatus;
  }
  return issue.status === status;
}

module.exports = { STATUSES, validateIssueAction, validWorkflow };
