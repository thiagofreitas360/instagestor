import type postgres from "postgres";
import { getSqlClient } from "@/db/client";
import type { Tab } from "@/lib/tabs";
import { hashPassword } from "@/server/auth";

// Funcionários (MEMBER) de um cliente. Toda operação filtra pelo cliente e pelo papel MEMBER,
// então um formulário adulterado não alcança o dono nem outro cliente.

export type MemberSummary = {
  user_id: string;
  email: string;
  allowed_tabs: string[];
  last_login_at: Date | null;
  must_change_password: boolean;
};

const NOT_FOUND = "Funcionário não encontrado";

async function audit(
  sql: postgres.TransactionSql,
  input: { organizationId: string; actorUserId: string; userId: string },
  eventType: string,
  metadata: Record<string, unknown> = {},
) {
  await sql`
    INSERT INTO audit_logs (organization_id, actor_user_id, event_type, entity_type, entity_id, metadata_json)
    VALUES (${input.organizationId}, ${input.actorUserId}, ${eventType}, 'user', ${input.userId}, ${JSON.stringify(metadata)}::jsonb)
  `;
}

export async function listMembers(organizationId: string) {
  return getSqlClient()<MemberSummary[]>`
    SELECT users.id AS user_id, users.email, coalesce(member.allowed_tabs, '{}') AS allowed_tabs,
      users.last_login_at, users.must_change_password
    FROM organization_members member
    JOIN users ON users.id = member.user_id
    WHERE member.organization_id = ${organizationId} AND member.role = 'MEMBER'
    ORDER BY users.email
  `;
}

export async function createMember(input: {
  organizationId: string;
  email: string;
  temporaryPassword: string;
  allowedTabs: Tab[];
  actorUserId: string;
}) {
  const email = input.email.toLowerCase().trim();
  const passwordHash = await hashPassword(input.temporaryPassword);
  return getSqlClient().begin(async (sql) => {
    // Reaproveita um usuário sem vínculo nenhum (funcionário removido antes); quem tem vínculo fica intocado.
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO users (email, password_hash, role, must_change_password)
      VALUES (${email}, ${passwordHash}, 'ADMIN', true)
      ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, must_change_password = true,
        session_version = users.session_version + 1, updated_at = now()
      WHERE NOT EXISTS (SELECT 1 FROM organization_members member WHERE member.user_id = users.id)
      RETURNING id
    `;
    if (!user) throw new Error("Este e-mail já possui acesso ao sistema");
    await sql`
      INSERT INTO organization_members (organization_id, user_id, role, allowed_tabs)
      VALUES (${input.organizationId}, ${user.id}, 'MEMBER', ${input.allowedTabs})
    `;
    await audit(sql, { ...input, userId: user.id }, "MEMBER_CREATED", { email, allowedTabs: input.allowedTabs });
    return user.id;
  });
}

export async function updateMemberTabs(input: {
  organizationId: string;
  userId: string;
  allowedTabs: Tab[];
  actorUserId: string;
}) {
  await getSqlClient().begin(async (sql) => {
    const [member] = await sql<{ user_id: string }[]>`
      UPDATE organization_members SET allowed_tabs = ${input.allowedTabs}
      WHERE organization_id = ${input.organizationId} AND user_id = ${input.userId} AND role = 'MEMBER'
      RETURNING user_id
    `;
    if (!member) throw new Error(NOT_FOUND);
    await audit(sql, input, "MEMBER_TABS_UPDATED", { allowedTabs: input.allowedTabs });
  });
}

export async function resetMemberPassword(input: {
  organizationId: string;
  userId: string;
  temporaryPassword: string;
  actorUserId: string;
}) {
  const passwordHash = await hashPassword(input.temporaryPassword);
  await getSqlClient().begin(async (sql) => {
    const [user] = await sql<{ id: string }[]>`
      UPDATE users SET password_hash = ${passwordHash}, must_change_password = true,
        session_version = session_version + 1, updated_at = now()
      WHERE id = ${input.userId}
        AND EXISTS (
          SELECT 1 FROM organization_members member
          WHERE member.organization_id = ${input.organizationId}
            AND member.user_id = users.id AND member.role = 'MEMBER'
        )
      RETURNING id
    `;
    if (!user) throw new Error(NOT_FOUND);
    await audit(sql, input, "MEMBER_PASSWORD_RESET");
  });
}

export async function removeMember(input: { organizationId: string; userId: string; actorUserId: string }) {
  await getSqlClient().begin(async (sql) => {
    // Não apaga o usuário: campanhas, loops e escalas criados por ele o referenciam.
    const [member] = await sql<{ user_id: string }[]>`
      DELETE FROM organization_members
      WHERE organization_id = ${input.organizationId} AND user_id = ${input.userId} AND role = 'MEMBER'
      RETURNING user_id
    `;
    if (!member) throw new Error(NOT_FOUND);
    await sql`UPDATE users SET session_version = session_version + 1, updated_at = now() WHERE id = ${input.userId}`;
    await audit(sql, input, "MEMBER_REMOVED");
  });
}
