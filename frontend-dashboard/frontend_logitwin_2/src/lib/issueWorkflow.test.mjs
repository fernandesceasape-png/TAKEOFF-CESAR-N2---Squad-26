import assert from 'node:assert/strict';
import test from 'node:test';
const lib = await import('./issueWorkflow.ts');

const issue = { issueId: 'ISS-123456789012', type: 'OVER_CAPACITY', severity: 'medium',
  entity: { table: 'vekp_units', recordId: 'C1', index: 0, field: 'brgew' },
  origin: { kind: 'source_audit', source: 'data/data.json', eventId: null }, reason: 'Capacidade excedida', details: null,
  impact: { blockedOperations: ['recommendation'], description: 'Bloqueado' },
  firstDetectedAt: '2026-10-28T12:00:00.000Z', lastDetectedAt: '2026-10-28T12:00:00.000Z',
  occurrences: 1, status: 'open', version: 1, history: [] };

test('contrato da ficha rejeita status, histórico e entidades inválidos antes de renderizar', () => {
  assert.equal(lib.isDataIssue(issue), true);
  for (const patch of [{ status: 'closed' }, { history: [{}] }, { entity: null }, { version: 0 }, { severity: 'urgent' }, { origin: {} }]) {
    assert.equal(lib.isDataIssue({ ...issue, ...patch }), false);
  }
});
test('resolução exige análise, responsável e correção na fonte', () => {
  const input = { action: 'resolve', author: ' Analista ', analysis: ' Causa ', resolution: ' Corrigido ', reference: ' CHG-1 ', correction: ' Ajuste na fonte ' };
  const result = lib.buildIssueAction(input, 3);
  assert.equal(result.error, null);
  assert.equal(result.body.expectedVersion, 3);
  assert.deepEqual(result.body.sourceCorrection, { reference: 'CHG-1', description: 'Ajuste na fonte' });
  for (const field of ['author', 'analysis', 'resolution', 'reference', 'correction']) assert.ok(lib.buildIssueAction({ ...input, [field]: ' ' }, 3).error);
});
test('análise não envia campos de resolução; conflito e falha de gravação são claros', () => {
  const result = lib.buildIssueAction({ action: 'analyze', author: 'A', analysis: 'B', resolution: '', reference: '', correction: '' }, 1);
  assert.equal(result.error, null);
  assert.equal(result.body.sourceCorrection, undefined);
  assert.match(lib.issueActionError(409), /Atualize/);
  assert.match(lib.issueActionError(503), /gravada/);
});

test('resolução preparada na versão antiga nunca vira reabertura pelo polling', () => {
  const draft = { action: 'resolve', author: 'A', analysis: 'Análise', resolution: 'Resolvido', reference: 'CHG-1', correction: 'Corrigido' };
  const newer = { ...issue, version: 2, status: 'resolved' };
  const result = lib.prepareIssueAction(draft, { version: 1, status: 'open' }, newer);
  assert.equal(result.body, null);
  assert.match(result.error, /mudou/);
  const unchanged = lib.prepareIssueAction(draft, { version: 1, status: 'open' }, issue);
  assert.equal(unchanged.body.action, 'resolve');
  assert.equal(unchanged.body.expectedVersion, 1);
});
