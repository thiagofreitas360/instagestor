import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getSqlClient } from "@/db/client";
import { claimJob, processClaimedJob } from "@/jobs/queue";
import { encryptToken } from "@/lib/crypto";
import {
  autoEnrollNewAccount, createLoop, createSchedule, deleteLoop, scheduleNextLoopJob, setAutoEnrollLoop,
  setLoopStatus, updateLoop, updateSchedule, type LoopInput,
} from "@/server/automation";
import { disconnectAccount } from "@/server/accounts";
import { deleteMediaFolder, moveMedia } from "@/server/media";
import { createAccounts, createOrganization, createUser, TEST_ORGANIZATION_ID } from "./helpers";

async function createMedia(kind: "IMAGE" | "VIDEO", count: number, organizationId = TEST_ORGANIZATION_ID) {
  const sql = getSqlClient();
  const [folder] = await sql<Array<{ id: string }>>`
    INSERT INTO media_folders (organization_id, name)
    VALUES (${organizationId}, ${`Automação ${randomUUID()}`})
    RETURNING id
  `;
  return sql<Array<{ id: string; folder_id: string }>>`
    INSERT INTO media_assets ${sql(Array.from({ length: count }, (_, index) => ({
      organization_id: organizationId,
      original_filename: `${kind.toLowerCase()}-${index}`,
      storage_provider: "LOCAL",
      storage_key: `automation/${randomUUID()}`,
      mime_type: kind === "VIDEO" ? "video/mp4" : "image/jpeg",
      media_kind: kind,
      size_bytes: 1024,
      checksum_sha256: randomUUID().replaceAll("-", "").repeat(2),
      folder_id: folder.id,
      processing_status: "READY",
    })))}
    RETURNING id, folder_id
  `;
}

function loopInput(input: {
  actorUserId: string;
  name: string;
  accountIds: string[];
  media: Array<{ id: string; folder_id: string }>;
}): LoopInput {
  return {
    organizationId: TEST_ORGANIZATION_ID,
    actorUserId: input.actorUserId,
    name: input.name,
    minIntervalMinutes: 25,
    maxIntervalMinutes: 60,
    firstPostDelayMinutes: null,
    dailyLimitPerAccount: 10,
    autoCommentDelayMinutes: 5,
    tieredLimits: false,
    tierFollowerThreshold: 10000,
    tier1DailyLimit: 10,
    tier1MinIntervalMinutes: 60,
    tier1MaxIntervalMinutes: 120,
    mediaType: "REELS",
    mediaFolderId: input.media[0].folder_id,
    imageEveryN: 1,
    noRepeat: false,
    accountIds: input.accountIds,
    mediaIds: input.media.map((asset) => asset.id),
  };
}

