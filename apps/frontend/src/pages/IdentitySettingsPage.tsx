import { useQuery } from "@tanstack/react-query";
import { CopyButton, CopyableText } from "../components/ui/copy-button";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { LoadingState } from "../components/ui/loading-state";
import { Panel } from "../components/ui/panel";
import { AdminSurfaceNav } from "../features/admin/AdminSurfaceNav";
import { isTenantAdminRole, resolveZitadelIssuer, roleLabel } from "../features/admin/admin-utils";
import { useRuntime } from "../hooks/useRuntime";
import { useTenantContext } from "../hooks/useTenantContext";

export default function IdentitySettingsPage() {
  const runtime = useRuntime();
  const { tenantId } = useTenantContext();
  const {
    data: user,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["me"],
    queryFn: () => runtime.auth.me(),
    retry: false,
  });

  if (isLoading) return <LoadingState>Loading identity settings…</LoadingState>;

  if (isError) {
    return (
      <ErrorState
        title="Failed to load identity settings"
        description={error instanceof Error ? error.message : undefined}
        onRetry={() => refetch()}
      />
    );
  }

  const activeMembership = user?.tenants.find((t) => t.tenant_id === tenantId);
  const isTenantAdmin = isTenantAdminRole(activeMembership?.role);

  if (!isTenantAdmin) {
    return (
      <section className="page-stack">
        <div className="page-header">
          <div>
            <div className="text-xs font-bold uppercase text-[var(--muted)]">Administration</div>
            <h1>Identity Access</h1>
          </div>
        </div>
        <AdminSurfaceNav />
        <EmptyState
          title="Restricted access"
          description="Only tenant administrators can view identity settings."
        />
      </section>
    );
  }

  const issuer = resolveZitadelIssuer();
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const redirectUri = `${origin}/auth/callback`;

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Administration</div>
          <h1>Identity Settings</h1>
          <p className="mt-2 max-w-3xl text-sm text-[var(--muted)]">
            OIDC federation endpoints and SCIM configuration for the active tenant.
          </p>
        </div>
      </div>

      <AdminSurfaceNav />

      <Panel title="Identity provider" eyebrow="Auth">
        <div className="overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-sm">
            <tbody>
              <tr>
                <td className="py-1.5 pr-6 font-semibold text-[var(--text-strong)] whitespace-nowrap">
                  Provider
                </td>
                <td className="py-1.5 text-[var(--text)]">Zitadel 2.71.x</td>
              </tr>
              <tr>
                <td className="py-1.5 pr-6 font-semibold text-[var(--text-strong)] whitespace-nowrap">
                  Issuer URL
                </td>
                <td className="py-1.5">
                  <span className="group inline-flex items-center gap-1.5">
                    <code className="font-mono text-xs text-[var(--text)]">{issuer}</code>
                    <CopyButton value={issuer} label="Copy issuer URL" />
                  </span>
                </td>
              </tr>
              <tr>
                <td className="py-1.5 pr-6 font-semibold text-[var(--text-strong)] whitespace-nowrap">
                  OIDC Discovery
                </td>
                <td className="py-1.5">
                  <span className="group inline-flex items-center gap-1.5">
                    <a
                      href={`${issuer}/.well-known/openid-configuration`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-xs text-[var(--brand)] hover:text-[var(--text)]"
                    >
                      {issuer}/.well-known/openid-configuration
                    </a>
                    <CopyButton
                      value={`${issuer}/.well-known/openid-configuration`}
                      label="Copy OIDC discovery URL"
                      visibility="always"
                    />
                  </span>
                </td>
              </tr>
              <tr>
                <td className="py-1.5 pr-6 font-semibold text-[var(--text-strong)] whitespace-nowrap">
                  Redirect URI
                </td>
                <td className="py-1.5">
                  <span className="group inline-flex items-center gap-1.5">
                    <code className="font-mono text-xs text-[var(--text)]">{redirectUri}</code>
                    <CopyButton value={redirectUri} label="Copy redirect URI" />
                  </span>
                </td>
              </tr>
              <tr>
                <td className="py-1.5 pr-6 font-semibold text-[var(--text-strong)] whitespace-nowrap">
                  SCIM 2.0 (planned)
                </td>
                <td className="py-1.5">
                  <span className="group inline-flex items-center gap-1.5">
                    <code className="font-mono text-xs text-[var(--text)]">
                      {issuer}/scim/v2/&lt;org-id&gt;/
                    </code>
                    <CopyButton value={`${issuer}/scim/v2/<org-id>/`} label="Copy SCIM URL" />
                  </span>
                  <span className="ml-2 text-xs text-[var(--muted)]">
                    — enable per-org in Zitadel Admin Console
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Active session" eyebrow="Claims">
        <div className="overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-sm">
            <tbody>
              <tr>
                <td className="py-1.5 pr-6 font-semibold text-[var(--text-strong)] whitespace-nowrap">
                  Email
                </td>
                <td className="py-1.5 text-[var(--text)]">{user?.email ?? "—"}</td>
              </tr>
              <tr>
                <td className="py-1.5 pr-6 font-semibold text-[var(--text-strong)] whitespace-nowrap">
                  User ID
                </td>
                <td className="py-1.5 text-xs text-[var(--text)]">
                  {user?.user_id ? <CopyableText value={user.user_id} label="Copy user ID" mono /> : "—"}
                </td>
              </tr>
              <tr>
                <td className="py-1.5 pr-6 font-semibold text-[var(--text-strong)] whitespace-nowrap">
                  Active tenant
                </td>
                <td className="py-1.5 text-xs text-[var(--text)]">
                  <CopyableText value={tenantId} label="Copy tenant ID" mono />
                </td>
              </tr>
              <tr>
                <td className="py-1.5 pr-6 font-semibold text-[var(--text-strong)] whitespace-nowrap">
                  Tenant role
                </td>
                <td className="py-1.5 text-[var(--text)]">{roleLabel(activeMembership?.role)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>
    </section>
  );
}
