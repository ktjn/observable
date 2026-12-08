import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { LogRecord } from "../api/logs";
import { LogContextView } from "./LogContextView";
import { Badge } from "./ui/badge";
import { ErrorState } from "./ui/error-state";
import { LogList } from "./shared/LogList";
import { useTimeDisplay } from "../lib/timeDisplay";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";

interface Props {
  traceId: string;
  spanId?: string;
}

export function LogCorrelatedList({ traceId, spanId }: Props) {
  const [focusedLogId, setFocusedLogId] = useState<string | undefined>();
  const { format } = useTimeDisplay();
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["logs", tenantId, traceId],
    queryFn: () => runtime.logs.search(tenantId, { trace_id: traceId }),
  });

  const logs = filterCorrelatedLogs(data?.logs ?? [], spanId);

  if (isError) {
    return (
      <ErrorState
        title="Failed to load correlated logs"
        description={error instanceof Error ? error.message : String(error ?? "Log search failed.")}
        onRetry={() => void refetch()}
      />
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex justify-end">
        <Link
          to="/logs"
          search={{ q: `trace_id:${traceId}` }}
          className="text-xs font-medium text-[var(--brand)] hover:underline"
        >
          Open in Logs Explorer →
        </Link>
      </div>
      <LogList
        logs={logs}
        loading={isLoading}
        emptyMessage="No correlated logs found."
        onRowClick={(log) => setFocusedLogId(log.log_id)}
        showTraceLink
        renderBadge={(log) => <Badge tone={log.span_id ? "info" : "neutral"}>{correlationLabel(log)}</Badge>}
        timeFormat={format}
      />
      {focusedLogId && <LogContextView logId={focusedLogId} onClose={() => setFocusedLogId(undefined)} />}
    </div>
  );
}

export function filterCorrelatedLogs(logs: LogRecord[], spanId?: string): LogRecord[] {
  if (!spanId) return logs;
  return logs.filter((log) => log.span_id === spanId || !log.span_id);
}

export function correlationLabel(log: LogRecord): "Exact span" | "Trace-level" {
  return log.span_id ? "Exact span" : "Trace-level";
}
