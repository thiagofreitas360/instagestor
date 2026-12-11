import Link from "next/link";
import { notFound } from "next/navigation";
import { banAccountAction, disconnectAccountAction, refreshInsightsAction, setAccountsConnectionModeAction, unbanAccountAction, verifyAccountAction } from "@/app/actions";
import { getSqlClient } from "@/db/client";
import { ConfirmSubmitButton } from "@/components/confirm-submit-button";
import {
  DefinitionList,
  EmptyState,
  formatDate,
  formatNumber,
  MessageBanner,
  MetricCard,
  PageHeader,
  Panel,
  StatusBadge,
  initials,
} from "@/components/ui";
import { loadAnalytics, resolvePeriod } from "@/server/analytics";
import { requireAdmin } from "@/server/auth";
import { InstagramConnectButton } from "@/components/instagram-connect-button";
import { listMetaApps } from "@/server/meta-apps";
import { AccountNewStatusForm, AccountWarmupForm } from "@/components/account-bulk-selection";
import { AccountWarmupBadge } from "@/components/account-warmup-badge";
import { accountWarmup, type WarmupProfile } from "@/lib/account-warmup";
import { AccountActivity } from "@/components/account-activity";
import { activityDuration, type AccountActivityDates } from "@/lib/account-activity";
import { CONNECTION_MODES, type ConnectionMode } from "@/lib/account-connection-mode";

type Account = AccountActivityDates & {
  id: string;
  instagram_user_id: string;
  username: string;
  display_name: string | null;
  profile_picture_url: string | null;
  account_type: string | null;
  is_new_account: boolean;
  warmup_profile: WarmupProfile | null;
  connection_mode: ConnectionMode | null;
  status: string;
  token_expires_at: Date | null;
  token_last_refreshed_at: Date | null;
  token_last_checked_at: Date | null;
  last_successful_api_call_at: Date | null;
  last_error_at: Date | null;
  last_error_code: string | null;
  last_error_message: string | null;
  publishing_limit_usage: number | null;
  publishing_limit_total: number | null;
  publishing_limit_checked_at: Date | null;
  created_at: Date;
  banned_at: Date | null;
  ban_reason: string | null;
  granted_scopes: string[] | null;
  insights_synced_at: Date | null;
};

type GroupRow = { id: string; name: string };
type Stats = { published: number; pending: number; failed: number };
type Job = {
  id: string;
  campaign_id: string;
  campaign_name: string;
  status: string;
  scheduled_at: Date;
  published_at: Date | null;
  last_error_message: string | null;
};

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ erro?: string | string[]; ok?: string | string[] }>;
};

