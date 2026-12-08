import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MemberRecord, TenantRole } from "../../api/admin-members";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { ConfirmDialog } from "../../components/ui/confirm-dialog";
import { DataFreshness } from "../../components/ui/data-freshness";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { Input } from "../../components/ui/input";
import { LoadingState } from "../../components/ui/loading-state";
import { MetricCard } from "../../components/ui/metric-card";
import { Panel } from "../../components/ui/panel";
import { Select, SelectOption } from "../../components/ui/select";
import { TablePanel } from "../../components/ui/table-panel";
import { CopyableText } from "../../components/ui/copy-button";
import { useAuth } from "../../hooks/useAuth";
import { useTenantContext } from "../../hooks/useTenantContext";
import { useRuntime } from "../../hooks/useRuntime";
import { isTenantAdminRole, roleLabel, roleTone } from "./admin-utils";
import { AdminSurfaceNav } from "./AdminSurfaceNav";

const ROLES: TenantRole[] = ["tenant_admin", "member", "viewer"];

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatJoinedDate(iso?: string): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  return new Date(ms).toISOString().slice(0, 10);
}

export function MemberManagementPage() {
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const { data: me } = useAuth();
  const qc = useQueryClient();

  const [addEmail, setAddEmail] = useState("");
  const [addRole, setAddRole] = useState<TenantRole>("member");
  const [addError, setAddError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<MemberRecord | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<MemberRecord | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<"" | TenantRole>("");

  const { data, dataUpdatedAt, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["admin-members", tenantId],
    queryFn: () => runtime.members.list(tenantId),
    enabled: !!tenantId,
    retry: false,
  });

  const myMembership = me?.tenants?.find((t) => t.tenant_id === tenantId);
  const isAdmin = isTenantAdminRole(myMembership?.role);

  const invalidate = () => qc.invalidateQueries({ queryKey: ["admin-members", tenantId] });

  const addMutation = useMutation({
    mutationFn: (vars: { email: string; role: TenantRole }) => runtime.members.add(tenantId, vars),
    onSuccess: () => {
      setAddEmail("");
      setAddError(null);
      setStatusMsg("Member added.");
      void invalidate();
    },
    onError: (err: Error) => {
      if (err.message === "EMAIL_NOT_FOUND") {
        setAddError("No account found for that email.");
      } else {
        setAddError("Failed to add member. Please try again.");
      }
    },
  });

  const roleMutation = useMutation({
    mutationFn: (vars: { userId: string; role: TenantRole }) =>
      runtime.members.updateRole(tenantId, vars.userId, vars.role),
    onSuccess: () => {
      setStatusMsg("Role updated.");
      void invalidate();
    },
    onError: (err: Error) => {
      if (err.message === "SELF_DEMOTION") {
        setStatusMsg("You cannot change your own role.");
      } else {
        setStatusMsg("Failed to update role.");
      }
    },
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) => runtime.members.remove(tenantId, userId),
    onSuccess: () => {
      setRemoveTarget(null);
      setStatusMsg("Member removed.");
      void invalidate();
    },
    onError: (err: Error) => {
      if (err.message === "LAST_ADMIN") {
        setStatusMsg("Cannot remove the last admin from a tenant.");
      } else {
        setStatusMsg("Failed to remove member.");
      }
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (userId: string) => runtime.members.revokeSessions(tenantId, userId),
    onSuccess: () => {
      setRevokeTarget(null);
      setStatusMsg("Sessions revoked.");
      void invalidate();
    },
    onError: () => {
      setRevokeTarget(null);
      setStatusMsg("Failed to revoke sessions.");
    },
  });

  function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setAddError(null);
    if (!addEmail.trim()) {
      setAddError("Email is required.");
      return;
    }
    addMutation.mutate({ email: addEmail.trim(), role: addRole });
  }

  function handleRemove(member: MemberRecord) {
    setRemoveTarget(member);
  }

  const members = data?.members ?? [];
  const adminCount = members.filter((m) => isTenantAdminRole(m.role)).length;
  const standardCount = members.filter((m) => m.role === "member").length;
  const viewerCount = members.filter((m) => m.role === "viewer").length;
  const hasFilters = Boolean(searchQuery.trim() || roleFilter);

  const filteredMembers = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return members.filter((member) => {
      if (roleFilter && member.role !== roleFilter) return false;
      if (query) {
        const haystack = `${member.name ?? ""} ${member.email} ${member.user_id}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }, [members, roleFilter, searchQuery]);

  function handleExportCsv() {
    const headers = ["user_id", "name", "email", "role", "joined_at"];
    const rows = filteredMembers.map((m) =>
      [m.user_id, m.name ?? "", m.email, m.role, m.joined_at ?? ""].map(escapeCsvCell).join(","),
    );
    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `members-${tenantId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (isLoading) return <LoadingState>Loading members…</LoadingState>;

  return (
    <section className="page-stack">
      <div className="page-header flex-wrap gap-3">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Administration</div>
          <div className="flex flex-wrap items-center gap-3">
            <h1>Members</h1>
            <DataFreshness dataUpdatedAt={dataUpdatedAt} />
          </div>
          <p className="mt-2 max-w-3xl text-sm text-[var(--muted)]">
            Manage who has access to this tenant. Only tenant admins can make changes.
          </p>
        </div>
        {members.length > 0 && (
          <Button variant="secondary" disabled={filteredMembers.length === 0} onClick={handleExportCsv}>
            Export CSV
          </Button>
        )}
      </div>

      <AdminSurfaceNav />

      {members.length > 0 && (
        <section aria-label="Member summary" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <MetricCard label="Total Members" value={members.length} tone="info" />
          <MetricCard label="Admins" value={adminCount} tone="good" />
          <MetricCard label="Standard Members" value={standardCount} tone="info" />
          <MetricCard label="Viewers" value={viewerCount} tone="neutral" />
        </section>
      )}

      {statusMsg && (
        <p className="text-sm text-[var(--text)]" role="status">
          {statusMsg}
        </p>
      )}

      {isAdmin && (
        <Panel title="Add member" eyebrow="Invite">
          <form onSubmit={handleAdd} className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label className="field-label" htmlFor="add-email">
                Email
              </label>
              <Input
                id="add-email"
                type="email"
                className="w-64"
                placeholder="user@example.com"
                value={addEmail}
                onChange={(e) => setAddEmail(e.target.value)}
                disabled={addMutation.isPending}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="field-label" htmlFor="add-role">
                Role
              </label>
              <Select
                id="add-role"
                value={addRole}
                onChange={(e) => setAddRole(e.target.value as TenantRole)}
                disabled={addMutation.isPending}
              >
                {ROLES.map((r) => (
                  <SelectOption key={r} value={r}>
                    {roleLabel(r)}
                  </SelectOption>
                ))}
              </Select>
            </div>
            <Button type="submit" variant="primary" disabled={addMutation.isPending}>
              {addMutation.isPending ? "Adding…" : "Add"}
            </Button>
            {addError && <p className="w-full text-xs text-[var(--status-danger)]">{addError}</p>}
          </form>
        </Panel>
      )}

      {isError ? (
        <ErrorState
          title="Failed to load members"
          description={error instanceof Error ? error.message : undefined}
          onRetry={() => refetch()}
        />
      ) : (
        <Panel
          title={`Members (${members.length})`}
          eyebrow="RBAC"
          actions={
            members.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="search"
                  aria-label="Search members"
                  placeholder="Search members…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-48"
                />
                <Select
                  aria-label="Filter by role"
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value as "" | TenantRole)}
                  className="w-auto"
                >
                  <SelectOption value="">All roles</SelectOption>
                  {ROLES.map((r) => (
                    <SelectOption key={r} value={r}>
                      {roleLabel(r)}
                    </SelectOption>
                  ))}
                </Select>
                {hasFilters && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setSearchQuery("");
                      setRoleFilter("");
                    }}
                  >
                    Clear filters
                  </Button>
                )}
              </div>
            ) : undefined
          }
        >
          {members.length === 0 ? (
            <EmptyState title="No members" description="No users are assigned to this tenant." />
          ) : filteredMembers.length === 0 ? (
            <EmptyState title="No matching members" description="No members match the current filters." />
          ) : (
            <TablePanel>
              <table className="min-w-full border-collapse text-left text-sm">
                <thead className="bg-[var(--surface-subtle)] text-[var(--muted)]">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      Name / Email
                    </th>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      Role
                    </th>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      Joined
                    </th>
                    {isAdmin && (
                      <th scope="col" className="px-3 py-2 font-semibold">
                        Actions
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {filteredMembers.map((member) => {
                    const isSelf = member.user_id === me?.user_id;
                    const rowUpdatingRole =
                      roleMutation.isPending && roleMutation.variables?.userId === member.user_id;
                    const rowRevoking =
                      revokeMutation.isPending && revokeMutation.variables === member.user_id;
                    const rowRemoving =
                      removeMutation.isPending && removeMutation.variables === member.user_id;
                    return (
                      <tr key={member.user_id}>
                        <td className="px-3 py-2">
                          <div className="font-medium text-[var(--text-strong)]">
                            {member.name ?? member.email}
                            {isSelf && (
                              <span className="ml-2 text-[11px] uppercase tracking-wide text-[var(--muted)]">
                                you
                              </span>
                            )}
                          </div>
                          {member.name && <div className="text-xs text-[var(--muted)]">{member.email}</div>}
                          <div className="text-xs text-[var(--muted)]">
                            <CopyableText value={member.user_id} label="Copy user id" mono />
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          {isAdmin && !isSelf ? (
                            <Select
                              aria-label={`Role for ${member.email}`}
                              className="text-sm"
                              value={member.role}
                              onChange={(e) =>
                                roleMutation.mutate({
                                  userId: member.user_id,
                                  role: e.target.value as TenantRole,
                                })
                              }
                              disabled={rowUpdatingRole}
                            >
                              {ROLES.map((r) => (
                                <SelectOption key={r} value={r}>
                                  {roleLabel(r)}
                                </SelectOption>
                              ))}
                            </Select>
                          ) : (
                            <Badge tone={roleTone(member.role)}>{roleLabel(member.role)}</Badge>
                          )}
                        </td>
                        <td className="px-3 py-2 text-xs text-[var(--muted)] tabular-nums">
                          {formatJoinedDate(member.joined_at)}
                        </td>
                        {isAdmin && (
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                className="text-xs text-[var(--muted)] hover:text-[var(--text)] transition-colors"
                                onClick={() => setRevokeTarget(member)}
                                disabled={rowRevoking}
                                aria-label={`Revoke sessions for ${member.email}`}
                              >
                                Revoke sessions
                              </button>
                              {!isSelf && (
                                <button
                                  type="button"
                                  className="text-xs text-[var(--status-danger)] hover:opacity-80 transition-opacity"
                                  onClick={() => handleRemove(member)}
                                  disabled={rowRemoving}
                                  aria-label={`Remove ${member.email}`}
                                >
                                  ×
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TablePanel>
          )}
        </Panel>
      )}

      <ConfirmDialog
        open={removeTarget !== null}
        title="Remove Member"
        description={`Remove ${removeTarget?.email} from this tenant?`}
        confirmLabel="Remove Member"
        cancelLabel="Cancel"
        variant="destructive"
        isPending={removeMutation.isPending}
        onConfirm={() => removeTarget && removeMutation.mutate(removeTarget.user_id)}
        onCancel={() => setRemoveTarget(null)}
      />

      <ConfirmDialog
        open={revokeTarget !== null}
        title="Revoke Sessions"
        description={`Revoke all active sessions for ${revokeTarget?.email}? They will need to sign in again.`}
        confirmLabel="Revoke Sessions"
        cancelLabel="Cancel"
        variant="destructive"
        isPending={revokeMutation.isPending}
        onConfirm={() => revokeTarget && revokeMutation.mutate(revokeTarget.user_id)}
        onCancel={() => setRevokeTarget(null)}
      />
    </section>
  );
}
