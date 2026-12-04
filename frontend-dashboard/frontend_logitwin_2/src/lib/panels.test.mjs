import assert from "node:assert/strict";
import test from "node:test";

const lib = await import("./panels.ts").catch(() => ({}));

const visibleIds = (topic, hidden = []) =>
  lib.panels.filter(panel => lib.isPanelVisible(panel.id, topic, hidden)).map(panel => panel.id);

test("sem filtro, Todos mostra todos os painéis", () => {
  assert.equal(visibleIds("Todos").length, lib.panels.length);
});

test("cada tópico mostra só os painéis dele", () => {
  assert.deepEqual(visibleIds("Administração"), ["sap", "inconsistencias"]);
  assert.deepEqual(visibleIds("Descarga"), ["docas", "recomendacoes", "alocacao"]);
  assert.deepEqual(visibleIds("Controle"), ["protecoes", "indicadores", "pedidos"]);
  assert.deepEqual(visibleIds("Dados"), ["peso", "armazens", "inconsistencias"]);
});

test("painel desmarcado some só da visão Todos", () => {
  assert.equal(lib.isPanelVisible("inconsistencias", "Todos", ["inconsistencias"]), false);
  for (const topic of ["Administração", "Dados"]) {
    assert.equal(lib.isPanelVisible("inconsistencias", topic, ["inconsistencias"]), true);
  }
  assert.equal(lib.isPanelVisible("sap", "Administração", ["inconsistencias"]), true);
});

test("filtro de Todos não esconde painéis nas abas de tópico", () => {
  const hidden = ["docas", "protecoes", "pedidos"];
  assert.deepEqual(visibleIds("Descarga", hidden), ["docas", "recomendacoes", "alocacao"]);
  assert.deepEqual(visibleIds("Controle", hidden), ["protecoes", "indicadores", "pedidos"]);
});

test("desmarcar e marcar de novo restaura o painel", () => {
  const hidden = lib.togglePanel([], "docas");
  assert.deepEqual(hidden, ["docas"]);
  assert.deepEqual(lib.togglePanel(hidden, "docas"), []);
});

test("a escolha salva é lida de volta", () => {
  assert.deepEqual(lib.parseHiddenPanels(JSON.stringify(["docas", "sap"])), ["docas", "sap"]);
});

test("valor salvo ausente ou corrompido mostra todos os painéis", () => {
  for (const saved of [null, "", "{", "null", "{}", '"docas"', "3"]) {
    assert.deepEqual(lib.parseHiddenPanels(saved), []);
  }
});

test("painel salvo que não existe mais é ignorado", () => {
  assert.deepEqual(lib.parseHiddenPanels('["docas","antigo",1,"docas"]'), ["docas"]);
});
