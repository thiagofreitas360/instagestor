import { describe, expect, it } from "vitest";
import { getSqlClient } from "@/db/client";
import { authenticate, hashPassword, LOGIN_RATE_LIMITS } from "@/server/auth";
import { createOrganization, TEST_ORGANIZATION_ID } from "./helpers";

async function createAdmin(email: string, password: string) {
  await createOrganization(TEST_ORGANIZATION_ID, "InstaGestor Teste", "instagestor-teste");
  const [user] = await getSqlClient()<{ id: string }[]>`
    INSERT INTO users (email, password_hash, role)
    VALUES (${email}, ${await hashPassword(password)}, 'ADMIN')
    RETURNING id
  `;
  await getSqlClient()`
    INSERT INTO organization_members (organization_id, user_id, role)
    VALUES (${TEST_ORGANIZATION_ID}, ${user.id}, 'OWNER')
  `;
  return user.id;
}

describe("abas liberadas na sessão", () => {
  it("dá acesso total ao dono e só as abas da lista ao funcionário", async () => {
    const password = "senha-de-teste-segura";
    await createAdmin("dono-abas@example.test", password);
    const [member] = await getSqlClient()<{ id: string }[]>`
      INSERT INTO users (email, password_hash, role)
      VALUES ('funcionario-abas@example.test', ${await hashPassword(password)}, 'ADMIN')
      RETURNING id
    `;
    await getSqlClient()`
      INSERT INTO organization_members (organization_id, user_id, role, allowed_tabs)
      VALUES (${TEST_ORGANIZATION_ID}, ${member.id}, 'MEMBER', '{midias,fila}')
    `;

    expect((await authenticate("dono-abas@example.test", password, "192.0.2.40"))!.allowedTabs).toBeNull();
    expect((await authenticate("funcionario-abas@example.test", password, "192.0.2.41"))!.allowedTabs)
      .toEqual(["midias", "fila"]);
  });

  it("trata como sem acesso o funcionário cujas abas não existem mais", async () => {
    const password = "senha-de-teste-segura";
    await createOrganization(TEST_ORGANIZATION_ID, "InstaGestor Teste", "instagestor-teste");
    const [member] = await getSqlClient()<{ id: string }[]>`
      INSERT INTO users (email, password_hash, role)
      VALUES ('funcionario-orfao@example.test', ${await hashPassword(password)}, 'ADMIN')
      RETURNING id
    `;
    await getSqlClient()`
      INSERT INTO organization_members (organization_id, user_id, role, allowed_tabs)
      VALUES (${TEST_ORGANIZATION_ID}, ${member.id}, 'MEMBER', '{aba-apagada}')
    `;
    await expect(authenticate("funcionario-orfao@example.test", password, "192.0.2.42")).resolves.toBeNull();
  });
});

describe("login rate limiting", () => {
  it("serializa admissões concorrentes e não permite lockout global por e-mail", async () => {
    const email = "admin-rate-limit@example.test";
    const password = "correct horse battery staple";
    const userId = await createAdmin(email, password);

    const attempts = await Promise.all(
      Array.from({ length: LOGIN_RATE_LIMITS.pairMaxAttempts + 5 }, () =>
        authenticate(email, "senha-incorreta", "192.0.2.10"),
      ),
    );
    expect(attempts).toEqual(Array(attempts.length).fill(null));

    const [blocked] = await getSqlClient()<{ count: number }[]>`
      SELECT count(*)::int AS count FROM login_attempts WHERE blocked_until > now()
    `;
    expect(blocked?.count).toBe(1);
    await expect(authenticate(email, password, "192.0.2.10")).resolves.toBeNull();
    await expect(authenticate(email, password, "198.51.100.20")).resolves.toMatchObject({ id: userId, email });
  });

  it("limita o volume agregado do IP antes de aceitar outro par e-mail/IP", async () => {
    const email = "admin-ip-volume@example.test";
    const password = "another correct horse battery staple";
    await createAdmin(email, password);
    const sourceIp = "203.0.113.77";

    for (let index = 0; index < LOGIN_RATE_LIMITS.ipMaxAttempts; index += 1) {
      await expect(authenticate(`missing-${index}@example.test`, "senha-incorreta", sourceIp)).resolves.toBeNull();
    }

    await expect(authenticate(email, password, sourceIp)).resolves.toBeNull();
    const [ipBlock] = await getSqlClient()<{ attempt_count: number }[]>`
      SELECT attempt_count FROM login_attempts
      WHERE blocked_until > now()
      ORDER BY attempt_count DESC
      LIMIT 1
    `;
    expect(ipBlock?.attempt_count).toBe(LOGIN_RATE_LIMITS.ipMaxAttempts + 1);
  });
});
