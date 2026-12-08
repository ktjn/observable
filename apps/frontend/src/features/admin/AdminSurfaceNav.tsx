import { Link, useLocation } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { MeResponse } from "../../api/auth";
import { useTenantContext } from "../../hooks/useTenantContext";
import { ADMIN_SECTIONS } from "../../runtime/navRegistry";
import { isTenantAdminRole } from "./admin-utils";

function isActive(pathname: string, to: string, exact?: boolean): boolean {
  return exact ? pathname === to : pathname === to || pathname.startsWith(`${to}/`);
}

export function AdminSurfaceNav() {
  const location = useLocation();
  const queryClient = useQueryClient();
  const { tenantId } = useTenantContext();
  const me = queryClient.getQueryData<MeResponse>(["me"]);
  const activeRole = me?.tenants?.find((t) => t.tenant_id === tenantId)?.role;
  const isConfirmedNonAdmin = Boolean(me) && activeRole !== undefined && !isTenantAdminRole(activeRole);

  const visibleSections = ADMIN_SECTIONS.filter((section) => !(section.adminOnly && isConfirmedNonAdmin));

  return (
    <nav
      aria-label="Admin console sections"
      className="flex flex-wrap gap-2 border-b border-[var(--border-strong)] pb-1"
    >
      {visibleSections.map((section) => {
        const active = isActive(location.pathname, section.to, section.exact);

        return (
          <Link
            key={section.to}
            to={section.to}
            aria-current={active ? "page" : undefined}
            className={[
              "inline-flex items-center border-b-2 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide transition-colors",
              active
                ? "border-[var(--brand)] text-[var(--text)]"
                : "border-transparent text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]",
            ].join(" ")}
          >
            {section.label}
          </Link>
        );
      })}
    </nav>
  );
}
