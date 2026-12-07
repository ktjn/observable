import type { ReactNode } from "react";
import { Bug, Clock, Cpu, FileText, Plus, Search, TrendingDown, TrendingUp } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Panel } from "../../components/ui/panel";
import type { DashboardPanelKind, DashboardQueryKind } from "../../api/dashboards";

export interface PanelTemplate {
  id: string;
  title: string;
  description: string;
  panel_kind: DashboardPanelKind;
  query_kind: DashboardQueryKind | null;
  query_text: string | null;
  content: string | null;
  service: string | null;
  icon: ReactNode;
}

export const PANEL_TEMPLATES: PanelTemplate[] = [
  {
    id: "error-rate",
    title: "Error rate",
    description: "Timeseries of error rate over time",
    panel_kind: "query",
    query_kind: "metrics",
    query_text: "error rate over time",
    content: null,
    service: null,
    icon: <TrendingDown className="size-4 text-[var(--bad)]" aria-hidden="true" />,
  },
  {
    id: "request-rate",
    title: "Request rate",
    description: "Timeseries of request throughput",
    panel_kind: "query",
    query_kind: "metrics",
    query_text: "request rate over time",
    content: null,
    service: null,
    icon: <TrendingUp className="size-4 text-[var(--brand)]" aria-hidden="true" />,
  },
  {
    id: "p99-latency",
    title: "P99 latency",
    description: "Latency percentile trend",
    panel_kind: "query",
    query_kind: "metrics",
    query_text: "p99 latency over time",
    content: null,
    service: null,
    icon: <Clock className="size-4 text-[var(--warn)]" aria-hidden="true" />,
  },
  {
    id: "slow-traces",
    title: "Slow traces",
    description: "Top 10 slowest traces",
    panel_kind: "query",
    query_kind: "traces",
    query_text: "top 10 slowest traces",
    content: null,
    service: null,
    icon: <Search className="size-4 text-[var(--brand)]" aria-hidden="true" />,
  },
  {
    id: "recent-errors",
    title: "Recent errors",
    description: "Latest error log entries",
    panel_kind: "query",
    query_kind: "logs",
    query_text: "recent errors",
    content: null,
    service: null,
    icon: <Bug className="size-4 text-[var(--bad)]" aria-hidden="true" />,
  },
  {
    id: "cpu-usage",
    title: "CPU usage",
    description: "CPU utilization trend",
    panel_kind: "query",
    query_kind: "metrics",
    query_text: "cpu usage over time",
    content: null,
    service: null,
    icon: <Cpu className="size-4 text-[var(--brand)]" aria-hidden="true" />,
  },
  {
    id: "markdown-notes",
    title: "Markdown notes",
    description: "Runbook summary or triage notes",
    panel_kind: "text",
    query_kind: null,
    query_text: null,
    content: "## Overview\n- Add notes or runbook links here.",
    service: null,
    icon: <FileText className="size-4 text-[var(--muted)]" aria-hidden="true" />,
  },
];

export function PanelTemplateLibrary({
  onSelectTemplate,
  onCustomPanel,
  onCancel,
}: {
  onSelectTemplate: (template: PanelTemplate) => void;
  onCustomPanel: () => void;
  onCancel?: () => void;
}) {
  return (
    <Panel
      title="Add panel"
      eyebrow="Templates"
      actions={
        onCancel ? (
          <Button variant="secondary" onClick={onCancel}>
            Close
          </Button>
        ) : undefined
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {PANEL_TEMPLATES.map((template) => (
          <button
            key={template.id}
            type="button"
            data-testid={`template-${template.id}`}
            className="flex flex-col items-start gap-1 rounded border border-[var(--border)] bg-[var(--surface)] p-3 text-left transition hover:border-[var(--brand)] hover:bg-[var(--surface-raised)] focus:border-[var(--brand)] focus:outline-none"
            onClick={() => onSelectTemplate(template)}
          >
            <span>{template.icon}</span>
            <span className="text-sm font-semibold text-[var(--text)]">{template.title}</span>
            <span className="text-xs text-[var(--muted)]">{template.description}</span>
          </button>
        ))}
        <button
          type="button"
          data-testid="template-custom"
          className="flex flex-col items-start gap-1 rounded border border-dashed border-[var(--border)] bg-[var(--surface)] p-3 text-left transition hover:border-[var(--brand)] hover:bg-[var(--surface-raised)] focus:border-[var(--brand)] focus:outline-none"
          onClick={onCustomPanel}
        >
          <Plus className="size-4 text-[var(--brand)]" aria-hidden="true" />
          <span className="text-sm font-semibold text-[var(--text)]">Custom panel</span>
          <span className="text-xs text-[var(--muted)]">Build your own query or text panel</span>
        </button>
      </div>
    </Panel>
  );
}
