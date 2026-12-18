import { removeOrbihIntegrationAction, saveOrbihTokenAction, saveSettingsAction, testOrbihConnectionAction } from "@/app/actions";
import { getSqlClient } from "@/db/client";
import { ConfirmSubmitButton } from "@/components/confirm-submit-button";
import { DefinitionList, formatDate, MessageBanner, PageHeader, Panel } from "@/components/ui";
import { requireAdmin } from "@/server/auth";
import { highlightCheckStatus } from "@/server/highlight-checker";
import { getOrbihIntegration } from "@/lib/orbihbot";
import { WARMUP_PROFILES, type WarmupProfile } from "@/lib/account-warmup";

function orbihStatusLabel(status: string | null) {
  return status === "ok" ? "Conectado"
    : status === "unauthorized" ? "Token não autorizado"
    : status === "error" ? "Erro na última tentativa"
    : "Ainda não testado";
}

type Settings = {
  default_timezone: string;
  default_delay_mode: "FIXED" | "RANDOM";
  default_delay_min: number;
  default_delay_max: number;
  theme: "LIGHT" | "DARK" | "GTA";
  default_warmup_profile: WarmupProfile | null;
  revenue_goal_cents: number | null;
  updated_at: Date;
};
type PageProps = { searchParams: Promise<{ erro?: string | string[]; ok?: string | string[] }> };
function first(value?: string | string[]) { return Array.isArray(value) ? value[0] : value; }

