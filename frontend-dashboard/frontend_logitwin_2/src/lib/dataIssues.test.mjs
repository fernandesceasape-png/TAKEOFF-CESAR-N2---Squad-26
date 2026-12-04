import assert from "node:assert/strict";
import test from "node:test";

const lib = await import("./dataIssues.ts");
const empty = lib.EMPTY_DATA_ISSUE_FILTERS;

test("dia de Recife vira intervalo UTC inclusivo (UTC−3)", () => {
  assert.deepEqual(lib.recifeDayRange("2026-10-25"), { from: "2026-10-25T03:00:00.000Z", to: "2026-10-26T02:59:59.999Z" });
});

test("virada de mês e de ano", () => {
  assert.deepEqual(lib.recifeDayRange("2026-10-31"), { from: "2026-10-31T03:00:00.000Z", to: "2026-11-01T02:59:59.999Z" });
  assert.deepEqual(lib.recifeDayRange("2026-12-31"), { from: "2026-12-31T03:00:00.000Z", to: "2027-01-01T02:59:59.999Z" });
});

test("data inexistente ou mal formada é recusada", () => {
  for (const day of ["2026-02-30", "2026-13-01", "25/10/2026", "", "2026-10-5"]) assert.equal(lib.recifeDayRange(day), null, day);
});

test("filtros vazios não vão para a URL", () => {
  assert.deepEqual(lib.buildDataIssuesQuery(empty), { query: "", error: null });
  assert.deepEqual(lib.buildDataIssuesQuery({ ...empty, recordId: "   " }), { query: "", error: null });
});

test("todos os filtros, com período convertido e recordId aparado", () => {
  const { query, error } = lib.buildDataIssuesQuery({
    fromDay: "2026-10-25", toDay: "2026-10-26", type: "OVER_CAPACITY", severity: "medium",
    table: "vekp_units", recordId: " CONT_998877 ", origin: "source_audit",
  });
  assert.equal(error, null);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(query)), {
    from: "2026-10-25T03:00:00.000Z", to: "2026-10-27T02:59:59.999Z", type: "OVER_CAPACITY",
    severity: "medium", table: "vekp_units", origin: "source_audit", recordId: "CONT_998877",
  });
});

test("mesmo dia no início e no fim é válido; início depois do fim não chega à API", () => {
  assert.equal(lib.buildDataIssuesQuery({ ...empty, fromDay: "2026-10-25", toDay: "2026-10-25" }).error, null);
  assert.match(lib.buildDataIssuesQuery({ ...empty, fromDay: "2026-10-26", toDay: "2026-10-25" }).error, /anterior ou igual/);
  assert.match(lib.buildDataIssuesQuery({ ...empty, fromDay: "2026-02-30" }).error, /Data inválida/);
});

test("rótulos em português e descrição para código desconhecido", () => {
  assert.equal(lib.typeLabel("OVER_CAPACITY"), "Acima da capacidade");
  assert.equal(lib.typeLabel("NOVO_CODIGO"), "Outro tipo de inconsistência");
  assert.equal(lib.tableLabel("vekp_units"), "Contêineres");
  assert.equal(lib.SEVERITY_LABELS.high, "Alta");
});

test("entidade legível com e sem identificador", () => {
  assert.equal(lib.entityLabel({ entity: { table: "vekp_units", recordId: "CONT_1", index: 0, field: "brgew" } }), "CONT_1 · Peso bruto da carga");
  assert.equal(lib.entityLabel({ entity: { table: "lips_items", recordId: null, index: 4, field: "lfimg" } }), "linha 5 · Quantidade da entrega");
  assert.equal(lib.entityLabel({ entity: { table: "telemetry_events", recordId: null, index: null, field: null } }), "sem identificador");
});

test("horário exibido em America/Recife, independente do fuso da máquina", () => {
  assert.equal(lib.formatRecifeDateTime("2026-10-27T21:55:25.000Z"), "27/10/2026, 18:55:25");
  assert.equal(lib.formatRecifeDateTime("2026-10-28T01:00:00.000Z"), "27/10/2026, 22:00:00");
});

test("filtro ativo detectado", () => {
  assert.equal(lib.hasActiveFilters(empty), false);
  assert.equal(lib.hasActiveFilters({ ...empty, severity: "high" }), true);
});
