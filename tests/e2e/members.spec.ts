import { expect, test, type Page } from "@playwright/test";
import { adminEmail, adminPassword, withE2EDatabase } from "./helpers";

const memberEmail = "e2e-funcionario@example.test";

// Não usa login() do helpers: ele espera um título do dashboard que mudou.
async function loginAs(page: Page, email: string, password: string, landing: RegExp) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(landing);
}
const login = (page: Page) => loginAs(page, adminEmail, adminPassword, /\/dashboard(?:[/?#]|$)/);

async function cleanupMember() {
  await withE2EDatabase(async (sql) => {
    await sql`DELETE FROM users WHERE email = ${memberEmail}`;
  });
}

test.describe("funcionários com abas limitadas", () => {
  test.beforeEach(cleanupMember);
  test.afterEach(cleanupMember);

  test("o funcionário só vê e só abre as abas liberadas, e perde o acesso ao ser removido", async ({ page, browser }) => {
    await login(page);
    await page.goto("/funcionarios");
    const creationForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Criar funcionário" }) });
    await creationForm.getByLabel("E-mail").fill(memberEmail);
    const temporaryPassword = await creationForm.getByLabel("Senha temporária").inputValue();
    await creationForm.getByLabel("Mídias").check();
    await creationForm.getByLabel("Fila").check();
    await creationForm.getByRole("button", { name: "Criar funcionário" }).click();
    await expect(page).toHaveURL(/\/funcionarios\?ok=criado/);
    await page.context().clearCookies();

    await loginAs(page, memberEmail, temporaryPassword, /\/alterar-senha/);
    const permanentPassword = "senha-do-funcionario-segura";
    await page.getByLabel("Nova senha", { exact: true }).fill(permanentPassword);
    await page.getByLabel("Confirmar nova senha").fill(permanentPassword);
    await page.getByRole("button", { name: "Salvar nova senha" }).click();
    await expect(page).toHaveURL(/\/midias(?:[/?#]|$)/);

    await expect(page.locator("aside.sidebar nav a")).toHaveText(["Mídias", "Fila"]);

    for (const forbidden of ["/contas", "/contas/00000000-0000-4000-8000-000000000999", "/funcionarios", "/dashboard", "/admin/clientes"]) {
      await page.goto(forbidden);
      await expect(page, `${forbidden} deveria voltar para Mídias`).toHaveURL(/\/midias(?:[/?#]|$)/);
    }
    await page.goto("/fila/historico");
    await expect(page).toHaveURL(/\/fila\/historico/);

    const ownerContext = await browser.newContext();
    try {
      const ownerPage = await ownerContext.newPage();
      await login(ownerPage);
      await ownerPage.goto("/funcionarios");
      ownerPage.once("dialog", (dialog) => dialog.accept());
      await ownerPage.getByRole("region", { name: memberEmail }).getByRole("button", { name: "Remover" }).click();
      await expect(ownerPage).toHaveURL(/\/funcionarios\?ok=removido/);
    } finally {
      await ownerContext.close();
    }

    await page.reload();
    await expect(page).toHaveURL(/\/login/);
  });
});
