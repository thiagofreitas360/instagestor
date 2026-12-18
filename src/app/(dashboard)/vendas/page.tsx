import Link from "next/link";
import { getSqlClient } from "@/db/client";
import { EmptyState, formatNumber, PageHeader, Panel, StatusBadge } from "@/components/ui";
import { requireAdmin } from "@/server/auth";
import { resolvePeriod, type PeriodDays } from "@/server/analytics";
import { fetchPerfilMetrics, indexByPerfil, normalizePerfil } from "@/lib/orbihbot";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

// [valor na URL, rótulo, dias, quantos dias atrás termina]
const PERIODS: ReadonlyArray<readonly [string, string, PeriodDays, number]> = [
  ["hoje", "Hoje", 1, 0], ["ontem", "Ontem", 1, 1],
  ["7", "Últimos 7 dias", 7, 0], ["30", "Últimos 30 dias", 30, 0], ["90", "Últimos 90 dias", 90, 0],
];

// Contas agrupadas por status: conectadas primeiro, depois as que precisam de atenção.
const STATUS_GROUPS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["Conectadas", ["CONNECTED", "TOKEN_EXPIRING"]],
  ["Reconexão necessária", ["REAUTH_REQUIRED"]],
  ["Desconectadas", ["DISCONNECTED"]],
  ["Com erro", ["ERROR"]],
  ["Desativadas", ["DISABLED"]],
  ["Banidas", ["BANNED"]],
];

type Query = Record<string, string | string[] | undefined>;
type PageProps = { searchParams: Promise<Query> };
type AccountRow = { id: string; username: string; status: string };

function first(value?: string | string[]) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function VendasPage({ searchParams }: PageProps) {
  const user = await requireAdmin("vendas");
  const query = await searchParams;
  const [periodKey, , periodDays, periodDaysAgo] = PERIODS.find(([value]) => value === first(query.periodo)) ?? PERIODS[3];

  const sql = getSqlClient();
  const [accounts, [setting]] = await Promise.all([
    sql<AccountRow[]>`
      SELECT id, username, status FROM instagram_accounts
      WHERE organization_id = ${user.organizationId}
      ORDER BY username
    `,
    sql<Array<{ default_timezone: string }>>`
      SELECT coalesce((SELECT default_timezone FROM settings WHERE organization_id = ${user.organizationId}), 'America/Sao_Paulo') AS default_timezone
    `,
  ]);

  const period = resolvePeriod(periodDays, setting.default_timezone, new Date(), periodDaysAgo);
  const orbih = await fetchPerfilMetrics(user.organizationId, { de: period.from, ate: period.to });
  const byPerfil = orbih.state === "ok" ? indexByPerfil(orbih.metrics) : null;

  const covered = new Set(STATUS_GROUPS.flatMap(([, statuses]) => statuses));
  const buckets: ReadonlyArray<readonly [string, AccountRow[]]> = [
    ...STATUS_GROUPS.map(([label, statuses]) => [label, accounts.filter((account) => statuses.includes(account.status))] as const),
    ["Outras", accounts.filter((account) => !covered.has(account.status))] as const,
  ];
  const groups = buckets
    .filter(([, rows]) => rows.length)
    .map(([label, rows]) => {
      const withMetrics = rows
        .map((account) => ({ account, metric: byPerfil?.get(normalizePerfil(account.username)) ?? null }))
        .sort((a, b) =>
          (b.metric?.faturamentoCentavos ?? 0) - (a.metric?.faturamentoCentavos ?? 0)
          || (b.metric?.vendas ?? 0) - (a.metric?.vendas ?? 0)
          || a.account.username.localeCompare(b.account.username));
      return {
        label,
        rows: withMetrics,
        totalVendas: withMetrics.reduce((sum, row) => sum + (row.metric?.vendas ?? 0), 0),
        totalCents: withMetrics.reduce((sum, row) => sum + (row.metric?.faturamentoCentavos ?? 0), 0),
      };
    });

  const isManager = user.organizationRole !== "MEMBER";

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Vendas"
        title="Vendas por perfil"
        description="Vendas atribuídas pelo orbihBot a cada perfil do Instagram (last-touch), separadas pelo status da conta."
      />

      <form className="analytics-filters" method="get" action="/vendas">
        <label>
          Período
          <select name="periodo" defaultValue={periodKey}>
            {PERIODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <button className="button button-primary" type="submit">Aplicar</button>
      </form>

      {orbih.state === "unconfigured" ? (
        <EmptyState
          title="Integração orbihBot não configurada"
          description="Configure o token read-only da conta orbihBot para ver as vendas atribuídas a cada perfil."
          action={isManager ? <Link className="button button-secondary" href="/configuracoes">Configurar orbihBot</Link> : undefined}
        />
      ) : orbih.state === "unauthorized" ? (
        <Panel title="Token orbihBot não autorizado">
          <p className="panel-placeholder">
            A API respondeu 401.{" "}
            {isManager ? <Link className="text-link" href="/configuracoes">Revisar o token em Configurações</Link> : "Avise o administrador da conta."}
          </p>
        </Panel>
      ) : orbih.state === "error" ? (
        <Panel title="orbihBot indisponível">
          <p className="panel-placeholder">Não foi possível consultar o orbihBot agora. Os números voltam assim que a API responder.</p>
        </Panel>
      ) : !groups.length ? (
        <EmptyState title="Nenhuma conta nesta organização" description="Conecte contas do Instagram para ver as vendas atribuídas a cada perfil." />
      ) : (
        groups.map((group) => (
          <Panel
            key={group.label}
            title={`${group.label} (${group.rows.length})`}
            description={`${formatNumber(group.totalVendas)} venda(s) · ${money.format(group.totalCents / 100)}`}
          >
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Conta</th>
                    <th scope="col">Status</th>
                    <th scope="col">Vendas</th>
                    <th scope="col">Faturamento</th>
                    <th scope="col">Leads</th>
                    <th scope="col">Cliques</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map(({ account, metric }) => (
                    <tr key={account.id}>
                      <td data-label="Conta">@{account.username}</td>
                      <td data-label="Status"><StatusBadge status={account.status} /></td>
                      <td data-label="Vendas">{formatNumber(metric?.vendas ?? 0)}</td>
                      <td data-label="Faturamento">{money.format((metric?.faturamentoCentavos ?? 0) / 100)}</td>
                      <td data-label="Leads">{formatNumber(metric?.leads ?? 0)}</td>
                      <td data-label="Cliques">{formatNumber(metric?.cliques ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        ))
      )}
    </div>
  );
}
