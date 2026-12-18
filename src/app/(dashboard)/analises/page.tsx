import Link from "next/link";
import { z } from "zod";
import { refreshInsightsAction } from "@/app/actions";
import { getSqlClient } from "@/db/client";
import { BarChart, LineChart } from "@/components/charts";
import { Delta, EmptyState, formatDate, formatNumber, MessageBanner, MetricCard, PageHeader, Panel, StatusBadge, initials } from "@/components/ui";
import {
  deltaPercent, findAnalyticsAccountIds, loadAnalytics, MEDIA_ORDERS, RANKING_ORDERS, resolvePeriod,
  type MediaOrder, type MediaRow, type PeriodDays, type RankingOrder, type Totals,
} from "@/server/analytics";
import { requireAdmin } from "@/server/auth";
import { InstagramConnectButton } from "@/components/instagram-connect-button";
import { listMetaApps } from "@/server/meta-apps";
import { fetchPerfilMetrics, indexByPerfil, normalizePerfil } from "@/lib/orbihbot";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

type Query = Record<string, string | string[] | undefined>;
type PageProps = { searchParams: Promise<Query> };

// [valor na URL, rótulo, dias, quantos dias atrás termina]
const PERIODS: ReadonlyArray<readonly [string, string, PeriodDays, number]> = [
  ["hoje", "Hoje", 1, 0], ["ontem", "Ontem", 1, 1],
  ["7", "Últimos 7 dias", 7, 0], ["30", "Últimos 30 dias", 30, 0], ["90", "Últimos 90 dias", 90, 0],
];
const MEDIA_TYPES = [
  ["", "Todas"], ["REELS", "Reels"], ["FEED", "Posts"], ["STORY", "Stories"],
] as const;

const PRIMARY_CARDS: Array<{ label: string; key: keyof Totals; tone?: "success" | "danger" | "brand"; invert?: true }> = [
  { label: "Seguidores", key: "followers", tone: "brand" },
  { label: "Seguidores ganhos", key: "gains", tone: "success" },
  { label: "Seguidores perdidos", key: "lost", tone: "danger", invert: true },
  { label: "Variação líquida", key: "netChange" },
  { label: "Alcance", key: "reach" },
  { label: "Visualizações", key: "views" },
  { label: "Visitas ao perfil", key: "profileViews" },
  { label: "Interações", key: "totalInteractions" },
  { label: "Curtidas", key: "likes" },
  { label: "Comentários", key: "comments" },
  { label: "Compartilhamentos", key: "shares" },
  { label: "Salvamentos", key: "saves" },
];

const SECONDARY_CARDS: Array<{ label: string; key: keyof Totals }> = [
  { label: "Cliques no link", key: "websiteClicks" },
  { label: "Toques em links do perfil", key: "profileLinksTaps" },
  { label: "Respostas de story", key: "replies" },
  { label: "Contas engajadas", key: "accountsEngaged" },
  { label: "Mídias no período", key: "mediaCount" },
  { label: "Publicadas via redegestor", key: "mediaByTool" },
];

function first(value?: string | string[]) {
  return Array.isArray(value) ? value[0] : value;
}

function pick<T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {
  return allowed.find((item) => item === value);
}

function buildHref(base: Record<string, string | undefined>, overrides: Record<string, string | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...base, ...overrides })) if (value) params.set(key, value);
  const query = params.toString();
  return query ? `/analises?${query}` : "/analises";
}

function shortDay(day: string) {
  const [, month, dayOfMonth] = day.split("-");
  return `${dayOfMonth}/${month}`;
}

function minutesAgo(date: Date | null) {
  return date ? Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 60_000)) : null;
}

function safeUrl(value: string | null | undefined) {
  return value && /^https?:\/\//i.test(value) ? value : undefined;
}

function productLabel(productType: string) {
  return ({ REELS: "Reel", FEED: "Post", STORY: "Story" } as Record<string, string>)[productType] ?? productType;
}

function extraMetric(row: MediaRow) {
  if (row.product_type === "REELS") {
    return row.reels_avg_watch_time_ms === null ? "—" : `${(row.reels_avg_watch_time_ms / 1000).toFixed(1)}s assistidos`;
  }
  if (row.product_type === "STORY") {
    return `${formatNumber(row.story_taps_forward)} avanços · ${formatNumber(row.story_taps_back)} voltas · ${formatNumber(row.story_exits)} saídas`;
  }
  return `${formatNumber(row.follows)} seguidores ganhos`;
}

