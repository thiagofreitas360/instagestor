import { describe, expect, it } from "vitest";
import { indexByPerfil, normalizePerfil, parsePerfis, type PerfilMetric } from "@/lib/orbihbot";

const sample = [
  { perfil: "anafit", cliques: 12, leads: 5, vendas: 2, faturamentoCentavos: 9980 },
  { perfil: "(direto)", cliques: 0, leads: 40, vendas: 7, faturamentoCentavos: 51000 },
];

describe("parsePerfis (zod)", () => {
  it("aceita a resposta da API e preserva os valores", () => {
    const parsed = parsePerfis(sample);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({ perfil: "anafit", cliques: 12, leads: 5, vendas: 2, faturamentoCentavos: 9980 });
  });

  it("rejeita quando falta um campo", () => {
    expect(() => parsePerfis([{ perfil: "anafit", cliques: 1, leads: 1, vendas: 1 }])).toThrow();
  });

  it("rejeita quando um número vem como string", () => {
    expect(() => parsePerfis([{ ...sample[0], vendas: "2" }])).toThrow();
  });

  it("rejeita quando a raiz não é um array", () => {
    expect(() => parsePerfis({ perfil: "anafit", cliques: 0, leads: 0, vendas: 0, faturamentoCentavos: 0 })).toThrow();
  });
});

describe("normalizePerfil", () => {
  it("tira o arroba, espaços e caixa", () => {
    expect(normalizePerfil("@AnaFit")).toBe("anafit");
    expect(normalizePerfil("  AnaFit ")).toBe("anafit");
    expect(normalizePerfil("anafit")).toBe("anafit");
  });

  it("mantém o balde (direto) intacto", () => {
    expect(normalizePerfil("(direto)")).toBe("(direto)");
  });
});

describe("casamento username ↔ perfil", () => {
  const metrics = parsePerfis(sample) as PerfilMetric[];
  const byPerfil = indexByPerfil(metrics);

  it("casa username com o perfil ignorando a caixa", () => {
    expect(byPerfil.get(normalizePerfil("AnaFit"))?.vendas).toBe(2);
    expect(byPerfil.get(normalizePerfil("@anafit"))?.faturamentoCentavos).toBe(9980);
  });

  it("username sem venda não casa (fica como zero no chamador)", () => {
    expect(byPerfil.get(normalizePerfil("semvendas"))).toBeUndefined();
  });

  it("(direto) é balde sem atribuição: nunca casa com um username real", () => {
    expect(byPerfil.has("(direto)")).toBe(true);
    // Um username real não contém parênteses, então jamais colide com o balde.
    expect(byPerfil.get(normalizePerfil("direto"))).toBeUndefined();
  });
});