describe("loops", () => {
  it("keeps accounts exclusive between loops and releases them when removed or deleted", async () => {
    const actorUserId = await createUser("exclusive-loop@example.test");
    const accounts = await createAccounts(2, "exclusive_loop");
    const firstMedia = await createMedia("VIDEO", 1);
    const secondMedia = await createMedia("VIDEO", 1);
    const first = await createLoop(loopInput({
      actorUserId,
      name: "Loop original",
      accountIds: accounts.map((account) => account.id),
      media: firstMedia,
    }));

    await expect(createLoop(loopInput({
      actorUserId,
      name: "Loop conflitante",
      accountIds: [accounts[0].id],
      media: secondMedia,
    }))).rejects.toThrow(/já pertence ao loop "Loop original"/);

    await updateLoop(first.loopId, loopInput({
      actorUserId,
      name: "Loop original",
      accountIds: [accounts[1].id],
      media: firstMedia,
    }));
    const second = await createLoop(loopInput({
      actorUserId,
      name: "Loop secundário",
      accountIds: [accounts[0].id],
      media: secondMedia,
    }));
    await setLoopStatus(second.loopId, "PAUSED", actorUserId, TEST_ORGANIZATION_ID);
    await expect(createLoop(loopInput({
      actorUserId,
      name: "Loop ainda conflitante",
      accountIds: [accounts[0].id],
      media: firstMedia,
    }))).rejects.toThrow(/Loop secundário/);

    await deleteLoop(second.loopId, actorUserId, TEST_ORGANIZATION_ID);
    await expect(createLoop(loopInput({
      actorUserId,
      name: "Loop liberado",
      accountIds: [accounts[0].id],
      media: secondMedia,
    }))).resolves.toMatchObject({ scheduledCount: 1 });
  });

  it("re-adds an account previously removed from the same loop", async () => {
    const actorUserId = await createUser("readd-loop@example.test");
    const accounts = await createAccounts(2, "readd_loop");
    const media = await createMedia("VIDEO", 1);
    const input = (accountIds: string[]) => loopInput({ actorUserId, name: "Loop readição", accountIds, media });
    const created = await createLoop(input(accounts.map((account) => account.id)));

    await updateLoop(created.loopId, input([accounts[1].id]));
    const [orphan] = await getSqlClient()`
      SELECT 1 FROM loop_account_state WHERE loop_id = ${created.loopId} AND instagram_account_id = ${accounts[0].id}
    `;
    expect(orphan).toBeUndefined();
    await getSqlClient()`
      INSERT INTO loop_account_state (organization_id, loop_id, instagram_account_id, finished)
      VALUES (${TEST_ORGANIZATION_ID}, ${created.loopId}, ${accounts[0].id}, true)
    `;
    await expect(updateLoop(created.loopId, input(accounts.map((account) => account.id)))).resolves.toBeUndefined();
    const [state] = await getSqlClient()<Array<{ finished: boolean }>>`
      SELECT finished FROM loop_account_state WHERE loop_id = ${created.loopId} AND instagram_account_id = ${accounts[0].id}
    `;
    expect(state.finished).toBe(false);
  });

  it("accepts only media from the selected folder and protects folders in use", async () => {
    const actorUserId = await createUser("folder-loop@example.test");
    const [account] = await createAccounts(1, "folder_loop");
    const selectedMedia = await createMedia("VIDEO", 1);
    const otherMedia = await createMedia("VIDEO", 1);
    const invalid = loopInput({ actorUserId, name: "Pasta inválida", accountIds: [account.id], media: otherMedia });
    invalid.mediaFolderId = selectedMedia[0].folder_id;
    await expect(createLoop(invalid)).rejects.toThrow(/pasta selecionada/);

    await createLoop(loopInput({ actorUserId, name: "Pasta válida", accountIds: [account.id], media: selectedMedia }));
    await expect(deleteMediaFolder(selectedMedia[0].folder_id, actorUserId, TEST_ORGANIZATION_ID))
      .rejects.toThrow(/usada pelo loop "Pasta válida"/);
  });

  it("allows only one concurrent loop to claim an account", async () => {
    const actorUserId = await createUser("concurrent-loop@example.test");
    const [account] = await createAccounts(1, "concurrent_loop");
    const firstMedia = await createMedia("VIDEO", 1);
    const secondMedia = await createMedia("VIDEO", 1);
    const results = await Promise.allSettled([
      createLoop(loopInput({ actorUserId, name: "Concorrente A", accountIds: [account.id], media: firstMedia })),
      createLoop(loopInput({ actorUserId, name: "Concorrente B", accountIds: [account.id], media: secondMedia })),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  });

  it("runs a limited pool once per account without repetition", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("limited-loop@example.test");
    const [account] = await createAccounts(1, "limited_loop");
    const media = await createMedia("VIDEO", 2);
    const created = await createLoop({
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Loop limitado",
      minIntervalMinutes: 25,
      maxIntervalMinutes: 25,
      dailyLimitPerAccount: 10,
      autoCommentDelayMinutes: 5,
      tieredLimits: false,
      tierFollowerThreshold: 10000,
      tier1DailyLimit: 10,
      tier1MinIntervalMinutes: 60,
      tier1MaxIntervalMinutes: 120,
      mediaType: "REELS",
      mediaFolderId: media[0].folder_id,
      imageEveryN: 1,
      noRepeat: true,
      accountIds: [account.id],
      mediaIds: media.map((asset) => asset.id),
    });
    expect(created.scheduledCount).toBe(1);
    // Reels do loop vão para a aba Reels e também para o feed (a fila lê share_to_feed da campanha).
    const [campaign] = await sql<Array<{ share_to_feed: boolean }>>`
      SELECT campaign.share_to_feed FROM loops JOIN campaigns campaign ON campaign.id = loops.campaign_id
      WHERE loops.id = ${created.loopId}
    `;
    expect(campaign.share_to_feed).toBe(true);

    const first = (await sql<Array<{ id: string; direct_media_asset_id: string }>>`
      SELECT id, direct_media_asset_id FROM publication_jobs WHERE loop_id = ${created.loopId}
    `)[0];
    await sql`UPDATE publication_jobs SET status = 'PUBLISHED', published_at = now() WHERE id = ${first.id}`;
    await scheduleNextLoopJob({ organizationId: TEST_ORGANIZATION_ID, loopId: created.loopId, accountId: account.id, runAt: new Date() });

    const jobs = await sql<Array<{ id: string; direct_media_asset_id: string }>>`
      SELECT id, direct_media_asset_id FROM publication_jobs WHERE loop_id = ${created.loopId} ORDER BY created_at
    `;
    expect(jobs).toHaveLength(2);
    expect(jobs[1].direct_media_asset_id).not.toBe(first.direct_media_asset_id);
    await sql`UPDATE publication_jobs SET status = 'PUBLISHED', published_at = now() WHERE id = ${jobs[1].id}`;
    await expect(scheduleNextLoopJob({
      organizationId: TEST_ORGANIZATION_ID,
      loopId: created.loopId,
      accountId: account.id,
      runAt: new Date(),
    })).resolves.toBeNull();
    const [state] = await sql<Array<{ finished: boolean }>>`
      SELECT finished FROM loop_account_state WHERE loop_id = ${created.loopId} AND instagram_account_id = ${account.id}
    `;
    expect(state.finished).toBe(true);
  });

  it("adds media entering the loop folder to the pool and resumes finished accounts", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("folder-sync@example.test");
    const [account] = await createAccounts(1, "folder_sync");
    const media = await createMedia("VIDEO", 1);
    const created = await createLoop({ ...loopInput({ actorUserId, name: "Loop sincronizado", accountIds: [account.id], media }), noRepeat: true });
    const [job] = await sql<Array<{ id: string }>>`SELECT id FROM publication_jobs WHERE loop_id = ${created.loopId}`;
    await sql`UPDATE publication_jobs SET status = 'PUBLISHED', published_at = now() WHERE id = ${job.id}`;
    await expect(scheduleNextLoopJob({ organizationId: TEST_ORGANIZATION_ID, loopId: created.loopId, accountId: account.id, runAt: new Date() })).resolves.toBeNull();

    const [incoming] = await createMedia("VIDEO", 1);
    const [image] = await createMedia("IMAGE", 1);
    await moveMedia([incoming.id, image.id], media[0].folder_id, actorUserId, TEST_ORGANIZATION_ID);
    const pool = await sql<Array<{ media_asset_id: string }>>`SELECT media_asset_id FROM loop_media WHERE loop_id = ${created.loopId} ORDER BY position`;
    // A imagem entra na pasta mas não num loop de Reels.
    expect(pool.map((row) => row.media_asset_id)).toEqual([media[0].id, incoming.id]);
    const [state] = await sql<Array<{ finished: boolean }>>`SELECT finished FROM loop_account_state WHERE loop_id = ${created.loopId}`;
    expect(state.finished).toBe(false);
    const next = await scheduleNextLoopJob({ organizationId: TEST_ORGANIZATION_ID, loopId: created.loopId, accountId: account.id, runAt: new Date() });
    expect(next).not.toBeNull();
    const [scheduled] = await sql<Array<{ direct_media_asset_id: string }>>`SELECT direct_media_asset_id FROM publication_jobs WHERE id = ${next}`;
    expect(scheduled.direct_media_asset_id).toBe(incoming.id);
  });

  it("gives each account entering the loop together a different video", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("distinct-loop@example.test");
    const accounts = await createAccounts(5, "distinct_loop");
    const media = await createMedia("VIDEO", 5);
    const created = await createLoop({
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Loop sorteado",
      minIntervalMinutes: 25,
      maxIntervalMinutes: 25,
      dailyLimitPerAccount: 10,
      autoCommentDelayMinutes: 5,
      tieredLimits: false,
      tierFollowerThreshold: 10000,
      tier1DailyLimit: 10,
      tier1MinIntervalMinutes: 60,
      tier1MaxIntervalMinutes: 120,
      mediaType: "REELS",
      mediaFolderId: media[0].folder_id,
      imageEveryN: 1,
      noRepeat: false,
      accountIds: accounts.map((account) => account.id),
      mediaIds: media.map((asset) => asset.id),
    });
    expect(created.scheduledCount).toBe(5);
    const jobs = await sql<Array<{ direct_media_asset_id: string; scheduled_at: Date }>>`
      SELECT direct_media_asset_id, scheduled_at FROM publication_jobs WHERE loop_id = ${created.loopId} ORDER BY scheduled_at
    `;
    expect(new Set(jobs.map((job) => job.direct_media_asset_id)).size).toBe(5);
    const [membership] = await sql<Array<{ created_at: Date }>>`SELECT created_at FROM loop_accounts WHERE loop_id = ${created.loopId} LIMIT 1`;
    // Todas esperam o intervalo completo desde a entrada, sem atraso acumulado entre contas.
    for (const job of jobs) expect(new Date(job.scheduled_at).getTime() - new Date(membership.created_at).getTime()).toBe(25 * 60_000);
    expect(await claimJob("first-loop-delay")).toBeNull();
  });

  it("starts new accounts with the best first-day videos and returns to the draw after 10 posts", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("ranked-loop@example.test");
    const [account, other] = await createAccounts(2, "ranked_loop");
    const media = await createMedia("VIDEO", 10);
    const [top, ...plain] = media;

    // Antes do loop existir: "other" já postou "top" há 2 dias e a foto de 24h dele foi boa.
    const [campaign] = await sql<Array<{ id: string }>>`
      INSERT INTO campaigns (organization_id, name, publication_type, status, delay_mode, delay_fixed_seconds, target_order, created_by)
      VALUES (${TEST_ORGANIZATION_ID}, 'antiga', 'REEL', 'COMPLETED', 'FIXED', 0, 'SELECTED', ${actorUserId}) RETURNING id
    `;
    const [oldJob] = await sql<Array<{ id: string }>>`
      INSERT INTO publication_jobs (organization_id, campaign_id, direct_media_asset_id, instagram_account_id, scheduled_at, status, meta_media_id, published_at)
      VALUES (${TEST_ORGANIZATION_ID}, ${campaign.id}, ${top.id}, ${other.id}, now() - interval '2 days', 'PUBLISHED', 'ranked_top', now() - interval '2 days')
      RETURNING id
    `;
    await sql`
      INSERT INTO account_media (id, organization_id, instagram_account_id, media_type, product_type, posted_at, views_24h, reach_24h, published_job_id)
      VALUES ('ranked_top', ${TEST_ORGANIZATION_ID}, ${other.id}, 'VIDEO', 'REELS', now() - interval '2 days', 1000, 400, ${oldJob.id})
    `;

    const created = await createLoop(loopInput({ actorUserId, name: "Loop ranqueado", accountIds: [account.id], media }));
    const [first] = await sql<Array<{ id: string; direct_media_asset_id: string }>>`
      SELECT id, direct_media_asset_id FROM publication_jobs WHERE loop_id = ${created.loopId}
    `;
    expect(first.direct_media_asset_id).toBe(top.id);

    // Fase encerrada: 10 posts publicados no loop; "top" já foi usado por outra conta hoje.
    const [loop] = await sql<Array<{ campaign_id: string }>>`SELECT campaign_id FROM loops WHERE id = ${created.loopId}`;
    await sql`UPDATE publication_jobs SET status = 'FAILED' WHERE id = ${first.id}`;
    // Sem isso "top" sairia do ranking por já ter sido usado, e o teste não provaria o limite de 10.
    await sql`UPDATE loop_account_state SET used_media_ids = '{}' WHERE loop_id = ${created.loopId}`;
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    await sql`
      INSERT INTO publication_jobs ${sql(Array.from({ length: 10 }, () => ({
        organization_id: TEST_ORGANIZATION_ID, campaign_id: loop.campaign_id, loop_id: created.loopId,
        direct_media_asset_id: plain[0].id, instagram_account_id: account.id,
        scheduled_at: twoDaysAgo, status: "PUBLISHED", published_at: twoDaysAgo,
      })))}
    `;
    await sql`
      INSERT INTO publication_jobs (organization_id, campaign_id, loop_id, direct_media_asset_id, instagram_account_id, scheduled_at, status, published_at)
      VALUES (${TEST_ORGANIZATION_ID}, ${loop.campaign_id}, ${created.loopId}, ${top.id}, ${other.id}, now(), 'PUBLISHED', now())
    `;
    const next = await scheduleNextLoopJob({ organizationId: TEST_ORGANIZATION_ID, loopId: created.loopId, accountId: account.id, runAt: new Date() });
    const [scheduled] = await sql<Array<{ direct_media_asset_id: string }>>`SELECT direct_media_asset_id FROM publication_jobs WHERE id = ${next}`;
    expect(scheduled.direct_media_asset_id).not.toBe(top.id);
  });

  it("com rankFirstPosts=false volta ao sorteio e não força o top de 24h", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("unranked-loop@example.test");
    const [account, other] = await createAccounts(2, "unranked_loop");
    const media = await createMedia("VIDEO", 5);
    const [top] = media;

    // "other" postou "top" HOJE (conta como usada por outras contas hoje) e a foto de 24h foi ótima.
    const [campaign] = await sql<Array<{ id: string }>>`
      INSERT INTO campaigns (organization_id, name, publication_type, status, delay_mode, delay_fixed_seconds, target_order, created_by)
      VALUES (${TEST_ORGANIZATION_ID}, 'antiga-sorteio', 'REEL', 'COMPLETED', 'FIXED', 0, 'SELECTED', ${actorUserId}) RETURNING id
    `;
    const [oldJob] = await sql<Array<{ id: string }>>`
      INSERT INTO publication_jobs (organization_id, campaign_id, direct_media_asset_id, instagram_account_id, scheduled_at, status, meta_media_id, published_at)
      VALUES (${TEST_ORGANIZATION_ID}, ${campaign.id}, ${top.id}, ${other.id}, now(), 'PUBLISHED', 'unranked_top', now())
      RETURNING id
    `;
    await sql`
      INSERT INTO account_media (id, organization_id, instagram_account_id, media_type, product_type, posted_at, views_24h, reach_24h, published_job_id)
      VALUES ('unranked_top', ${TEST_ORGANIZATION_ID}, ${other.id}, 'VIDEO', 'REELS', now(), 1000, 400, ${oldJob.id})
    `;

    // Ranking ligado escolheria "top" (maior nota). Desligado, o sorteio evita "top" por já ter sido usado hoje.
    const created = await createLoop({ ...loopInput({ actorUserId, name: "Loop sorteio", accountIds: [account.id], media }), rankFirstPosts: false });
    const [first] = await sql<Array<{ direct_media_asset_id: string }>>`
      SELECT direct_media_asset_id FROM publication_jobs WHERE loop_id = ${created.loopId}
    `;
    expect(first.direct_media_asset_id).not.toBe(top.id);
  });

  it("does not rank videos the account already published, even outside this loop", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("reposted-loop@example.test");
    const [account, other] = await createAccounts(2, "reposted_loop");
    const media = await createMedia("VIDEO", 3);
    const [top, second] = media;
    const [campaign] = await sql<Array<{ id: string }>>`
      INSERT INTO campaigns (organization_id, name, publication_type, status, delay_mode, delay_fixed_seconds, target_order, created_by)
      VALUES (${TEST_ORGANIZATION_ID}, 'antiga', 'REEL', 'COMPLETED', 'FIXED', 0, 'SELECTED', ${actorUserId}) RETURNING id
    `;
    // "other" deu nota a "top" (1400) e "second" (500); a própria conta já publicou "top" (ex.: antes de sair e voltar ao loop).
    const published = await sql<Array<{ id: string }>>`
      INSERT INTO publication_jobs ${sql([
        { media: top.id, account: other.id, meta: "reposted_top" },
        { media: second.id, account: other.id, meta: "reposted_second" },
        { media: top.id, account: account.id, meta: null },
      ].map((row, position) => ({
        organization_id: TEST_ORGANIZATION_ID, campaign_id: campaign.id, direct_media_asset_id: row.media, publication_position: position,
        instagram_account_id: row.account, scheduled_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        status: "PUBLISHED", meta_media_id: row.meta, published_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      })))}
      RETURNING id
    `;
    await sql`
      INSERT INTO account_media (id, organization_id, instagram_account_id, media_type, product_type, posted_at, views_24h, reach_24h, published_job_id)
      VALUES ('reposted_top', ${TEST_ORGANIZATION_ID}, ${other.id}, 'VIDEO', 'REELS', now() - interval '2 days', 1000, 400, ${published[0].id}),
        ('reposted_second', ${TEST_ORGANIZATION_ID}, ${other.id}, 'VIDEO', 'REELS', now() - interval '2 days', 300, 200, ${published[1].id})
    `;

    const created = await createLoop(loopInput({ actorUserId, name: "Loop sem repost", accountIds: [account.id], media }));
    const [first] = await sql<Array<{ direct_media_asset_id: string }>>`
      SELECT direct_media_asset_id FROM publication_jobs WHERE loop_id = ${created.loopId}
    `;
    expect(first.direct_media_asset_id).toBe(second.id);
  });

  it("lets each loop account publish without waiting for a stuck account", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("parallel-loop@example.test");
    const accounts = await createAccounts(2, "parallel_loop");
    await sql`UPDATE instagram_accounts SET encrypted_access_token = ${encryptToken("fake-token:integration:integration_account")}`;
    const media = await createMedia("VIDEO", 2);
    const created = await createLoop({
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Loop paralelo",
      minIntervalMinutes: 25,
      maxIntervalMinutes: 25,
      dailyLimitPerAccount: 10,
      autoCommentDelayMinutes: 5,
      tieredLimits: false,
      tierFollowerThreshold: 10000,
      tier1DailyLimit: 10,
      tier1MinIntervalMinutes: 60,
      tier1MaxIntervalMinutes: 120,
      mediaType: "REELS",
      mediaFolderId: media[0].folder_id,
      imageEveryN: 1,
      noRepeat: false,
      accountIds: accounts.map((account) => account.id),
      mediaIds: media.map((asset) => asset.id),
    });
    // A primeira conta ficou presa no limite da Meta; a segunda já está na hora.
    await sql`UPDATE publication_jobs SET status = 'RETRY_WAIT', next_attempt_at = now() + interval '1 hour',
      scheduled_at = now() - interval '10 minutes', last_error_code = 'PUBLISHING_LIMIT' WHERE loop_id = ${created.loopId} AND instagram_account_id = ${accounts[0].id}`;
    await sql`UPDATE publication_jobs SET scheduled_at = now() - interval '1 minute'
      WHERE loop_id = ${created.loopId} AND instagram_account_id = ${accounts[1].id}`;

    const claim = await claimJob("parallel-loop");
    await processClaimedJob(claim!, "parallel-loop");
    const [second] = await sql<Array<{ meta_container_id: string | null }>>`
      SELECT meta_container_id FROM publication_jobs WHERE loop_id = ${created.loopId} AND instagram_account_id = ${accounts[1].id}
    `;
    expect(second.meta_container_id).toMatch(/^fake_/);
  });

  it("deletes a paused loop whose account already published more than once, keeping the history", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("delete-loop@example.test");
    const [account] = await createAccounts(1, "delete_loop");
    const media = await createMedia("VIDEO", 3);
    const created = await createLoop({
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Loop para excluir",
      minIntervalMinutes: 25,
      maxIntervalMinutes: 25,
      dailyLimitPerAccount: 10,
      autoCommentDelayMinutes: 5,
      tieredLimits: false,
      tierFollowerThreshold: 10000,
      tier1DailyLimit: 10,
      tier1MinIntervalMinutes: 60,
      tier1MaxIntervalMinutes: 120,
      mediaType: "REELS",
      mediaFolderId: media[0].folder_id,
      imageEveryN: 1,
      noRepeat: false,
      accountIds: [account.id],
      mediaIds: media.map((asset) => asset.id),
    });
    for (let round = 0; round < 2; round += 1) {
      await sql`UPDATE publication_jobs SET status = 'PUBLISHED', published_at = now()
        WHERE loop_id = ${created.loopId} AND status = 'QUEUED'`;
      await scheduleNextLoopJob({ organizationId: TEST_ORGANIZATION_ID, loopId: created.loopId, accountId: account.id, runAt: new Date() });
    }
    await setLoopStatus(created.loopId, "PAUSED", actorUserId, TEST_ORGANIZATION_ID);

    await expect(deleteLoop(created.loopId, actorUserId, TEST_ORGANIZATION_ID)).resolves.toBeUndefined();

    const jobs = await sql<Array<{ status: string; loop_id: string | null }>>`
      SELECT status, loop_id FROM publication_jobs WHERE instagram_account_id = ${account.id}
    `;
    expect(jobs.filter((job) => job.status === "PUBLISHED")).toHaveLength(2);
    expect(jobs.every((job) => job.loop_id === null)).toBe(true);
  });

  it("rejects accounts and media from another organization", async () => {
    const otherOrganizationId = await createOrganization();
    const actorUserId = await createUser("tenant-loop@example.test");
    const [foreignAccount] = await createAccounts(1, "foreign_loop", otherOrganizationId);
    const [media] = await createMedia("VIDEO", 1);
    await expect(createLoop({
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Loop inválido",
      minIntervalMinutes: 25,
      maxIntervalMinutes: 60,
      dailyLimitPerAccount: 10,
      autoCommentDelayMinutes: 5,
      tieredLimits: false,
      tierFollowerThreshold: 10000,
      tier1DailyLimit: 10,
      tier1MinIntervalMinutes: 60,
      tier1MaxIntervalMinutes: 120,
      mediaType: "REELS",
      mediaFolderId: media.folder_id,
      imageEveryN: 1,
      noRepeat: false,
      accountIds: [foreignAccount.id],
      mediaIds: [media.id],
    })).rejects.toThrow(/outro cliente/);
  });

  it("keeps the loop campaign running when an account is disconnected", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("disconnect-loop@example.test");
    const [account] = await createAccounts(1, "disconnect_loop");
    const [media] = await createMedia("VIDEO", 1);
    const created = await createLoop({
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Loop resiliente",
      minIntervalMinutes: 25,
      maxIntervalMinutes: 60,
      dailyLimitPerAccount: 10,
      autoCommentDelayMinutes: 5,
      tieredLimits: false,
      tierFollowerThreshold: 10000,
      tier1DailyLimit: 10,
      tier1MinIntervalMinutes: 60,
      tier1MaxIntervalMinutes: 120,
      mediaType: "REELS",
      mediaFolderId: media.folder_id,
      imageEveryN: 1,
      noRepeat: false,
      accountIds: [account.id],
      mediaIds: [media.id],
    });
    await disconnectAccount(account.id, actorUserId, TEST_ORGANIZATION_ID);
    const [campaign] = await sql<Array<{ status: string }>>`
      SELECT campaign.status FROM campaigns campaign
      JOIN loops loop ON loop.campaign_id = campaign.id
      WHERE loop.id = ${created.loopId}
    `;
    expect(campaign.status).toBe("RUNNING");
  });

  it("updates account and media differences without recreating the loop", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("update-loop@example.test");
    const accounts = await createAccounts(2, "update_loop");
    const media = await createMedia("VIDEO", 3);
    const created = await createLoop({
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Loop original",
      minIntervalMinutes: 25,
      maxIntervalMinutes: 60,
      dailyLimitPerAccount: 10,
      autoCommentDelayMinutes: 5,
      tieredLimits: false,
      tierFollowerThreshold: 10000,
      tier1DailyLimit: 10,
      tier1MinIntervalMinutes: 60,
      tier1MaxIntervalMinutes: 120,
      mediaType: "REELS",
      mediaFolderId: media[0].folder_id,
      imageEveryN: 1,
      noRepeat: false,
      accountIds: [accounts[0].id],
      mediaIds: [media[0].id, media[1].id],
    });
    await updateLoop(created.loopId, {
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Loop atualizado",
      minIntervalMinutes: 30,
      maxIntervalMinutes: 45,
      dailyLimitPerAccount: 8,
      autoCommentDelayMinutes: 5,
      tieredLimits: false,
      tierFollowerThreshold: 10000,
      tier1DailyLimit: 10,
      tier1MinIntervalMinutes: 60,
      tier1MaxIntervalMinutes: 120,
      mediaType: "REELS",
      mediaFolderId: media[0].folder_id,
      imageEveryN: 1,
      noRepeat: true,
      accountIds: [accounts[1].id],
      mediaIds: [media[1].id, media[2].id],
    });
    const selectedAccounts = await sql<Array<{ id: string }>>`
      SELECT instagram_account_id AS id FROM loop_accounts WHERE loop_id = ${created.loopId}
    `;
    const selectedMedia = await sql<Array<{ id: string }>>`
      SELECT media_asset_id AS id FROM loop_media WHERE loop_id = ${created.loopId} ORDER BY position
    `;
    const jobs = await sql<Array<{ instagram_account_id: string; status: string }>>`
      SELECT instagram_account_id, status FROM publication_jobs WHERE loop_id = ${created.loopId} ORDER BY created_at
    `;
    expect(selectedAccounts.map((row) => row.id)).toEqual([accounts[1].id]);
    expect(selectedMedia.map((row) => row.id)).toEqual([media[1].id, media[2].id]);
    expect(jobs).toEqual([
      { instagram_account_id: accounts[0].id, status: "CANCELLED" },
      { instagram_account_id: accounts[1].id, status: "QUEUED" },
    ]);
  });

  it("applies the small-account interval when follower metrics are in range", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("tier-loop@example.test");
    const [account] = await createAccounts(1, "tier_loop");
    const [media] = await createMedia("VIDEO", 1);
    await sql`
      INSERT INTO account_daily_metrics (organization_id, instagram_account_id, day, followers_count)
      VALUES (${TEST_ORGANIZATION_ID}, ${account.id}, current_date, 5000)
    `;
    const created = await createLoop({
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Loop com faixa",
      autoCommentDelayMinutes: 5,
      minIntervalMinutes: 1,
      maxIntervalMinutes: 1,
      dailyLimitPerAccount: 40,
      tieredLimits: true,
      tierFollowerThreshold: 10000,
      tier1DailyLimit: 10,
      tier1MinIntervalMinutes: 60,
      tier1MaxIntervalMinutes: 60,
      mediaType: "REELS",
      mediaFolderId: media.folder_id,
      imageEveryN: 1,
      noRepeat: false,
      accountIds: [account.id],
      mediaIds: [media.id],
    });
    const [first] = await sql<Array<{ id: string }>>`
      SELECT id FROM publication_jobs WHERE loop_id = ${created.loopId}
    `;
    const completedAt = new Date();
    await sql`UPDATE publication_jobs SET status = 'PUBLISHED', published_at = now() WHERE id = ${first.id}`;
    await scheduleNextLoopJob({
      organizationId: TEST_ORGANIZATION_ID,
      loopId: created.loopId,
      accountId: account.id,
      completedAt,
    });
    const [next] = await sql<Array<{ scheduled_at: Date }>>`
      SELECT scheduled_at FROM publication_jobs
      WHERE loop_id = ${created.loopId} AND status = 'QUEUED'
    `;
    expect(new Date(next.scheduled_at).getTime() - completedAt.getTime()).toBe(60 * 60_000);
  });
});

