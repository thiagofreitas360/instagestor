import { z } from "zod";
import { getSqlClient } from "@/db/client";
import { decryptToken, encryptToken } from "@/lib/crypto";
import { audit } from "@/server/auth";

export type PerfilMetric = z.infer<typeof perfilMetricSchema>;
export type OrbihOpts = { de?: string; ate?: string; perfil?: string };
export type OrbihResult =
  | { state: "unconfigured" }
  | { state: "ok"; metrics: PerfilMetric[] }
  | { state: "unauthorized" }
  | { state: "error"; message: string };

// A API orbihBot é a fonte da verdade: validamos a forma, sem recusar valores plausíveis (ex.: estorno negativo).
const perfilMetricSchema = z.object({
  perfil: z.string().min(1),
  cliques: z.number().finite(),
  leads: z.number().finite(),
  vendas: z.number().finite(),
  faturamentoCentavos: z.number().finite(),
});
const perfisResponseSchema = z.array(perfilMetricSchema);

/** Valida a resposta de GET /api/v1/perfis. Lança ZodError se a forma não bater. */
export function parsePerfis(data: unknown): PerfilMetric[] {
  return perfisResponseSchema.parse(data);
}

/** @ minúsculo e sem arroba, para casar lower(username) === perfil. */
export function normalizePerfil(value: string) {
  return value.trim().replace(/^@/, "").toLowerCase();
}

/** Indexa as métricas por perfil normalizado. "(direto)" entra no Map mas nunca casa com um username real. */
export function indexByPerfil(metrics: PerfilMetric[]) {
  const map = new Map<string, PerfilMetric>();
  for (const metric of metrics) map.set(normalizePerfil(metric.perfil), metric);
  return map;
}

type IntegrationRow = { encrypted_token: string; base_url: string; status: string | null; last_checked_at: Date | null };

/** Linha da org, ou null se a integração não está configurada. Nunca devolve o token para a UI. */
export async function getOrbihIntegration(organizationId: string) {
  const [row] = await getSqlClient()<IntegrationRow[]>`
    SELECT encrypted_token, base_url, status, last_checked_at
    FROM orbihbot_integrations WHERE organization_id = ${organizationId}
  `;
  return row ?? null;
}

async function callPerfisApi(baseUrl: string, token: string, opts: OrbihOpts): Promise<OrbihResult> {
  const url = new URL("/api/v1/perfis", baseUrl);
  if (opts.de) url.searchParams.set("de", opts.de);
  if (opts.ate) url.searchParams.set("ate", opts.ate);
  if (opts.perfil) url.searchParams.set("perfil", normalizePerfil(opts.perfil));
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    return { state: "error", message: error instanceof Error ? error.message : "falha de rede" };
  }
  if (response.status === 401) return { state: "unauthorized" };
  if (!response.ok) return { state: "error", message: `HTTP ${response.status}` };
  try {
    return { state: "ok", metrics: parsePerfis(await response.json()) };
  } catch {
    return { state: "error", message: "resposta inválida da API orbihBot" };
  }
}

async function recordStatus(organizationId: string, status: "ok" | "unauthorized" | "error") {
  await getSqlClient()`
    UPDATE orbihbot_integrations SET status = ${status}, last_checked_at = now(), updated_at = now()
    WHERE organization_id = ${organizationId}
  `;
}

/** Busca sem cache: resolve o token da org, chama a API e grava o status. Nunca lança para o chamador. */
async function loadPerfis(organizationId: string, opts: OrbihOpts): Promise<OrbihResult> {
  const integration = await getOrbihIntegration(organizationId);
  if (!integration) return { state: "unconfigured" };
  const result = await callPerfisApi(integration.base_url, decryptToken(integration.encrypted_token), opts);
  if (result.state !== "unconfigured") {
    await recordStatus(organizationId, result.state);
    if (result.state !== "ok") {
      console.error(`[orbihbot] org=${organizationId} ${result.state}`, result.state === "error" ? result.message : "");
    }
  }
  return result;
}

// ponytail: cache por processo (chave orgId+range). Em multi-instância cada uma bate na API 1x/5min por chave — aceitável para um cache "leve".
const TTL_MS = 300_000;
const cache = new Map<string, { at: number; result: OrbihResult }>();
function cacheKey(organizationId: string, opts: OrbihOpts) {
  return `${organizationId}|${opts.de ?? ""}|${opts.ate ?? ""}|${opts.perfil ? normalizePerfil(opts.perfil) : ""}`;
}

/** Exibição ao vivo, com cache leve por (organizationId + range). */
export async function fetchPerfilMetrics(organizationId: string, opts: OrbihOpts = {}): Promise<OrbihResult> {
  const key = cacheKey(organizationId, opts);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.result;
  const result = await loadPerfis(organizationId, opts);
  cache.set(key, { at: Date.now(), result });
  return result;
}

export function clearOrbihCache(organizationId: string) {
  for (const key of cache.keys()) if (key.startsWith(`${organizationId}|`)) cache.delete(key);
}

/** Botão "Testar conexão": ignora o cache, grava o status e devolve o resultado detalhado. */
export async function testOrbihConnection(organizationId: string) {
  clearOrbihCache(organizationId);
  return loadPerfis(organizationId, {});
}

export async function saveOrbihToken(organizationId: string, actorUserId: string, token: string) {
  await getSqlClient()`
    INSERT INTO orbihbot_integrations (organization_id, encrypted_token)
    VALUES (${organizationId}, ${encryptToken(token)})
    ON CONFLICT (organization_id) DO UPDATE SET
      encrypted_token = EXCLUDED.encrypted_token, status = NULL, last_checked_at = NULL, updated_at = now()
  `;
  clearOrbihCache(organizationId);
  await audit(organizationId, actorUserId, "ORBIHBOT_TOKEN_SAVED", "orbihbot_integration", organizationId);
}

export async function deleteOrbihIntegration(organizationId: string, actorUserId: string) {
  const deleted = await getSqlClient()`
    DELETE FROM orbihbot_integrations WHERE organization_id = ${organizationId} RETURNING organization_id
  `;
  clearOrbihCache(organizationId);
  if (deleted.length) await audit(organizationId, actorUserId, "ORBIHBOT_TOKEN_REMOVED", "orbihbot_integration", organizationId);
}
