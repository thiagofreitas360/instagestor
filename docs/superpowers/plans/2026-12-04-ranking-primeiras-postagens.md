# Ranking de 24h para as primeiras postagens do loop — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Os 10 primeiros posts de cada conta no loop seguem o ranking dos vídeos que mais viralizaram nas primeiras 24h (views + alcance) nas outras contas.

**Architecture:** O sync de insights grava uma foto única de views/alcance quando o post tem 24h–30h. Na hora de agendar, `scheduleNextLoopJob` conta os posts publicados da conta no loop; se forem menos de 10, calcula a nota média por vídeo e passa para `chooseLoopMedia`, que escolhe entre os 10 vídeos de maior nota ainda não usados. Sem notas ou fora da fase, nada muda.

**Tech Stack:** TypeScript, postgres.js (SQL cru), Drizzle (schema + `drizzle-kit generate`), Vitest (unit e integração com Postgres embutido).

**Spec:** `docs/superpowers/specs/2026-12-04-ranking-primeiras-postagens-design.md`

## Global Constraints

- Fase de ranking: conta com menos de **10** jobs `PUBLISHED` neste loop (constante `RANKED_FIRST_POSTS = 10`, sem configuração por loop).
- Nota do vídeo: média de `coalesce(views_24h,0) + coalesce(reach_24h,0)` por `media_asset_id`, peso igual, posts de qualquer conta da organização.
- Foto de 24h: gravada **uma única vez**, só quando o post tem entre **24h e 30h**; fora disso o post fica sem foto.
- Candidatos na fase: só os **10 de maior nota** ainda não usados pela conta no loop; escolhe o menos usado por outras contas hoje, empate → maior nota.
- Sem candidatos ranqueados ou fora da fase → comportamento atual idêntico.
- Sem tela nova, sem tabela nova, sem job novo.

## Review Focus

1. Sync atrasado: post visto pela primeira vez com mais de 30h não ganha foto (nota não pode vir inflada) — teste na Task 1.
2. Segunda sincronização dentro da janela não sobrescreve a foto já gravada — teste na Task 1.
3. Conta que já tem 10 posts publicados no loop volta ao sorteio mesmo com ranking disponível — teste na Task 2.
4. Duas contas novas no mesmo dia: a segunda pega outro vídeo do top em vez de repetir o que a primeira já pegou — teste na Task 2.
5. Vídeo que a conta já postou no loop não volta durante a fase de ranking — teste na Task 2.

---

### Task 1: Foto de views/alcance às 24h

**Files:**
- Modify: `src/db/schema.ts` (tabela `accountMedia`, depois de `reach`)
- Create: `db/migrations/0036_*.sql` (gerada por `npm run db:generate`, junto com `db/migrations/meta/*`)
- Modify: `src/jobs/insights-sync.ts:154-162` (UPDATE de insights por mídia)
- Test: `tests/integration/insights-sync.integration.test.ts`

**Interfaces:**
- Produces: colunas `account_media.views_24h integer NULL` e `account_media.reach_24h integer NULL` (Drizzle: `views24h`, `reach24h`). A Task 2 só lê essas colunas.

- [ ] **Step 1: Escrever o teste que falha** (no `describe("runInsightsSync")`)

```ts
it("tira a foto de 24h uma única vez e só entre 24h e 30h de post", async () => {
  const sql = getSqlClient();
  const [account] = await fakeAccounts(1);
  const read = async (id: string) => (await sql<Array<{ views: number | null; reach: number | null; views_24h: number | null; reach_24h: number | null }>>`
    SELECT views, reach, views_24h, reach_24h FROM account_media WHERE id = ${id}
  `)[0];
  const dayOld = `fake_media_${account.instagram_user_id}_0`; // fake provider: postado há 24h
  const weekOld = `fake_media_${account.instagram_user_id}_1`; // fake provider: postado há 6 dias

  await runInsightsSync("w");
  const first = await read(dayOld);
  expect(first.views_24h).not.toBeNull();
  expect(first.views_24h).toBe(first.views);
  expect(first.reach_24h).toBe(first.reach);
  expect(await read(weekOld)).toMatchObject({ views_24h: null, reach_24h: null });

  await sql`UPDATE account_media SET views_24h = 7, reach_24h = 8 WHERE id = ${dayOld}`;
  await sql`UPDATE instagram_accounts SET insights_synced_at = now() - interval '2 hours'`;
  await runInsightsSync("w");
  expect(await read(dayOld)).toMatchObject({ views_24h: 7, reach_24h: 8 });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npm run test:integration -- tests/integration/insights-sync.integration.test.ts`