function first(value?: string | string[]) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AccountDetailPage({ params, searchParams }: PageProps) {
  const user = await requireAdmin("contas");
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const sql = getSqlClient();
  const [[account], groups, [stats], jobs, [lastPeriod], [setting], apps] = await Promise.all([
    sql<Account[]>`
      SELECT id, instagram_user_id, username, display_name, profile_picture_url, account_type, status, is_new_account, warmup_profile,
        connection_mode, token_expires_at, token_last_refreshed_at, token_last_checked_at,
        last_successful_api_call_at, last_error_at, last_error_code, last_error_message,
        publishing_limit_usage, publishing_limit_total, publishing_limit_checked_at, created_at,
        authorized_at, active_started_at, active_ended_at, active_timing_estimated, disconnected_at,
        now() AS activity_observed_at,
        banned_at, ban_reason, granted_scopes, insights_synced_at
      FROM instagram_accounts WHERE organization_id = ${user.organizationId} AND id = ${id} LIMIT 1
    `,
    sql<GroupRow[]>`
      SELECT group_row.id, group_row.name
      FROM account_groups group_row
      JOIN account_group_members member ON member.organization_id = group_row.organization_id AND member.group_id = group_row.id
      WHERE group_row.organization_id = ${user.organizationId} AND member.instagram_account_id = ${id}
      ORDER BY group_row.name
    `,
    sql<Stats[]>`
      SELECT
        count(*) FILTER (WHERE status = 'PUBLISHED')::int AS published,
        count(*) FILTER (WHERE status IN ('QUEUED', 'CLAIMED', 'CREATING_CONTAINER', 'WAITING_FOR_CONTAINER', 'READY_TO_PUBLISH', 'PUBLISHING', 'RETRY_WAIT'))::int AS pending,
        count(*) FILTER (WHERE status IN ('FAILED', 'RECONCILIATION_REQUIRED'))::int AS failed
      FROM publication_jobs WHERE organization_id = ${user.organizationId} AND instagram_account_id = ${id}
    `,
    sql<Job[]>`
      SELECT job.id, job.campaign_id, campaign.name AS campaign_name, job.status,
        job.scheduled_at, job.published_at, job.last_error_message
      FROM publication_jobs job
      JOIN campaigns campaign ON campaign.organization_id = job.organization_id AND campaign.id = job.campaign_id
      WHERE job.organization_id = ${user.organizationId} AND job.instagram_account_id = ${id}
      ORDER BY job.updated_at DESC
      LIMIT 12
    `,
    sql<Array<{ activity: { startedAt: string | null; endedAt: string; days: number | null; estimated: boolean } }>>`
      SELECT metadata_json->'activity' AS activity FROM audit_logs
      WHERE organization_id = ${user.organizationId} AND entity_type = 'instagram_account' AND entity_id = ${id}
        AND metadata_json->'activity'->>'endedAt' IS NOT NULL
      ORDER BY created_at DESC, id DESC LIMIT 1
    `,
    sql<Array<{ default_timezone: string }>>`
      SELECT coalesce((SELECT default_timezone FROM settings WHERE organization_id = ${user.organizationId}), 'America/Sao_Paulo') AS default_timezone
    `,
    listMetaApps(user.organizationId),
  ]);
  if (!account) notFound();
  const warmup = accountWarmup(account.warmup_profile, account.created_at);

  const analytics = await loadAnalytics({ organizationId: user.organizationId, accountIds: [account.id], period: resolvePeriod(30, setting.default_timezone) });
  const hasInsightsScope = account.granted_scopes?.includes("instagram_business_manage_insights") ?? false;
  const isBanned = account.status === "BANNED";

  const mustReconnect = ["REAUTH_REQUIRED", "DISCONNECTED", "DISABLED", "BANNED"].includes(account.status);
  const canVerify = !mustReconnect;
  const totalLimit = account.publishing_limit_total ?? 0;
  const limitUsage = account.publishing_limit_usage ?? 0;
  const remaining = Math.max(0, totalLimit - limitUsage);

  return (
    <div className="page-stack">
      <nav className="breadcrumbs" aria-label="Navegação estrutural">
        <Link href="/contas">Contas</Link><span aria-hidden="true">/</span><span>@{account.username}</span>
      </nav>
      <PageHeader
        eyebrow="Detalhes da conta"
        title={account.display_name ?? `@${account.username}`}
        description={`@${account.username}${account.account_type ? ` · ${account.account_type}` : ""}`}
        actions={
          <>
            {mustReconnect ? (
              <InstagramConnectButton accountId={account.id} apps={apps} directConnect={process.env.INSTAGRAM_DIRECT_CONNECT === "true"}>Reconectar via Meta</InstagramConnectButton>
            ) : (
              <form action={verifyAccountAction}>
                <input type="hidden" name="accountId" value={account.id} />
                <button className="button button-secondary" type="submit">Verificar agora</button>
              </form>
            )}
            {isBanned ? (
              <form action={unbanAccountAction}>
                <input type="hidden" name="accountId" value={account.id} />
                <button className="button button-secondary" type="submit">Desmarcar banimento</button>
              </form>
            ) : null}
            {canVerify ? (
              <form action={disconnectAccountAction}>
                <input type="hidden" name="accountId" value={account.id} />
                <ConfirmSubmitButton className="button button-quiet-danger" message={`Desconectar @${account.username}? Publicações pendentes dessa conta serão canceladas.`}>Desconectar</ConfirmSubmitButton>
              </form>
            ) : null}
          </>
        }
      />
      <MessageBanner error={first(query.erro)} success={first(query.ok)} />

      {isBanned ? (
        <div className="message-banner message-error" role="alert">
          <strong>Conta marcada como banida em {formatDate(account.banned_at)}</strong>
          <span>{account.ban_reason}</span>
        </div>
      ) : null}

      <section className="account-hero panel">
        <span className="account-avatar account-avatar-large" aria-hidden="true">
          {account.profile_picture_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={account.profile_picture_url} alt="" referrerPolicy="no-referrer" />
          ) : initials(account.display_name ?? account.username)}
        </span>
        <div className="account-hero-main">
          <StatusBadge status={account.status} />
          <AccountWarmupBadge profile={account.warmup_profile} />
          {!account.warmup_profile && account.is_new_account ? <span className="new-account-badge">Nova · intervalo 2×</span> : null}
          <p>Primeira conexão em {formatDate(account.created_at, { dateOnly: true })}</p>
          <AccountActivity account={account} />
          {["CONNECTED", "TOKEN_EXPIRING"].includes(account.status) && lastPeriod ? (
            <p>Período anterior: {formatDate(lastPeriod.activity.startedAt, { dateOnly: true })} a {formatDate(lastPeriod.activity.endedAt, { dateOnly: true })}
              {" · "}{activityDuration(lastPeriod.activity.days)}{lastPeriod.activity.estimated ? " (estimado)" : ""}</p>
          ) : null}
        </div>
        <DefinitionList
          items={[
            { label: "ID do Instagram", value: <span className="mono-copy">{account.instagram_user_id}</span> },
            { label: "Última verificação", value: formatDate(account.token_last_checked_at) },
            { label: "Última chamada bem-sucedida", value: formatDate(account.last_successful_api_call_at) },
          ]}
        />
      </section>

      <Panel title="Ritmo de publicação" description="Novas conexões recebem o perfil Balanceado automaticamente">
        <AccountWarmupForm key={account.warmup_profile ?? "OFF"} accountId={account.id} profile={account.warmup_profile} />
        {warmup?.active ? <p className="account-warmup-copy">Dia {warmup.day} de {warmup.durationDays} · teto da etapa: {warmup.dailyLimit} publicações por 24 horas, respeitando o limite menor do loop.</p> : warmup ? <p className="account-warmup-copy">Aquecimento concluído · ritmo normal.</p> : null}
        {!account.warmup_profile && account.is_new_account ? <AccountNewStatusForm key={String(account.is_new_account)} accountId={account.id} isNewAccount={account.is_new_account} /> : null}
      </Panel>

      <Panel title="Tipo de conexão" description="Manual ou automática; separa as contas nos filtros e na estatística de reconexões.">
        <form className="inline-form" action={setAccountsConnectionModeAction}>
          <input type="hidden" name="accountIds" value={account.id} />
          <input type="hidden" name="returnTo" value={`/contas/${account.id}`} />
          <label>
            Conexão
            <select name="connectionMode" defaultValue={account.connection_mode ?? ""} required>
              <option value="" disabled>Não informada</option>
              {Object.entries(CONNECTION_MODES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button className="button button-secondary" type="submit">Salvar</button>
        </form>
      </Panel>

      {account.last_error_message ? (
        <div className="message-banner message-error" role="alert">
          <strong>{account.last_error_code ?? "Erro na conta"}</strong>
          <span>{account.last_error_message}</span>
          {account.last_error_at ? <small>Registrado em {formatDate(account.last_error_at)}</small> : null}
        </div>
      ) : null}

      <section className="metric-grid metric-grid-compact" aria-label="Resultados da conta">
        <MetricCard label="Publicadas" value={stats.published} tone="success" />
        <MetricCard label="Em processamento" value={stats.pending} tone="warning" />
        <MetricCard label="Com atenção" value={stats.failed} tone={stats.failed ? "danger" : "default"} />
        <MetricCard label="Cota disponível" value={totalLimit ? remaining : "—"} detail={totalLimit ? `${limitUsage} de ${totalLimit} usados` : "Ainda não consultada"} />
      </section>

      <Panel
        title="Análises (últimos 30 dias)"
        description={hasInsightsScope
          ? `Último sync: ${formatDate(account.insights_synced_at)}`
          : "Reconecte esta conta via Meta para conceder a permissão de insights."}
        action={hasInsightsScope ? (
          <div className="page-actions">
            {["CONNECTED", "TOKEN_EXPIRING"].includes(account.status) ? (
              <form action={refreshInsightsAction}>
                <input type="hidden" name="accountId" value={account.id} />
                <input type="hidden" name="returnTo" value={`/contas/${account.id}`} />
                <button className="button button-small button-secondary" type="submit">Atualizar agora</button>
              </form>
            ) : null}
            <Link className="text-link" href={`/analises?conta=${account.id}`}>Ver análises completas</Link>
          </div>
        ) : undefined}
      >
        <section className="metric-grid metric-grid-compact">
          <MetricCard label="Seguidores" value={formatNumber(analytics.totals.followers)} tone="brand" />
          <MetricCard label="Alcance" value={formatNumber(analytics.totals.reach)} />
          <MetricCard label="Visualizações" value={formatNumber(analytics.totals.views)} />
          <MetricCard label="Interações" value={formatNumber(analytics.totals.totalInteractions)} />
        </section>
      </Panel>

      <section className="two-column-grid">
        <Panel title="Token e limite" description="Dados operacionais, sem expor credenciais">
          <DefinitionList
            items={[
              { label: "Validade do token", value: formatDate(account.token_expires_at) },
              { label: "Última renovação", value: formatDate(account.token_last_refreshed_at) },
              { label: "Limite consultado em", value: formatDate(account.publishing_limit_checked_at) },
              { label: "Uso informado pela Meta", value: totalLimit ? `${limitUsage} de ${totalLimit}` : "Não disponível" },
            ]}
          />
        </Panel>
        <Panel title="Grupos" description="Segmentações que incluem esta conta" action={<Link className="text-link" href="/grupos">Gerenciar</Link>}>
          {groups.length ? (
            <ul className="tag-list">{groups.map((group) => <li key={group.id}>{group.name}</li>)}</ul>
          ) : (
            <p className="panel-placeholder">Esta conta ainda não participa de nenhum grupo.</p>
          )}
        </Panel>
      </section>

      <Panel title="Atividade recente" description="Últimas publicações destinadas a esta conta">
        {jobs.length ? (
          <div className="table-scroll">
            <table>
              <thead><tr><th scope="col">Campanha</th><th scope="col">Status</th><th scope="col">Horário</th><th scope="col">Ocorrência</th></tr></thead>
              <tbody>
                {jobs.map((job) => (
                  <tr key={job.id}>
                    <td data-label="Campanha"><Link className="table-primary-link" href={`/campanhas/${job.campaign_id}`}>{job.campaign_name}</Link></td>
                    <td data-label="Status"><StatusBadge status={job.status} /></td>
                    <td data-label="Horário">{formatDate(job.published_at ?? job.scheduled_at)}</td>
                    <td data-label="Ocorrência" className="cell-wrap">{job.last_error_message ?? <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState title="Sem atividade" description="Os jobs desta conta aparecerão aqui após o primeiro agendamento." />}
      </Panel>

      {!isBanned ? (
        <Panel className="danger-zone" title="Marcar como banida" description="Use quando a Meta suspendeu ou desativou esta conta. Jobs pendentes serão encerrados e o token descartado.">
          <details className="native-disclosure">
            <summary>Registrar banimento</summary>
            <form className="form-stack" action={banAccountAction}>
              <input type="hidden" name="accountId" value={account.id} />
              <label>
                Motivo
                <textarea name="reason" minLength={3} maxLength={500} rows={3} required placeholder="Ex.: suspensa após checkpoint de verificação" />
              </label>
              <button className="button button-danger" type="submit">Confirmar banimento</button>
            </form>
          </details>
        </Panel>
      ) : null}
    </div>
  );
}