describe("recurring schedules", () => {
  it("assigns media in order and creates each slot for every selected account", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("schedule@example.test");
    const accounts = await createAccounts(2, "schedule");
    const media = await createMedia("IMAGE", 2);
    const created = await createSchedule({
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Escala semanal",
      startDate: "2030-01-07",
      endDate: "2030-01-07",
      times: ["09:00", "18:00"],
      daysOfWeek: [1],
      timezone: "America/Sao_Paulo",
      mediaType: "IMAGE",
      autoCommentDelayMinutes: 5,
      accountIds: accounts.map((account) => account.id),
      mediaIds: media.map((asset) => asset.id),
    });
    expect(created).toMatchObject({ scheduled: 2, jobs: 4, totalSlots: 2, totalMedia: 2 });
    const [campaign] = await sql<Array<{ share_to_feed: boolean }>>`
      SELECT campaign.share_to_feed FROM schedules JOIN campaigns campaign ON campaign.id = schedules.campaign_id
      WHERE schedules.id = ${created.scheduleId}
    `;
    expect(campaign.share_to_feed).toBe(true);
    const jobs = await sql<Array<{ direct_media_asset_id: string; publication_position: number; scheduled_at: Date }>>`
      SELECT direct_media_asset_id, publication_position, scheduled_at
      FROM publication_jobs WHERE schedule_id = ${created.scheduleId}
      ORDER BY publication_position, instagram_account_id
    `;
    expect(jobs.map((job) => job.publication_position)).toEqual([0, 0, 1, 1]);
    expect(jobs.slice(0, 2).every((job) => job.direct_media_asset_id === media[0].id)).toBe(true);
    expect(jobs.slice(2).every((job) => job.direct_media_asset_id === media[1].id)).toBe(true);
    expect(new Date(jobs[0].scheduled_at).toISOString()).toBe("2030-01-07T12:00:00.000Z");
  });

  it("edits future jobs without recreating already published items", async () => {
    const sql = getSqlClient();
    const actorUserId = await createUser("update-schedule@example.test");
    const [account] = await createAccounts(1, "update_schedule");
    const media = await createMedia("IMAGE", 2);
    const created = await createSchedule({
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Escala original",
      startDate: "2030-01-07",
      endDate: "2030-01-07",
      times: ["09:00", "18:00"],
      daysOfWeek: [1],
      timezone: "America/Sao_Paulo",
      mediaType: "IMAGE",
      autoCommentDelayMinutes: 5,
      accountIds: [account.id],
      mediaIds: media.map((asset) => asset.id),
    });
    const [published] = await sql<Array<{ id: string }>>`
      SELECT id FROM publication_jobs WHERE schedule_id = ${created.scheduleId}
      ORDER BY publication_position LIMIT 1
    `;
    await sql`UPDATE publication_jobs SET status = 'PUBLISHED', published_at = now() WHERE id = ${published.id}`;

    const result = await updateSchedule(created.scheduleId, {
      organizationId: TEST_ORGANIZATION_ID,
      actorUserId,
      name: "Escala atualizada",
      startDate: "2030-01-08",
      endDate: "2030-01-08",
      times: ["10:00", "18:00"],
      daysOfWeek: [2],
      timezone: "America/Sao_Paulo",
      mediaType: "IMAGE",
      autoCommentText: "Confira o link na bio",
      autoCommentDelayMinutes: 15,
      accountIds: [account.id],
      mediaIds: media.map((asset) => asset.id),
    });
    expect(result.rescheduled).toBe(1);
    const jobs = await sql<Array<{
      id: string;
      status: string;
      direct_media_asset_id: string;
      auto_comment_text: string | null;
      scheduled_at: Date;
    }>>`
      SELECT id, status, direct_media_asset_id, auto_comment_text, scheduled_at
      FROM publication_jobs WHERE schedule_id = ${created.scheduleId}
      ORDER BY status DESC
    `;
    expect(jobs).toHaveLength(2);
    expect(jobs.find((job) => job.id === published.id)?.status).toBe("PUBLISHED");
    const queued = jobs.find((job) => job.status === "QUEUED")!;
    expect(queued.direct_media_asset_id).toBe(media[1].id);
    expect(queued.auto_comment_text).toBe("Confira o link na bio");
    expect(new Date(queued.scheduled_at).toISOString()).toBe("2030-01-08T21:00:00.000Z");
  });
});