Expected: FAIL — coluna `views_24h` não existe.

- [ ] **Step 3: Adicionar as colunas e gerar a migração**

Em `accountMedia`: `views24h: integer("views_24h")` e `reach24h: integer("reach_24h")`. Rodar `npm run db:generate`; conferir que o `.sql` gerado tem só os dois `ALTER TABLE "account_media" ADD COLUMN`.

- [ ] **Step 4: Gravar a foto no UPDATE de insights**

Acrescentar ao `SET` do UPDATE por mídia (no Postgres, todas as expressões do SET leem os valores antigos da linha, então a condição vale igual para as duas colunas):

```sql
views_24h = CASE WHEN views_24h IS NULL AND reach_24h IS NULL
  AND posted_at <= now() - interval '24 hours' AND posted_at > now() - interval '30 hours'
  THEN ${values.views} ELSE views_24h END,
reach_24h = CASE WHEN views_24h IS NULL AND reach_24h IS NULL
  AND posted_at <= now() - interval '24 hours' AND posted_at > now() - interval '30 hours'
  THEN ${values.reach} ELSE reach_24h END,
```

- [ ] **Step 5: Rodar e ver passar**

Run: `npm run test:integration -- tests/integration/insights-sync.integration.test.ts`
Expected: PASS (todos os testes do arquivo).

- [ ] **Step 6: Commit**

```bash
git add src/db/schema.ts db/migrations src/jobs/insights-sync.ts tests/integration/insights-sync.integration.test.ts
git commit -m "feat: guarda views e alcance do post às 24h"
```

---

### Task 2: Ranking nos 10 primeiros posts da conta no loop

**Files:**
- Modify: `src/server/automation.ts` — `chooseLoopMedia` (linhas ~480-520) e `scheduleNextLoopJob` (entre a consulta de `media` ~581 e a chamada de `chooseLoopMedia` ~616)
- Test: `tests/unit/automation.test.ts`, `tests/integration/automation.integration.test.ts`

**Interfaces:**
- Consumes: `account_media.views_24h`, `account_media.reach_24h` (Task 1); `account_media.published_job_id → publication_jobs.direct_media_asset_id` (já existe).
- Produces: `export const RANKED_FIRST_POSTS = 10` e o parâmetro opcional `firstDayScores?: Map<string, number>` (chave = `media_asset_id`) em `chooseLoopMedia`.

- [ ] **Step 1: Escrever os testes unitários que falham** (novo `describe` em `tests/unit/automation.test.ts`, reaproveitando `pool` e `pick`)

```ts
describe("first-day ranking", () => {
  const firstDayScores = new Map([["v1", 100], ["v2", 900], ["v3", 500]]);

  it("posts the highest first-day score first", () => {
    expect(pick({ firstDayScores })).toBe("v2");
  });

  it("skips what the account already used in the loop and spreads ties across accounts today", () => {
    expect(pick({ firstDayScores, usedMediaIds: ["rel-v2"] })).toBe("v3");
    expect(pick({ firstDayScores, usedByOthersToday: new Map([["v2", 1]]) })).toBe("v3");
  });

  it("only considers the top 10 scores", () => {
    const media = Array.from({ length: 12 }, (_, index) => ({
      id: `rel-r${index}`, media_asset_id: `r${index}`, media_kind: "VIDEO" as const, position: index,
    }));
    const scores = new Map(media.slice(0, 11).map((item, index) => [item.media_asset_id, 1000 - index]));
    const busy = new Map(media.slice(0, 10).map((item) => [item.media_asset_id, 1]));
    expect(pick({ media, firstDayScores: scores, usedByOthersToday: busy })).toBe("r0");
  });

  it("falls back to the random draw once ranked videos run out", () => {
    expect(pick({ firstDayScores, usedMediaIds: ["rel-v1", "rel-v2", "rel-v3"], random: () => 3 })).toBe("v4");
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npm test -- tests/unit/automation.test.ts`
Expected: FAIL — `firstDayScores` ignorado (escolhe por sorteio).

- [ ] **Step 3: Implementar em `chooseLoopMedia`**

Adicionar `firstDayScores?: Map<string, number>` ao input e `export const RANKED_FIRST_POSTS = 10`. Depois do `if (!pool.length) return null;` e antes da regra atual, tentar o ranking; se sobrar candidato, ele é o `selected`, senão segue a regra atual sem mudança. Atualizar o comentário do topo da função.