export default async function SettingsPage({ searchParams }: PageProps) {
  const user = await requireAdmin("configuracoes");
  const query = await searchParams;
  const [[stored], checker, orbih] = await Promise.all([
    getSqlClient()<Settings[]>`SELECT * FROM settings WHERE organization_id = ${user.organizationId}`,
    highlightCheckStatus(user.organizationId),
    getOrbihIntegration(user.organizationId),
  ]);
  const settings = stored ?? {
    default_timezone: "America/Sao_Paulo",
    default_delay_mode: "RANDOM" as const,
    default_delay_min: 1500,
    default_delay_max: 3600,
    theme: "LIGHT" as const,
    default_warmup_profile: null,
    revenue_goal_cents: null,
    updated_at: new Date(),
  };
  const provider = process.env.INSTAGRAM_PROVIDER === "meta" ? "Meta Instagram API" : "Provedor simulado";

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Administração"
        title="Configurações"
        description="Padrões seguros para novos agendamentos. Cada campanha pode sobrescrevê-los antes da confirmação."
      />
      <MessageBanner
        error={first(query.erro)}
        success={first(query.ok) === "salvo" ? "Preferências salvas." : first(query.ok)}
      />

      <section className="settings-grid">
        <Panel title="Padrões de agendamento" description="Valores sugeridos ao criar o cronograma de uma campanha.">
          <form className="form-stack" action={saveSettingsAction}>
            <label>
              Fuso horário padrão
              <select name="timezone" defaultValue={settings.default_timezone}>
                <option value="America/Sao_Paulo">America/Sao_Paulo (Brasília)</option>
                <option value="America/Manaus">America/Manaus</option>
                <option value="America/Recife">America/Recife</option>
                <option value="America/Fortaleza">America/Fortaleza</option>
                <option value="America/Rio_Branco">America/Rio_Branco</option>
              </select>
            </label>
            <label>
              Aparência
              <select name="theme" defaultValue={settings.theme}>
                <option value="LIGHT">Claro</option>
                <option value="DARK">Escuro</option>
                <option value="GTA">GTA VI</option>
              </select>
            </label>
            <label>
              Modo de intervalo padrão
              <select name="delayMode" defaultValue={settings.default_delay_mode}>
                <option value="FIXED">Fixo</option>
                <option value="RANDOM">Aleatório dentro de uma faixa</option>
              </select>
            </label>
            <div className="form-grid form-grid-two">
              <label>
                Intervalo mínimo (minutos)
                <input name="delayMinMinutes" type="number" min="25" max="60" defaultValue={Math.round(settings.default_delay_min / 60)} required />
              </label>
              <label>
                Intervalo máximo (minutos)
                <input name="delayMaxMinutes" type="number" min="25" max="60" defaultValue={Math.round(settings.default_delay_max / 60)} required />
              </label>
            </div>
            <p className="form-hint">O timer inteligente aceita uma faixa de 25 a 60 minutos entre publicações.</p>
            <label>
              Aquecimento dos novos perfis
              <select name="warmupProfile" defaultValue={settings.default_warmup_profile ?? "OFF"}>
                <option value="OFF">Sem aquecimento</option>
                {Object.entries(WARMUP_PROFILES).map(([value, profile]) => (
                  <option key={value} value={value}>{profile.label} · {profile.steps[profile.steps.length - 1][0]} dias</option>
                ))}
              </select>
            </label>
            <p className="form-hint">Vale para os perfis conectados daqui em diante. Os já conectados mantêm o aquecimento que têm; a etiqueta continua depois que o aquecimento termina.</p>
            <label>
              Meta de faturamento (R$) <span className="optional-label">opcional</span>
              <input name="revenueGoal" type="number" min="0" step="0.01" inputMode="decimal" placeholder="Ex: 10000" defaultValue={settings.revenue_goal_cents ? settings.revenue_goal_cents / 100 : ""} />
            </label>
            <p className="form-hint">Exibida como barra de progresso no topo do dashboard. Deixe vazio para ocultar.</p>
            <button className="button button-primary" type="submit">Salvar preferências</button>
          </form>
        </Panel>

        <div className="settings-side-stack">
          {user.organizationRole !== "MEMBER" ? (
            <Panel
              title="Integração orbihBot"
              description="Mostra, por perfil do Instagram, as vendas atribuídas pelo orbihBot. Gere uma chave read-only no painel orbihBot em Integrações › Chaves de API."
            >
              <form className="form-stack" action={saveOrbihTokenAction}>
                <label>
                  Token orbihBot {orbih ? <span className="optional-label">já cadastrado — cole um novo para substituir</span> : null}
                  <input name="token" type="password" autoComplete="off" placeholder={orbih ? "••••••••" : "Cole o token aqui"} required />
                </label>
                <button className="button button-primary" type="submit">{orbih ? "Substituir token" : "Salvar token"}</button>
              </form>
              {orbih ? (
                <div className="form-stack">
                  <DefinitionList items={[
                    { label: "Status do último teste", value: orbihStatusLabel(orbih.status) },
                    { label: "Testado em", value: formatDate(orbih.last_checked_at) },
                    { label: "Endpoint", value: orbih.base_url },
                  ]} />
                  <div className="inline-form">
                    <form action={testOrbihConnectionAction}>
                      <button className="button button-secondary" type="submit">Testar conexão</button>
                    </form>
                    <form action={removeOrbihIntegrationAction}>
                      <ConfirmSubmitButton
                        className="button button-quiet-danger"
                        message="Remover a integração orbihBot? As vendas por perfil deixam de aparecer até reconfigurar."
                      >
                        Remover
                      </ConfirmSubmitButton>
                    </form>
                  </div>
                </div>
              ) : null}
            </Panel>
          ) : null}
          <Panel
            title="Conferidor de destaques"
            description={`Programa para o seu computador que confere se as contas conectadas ainda têm destaque. ${
              !checker?.has_key ? "Ainda não baixado." : checker.online ? "Ligado agora." : "Desligado no momento."}`}
          >
            <div className="form-stack">
              <p className="form-hint">
                Ele usa o Google Chrome do computador, sem mostrar a janela, logado numa conta de Instagram só para isso (não use uma das contas do painel).
                Na primeira vez, abre o Chrome para você entrar nessa conta. Depois, deixe a janela do programa aberta (pode minimizar)
                e use &quot;Conferir destaques&quot; em Contas.
              </p>
              <p className="form-hint">
                Windows: abra o arquivo baixado e, se o Windows avisar, escolha &quot;Executar assim mesmo&quot;.
                Ubuntu: abra um terminal na pasta do arquivo e rode <code>bash conferidor-destaques.sh</code>.
              </p>
              <div className="inline-form">
                <form method="post" action="/api/conferidor/download">
                  <input type="hidden" name="sistema" value="windows" />
                  <button className="button button-secondary" type="submit">Baixar para Windows</button>
                </form>
                <form method="post" action="/api/conferidor/download">
                  <input type="hidden" name="sistema" value="ubuntu" />
                  <button className="button button-secondary" type="submit">Baixar para Ubuntu</button>
                </form>
              </div>
              {checker?.has_key ? <p className="form-hint">Baixar de novo gera uma chave nova: o arquivo baixado antes para de funcionar.</p> : null}
            </div>
          </Panel>
          <Panel title="Ambiente" description="Informações não sensíveis da instalação atual.">
            <DefinitionList items={[
              { label: "Provedor", value: provider },
              { label: "Modo", value: process.env.NODE_ENV === "production" ? "Produção" : "Desenvolvimento" },
              { label: "Concorrência global", value: process.env.META_GLOBAL_CONCURRENCY ?? "Padrão conservador" },
              { label: "Concorrência por conta", value: process.env.META_ACCOUNT_CONCURRENCY ?? "Padrão conservador" },
              { label: "Worker", value: process.env.WORKER_CONCURRENCY ?? "Configuração padrão" },
            ]} />
          </Panel>
          <Panel className="security-note" title="Segurança de credenciais">
            <p>Tokens, senhas e chaves não são exibidos nem editados nesta interface. Altere segredos somente nas variáveis protegidas do ambiente.</p>
          </Panel>
        </div>
      </section>
    </div>
  );
}
