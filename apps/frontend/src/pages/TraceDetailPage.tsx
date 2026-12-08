import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { TraceDetail } from "./TraceDetail";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { LoadingState } from "../components/ui/loading-state";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";

export default function TraceDetailPage() {
  const { traceId } = useParams({ from: "/traces/$traceId" });
  const { spanId } = useSearch({ from: "/traces/$traceId" });
  const navigate = useNavigate();
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["trace", tenantId, traceId],
    queryFn: () => runtime.traces.get(tenantId, traceId),
  });
  if (isLoading) return <LoadingState>Loading trace…</LoadingState>;
  if (isError) {
    return (
      <ErrorState
        title="Failed to load trace"
        description={error instanceof Error ? error.message : undefined}
        onRetry={() => refetch()}
      />
    );
  }
  if (!data) return <EmptyState title="Trace not found." />;
  return (
    <TraceDetail
      traceId={data.trace_id}
      spans={data.spans}
      events={data.events}
      initialSpanId={spanId}
      onSelectSpan={(nextSpanId) => {
        void navigate({
          search: (prev: Record<string, unknown>) => ({
            ...prev,
            spanId: nextSpanId,
          }),
          replace: true,
        } as unknown as Parameters<typeof navigate>[0]);
      }}
    />
  );
}
