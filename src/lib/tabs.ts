// Abas do painel que o dono pode liberar para um funcionário. A chave é o href sem a barra.
export const TABS = [
  { key: "dashboard", label: "Dashboard" },
  { key: "contas", label: "Contas" },
  { key: "meta-apps", label: "Meta Apps" },
  { key: "analises", label: "Análises" },
  { key: "vendas", label: "Vendas" },
  { key: "grupos", label: "Grupos" },
  { key: "midias", label: "Mídias" },
  { key: "downloader", label: "Downloader" },
  { key: "campanhas", label: "Campanhas" },
  { key: "loops", label: "Loops" },
  { key: "escalas", label: "Escalas" },
  { key: "fila", label: "Fila" },
  { key: "configuracoes", label: "Configurações" },
] as const;

export type Tab = (typeof TABS)[number]["key"];

/** `null` = acesso total (dono/admin); senão, basta uma das abas estar na lista. */
export function canAccess(allowedTabs: readonly string[] | null, tabs: Tab | readonly Tab[]) {
  if (allowedTabs === null) return true;
  return (typeof tabs === "string" ? [tabs] : tabs).some((tab) => allowedTabs.includes(tab));
}

export function firstAllowedHref(allowedTabs: readonly string[] | null) {
  if (allowedTabs === null) return "/dashboard";
  const tab = TABS.find(({ key }) => allowedTabs.includes(key));
  // Inalcançável na prática: currentUser() já desloga o funcionário sem nenhuma aba existente.
  if (!tab) throw new Error("Nenhuma aba liberada para este acesso");
  return `/${tab.key}`;
}

export function parseTabs(values: readonly unknown[]): Tab[] {
  if (values.length === 0) throw new Error("Marque pelo menos uma aba");
  if (values.some((value) => !TABS.some(({ key }) => key === value))) throw new Error("Aba inválida");
  return TABS.map(({ key }) => key).filter((key) => values.includes(key));
}