```ts
const usage = (item: LoopMediaRow) => input.usedByOthersToday.get(item.media_asset_id) ?? 0;
const score = (item: LoopMediaRow) => input.firstDayScores?.get(item.media_asset_id);
const ranked = pool
  .filter((item) => score(item) !== undefined && !used.has(item.id))
  .sort((a, b) => score(b)! - score(a)!)
  .slice(0, RANKED_FIRST_POSTS)
  .filter((item) => !input.lastPostedToday.has(item.media_asset_id));
// reduce mantém o primeiro no empate, que é o de maior nota.
if (ranked.length) selected = ranked.reduce((best, item) => (usage(item) < usage(best) ? item : best));
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npm test -- tests/unit/automation.test.ts`
Expected: PASS (testes antigos inclusive — sem `firstDayScores` nada muda).

- [ ] **Step 5: Escrever o teste de integração que falha** (em `describe("loops")` de `tests/integration/automation.integration.test.ts`)

`it("starts new accounts with the best first-day videos and returns to the draw after 10 posts")`:
1. `createAccounts(2, "ranked_loop")` → `account` (vai para o loop) e `other` (fica fora); `createMedia("VIDEO", 10)` → `top` = o primeiro, os outros 9 sem nota.
2. **Antes** do `createLoop` (o primeiro job sai nele): inserir uma campanha (como em `insights-sync.integration.test.ts:22`), um job `PUBLISHED` de `other` nessa campanha (`direct_media_asset_id = top`, `meta_media_id = 'ranked_top'`, `published_at = now() - interval '2 days'`, sem `loop_id`) e a linha de `account_media` correspondente (`id = 'ranked_top'`, `instagram_account_id = other`, `media_type 'VIDEO'`, `product_type 'REELS'`, `posted_at = now() - interval '2 days'`, `views_24h = 1000`, `reach_24h = 400`, `published_job_id` = esse job).
3. `createLoop(loopInput({ ..., accountIds: [account.id], media }))` → o job criado tem `direct_media_asset_id = top`.
4. Encerrar a fase: marcar esse job `FAILED`; inserir 10 jobs `PUBLISHED` do `account` com `loop_id` do loop, `campaign_id` do loop, `direct_media_asset_id` = um dos 9 sem nota, `published_at = now() - interval '2 days'`; inserir um job `PUBLISHED` de `other` com `loop_id` do loop, `direct_media_asset_id = top`, `published_at = now()` (deixa `top` "usado por outra conta hoje").
5. `scheduleNextLoopJob({ organizationId, loopId, accountId: account.id, runAt: new Date() })` → o novo job **não** tem `direct_media_asset_id = top` (fora da fase vale o sorteio atual, que evita o vídeo usado hoje; na fase sairia `top`).

- [ ] **Step 6: Rodar e ver falhar**

Run: `npm run test:integration -- tests/integration/automation.integration.test.ts -t "best first-day"`
Expected: FAIL no passo 3 (primeiro job sai por sorteio entre 10 vídeos; passa por acaso em ~10% das vezes — se passar, rode de novo).

- [ ] **Step 7: Implementar em `scheduleNextLoopJob`**

Depois da consulta de `media`: contar `PUBLISHED` da conta no loop; se `< RANKED_FIRST_POSTS` e houver mídia, buscar as notas e passar `firstDayScores` para `chooseLoopMedia` (fora da fase, não roda a consulta e não passa o mapa).

```sql
SELECT count(*)::int AS published FROM publication_jobs
WHERE organization_id = ${org} AND loop_id = ${loop} AND instagram_account_id = ${account} AND status = 'PUBLISHED'
```

```sql
-- ponytail: varre os posts com foto da organização a cada agendamento na fase; índice parcial em account_media se ficar lento.
SELECT job.direct_media_asset_id AS media_asset_id,
  avg(coalesce(m.views_24h, 0) + coalesce(m.reach_24h, 0))::float8 AS score
FROM account_media m
JOIN publication_jobs job ON job.organization_id = m.organization_id AND job.id = m.published_job_id
WHERE m.organization_id = ${org} AND (m.views_24h IS NOT NULL OR m.reach_24h IS NOT NULL)
  AND job.direct_media_asset_id = ANY(${media.map((row) => row.media_asset_id)}::uuid[])
GROUP BY job.direct_media_asset_id
```

- [ ] **Step 8: Rodar e ver passar**

Run: `npm run test:integration -- tests/integration/automation.integration.test.ts` e `npm test` e `npm run typecheck`
Expected: tudo PASS, sem erros de tipo.

- [ ] **Step 9: Commit**

```bash
git add src/server/automation.ts tests/unit/automation.test.ts tests/integration/automation.integration.test.ts
git commit -m "feat: primeiros 10 posts da conta no loop seguem o ranking de 24h"
```
