import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { authenticate } from "@/server/auth";
import { createMember, listMembers, removeMember, resetMemberPassword, updateMemberTabs } from "@/server/members";
import { createOrganization, createUser, TEST_ORGANIZATION_ID as org } from "./helpers";

const temporary = "senha-temporaria-segura";
let ip = 0;
const nextIp = () => `198.51.100.${++ip}`;

async function setup() {
  const ownerId = await createUser("dono@cliente.test");
  const memberId = await createMember({
    organizationId: org,
    email: " Funcionario@Cliente.test ",
    temporaryPassword: temporary,
    allowedTabs: ["midias", "fila"],
    actorUserId: ownerId,
  });
  return { ownerId, memberId };
}

async function otherClientMember() {
  const otherOrg = await createOrganization(randomUUID());
  const otherOwner = await createUser("dono@outro.test", otherOrg);
  const otherMember = await createMember({
    organizationId: otherOrg,
    email: "funcionario@outro.test",
    temporaryPassword: temporary,
    allowedTabs: ["loops"],
    actorUserId: otherOwner,
  });
  return { otherOrg, otherMember };
}

describe("funcionários do cliente", () => {
  it("cria o funcionário com as abas marcadas e troca de senha obrigatória", async () => {
    await setup();
    await expect(authenticate("funcionario@cliente.test", temporary, nextIp())).resolves.toMatchObject({
      organizationId: org,
      organizationRole: "MEMBER",
      mustChangePassword: true,
      allowedTabs: ["midias", "fila"],
    });
    expect(await listMembers(org)).toMatchObject([{ email: "funcionario@cliente.test", allowed_tabs: ["midias", "fila"] }]);
  });

  it("muda as abas do funcionário", async () => {
    const { ownerId, memberId } = await setup();
    await updateMemberTabs({ organizationId: org, userId: memberId, allowedTabs: ["contas"], actorUserId: ownerId });
    expect((await authenticate("funcionario@cliente.test", temporary, nextIp()))!.allowedTabs).toEqual(["contas"]);
  });

  it("gera nova senha temporária e invalida a antiga", async () => {
    const { ownerId, memberId } = await setup();
    await resetMemberPassword({ organizationId: org, userId: memberId, temporaryPassword: "outra-senha-temporaria", actorUserId: ownerId });
    await expect(authenticate("funcionario@cliente.test", temporary, nextIp())).resolves.toBeNull();
    await expect(authenticate("funcionario@cliente.test", "outra-senha-temporaria", nextIp()))
      .resolves.toMatchObject({ mustChangePassword: true });
  });

  it("remove o acesso e permite recriar o mesmo e-mail com senha nova", async () => {
    const { ownerId, memberId } = await setup();
    await removeMember({ organizationId: org, userId: memberId, actorUserId: ownerId });
    await expect(authenticate("funcionario@cliente.test", temporary, nextIp())).resolves.toBeNull();
    expect(await listMembers(org)).toEqual([]);

    await createMember({
      organizationId: org,
      email: "funcionario@cliente.test",
      temporaryPassword: "senha-da-volta-segura",
      allowedTabs: ["grupos"],
      actorUserId: ownerId,
    });
    await expect(authenticate("funcionario@cliente.test", "senha-da-volta-segura", nextIp()))
      .resolves.toMatchObject({ allowedTabs: ["grupos"], mustChangePassword: true });
  });

  it("recusa e-mail que já tem acesso, do próprio dono ou de outro cliente", async () => {
    const { ownerId } = await setup();
    await otherClientMember();
    for (const email of ["dono@cliente.test", "funcionario@outro.test", "dono@outro.test"]) {
      await expect(createMember({ organizationId: org, email, temporaryPassword: temporary, allowedTabs: ["fila"], actorUserId: ownerId }))
        .rejects.toThrow("Este e-mail já possui acesso ao sistema");
    }
    expect(await listMembers(org)).toHaveLength(1);
  });

  it("não mexe no dono nem em funcionário de outro cliente", async () => {
    const { ownerId } = await setup();
    const { otherOrg, otherMember } = await otherClientMember();
    for (const userId of [ownerId, otherMember]) {
      await expect(updateMemberTabs({ organizationId: org, userId, allowedTabs: ["contas"], actorUserId: ownerId }))
        .rejects.toThrow("Funcionário não encontrado");
      await expect(resetMemberPassword({ organizationId: org, userId, temporaryPassword: "senha-invasora-segura", actorUserId: ownerId }))
        .rejects.toThrow("Funcionário não encontrado");
      await expect(removeMember({ organizationId: org, userId, actorUserId: ownerId }))
        .rejects.toThrow("Funcionário não encontrado");
    }
    expect(await listMembers(otherOrg)).toMatchObject([{ email: "funcionario@outro.test", allowed_tabs: ["loops"] }]);
    await expect(authenticate("funcionario@outro.test", temporary, nextIp())).resolves.toMatchObject({ allowedTabs: ["loops"] });
  });
});
