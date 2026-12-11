import { z } from "zod";
import { getEnv } from "@/lib/env";
import { oauthFallbackUrl } from "@/lib/oauth-result";
import { log } from "@/lib/logger";
import { requireAdminApi } from "@/server/auth";
import { createOauthState } from "@/server/accounts";
import { findAccountMetaAppId, getMetaAppCredentials } from "@/server/meta-apps";
import { MetaInstagramProvider } from "@/providers";

export async function GET(request: Request) {
  let user: Awaited<ReturnType<typeof requireAdminApi>>;
  try {
    user = await requireAdminApi(["contas", "analises"]);
  } catch (error) {
    // Sem sessão (ex.: login expirado): leva ao login em vez de 500.
    if (error instanceof Response) return Response.redirect(`${getEnv().APP_URL}/login`, 302);
    throw error;
  }
  const query = new URL(request.url).searchParams;
  const account = query.get("account");
  const targetAccountId = account ? z.uuid().safeParse(account).data : undefined;
  const directConnect = getEnv().INSTAGRAM_DIRECT_CONNECT;
  const app = query.get("app");
  const requestedMetaAppId = app ? z.uuid().safeParse(app).data : undefined;
  try {
    if (account && !targetAccountId) throw new Error("Conta para reconexão inválida");
    if (!directConnect && app && !requestedMetaAppId) throw new Error("Meta App inválido");
    // directConnect (instagestor): conta nova = app oficial (INSTAGRAM_APP_ID); reconexão = app pelo qual a conta
    // entrou, resolvido no servidor. Sem directConnect (redegestor): usa o app do seletor; sem escolha, o app central.
    const metaAppId = directConnect
      ? (targetAccountId ? await findAccountMetaAppId(user.organizationId, targetAccountId) : undefined)
      : requestedMetaAppId;
    const appId = metaAppId ? (await getMetaAppCredentials(user.organizationId, metaAppId)).appId : undefined;
    const state = await createOauthState(user.organizationId, user.id, targetAccountId, metaAppId);
    log("info", "oauth", "oauth_started", {
      organizationId: user.organizationId, reconnect: Boolean(targetAccountId), metaAppId: metaAppId ?? null,
    });
    return Response.redirect(new MetaInstagramProvider().authorizationUrl(state, appId), 302);
  } catch (error) {
    log("warn", "oauth", "oauth_start_failed", { organizationId: user.organizationId, message: (error as Error).message });
    return Response.redirect(`${getEnv().APP_URL}${oauthFallbackUrl("connection_failed")}`, 302);
  }
}
