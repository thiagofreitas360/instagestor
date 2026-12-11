import { AdminShell } from "@/components/admin-shell";
import { getSqlClient } from "@/db/client";
import { requireLoggedIn } from "@/server/auth";

export default async function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const user = await requireLoggedIn();
  const [settings] = await getSqlClient()<Array<{ theme: "LIGHT" | "DARK" | "GTA" }>>`
    SELECT theme FROM settings WHERE organization_id = ${user.organizationId}
  `;
  return (
    <AdminShell
      email={user.email}
      organizationName={user.organizationName}
      theme={settings?.theme ?? "LIGHT"}
      nav={{
        isPlatformAdmin: user.isPlatformAdmin,
        allowedTabs: user.allowedTabs,
        canManageMembers: user.organizationRole !== "MEMBER",
      }}
    >
      {children}
    </AdminShell>
  );
}