describe("matrícula automática de contas novas", () => {
  it("coloca conta nova no loop configurado e agenda o 1º post; respeita desativar e conta já em loop", async () => {
    const actorUserId = await createUser("auto-enroll@example.test");
    const media = await createMedia("VIDEO", 2);
    const [seed] = await createAccounts(1, "auto_enroll_seed");
    const { loopId } = await createLoop(loopInput({ actorUserId, name: "Loop matrícula", accountIds: [seed.id], media }));
    const sql = getSqlClient();

    // Sem configuração: não matricula (modo manual).
    const [off] = await createAccounts(1, "auto_enroll_off");
    expect(await autoEnrollNewAccount(TEST_ORGANIZATION_ID, off.id)).toBeNull();

    // Configurado: matricula e agenda o primeiro post.
    await setAutoEnrollLoop(TEST_ORGANIZATION_ID, loopId, actorUserId);
    const [fresh] = await createAccounts(1, "auto_enroll_on");
    expect(await autoEnrollNewAccount(TEST_ORGANIZATION_ID, fresh.id)).toBe(loopId);
    const membership = await sql`
      SELECT 1 FROM loop_accounts
      WHERE organization_id = ${TEST_ORGANIZATION_ID} AND loop_id = ${loopId} AND instagram_account_id = ${fresh.id}
    `;
    expect(membership).toHaveLength(1);
    const jobs = await sql`
      SELECT 1 FROM publication_jobs WHERE organization_id = ${TEST_ORGANIZATION_ID} AND instagram_account_id = ${fresh.id}
    `;
    expect(jobs.length).toBeGreaterThan(0);

    // Conta que já está em um loop não é mexida de novo.
    expect(await autoEnrollNewAccount(TEST_ORGANIZATION_ID, fresh.id)).toBeNull();

    // Desmarcar volta ao manual.
    await setAutoEnrollLoop(TEST_ORGANIZATION_ID, null, actorUserId);
    const [after] = await createAccounts(1, "auto_enroll_after");
    expect(await autoEnrollNewAccount(TEST_ORGANIZATION_ID, after.id)).toBeNull();
  });
});
