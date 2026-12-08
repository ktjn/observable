import type { TenantUsageReportResponse } from "../../api/usage";
import type { TimeFormat } from "../../lib/timeDisplay";
import { formatTimestamp } from "../../utils/formatTimestamp";

export type BadgeTone = "good" | "warn" | "bad" | "info" | "neutral";

export function formatInterval(fromMs: number, toMs: number, format: TimeFormat): string {
  return `${formatTimestamp(fromMs * 1_000_000, format)} to ${formatTimestamp(toMs * 1_000_000, format)}`;
}

export function formatCompactCount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

export function resolveZitadelIssuer(): string {
  if (typeof window !== "undefined") {
    const winIssuer = (window as Window & { __OBSERVABLE_ZITADEL_ISSUER__?: string })
      .__OBSERVABLE_ZITADEL_ISSUER__;
    if (winIssuer) return winIssuer;
  }
  const envIssuer = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
    ?.VITE_ZITADEL_ISSUER;
  return envIssuer || "http://localhost:8082";
}

export function buildUsageReportCsv(report: TenantUsageReportResponse): string {
  const rows: [string, string | number][] = [
    ["tenant_id", report.tenant_id],
    ["from", report.from],
    ["to", report.to],
    ["retention_days", report.retention_days ?? ""],
    ["ingest_quota_per_sec", report.ingest_quota_per_sec ?? ""],
    ["estimated_cost_index", report.estimated_cost_index],
    ["spans", report.telemetry_summary.spans],
    ["logs", report.telemetry_summary.logs],
    ["metric_points", report.telemetry_summary.metric_points],
    ["metric_series_created", report.telemetry_summary.metric_series_created],
    ["active_metric_series", report.telemetry_summary.active_metric_series ?? ""],
    ["query_reads", report.control_plane_summary.query_reads],
    ["query_rows", report.control_plane_summary.query_rows],
    ["credential_checks", report.control_plane_summary.credential_checks],
    ["credential_allows", report.control_plane_summary.credential_allows],
    ["credential_denies", report.control_plane_summary.credential_denies],
    ["token_operations", report.control_plane_summary.token_operations ?? 0],
  ];
  return ["metric,value", ...rows.map(([k, v]) => `"${k}","${String(v).replace(/"/g, '""')}"`)].join("\n");
}

export function isTenantAdminRole(role?: string): boolean {
  return role === "tenant_admin" || role === "admin";
}

export function roleLabel(role?: string): string {
  switch (role) {
    case "tenant_admin":
      return "Tenant admin";
    case "admin":
      return "Admin";
    case "project_admin":
      return "Project admin";
    case "member":
      return "Member";
    case "viewer":
      return "Viewer";
    default:
      return "Unassigned";
  }
}

export function roleTone(role?: string): BadgeTone {
  switch (role) {
    case "tenant_admin":
    case "admin":
      return "good";
    case "project_admin":
      return "info";
    case "member":
      return "neutral";
    case "viewer":
      return "warn";
    default:
      return "neutral";
  }
}
