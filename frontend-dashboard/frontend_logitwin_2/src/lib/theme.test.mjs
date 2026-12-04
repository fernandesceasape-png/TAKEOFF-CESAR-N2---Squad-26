import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

const lib = await import("./theme.ts").catch(() => ({}));

test("a preferência salva vale mais que a do sistema", () => {
  assert.equal(lib.resolveTheme("light", true), "light");
  assert.equal(lib.resolveTheme("dark", false), "dark");
});

test("sem preferência válida, segue o sistema", () => {
  for (const saved of [null, "", "azul"]) {
    assert.equal(lib.resolveTheme(saved, true), "dark");
    assert.equal(lib.resolveTheme(saved, false), "light");
  }
});

// O script roda no <head>, antes do React, e precisa decidir igual ao resolveTheme.
function runScript(getItem, prefersDark) {
  let dark;
  vm.runInNewContext(lib.themeScript, {
    localStorage: { getItem },
    matchMedia: () => ({ matches: prefersDark }),
    document: { documentElement: { classList: { toggle: (_name, on) => { dark = on; } } } },
  });
  return dark ? "dark" : "light";
}

test("o script inicial aplica o mesmo tema que o resolveTheme", () => {
  for (const saved of ["light", "dark", null, "azul"]) {
    for (const prefersDark of [true, false]) {
      assert.equal(runScript(() => saved, prefersDark), lib.resolveTheme(saved, prefersDark));
    }
  }
});

test("com o armazenamento bloqueado, o script segue o sistema", () => {
  const blocked = () => { throw new Error("bloqueado"); };
  assert.equal(runScript(blocked, true), "dark");
  assert.equal(runScript(blocked, false), "light");
});
