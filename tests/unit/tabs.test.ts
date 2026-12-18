import { describe, expect, it } from "vitest";
import { TABS, canAccess, firstAllowedHref, parseTabs } from "@/lib/tabs";

describe("abas do painel", () => {
  it("lista as abas na ordem do menu", () => {
    expect(TABS.map((tab) => tab.key)).toEqual([
      "dashboard", "contas", "meta-apps", "analises", "vendas", "grupos", "midias",
      "downloader", "campanhas", "loops", "escalas", "fila", "configuracoes",
    ]);
  });

  it("libera tudo para quem não tem lista e só as abas da lista para o funcionário", () => {
    expect(canAccess(null, "contas")).toBe(true);
    expect(canAccess(["midias"], "contas")).toBe(false);
    expect(canAccess(["fila"], ["dashboard", "fila"])).toBe(true);
    expect(canAccess([], "dashboard")).toBe(false);
  });

  it("manda para a primeira aba liberada na ordem do menu", () => {
    expect(firstAllowedHref(null)).toBe("/dashboard");
    expect(firstAllowedHref(["fila", "midias"])).toBe("/midias");
    expect(() => firstAllowedHref(["aba-apagada"])).toThrow("Nenhuma aba liberada");
  });

  it("valida as abas marcadas no formulário", () => {
    expect(parseTabs(["fila", "midias", "fila"])).toEqual(["midias", "fila"]);
    expect(() => parseTabs([])).toThrow("Marque pelo menos uma aba");
    expect(() => parseTabs(["funcionarios"])).toThrow("Aba inválida");
  });
});
