import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { DeploymentMarker } from "../../api/deployments";
import { Badge } from "../../components/ui/badge";
import { CopyableText } from "../../components/ui/copy-button";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { LoadingState } from "../../components/ui/loading-state";
import { useGlobalDateRange } from "../../hooks/useGlobalDateRange";
import { useRuntime } from "../../hooks/useRuntime";
import { useTenantContext } from "../../hooks/useTenantContext";
import { useTimeDisplay } from "../../lib/timeDisplay";
import { formatTimestamp } from "../../utils/formatTimestamp";

function deploymentStatusTone(status: DeploymentMarker["status"]): "good" | "bad" | "warn" | "info" {
  switch (status) {
    case "success":
      return "good";
    case "failed":
    case "rolled_back":
      return "bad";
    case "in_progress":
      return "warn";
    default:
      return "info";
  }
}

export function ServiceDeploymentsTab({ serviceName }: { serviceName: string }) {
  const { tenantId, environment } = useTenantContext();
  const { fromMs, toMs } = useGlobalDateRange();
  const { format } = useTimeDisplay();
  const runtime = useRuntime();

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["deployments", tenantId, serviceName, environment ?? "all", fromMs, toMs],
    queryFn: () =>
      runtime.deployments.list(tenantId, {
        service_name: serviceName,
        environment: environment ?? undefined,
        start_time: new Date(fromMs).toISOString(),
        end_time: new Date(toMs).toISOString(),
        limit: 50,
      }),
    placeholderData: keepPreviousData,
  });

  const items = data?.items ?? [];

  if (isLoading) {
    return <LoadingState>Loading deployments…</LoadingState>;
  }

  if (isError) {
    return (
      <div className="p-4">
        <ErrorState
          title="Failed to load deployments"
          description={error instanceof Error ? error.message : "Could not load deployment history."}
          onRetry={() => void refetch()}
        />
      </div>
    );
  }

  if (!items.length) {
    return <EmptyState title="No deployments found." />;
  }

  return (
    <div className="overflow-x-auto p-4">
      <table className="w-full text-sm" aria-label="Deployments">
        <thead>
          <tr className="border-b text-left">
            <th className="pb-2 pr-4">Version</th>
            <th className="pb-2 pr-4">Environment</th>
            <th className="pb-2 pr-4">Status</th>
            <th className="pb-2 pr-4">Started</th>
            <th className="pb-2 pr-4">By</th>
            <th className="pb-2 pr-4">Commit</th>
          </tr>
        </thead>
        <tbody>
          {items.map((dep) => (
            <tr key={dep.deployment_id} className="modern-table-row">
              <td className="py-2 pr-4 font-mono text-xs">
                <CopyableText value={dep.service_version} label="Copy version" mono />
              </td>
              <td className="py-2 pr-4">{dep.environment}</td>
              <td className="py-2 pr-4">
                <Badge tone={deploymentStatusTone(dep.status)}>{dep.status}</Badge>
              </td>
              <td className="py-2 pr-4 text-[var(--muted)]">
                {formatTimestamp(new Date(dep.started_at).getTime() * 1_000_000, format)}
              </td>
              <td className="py-2 pr-4 text-[var(--muted)]">{dep.deployed_by ?? "—"}</td>
              <td className="py-2 pr-4 font-mono text-xs text-[var(--muted)]">
                {dep.commit_sha ? (
                  <CopyableText value={dep.commit_sha} label="Copy commit SHA" mono>
                    {dep.commit_sha.slice(0, 8)}
                  </CopyableText>
                ) : (
                  "—"
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
