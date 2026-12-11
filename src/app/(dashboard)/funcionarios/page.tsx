import { randomBytes } from "node:crypto";
import { createMemberAction, removeMemberAction, resetMemberPasswordAction, updateMemberTabsAction } from "./actions";
import { ConfirmSubmitButton } from "@/components/confirm-submit-button";
import { EmptyState, formatDate, MessageBanner, PageHeader, Panel } from "@/components/ui";
import { TABS } from "@/lib/tabs";
import { requireOrgManager } from "@/server/auth";
import { listMembers } from "@/server/members";

export const dynamic = "force-dynamic";

type PageProps = { searchParams: Promise<{ erro?: string | string[]; ok?: string | string[] }> };

function first(value?: string | string[]) {
  return Array.isArray(value) ? value[0] : value;
}

function temporaryPassword() {
  return randomBytes(15).toString("base64url");
}

const successMessages: Record<string, string> = {
  criado: "Funcionário criado. Envie o e-mail e a senha temporária para ele.",
  abas: "Abas atualizadas.",
  senha: "Senha temporária gerada; a sessão dele foi encerrada.",
  removido: "Acesso removido.",
};

function TabChoices({ checked = [] }: { checked?: readonly string[] }) {
  return (
    <fieldset className="choice-grid">
      <legend>Abas que ele pode acessar</legend>
      {TABS.map((tab) => (
        <label className="choice-card" key={tab.key}>
          <input name="tabs" type="checkbox" value={tab.key} defaultChecked={checked.includes(tab.key)} />
          <span><strong>{tab.label}</strong></span>
        </label>
      ))}
    </fieldset>
  );
}

function PasswordInput({ label }: { label: string }) {
  return (
    <label>
      {label}
      <input
        className="credential-input"
        name="temporaryPassword"
        type="text"
        minLength={12}
        maxLength={128}
        defaultValue={temporaryPassword()}
        autoComplete="off"
        required
      />
    </label>
  );
}

export default async function MembersPage({ searchParams }: PageProps) {
  const user = await requireOrgManager();
  const [members, query] = await Promise.all([listMembers(user.organizationId), searchParams]);
  const success = first(query.ok);

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Administração"
        title="Funcionários"
        description="Crie logins para a sua equipe. Cada funcionário entra na sua conta, mas só vê as abas que você marcar."
      />
      <MessageBanner error={first(query.erro)} success={success ? successMessages[success] ?? success : undefined} />

      <div className="tenant-admin-layout">
        <Panel className="tenant-create-panel sticky-panel" title="Novo funcionário" description="Ele troca a senha no primeiro acesso.">
          <form className="form-stack" action={createMemberAction}>
            <label>
              E-mail
              <input name="email" type="email" maxLength={254} autoComplete="off" required />
            </label>
            <PasswordInput label="Senha temporária" />
            <p className="form-hint">Copie a senha antes de criar.</p>
            <TabChoices />
            <button className="button button-primary button-block" type="submit">Criar funcionário</button>
          </form>
        </Panel>

        <Panel className="tenant-list-panel" title={`Funcionários (${members.length})`} description="Mudanças valem no próximo clique do funcionário.">
          {members.length === 0 ? (
            <EmptyState title="Nenhum funcionário ainda" description="Crie o primeiro acesso no formulário ao lado." />
          ) : (
            <div className="form-stack">
              {members.map((member) => (
                <section className="form-stack" key={member.user_id} aria-label={member.email}>
                  <div>
                    <strong className="table-main-value">{member.email}</strong>
                    <small>
                      {member.last_login_at ? `Último acesso ${formatDate(member.last_login_at)}` : "Ainda não acessou"}
                      {member.must_change_password ? " · Senha temporária pendente" : ""}
                    </small>
                  </div>
                  <form className="form-stack" action={updateMemberTabsAction}>
                    <input type="hidden" name="userId" value={member.user_id} />
                    <TabChoices checked={member.allowed_tabs} />
                    <button className="button button-secondary button-small" type="submit">Salvar abas</button>
                  </form>
                  <div className="tenant-actions">
                    <details className="native-disclosure tenant-password-reset">
                      <summary>Gerar nova senha</summary>
                      <form action={resetMemberPasswordAction}>
                        <input type="hidden" name="userId" value={member.user_id} />
                        <PasswordInput label="Nova senha temporária" />
                        <p className="form-hint">Copie antes de salvar. A sessão atual dele será encerrada.</p>
                        <button className="button button-primary button-small button-block" type="submit">Salvar nova senha</button>
                      </form>
                    </details>
                    <form action={removeMemberAction}>
                      <input type="hidden" name="userId" value={member.user_id} />
                      <ConfirmSubmitButton className="button button-small button-quiet-danger" message={`Remover o acesso de ${member.email}?`}>
                        Remover
                      </ConfirmSubmitButton>
                    </form>
                  </div>
                </section>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
