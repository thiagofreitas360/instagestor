import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InstagramConnectButton } from "@/components/instagram-connect-button";

const apps = [
  { id: "11111111-1111-1111-1111-111111111111", name: "App A", account_count: 2 },
  { id: "22222222-2222-2222-2222-222222222222", name: "App B", account_count: 1 },
];

describe("InstagramConnectButton", () => {
  describe("directConnect (instagestor, app oficial aprovado)", () => {
    it("conta nova vai direto ao app oficial, mesmo havendo apps testadores", () => {
      const html = renderToStaticMarkup(
        <InstagramConnectButton apps={apps} directConnect>Conectar</InstagramConnectButton>,
      );
      expect(html).toBe('<a class="button button-primary" href="/api/instagram/oauth/start">Conectar</a>');
    });

    it("reconexão só informa a conta; o app é decidido no servidor", () => {
      const html = renderToStaticMarkup(
        <InstagramConnectButton accountId="abc" apps={apps} directConnect>Reconectar</InstagramConnectButton>,
      );
      expect(html).toContain('href="/api/instagram/oauth/start?account=abc"');
      expect(html).not.toContain("app=");
    });
  });

  describe("seletor (redegestor, apps testadores)", () => {
    it("com dois ou mais apps abre o seletor em vez de link direto", () => {
      const html = renderToStaticMarkup(<InstagramConnectButton apps={apps}>Conectar</InstagramConnectButton>);
      expect(html).toContain("<dialog");
      expect(html).toContain("App A");
      expect(html).toContain("App B");
    });

    it("sem apps do cliente usa o app central", () => {
      const html = renderToStaticMarkup(<InstagramConnectButton>Conectar</InstagramConnectButton>);
      expect(html).toBe('<a class="button button-primary" href="/api/instagram/oauth/start">Conectar</a>');
    });
  });
});
