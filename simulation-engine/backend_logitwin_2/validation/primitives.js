const CONTRACT_VERSION = '1.0.0';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim().length > 0;
const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);
function isDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
function isTimestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function missingCode(value) {
  if (value === undefined) return 'MISSING_VALUE';
  if (value === null) return 'NULL_VALUE';
  if (typeof value === 'string' && !value.trim()) return 'EMPTY_VALUE';
  return null;
}
module.exports = { CONTRACT_VERSION, isObject, isText, isFiniteNumber, isDate, isTimestamp, missingCode };