export default async function AnalyticsPage({ searchParams }: PageProps) {
  const user = await requireAdmin("analises");
  const query = await searchParams;
  const [periodKey, , periodDays, periodDaysAgo] = PERIODS.find(([value]) => value === first(query.periodo)) ?? PERIODS[3];
  const accountId = z.uuid().safeParse(first(query.conta)).data;
  const groupId = z.uuid().safeParse(first(query.grupo)).data;
  const loopId = z.uuid().safeParse(first(query.loop)).data;
  const search = (first(query.busca) ?? "").trim();
  const mediaType = pick(first(query.tipo), ["FEED", "REELS", "STORY"] as const);
  const rankingOrder: RankingOrder = pick(first(query.ordem), RANKING_ORDERS) ?? "reach";
  const mediaOrder: MediaOrder = pick(first(query.ordem_midia), MEDIA_ORDERS) ?? "views";
  const base = {
    periodo: periodKey, conta: accountId, grupo: groupId, loop: loopId, busca: search || undefined, tipo: mediaType,
    ordem: rankingOrder === "reach" ? undefined : rankingOrder, ordem_midia: mediaOrder === "views" ? undefined : mediaOrder,
  };

  const sql = getSqlClient();
  const [accounts, groups, loops, [setting], apps] = await Promise.all([
    sql<Array<{ id: string; username: string; display_name: string | null; profile_picture_url: string | null; status: string; biography: string | null; website: string | null; followers_count: number | null; follows_count: number | null; media_count: number | null }>>`
      SELECT account.id, account.username, account.display_name, account.profile_picture_url, account.status, account.biography, account.website,
        latest.followers_count, latest.follows_count, latest.media_count
      FROM instagram_accounts account
      LEFT JOIN LATERAL (
        SELECT followers_count, follows_count, media_count FROM account_daily_metrics
        WHERE organization_id = ${user.organizationId}
          AND instagram_account_id = account.id AND followers_count IS NOT NULL ORDER BY day DESC LIMIT 1
      ) latest ON true
      WHERE account.organization_id = ${user.organizationId}
        AND (account.status <> 'DISCONNECTED' OR account.insights_synced_at IS NOT NULL)
      ORDER BY account.username
    `,
    sql<Array<{ id: string; name: string }>>`
      SELECT id, name FROM account_groups WHERE organization_id = ${user.organizationId} ORDER BY name
    `,
    sql<Array<{ id: string; name: string; status: string }>>`
      SELECT id, name, status FROM loops WHERE organization_id = ${user.organizationId} ORDER BY name
    `,
    sql<Array<{ default_timezone: string }>>`
      SELECT coalesce((SELECT default_timezone FROM settings WHERE organization_id = ${user.organizationId}), 'America/Sao_Paulo') AS default_timezone
    `,
    listMetaApps(user.organizationId),
  ]);

  // instagestor: conectar/reconectar vai direto ao app oficial aprovado, sem seletor de Meta App.
  const directConnect = process.env.INSTAGRAM_DIRECT_CONNECT === "true";
  const requestedAccount = accountId ? accounts.find((account) => account.id === accountId) : undefined;
  const selectedGroup = groups.find((group) => group.id === groupId);
  const selectedLoop = loops.find((loop) => loop.id === loopId);
  const filterError = (first(query.conta) && !requestedAccount) || (first(query.grupo) && !selectedGroup)
    || (first(query.loop) && !selectedLoop) ? "Filtro inválido: conta, grupo ou loop não encontrado." : undefined;
  const hasFilters = Boolean(search || first(query.conta) || first(query.grupo) || first(query.loop));
  const accountIds = filterError ? [] : hasFilters
    ? await findAnalyticsAccountIds({ organizationId: user.organizationId, accountId, groupId, loopId, search }) : null;
  const selectedAccount = requestedAccount && accountIds?.includes(requestedAccount.id) ? requestedAccount : undefined;
  const noMatchingAccounts = accountIds?.length === 0;
  const title = selectedAccount ? selectedAccount.display_name ?? `@${selectedAccount.username}`
    : [selectedLoop ? `Loop ${selectedLoop.name}` : "", selectedGroup ? `Grupo ${selectedGroup.name}` : "",
      search ? `Busca: ${search}` : ""].filter(Boolean).join(" · ") || "Todas as contas";

  const period = resolvePeriod(periodDays, setting.default_timezone, new Date(), periodDaysAgo);
  const [data, orbih] = await Promise.all([
    loadAnalytics({ organizationId: user.organizationId, accountIds, period, mediaType, rankingOrder, mediaOrder }),
    fetchPerfilMetrics(user.organizationId, { de: period.from, ate: period.to }),
  ]);
  const orbihByPerfil = orbih.state === "ok" ? indexByPerfil(orbih.metrics) : null;
  const orbihAccounts = accountIds ? accounts.filter((account) => accountIds.includes(account.id)) : accounts;
  const orbihRows = orbihByPerfil
    ? orbihAccounts
        .map((account) => ({ account, metric: orbihByPerfil.get(normalizePerfil(account.username)) ?? null }))
        .sort((a, b) =>
          (b.metric?.faturamentoCentavos ?? 0) - (a.metric?.faturamentoCentavos ?? 0)
          || (b.metric?.vendas ?? 0) - (a.metric?.vendas ?? 0)
          || a.account.username.localeCompare(b.account.username))
    : [];
  const ago = minutesAgo(data.syncedAt);
  const stale = ago !== null && ago > 180;
  const nothingToShow = !data.ranking.length && !data.missingScope.length;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Análises"
        title={title}
        description={
          ago === null
            ? "Nenhum sync de insights concluído ainda."
            : `Dados atualizados há ${ago < 60 ? `${ago} min` : `${Math.round(ago / 60)} h`} · os últimos 2 dias ainda podem mudar.`
        }
        actions={
          <>
            <form action={refreshInsightsAction}>
              {selectedAccount ? <input type="hidden" name="accountId" value={selectedAccount.id} /> : null}
              <input type="hidden" name="returnTo" value={buildHref(base, {})} />
              <button className="button button-secondary" type="submit">Atualizar agora</button>
            </form>
            <Link className="button button-ghost" href="/analises/banidas">Histórico de banidas</Link>
          </>
        }
      />
      <MessageBanner error={filterError ?? first(query.erro)} success={first(query.ok)} />
      {stale ? (
        <div className="message-banner message-error" role="status">
          <strong>Sync atrasado</strong>
          <span>O último sync foi há mais de 3 horas. Verifique se o worker está rodando.</span>
        </div>
      ) : null}

      <form className="analytics-filters" method="get" action="/analises">
        {mediaType ? <input type="hidden" name="tipo" value={mediaType} /> : null}
        <input type="hidden" name="ordem" value={rankingOrder} />
        <input type="hidden" name="ordem_midia" value={mediaOrder} />
        <label>
          Buscar conta
          <span className="analytics-search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" />
            </svg>
            <input type="search" name="busca" defaultValue={search} placeholder="@usuário ou nome" />
          </span>
        </label>
        <label>
          Período
          <select name="periodo" defaultValue={periodKey}>
            {PERIODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>
          Conta
          <select name="conta" defaultValue={requestedAccount?.id ?? ""}>
            <option value="">Todas</option>
            {accounts.map((account) => <option key={account.id} value={account.id}>@{account.username}</option>)}
          </select>
        </label>
        <label>
          Grupo
          <select name="grupo" defaultValue={selectedGroup?.id ?? ""}>
            <option value="">Nenhum</option>
            {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        </label>
        <label>
          Loop inteligente
          <select name="loop" defaultValue={selectedLoop?.id ?? ""}>
            <option value="">Todos os loops</option>
            {loops.map((loop) => <option key={loop.id} value={loop.id}>{loop.name}{loop.status === "PAUSED" ? " (pausado)" : ""}</option>)}
          </select>
        </label>
        <button className="button button-primary" type="submit">Aplicar</button>
      </form>
      {selectedLoop ? <p className="muted">Desempenho geral das contas vinculadas atualmente a este loop, incluindo publicações manuais.</p> : null}

      <Panel
        title="Vendas por perfil (orbihBot)"
        description={orbih.state === "ok" ? "Atribuição last-touch do orbihBot para o período selecionado." : undefined}
      >
        {orbih.state === "unconfigured" ? (
          <EmptyState
            title="Integração orbihBot não configurada"
            description="Configure o token read-only da conta orbihBot para ver as vendas atribuídas a cada perfil."
            action={user.organizationRole !== "MEMBER" ? <Link className="button button-secondary" href="/configuracoes">Configurar orbihBot</Link> : undefined}
          />
        ) : orbih.state === "unauthorized" ? (
          <p className="panel-placeholder">
            Token orbihBot não autorizado (401).{" "}
            {user.organizationRole !== "MEMBER" ? <Link className="text-link" href="/configuracoes">Revisar o token em Configurações</Link> : "Avise o administrador da conta."}
          </p>
        ) : orbih.state === "error" ? (
          <p className="panel-placeholder">Não foi possível consultar o orbihBot agora. Os números voltam assim que a API responder.</p>
        ) : orbihRows.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Conta</th>
                  <th scope="col">Vendas</th>
                  <th scope="col">Faturamento</th>
                  <th scope="col">Leads</th>
                  <th scope="col">Cliques</th>
                </tr>
              </thead>
              <tbody>
                {orbihRows.map(({ account, metric }) => (
                  <tr key={account.id}>
                    <td data-label="Conta">@{account.username}</td>
                    <td data-label="Vendas">{formatNumber(metric?.vendas ?? 0)}</td>
                    <td data-label="Faturamento">{money.format((metric?.faturamentoCentavos ?? 0) / 100)}</td>
                    <td data-label="Leads">{formatNumber(metric?.leads ?? 0)}</td>
                    <td data-label="Cliques">{formatNumber(metric?.cliques ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="panel-placeholder">Nenhuma conta para os filtros atuais.</p>
        )}
      </Panel>

      {data.missingScope.length ? (
        <Panel title={`${data.missingScope.length} conta(s) precisam reconectar para habilitar análises`} description="A permissão de insights só é concedida em uma nova conexão via Meta.">
          <ul className="tag-list">
            {data.missingScope.map((account) => <li key={account.id}>@{account.username}</li>)}
          </ul>
          <InstagramConnectButton apps={apps} directConnect={directConnect} className="button button-secondary">Reconectar via Meta</InstagramConnectButton>
        </Panel>
      ) : null}
      {data.syncErrors.length ? (
        <Panel title={`${data.syncErrors.length} conta(s) com erro no último sync`}>
          <ul className="tag-list">
            {data.syncErrors.map((account) => <li key={account.id}>@{account.username} · <span className="mono-copy">{account.code}</span></li>)}
          </ul>
        </Panel>
      ) : null}

      {selectedAccount ? (
        <section className="account-hero panel">
          <span className="account-avatar account-avatar-large" aria-hidden="true">
            {selectedAccount.profile_picture_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={selectedAccount.profile_picture_url} alt="" referrerPolicy="no-referrer" />
            ) : initials(selectedAccount.display_name ?? selectedAccount.username)}
          </span>
          <div className="account-hero-main">
            <StatusBadge status={selectedAccount.status} />
            <p>@{selectedAccount.username} · {formatNumber(selectedAccount.followers_count)} seguidores · {formatNumber(selectedAccount.follows_count)} seguindo · {formatNumber(selectedAccount.media_count)} publicações</p>
            {selectedAccount.biography ? <p className="muted">{selectedAccount.biography}</p> : null}
            {safeUrl(selectedAccount.website) ? <a className="text-link" href={safeUrl(selectedAccount.website)} rel="noreferrer" target="_blank">{selectedAccount.website}</a> : null}
            <Link className="text-link" href={`/contas/${selectedAccount.id}`}>Ver detalhes operacionais</Link>
          </div>
        </section>
      ) : null}

      {noMatchingAccounts ? (
        <EmptyState title="Nenhuma conta encontrada para esses filtros" description="Ajuste a busca, conta, grupo ou loop selecionado." />
      ) : nothingToShow ? (
        <EmptyState
          title="Nenhuma conta com análises"
          description="Conecte (ou reconecte) contas concedendo a permissão de insights. O worker sincroniza automaticamente em até 1 minuto."
          action={<InstagramConnectButton apps={apps} directConnect={directConnect} className="button button-secondary">Conectar Instagram</InstagramConnectButton>}
        />
      ) : (
        <>
          <section className="metric-grid-analytics" aria-label="Indicadores do período">
            {PRIMARY_CARDS.map((card) => (
              <MetricCard
                key={card.key}
                label={card.label}
                value={formatNumber(data.totals[card.key])}
                tone={card.tone ?? "default"}
                detail={<Delta value={deltaPercent(data.totals[card.key], data.previous[card.key])} invert={card.invert} />}
              />
            ))}
          </section>
          <section className="metric-grid metric-grid-compact" aria-label="Indicadores secundários">
            {SECONDARY_CARDS.map((card) => (
              <MetricCard key={card.key} label={card.label} value={formatNumber(data.totals[card.key])} detail={<Delta value={deltaPercent(data.totals[card.key], data.previous[card.key])} />} />
            ))}
          </section>

          <section className="two-column-grid">
            <Panel>
              <LineChart title="Seguidores por dia" points={data.series.map((point) => ({ label: shortDay(point.day), value: point.followers }))} />
            </Panel>
            <Panel>
              <BarChart
                title="Alcance e visualizações por dia"
                seriesLabels={["Alcance", "Visualizações"]}
                groups={data.series.map((point) => ({ label: shortDay(point.day), values: [point.reach, point.views] }))}
              />
            </Panel>
          </section>

          {!selectedAccount ? (
            <Panel title="Ranking de contas" description="Clique em uma conta para ver só ela">
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Conta</th>
                      <th scope="col">Status</th>
                      {([
                        ["followers", "Seguidores"], ["net_change", "Δ seguidores"], ["reach", "Alcance"],
                        ["views", "Views"], ["total_interactions", "Interações"], ["media_count", "Mídias"],
                      ] as const).map(([key, label]) => (
                        <th scope="col" key={key} aria-sort={rankingOrder === key ? "descending" : undefined}>
                          <Link className="text-link" href={buildHref(base, { ordem: key })}>{label}</Link>
                        </th>
                      ))}
                      <th scope="col">Último sync</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.ranking.map((row) => (
                      <tr key={row.id}>
                        <td data-label="Conta"><Link className="table-primary-link" href={buildHref(base, { conta: row.id })}>@{row.username}</Link></td>
                        <td data-label="Status"><StatusBadge status={row.status} /></td>
                        <td data-label="Seguidores">{formatNumber(row.followers)}</td>
                        <td data-label="Δ seguidores">{row.net_change === null ? "—" : `${row.net_change > 0 ? "+" : ""}${formatNumber(row.net_change)}`}</td>
                        <td data-label="Alcance">{formatNumber(row.reach)}</td>
                        <td data-label="Views">{formatNumber(row.views)}</td>
                        <td data-label="Interações">{formatNumber(row.total_interactions)}</td>
                        <td data-label="Mídias">{formatNumber(row.media_count)}</td>
                        <td data-label="Último sync">{formatDate(row.insights_synced_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          ) : null}

          <Panel
            title="Mídias no período"
            description="Até 20 mídias, ordenadas pela coluna escolhida"
            action={
              <nav className="analytics-tabs" aria-label="Tipo de mídia">
                {MEDIA_TYPES.map(([value, label]) => (
                  <Link key={value || "todas"} className={`button button-small ${(mediaType ?? "") === value ? "button-primary" : "button-secondary"}`} href={buildHref(base, { tipo: value || undefined })}>{label}</Link>
                ))}
              </nav>
            }
          >
            {data.media.length ? (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Mídia</th>
                      <th scope="col">Conta</th>
                      <th scope="col">Tipo</th>
                      {([
                        ["posted_at", "Data"], ["views", "Views"], ["reach", "Alcance"], ["like_count", "Curtidas"],
                        ["comments_count", "Coment."], ["shares", "Compart."], ["saved", "Salv."],
                      ] as const).map(([key, label]) => (
                        <th scope="col" key={key} aria-sort={mediaOrder === key ? "descending" : undefined}>
                          <Link className="text-link" href={buildHref(base, { ordem_midia: key })}>{label}</Link>
                        </th>
                      ))}
                      <th scope="col">Detalhe</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.media.map((row) => (
                      <tr key={row.id}>
                        <td data-label="Mídia">
                          <a className="table-primary-link" href={safeUrl(row.permalink) ?? "#"} rel="noreferrer" target="_blank">
                            {safeUrl(row.thumbnail_url) ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img className="media-thumb-small" src={safeUrl(row.thumbnail_url)} alt="" referrerPolicy="no-referrer" />
                            ) : null}
                            <span className="cell-wrap">{row.caption?.slice(0, 60) || row.id}</span>
                          </a>
                          {row.published_job_id ? <span className="status-badge status-success">via redegestor</span> : null}
                        </td>
                        <td data-label="Conta">@{row.username}</td>
                        <td data-label="Tipo">{productLabel(row.product_type)}</td>
                        <td data-label="Data">{formatDate(row.posted_at)}</td>
                        <td data-label="Views">{formatNumber(row.views)}</td>
                        <td data-label="Alcance">{formatNumber(row.reach)}</td>
                        <td data-label="Curtidas">{formatNumber(row.like_count)}</td>
                        <td data-label="Coment.">{formatNumber(row.comments_count)}</td>
                        <td data-label="Compart.">{formatNumber(row.shares)}</td>
                        <td data-label="Salv.">{formatNumber(row.saved)}</td>
                        <td data-label="Detalhe" className="cell-wrap">{extraMetric(row)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="panel-placeholder">Nenhuma mídia sincronizada no período.</p>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
