# Funcionários com acesso limitado por aba — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O dono de cada cliente cria logins de funcionário que só acessam as abas marcadas, com a trava aplicada no servidor (páginas, server actions e rotas de API).

**Architecture:** `organization_members.allowed_tabs text[]` guarda as abas do funcionário (`MEMBER`); `currentUser()` (que já lê o banco a cada request) passa a devolver `allowedTabs`. `requireAdmin(tab)` passa a exigir a aba e redireciona para a primeira aba liberada quando negada; `requireAdminApi(tab)` responde 403. Nova aba "Funcionários", só para OWNER/ADMIN.

**Tech Stack:** Next 16 (App Router, server actions), postgres.js (SQL cru), drizzle-kit (migrations), zod, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-02-funcionarios-acesso-limitado-design.md`

## Global Constraints

- Branch `redegestor`. Não tocar na `main` (congelada para o App Review). Não commitar os arquivos soltos da raiz (`arquivo.md`, `*.zip`, `*.png`, `*.jpg`, `*.mp4`).
- Chaves das abas = href sem a barra: `dashboard, contas, meta-apps, analises, grupos, midias, downloader, campanhas, loops, escalas, fila, configuracoes`.
- OWNER/ADMIN: acesso total sempre. MEMBER: só `allowed_tabs` (NULL = nenhuma).
- Dentro de uma aba liberada o funcionário pode tudo (não existe modo "só ver").
- Senha temporária: mínimo 12 caracteres (mesma regra de `admin/clientes/actions.ts`); funcionário criado com `must_change_password = true`.
- Textos de interface e mensagens de erro em pt-BR.
- Leia `node_modules/next/dist/docs/` antes de usar API do Next que você não viu neste repo (AGENTS.md).

## Review Focus

- Funcionário abre direto uma subpágina de aba proibida (`/contas/<id>`, `/fila/historico`, `/funcionarios`) → cai na primeira aba liberada. → teste no Task 5.
- Formulário adulterado: o dono manda o `userId` de um OWNER/ADMIN ou de um funcionário de outro cliente → nada muda, erro "Funcionário não encontrado". → teste no Task 3.
- E-mail já usado (o próprio dono, ou dono/funcionário de outro cliente) → erro "Este e-mail já possui acesso ao sistema", nada criado. → teste no Task 3.
- Funcionário removido e recriado com o mesmo e-mail → volta a entrar, com a senha nova. → teste no Task 3.
- Funcionário logado é removido → o próximo clique dele cai no `/login`. → teste no Task 5.

---

### Task 1: Lista de abas e regras puras

**Files:**
- Create: `src/lib/tabs.ts`
- Test: `tests/unit/tabs.test.ts`

**Interfaces:**
- Produces:
  - `export const TABS: ReadonlyArray<{ key: Tab; label: string }>` — na ordem do menu, labels iguais ao `app-nav.tsx` (`Dashboard, Contas, Meta Apps, Análises, Grupos, Mídias, Downloader, Campanhas, Loops, Escalas, Fila, Configurações`).
  - `export type Tab` — união das 12 chaves.
  - `export function canAccess(allowedTabs: readonly string[] | null, tabs: Tab | readonly Tab[]): boolean` — `null` = acesso total; senão, verdadeiro se qualquer uma de `tabs` estiver na lista.
  - `export function firstAllowedHref(allowedTabs: readonly string[] | null): string` — `null` → `"/dashboard"`; senão `"/" + ` primeira chave de `TABS` (na ordem de `TABS`) presente na lista; nenhuma → lança `Error("Nenhuma aba liberada para este acesso")` (com comentário `ponytail:` dizendo que a validação impede isso; só acontece se uma aba for apagada do código).
  - `export function parseTabs(values: readonly unknown[]): Tab[]` — remove duplicadas, devolve na ordem de `TABS`; valor desconhecido ou lista vazia → lança `Error("Marque pelo menos uma aba")` / `Error("Aba inválida")`.

- [ ] **Step 1: Write the failing test** `tests/unit/tabs.test.ts`

```ts
expect(canAccess(null, "contas")).toBe(true);
expect(canAccess(["midias"], "contas")).toBe(false);
expect(canAccess(["fila"], ["dashboard", "fila"])).toBe(true);
expect(canAccess([], "dashboard")).toBe(false);
expect(firstAllowedHref(null)).toBe("/dashboard");
expect(firstAllowedHref(["fila", "midias"])).toBe("/midias"); // ordem do menu, não da lista
expect(() => firstAllowedHref(["aba-apagada"])).toThrow("Nenhuma aba liberada");
expect(parseTabs(["fila", "midias", "fila"])).toEqual(["midias", "fila"]);
expect(() => parseTabs([])).toThrow("Marque pelo menos uma aba");
expect(() => parseTabs(["funcionarios"])).toThrow("Aba inválida");
expect(TABS.map((t) => t.key)).toEqual(["dashboard","contas","meta-apps","analises","grupos","midias","downloader","campanhas","loops","escalas","fila","configuracoes"]);
```

- [ ] **Step 2: Run** `pnpm exec vitest run tests/unit/tabs.test.ts` → FAIL (módulo não existe).
- [ ] **Step 3: Implement** `src/lib/tabs.ts` com as assinaturas acima.
- [ ] **Step 4: Run** `pnpm exec vitest run tests/unit/tabs.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat: lista de abas e regras de acesso por aba`

### Task 2: Coluna, sessão com abas e trava em todas as telas, ações e rotas

**Files:**
- Modify: `src/db/schema.ts` (`organizationMembers`: `allowedTabs: text("allowed_tabs").array()`)
- Create: `db/migrations/0035_*.sql` + snapshot/journal via `pnpm db:generate` (esperado: `ALTER TABLE "organization_members" ADD COLUMN "allowed_tabs" text[];`)
- Modify: `src/server/auth.ts`
- Modify: todas as `page.tsx` de `src/app/(dashboard)/` (exceto `admin/clientes`), `src/app/(dashboard)/layout.tsx`, `src/app/actions.ts`, as 5 rotas em `src/app/api/` que chamam `requireAdminApi`
- Modify: `src/components/app-nav.tsx`, `src/components/admin-shell.tsx`
- Test: `tests/integration/auth.integration.test.ts` (acrescentar caso)

**Interfaces:**
- Consumes: `Tab`, `canAccess`, `firstAllowedHref` (Task 1).
- Produces (em `src/server/auth.ts`):
  - `AdminUser.allowedTabs: string[] | null` — no SQL de `currentUser()` e `authenticate()`: `CASE WHEN membership.role = 'MEMBER' THEN coalesce(membership.allowed_tabs, '{}') END AS "allowedTabs"`; incluir no objeto devolvido por `authenticate`.
  - `requireLoggedIn(): Promise<AdminUser>` — o corpo atual de `requireAdmin()` (login + troca de senha obrigatória).
  - `requireAdmin(tab: Tab | Tab[]): Promise<AdminUser>` — `requireLoggedIn()` + se `!canAccess` → `redirect(firstAllowedHref(user.allowedTabs))`. Parâmetro **obrigatório**: o `tsc` acusa qualquer chamador esquecido.
  - `requireAdminApi(tab: Tab | Tab[])` — como hoje + `throw new Response("Sem acesso a esta aba", { status: 403 })` quando negado.
  - `requireOrgManager(): Promise<AdminUser>` — `requireLoggedIn()` + se `organizationRole === "MEMBER"` → `redirect(firstAllowedHref(user.allowedTabs))`.
  - `AppNav({ isPlatformAdmin, allowedTabs, canManageMembers }: { isPlatformAdmin: boolean; allowedTabs: string[] | null; canManageMembers: boolean })` — filtra `navigation` por `canAccess(allowedTabs, href.slice(1) as Tab)`; o item "Funcionários" (`/funcionarios`) entra no Task 4.

Mapa de abas (o que cada chamador passa):

| Chamador | Aba |
|---|---|
| `layout.tsx` | `requireLoggedIn()` |
| páginas: `dashboard`, `contas` e `contas/[id]`, `meta-apps`, `analises` e `analises/banidas`, `grupos`, `midias`, `downloader`, `campanhas` + `nova` + `[id]`, `loops`, `escalas`, `fila` e `fila/historico`, `configuracoes` | a aba da pasta |
| ações `createFakeAccounts, disconnectAccount, hideDisconnectedAccounts, verifyAccount, verifyConnectedAccounts, requestHighlightCheck, cancelHighlightCheck, setAccountsNewStatus, setAccountsConnectionMode, setAccountGroup, banAccount, unbanAccount` | `"contas"` |
| `refreshInsightsAction` | `["analises", "contas"]` |
| `createGroup, updateGroupMembers, updateGroup, deleteGroup` | `"grupos"` |
| `saveMetaApp, deleteMetaApp` | `"meta-apps"` |
| `deleteMedia, createMediaFolder, renameMediaFolder, deleteMediaFolder, moveMedia, bulkMedia` | `"midias"` |
| `createCampaign, scheduleCampaign, pauseCampaign, resumeCampaign, cancelCampaign, duplicateCampaign` | `"campanhas"` |
| `retryJob, cancelJob` | `["fila", "dashboard"]` |
| `createLoop, updateLoop, setLoopStatus, deleteLoop` | `"loops"` |
| `createSchedule, updateSchedule, deleteSchedule` | `"escalas"` |
| `saveSettings` | `"configuracoes"` |
| `stopOperation` | `"dashboard"` |
| API `conferidor/download` | `"configuracoes"` |
| API `downloader/media`, `downloader/resolve` | `"downloader"` |
| API `instagram/oauth/start` | `["contas", "analises"]` |
| API `media/upload` | `["midias", "loops"]` |

Funções não exportadas de `actions.ts` que chamam `requireAdmin()` recebem a aba da ação exportada que as usa. `loginAction`, `logoutAction`, `alterar-senha` e `admin/clientes` não mudam (o `/dashboard` já redireciona quem não tem a aba). `api/media/[id]/content` usa URL assinada, não muda.

- [ ] **Step 1: Write the failing test** em `tests/integration/auth.integration.test.ts`: cria org + um OWNER e um MEMBER (`allowed_tabs = '{midias,fila}'`, senha via `hashPassword`), e verifica:

```ts
expect((await authenticate(ownerEmail, pwd, "192.0.2.40"))!.allowedTabs).toBeNull();
expect((await authenticate(memberEmail, pwd, "192.0.2.41"))!.allowedTabs).toEqual(["midias", "fila"]);
```

- [ ] **Step 2: Run** `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55498/instagestor_test pnpm exec vitest run --config vitest.integration.config.mts tests/integration/auth.integration.test.ts` → FAIL (coluna inexistente). Banco de teste: ver o memo de testes locais (Docker `postgres:17-alpine` na 55498, banco terminando em `_test`).
- [ ] **Step 3:** schema + `pnpm db:generate`; conferir que a SQL gerada é só o `ADD COLUMN`.
- [ ] **Step 4:** mudanças em `auth.ts` conforme Interfaces.
- [ ] **Step 5:** aplicar o mapa em todos os chamadores; `AdminShell` recebe `allowedTabs` e `canManageMembers` (`organizationRole !== "MEMBER"`) do layout e repassa às duas instâncias de `AppNav` (desktop e menu mobile).
- [ ] **Step 6: Verify**
  - `pnpm typecheck` → sem erros.
  - `grep -rnE "requireAdmin(Api)?\(\)" src/app` → nenhuma ocorrência.
  - teste do Step 1 → PASS; `pnpm test` → PASS.
- [ ] **Step 7: Commit** `feat: trava de acesso por aba em telas, ações e rotas`

### Task 3: Serviço de funcionários

**Files:**
- Create: `src/server/members.ts`
- Test: `tests/integration/members.integration.test.ts`

**Interfaces:**
- Consumes: `hashPassword` (`server/auth.ts`), `Tab` (Task 1).
- Produces:
  - `type MemberSummary = { user_id: string; email: string; allowed_tabs: string[]; last_login_at: Date | null; must_change_password: boolean }`
  - `listMembers(organizationId: string): Promise<MemberSummary[]>` — só `role = 'MEMBER'`, ordenado por e-mail.
  - `createMember(input: { organizationId: string; email: string; temporaryPassword: string; allowedTabs: Tab[]; actorUserId: string }): Promise<string>` — numa transação: `INSERT INTO users (email, password_hash, role, must_change_password) VALUES (..., 'ADMIN', true) ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, must_change_password = true, session_version = users.session_version + 1, updated_at = now() WHERE NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.user_id = users.id) RETURNING id`. Sem linha devolvida → `Error("Este e-mail já possui acesso ao sistema")` (isso permite recriar um funcionário removido). Depois `INSERT organization_members (..., 'MEMBER', allowed_tabs)` e `audit_logs` `MEMBER_CREATED`. E-mail normalizado com `toLowerCase().trim()`.
  - `updateMemberTabs(input: { organizationId: string; userId: string; allowedTabs: Tab[]; actorUserId: string }): Promise<void>` — `UPDATE ... WHERE organization_id AND user_id AND role = 'MEMBER'`; 0 linhas → `Error("Funcionário não encontrado")`; audit `MEMBER_TABS_UPDATED`.
  - `resetMemberPassword(input: { organizationId: string; userId: string; temporaryPassword: string; actorUserId: string }): Promise<void>` — hash novo, `must_change_password = true`, `session_version + 1`, só se for MEMBER desse cliente (mesmo `EXISTS` de `resetTenantOwnerPassword`); senão `Error("Funcionário não encontrado")`; audit `MEMBER_PASSWORD_RESET`.
  - `removeMember(input: { organizationId: string; userId: string; actorUserId: string }): Promise<void>` — `DELETE FROM organization_members WHERE ... AND role = 'MEMBER'` + `session_version + 1` no usuário; 0 linhas → `Error("Funcionário não encontrado")`; audit `MEMBER_REMOVED`. Não apaga o `users` (campanhas/loops/escalas o referenciam com `ON DELETE restrict`).
  - Audit: `organization_id` = cliente, `entity_type = 'user'`, `entity_id` = id do funcionário, `metadata_json` com `{ email }` e/ou `{ allowedTabs }`.

- [ ] **Step 1: Write the failing tests** `tests/integration/members.integration.test.ts` (use `createUser`/`createOrganization` de `./helpers`):
  1. cria funcionário → `authenticate(email, temp)` devolve `{ organizationId, mustChangePassword: true, allowedTabs: ["midias","fila"], organizationRole: "MEMBER" }`; `listMembers` devolve 1 item.
  2. `updateMemberTabs` para `["contas"]` → `authenticate` devolve `allowedTabs: ["contas"]`.
  3. `resetMemberPassword` → senha antiga `null`, nova entra com `mustChangePassword: true`.
  4. `removeMember` → `authenticate` devolve `null`; `listMembers` vazio; `createMember` de novo com o mesmo e-mail e outra senha → entra com a senha nova.
  5. `createMember` com o e-mail do dono → rejeita com "Este e-mail já possui acesso ao sistema"; com o e-mail de um funcionário de outro cliente → mesma mensagem.
  6. `updateMemberTabs`, `resetMemberPassword`, `removeMember` com o `userId` do OWNER, e com o `userId` de um funcionário de outro cliente → rejeitam com "Funcionário não encontrado"; o funcionário do outro cliente continua com as abas dele.
- [ ] **Step 2: Run** `... vitest run --config vitest.integration.config.mts tests/integration/members.integration.test.ts` → FAIL (módulo não existe).
- [ ] **Step 3: Implement** `src/server/members.ts`.
- [ ] **Step 4: Run** o mesmo comando → PASS.
- [ ] **Step 5: Commit** `feat: serviço de funcionários por cliente`

### Task 4: Aba "Funcionários"

**Files:**
- Create: `src/app/(dashboard)/funcionarios/page.tsx`, `src/app/(dashboard)/funcionarios/actions.ts`
- Modify: `src/components/app-nav.tsx` (item Funcionários quando `canManageMembers`, ícone de usuários, depois de Configurações)

**Interfaces:**
- Consumes: `requireOrgManager` (Task 2), `listMembers/createMember/updateMemberTabs/resetMemberPassword/removeMember` (Task 3), `TABS`, `parseTabs` (Task 1), `PageHeader`, `Panel`, `MessageBanner`, `EmptyState` (`components/ui.tsx`), `ConfirmSubmitButton`.
- Produces: server actions `createMemberAction`, `updateMemberTabsAction`, `resetMemberPasswordAction`, `removeMemberAction` (cada uma: `requireOrgManager()`, zod nos campos, `parseTabs(formData.getAll("tabs"))`, `revalidatePath("/funcionarios")`, redirect `/funcionarios?ok=<chave>` ou `?erro=<mensagem>`; mesmo padrão de `admin/clientes/actions.ts`, incluindo o repasse de erros com `digest`).

Tela (seguir o visual de `admin/clientes/page.tsx`):
- Painel "Novo funcionário": `E-mail`, `Senha temporária` (pré-preenchida com `randomBytes(15).toString("base64url")`, como em clientes), checkboxes das 12 abas (`name="tabs"`), botão "Criar funcionário".
- Lista: e-mail, "Senha temporária pendente" se `must_change_password`, último acesso; por funcionário um formulário com as checkboxes marcadas + "Salvar abas", um "Gerar nova senha" (campo pré-preenchido) e "Remover" com `ConfirmSubmitButton` ("Remover o acesso de <e-mail>?").
- Mensagens `ok`: `criado` "Funcionário criado. Envie o e-mail e a senha temporária para ele.", `abas` "Abas atualizadas.", `senha` "Senha temporária gerada; a sessão dele foi encerrada.", `removido` "Acesso removido.".

- [ ] **Step 1: Implement** page + actions + item de menu.
- [ ] **Step 2: Verify** `pnpm typecheck` e `pnpm lint` → sem erros.
- [ ] **Step 3: Commit** `feat: aba Funcionários para o dono gerenciar acessos`

### Task 5: Teste ponta a ponta

**Files:**
- Create: `tests/e2e/members.spec.ts`

**Interfaces:**
- Consumes: `login`, `withE2EDatabase` (`tests/e2e/helpers.ts`); telas do Task 4.

- [ ] **Step 1: Write the test** — limpeza antes/depois: `DELETE FROM users WHERE email = 'e2e-funcionario@example.test'` (cascade remove o vínculo). Fluxo:
  1. `login(page)` como dono → `/funcionarios` → cria `e2e-funcionario@example.test` com Mídias e Fila, lendo a senha temporária do campo → sai.
  2. Entra como funcionário → `/alterar-senha` → define senha nova → termina em `/midias`.
  3. O menu tem exatamente os links "Mídias" e "Fila" (nada de "Contas", "Funcionários", "Clientes").
  4. `goto` em `/contas`, `/contas/00000000-0000-4000-8000-000000000999`, `/fila/historico` (permitida → fica), `/funcionarios` e `/dashboard` → as proibidas terminam em `/midias`.
  5. Num segundo contexto, o dono remove o funcionário; no contexto do funcionário, `page.reload()` → termina em `/login`.
- [ ] **Step 2: Run** (ver memo de testes locais): `pnpm build` e depois `DATABASE_URL=...instagestor_test APP_URL=http://localhost:3100 STORAGE_PROVIDER=local LOCAL_STORAGE_PATH=<scratchpad>/storage PLAYWRIGHT_WEB_SERVER_COMMAND="pnpm db:migrate && pnpm db:seed && pnpm exec next start --hostname localhost --port 3100" pnpm exec playwright test tests/e2e/members.spec.ts tests/e2e/auth.spec.ts tests/e2e/tenant-admin.spec.ts` → PASS.
- [ ] **Step 3: Verify** suíte completa: `pnpm test` e a integração inteira → PASS (o deadlock intermitente de `account-classification` é flaky conhecido).
- [ ] **Step 4: Commit** `test: e2e de funcionário com abas limitadas`
