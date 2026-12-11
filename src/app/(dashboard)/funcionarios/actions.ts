"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { parseTabs } from "@/lib/tabs";
import { requireOrgManager } from "@/server/auth";
import { createMember, removeMember, resetMemberPassword, updateMemberTabs } from "@/server/members";

const password = z.string().min(12, "A senha temporária deve ter pelo menos 12 caracteres").max(128);

async function run(operation: () => Promise<void>, ok: string) {
  try {
    await operation();
    revalidatePath("/funcionarios");
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    const message = error instanceof z.ZodError
      ? error.issues[0]?.message ?? "Dados inválidos"
      : error instanceof Error ? error.message : "Operação não concluída";
    redirect(`/funcionarios?erro=${encodeURIComponent(message)}`);
  }
  redirect(`/funcionarios?ok=${ok}`);
}

export async function createMemberAction(formData: FormData) {
  const actor = await requireOrgManager();
  await run(async () => {
    const parsed = z.object({
      email: z.email("Informe um e-mail válido").max(254),
      temporaryPassword: password,
    }).parse({ email: formData.get("email"), temporaryPassword: formData.get("temporaryPassword") });
    await createMember({
      ...parsed,
      organizationId: actor.organizationId,
      allowedTabs: parseTabs(formData.getAll("tabs")),
      actorUserId: actor.id,
    });
  }, "criado");
}

export async function updateMemberTabsAction(formData: FormData) {
  const actor = await requireOrgManager();
  await run(async () => {
    await updateMemberTabs({
      organizationId: actor.organizationId,
      userId: z.uuid().parse(formData.get("userId")),
      allowedTabs: parseTabs(formData.getAll("tabs")),
      actorUserId: actor.id,
    });
  }, "abas");
}

export async function resetMemberPasswordAction(formData: FormData) {
  const actor = await requireOrgManager();
  await run(async () => {
    await resetMemberPassword({
      organizationId: actor.organizationId,
      userId: z.uuid().parse(formData.get("userId")),
      temporaryPassword: password.parse(formData.get("temporaryPassword")),
      actorUserId: actor.id,
    });
  }, "senha");
}

export async function removeMemberAction(formData: FormData) {
  const actor = await requireOrgManager();
  await run(async () => {
    await removeMember({
      organizationId: actor.organizationId,
      userId: z.uuid().parse(formData.get("userId")),
      actorUserId: actor.id,
    });
  }, "removido");
}
