import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { liveViewQueryOptions } from "../../hooks/useLiveRefresh";
import type { AlertRuleItem, CreateRuleRequest, CreateRuleResponse } from "../../api/alerts";
import {
  computeSloBudgetSummary,
  formatCommitmentTier,
  isSloApproved,
  type CommitmentTier,
  type CreateSloRequest,
  type SloApprovalStatus,
  type SloDefinitionItem,
} from "../../api/slos";
import type { NotificationChannelItem } from "../../api/notifications";
import { Button } from "../../components/ui/button";
import { DataFreshness } from "../../components/ui/data-freshness";
import { Input } from "../../components/ui/input";
import { LoadingState } from "../../components/ui/loading-state";
import { Select, SelectOption } from "../../components/ui/select";
import { Badge } from "../../components/ui/badge";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { MetricCard } from "../../components/ui/metric-card";
import { Panel } from "../../components/ui/panel";
import { Toolbar } from "../../components/ui/toolbar";
import { Tabs } from "../../components/ui/tabs";
import { CopyableText } from "../../components/ui/copy-button";
import { useTenantContext } from "../../hooks/useTenantContext";
import { useRuntime } from "../../hooks/useRuntime";
import { NotificationChannelsList } from "./NotificationChannelsList";

export function AlertsPage() {
  const queryClient = useQueryClient();
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const searchParams = useSearch({ strict: false }) as {
    tab?: "rules" | "slos" | "channels";
    filter?: string;
    q?: string;
  };
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<"rules" | "slos" | "channels">(searchParams.tab ?? "rules");
  const [ruleFilter, setRuleFilter] = useState<"all" | "firing" | "silenced" | "suppressed">(
    searchParams.filter === "firing" ||
      searchParams.filter === "silenced" ||
      searchParams.filter === "suppressed"
      ? searchParams.filter
      : "all",
  );
  const [ruleSearch, setRuleSearch] = useState(searchParams.q ?? "");
  const [ruleSort, setRuleSort] = useState<"status" | "name" | "severity">("status");
  const [sloSearch, setSloSearch] = useState("");
  const [sloFilter, setSloFilter] = useState<"all" | "burning" | "healthy" | "unapproved">("all");
  const [isCreating, setIsCreating] = useState(false);
  const [formName, setFormName] = useState("");
  const [formMetric, setFormMetric] = useState("");
  const [formOperator, setFormOperator] = useState("gt");
  const [formThreshold, setFormThreshold] = useState("");
  const [formAlertType, setFormAlertType] = useState<"threshold" | "deadman" | "change_detection">(
    "threshold",
  );
  const [formServiceName, setFormServiceName] = useState("");
  const [formWindowSecs, setFormWindowSecs] = useState("300");
  const [formCdMetric, setFormCdMetric] = useState("");
  const [formBaselineOffsetSecs, setFormBaselineOffsetSecs] = useState("3600");
  const [formThresholdPercent, setFormThresholdPercent] = useState("");
  const [selectedChannels, setSelectedChannels] = useState<string[]>([]);
  const [autoTriggerIncident, setAutoTriggerIncident] = useState(true);
  const [formRunbookUrl, setFormRunbookUrl] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [isCreatingSlo, setIsCreatingSlo] = useState(false);
  const [sloService, setSloService] = useState("");
  const [sloEnvironment, setSloEnvironment] = useState("");
  const [sloTarget, setSloTarget] = useState("99.9");
  const [sloWindowDays, setSloWindowDays] = useState("30");
  const [sloFastBurn, setSloFastBurn] = useState("14.4");
  const [sloSlowBurn, setSloSlowBurn] = useState("1.0");
  const [sloDescription, setSloDescription] = useState("");
  const [sloSliOutcome, setSloSliOutcome] = useState("");
  const [sloSliScope, setSloSliScope] = useState("");
  const [sloCommitmentTier, setSloCommitmentTier] = useState<CommitmentTier>("internal_slo");
  const [sloApprovalStatus, setSloApprovalStatus] = useState<SloApprovalStatus>("draft");
  const [sloFormError, setSloFormError] = useState<string | null>(null);
  const [silenceError, setSilenceError] = useState<string | null>(null);

  const {
    data,
    dataUpdatedAt: rulesUpdatedAt,
    isLoading,
    isError: rulesError,
    error: rulesErr,
    refetch: refetchRules,
  } = useQuery({
    queryKey: ["alert-rules", tenantId],
    queryFn: () => runtime.alerts.list(tenantId),
    ...liveViewQueryOptions,
  });

  const {
    data: sloData,
    dataUpdatedAt: slosUpdatedAt,
    isLoading: isLoadingSlos,
    isError: slosError,
    error: slosErr,
    refetch: refetchSlos,
  } = useQuery({
    queryKey: ["slos", tenantId],
    queryFn: () => runtime.slos.list(tenantId),
    ...liveViewQueryOptions,
  });

  useEffect(() => {
    if (searchParams.tab === "rules" || searchParams.tab === "slos" || searchParams.tab === "channels") {
      setActiveTab(searchParams.tab);
    }
  }, [searchParams.tab]);

  useEffect(() => {
    if (
      searchParams.filter === "all" ||
      searchParams.filter === "firing" ||
      searchParams.filter === "silenced" ||
      searchParams.filter === "suppressed"
    ) {
      setRuleFilter(searchParams.filter);
    }
  }, [searchParams.filter]);

  useEffect(() => {
    if (typeof searchParams.q === "string") {
      setRuleSearch(searchParams.q);
    }
  }, [searchParams.q]);

  const { data: channelsData } = useQuery({
    queryKey: ["notification-channels", tenantId],
    queryFn: () => runtime.notificationChannels.list(tenantId),
  });

  const silenceMutation = useMutation({
    mutationFn: ({ ruleId, silenced }: { ruleId: string; silenced: boolean }) =>
      runtime.alerts.silence(tenantId, ruleId, silenced),
    onSuccess: () => {
      setSilenceError(null);
      queryClient.invalidateQueries({ queryKey: ["alert-rules", tenantId] });
    },
    onError: (err) => {
      setSilenceError(err instanceof Error ? err.message : "Failed to update silence state.");
    },
  });

  const createMutation = useMutation<CreateRuleResponse, Error, CreateRuleRequest>({
    mutationFn: (req: CreateRuleRequest) => runtime.alerts.create(tenantId, req),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["alert-rules", tenantId] });
      setIsCreating(false);
      setFormName("");
      setFormMetric("");
      setFormOperator("gt");
      setFormThreshold("");
      setFormAlertType("threshold");
      setFormServiceName("");
      setFormWindowSecs("300");
      setFormCdMetric("");
      setFormBaselineOffsetSecs("3600");
      setFormThresholdPercent("");
      setSelectedChannels([]);
      setAutoTriggerIncident(true);
      setFormRunbookUrl("");
      setFormError(null);
    },
    onError: (e: Error) => setFormError(e.message),
  });

  const createSloMutation = useMutation({
    mutationFn: (req: CreateSloRequest) => runtime.slos.create(tenantId, req),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["slos", tenantId] });
      setIsCreatingSlo(false);
      setSloService("");
      setSloEnvironment("");
      setSloTarget("99.9");
      setSloWindowDays("30");
      setSloFastBurn("14.4");
      setSloSlowBurn("1.0");
      setSloDescription("");
      setSloSliOutcome("");
      setSloSliScope("");
      setSloCommitmentTier("internal_slo");
      setSloApprovalStatus("draft");
      setSloFormError(null);
    },
    onError: (e: Error) => setSloFormError(e.message),
  });

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const serviceName = formServiceName.trim() || undefined;
    if (formAlertType === "change_detection") {
      const windowSecs = parseInt(formWindowSecs, 10);
      const baselineOffsetSecs = parseInt(formBaselineOffsetSecs, 10);
      const thresholdPercent = parseFloat(formThresholdPercent);
      if (!formCdMetric.trim()) {
        setFormError("Metric name is required");
        return;
      }
      if (!Number.isFinite(windowSecs) || windowSecs <= 0) {
        setFormError("Window must be a positive number of seconds");
        return;
      }
      if (!Number.isFinite(baselineOffsetSecs) || baselineOffsetSecs <= 0) {
        setFormError("Baseline offset must be a positive number of seconds");
        return;
      }
      if (!Number.isFinite(thresholdPercent) || thresholdPercent <= 0) {
        setFormError("Threshold percent must be a positive number");
        return;
      }
      setFormError(null);
      createMutation.mutate({
        name: formName,
        metric_name: formCdMetric.trim(),
        operator: "",
        threshold: 0,
        notification_channels: selectedChannels,
        auto_trigger_incident: autoTriggerIncident,
        runbook_url: formRunbookUrl || undefined,
        alert_type: "change_detection",
        service_name: serviceName,
        window_secs: windowSecs,
        baseline_offset_secs: baselineOffsetSecs,
        threshold_percent: thresholdPercent,
      });
      return;
    }

    if (formAlertType === "deadman") {
      const windowSecs = parseInt(formWindowSecs, 10);
      if (Number.isNaN(windowSecs) || windowSecs <= 0) {
        setFormError("Window must be a positive number of seconds");
        return;
      }
      setFormError(null);
      createMutation.mutate({
        name: formName,
        metric_name: "",
        operator: "",
        threshold: 0,
        notification_channels: selectedChannels,
        auto_trigger_incident: autoTriggerIncident,
        runbook_url: formRunbookUrl || undefined,
        alert_type: "deadman",
        service_name: formServiceName.trim(),
        window_secs: windowSecs,
      });
      return;
    }

    const threshold = parseFloat(formThreshold);
    if (Number.isNaN(threshold)) {
      setFormError("Threshold must be a number");
      return;
    }
    setFormError(null);
    createMutation.mutate({
      name: formName,
      metric_name: formMetric,
      operator: formOperator,
      threshold,
      notification_channels: selectedChannels,
      auto_trigger_incident: autoTriggerIncident,
      runbook_url: formRunbookUrl || undefined,
      alert_type: "threshold",
      service_name: serviceName,
    });
  };

  const handleCreateSloSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const targetPercentage = parseFloat(sloTarget);
    if (!Number.isFinite(targetPercentage) || targetPercentage <= 0 || targetPercentage >= 100) {
      setSloFormError("Target must be a percentage between 0 and 100");
      return;
    }
    if (sloApprovalStatus === "approved" && (!sloSliOutcome.trim() || !sloSliScope.trim())) {
      setSloFormError("An SLI without a defined outcome or scope cannot be used for an approved objective");
      return;
    }
    const windowDays = parseInt(sloWindowDays, 10);
    const fastBurn = parseFloat(sloFastBurn);
    const slowBurn = parseFloat(sloSlowBurn);
    if (!Number.isFinite(windowDays) || windowDays <= 0) {
      setSloFormError("Window (days) must be positive");
      return;
    }
    if (!Number.isFinite(fastBurn) || fastBurn <= 0 || !Number.isFinite(slowBurn) || slowBurn <= 0) {
      setSloFormError("Burn rate thresholds must be positive numbers");
      return;
    }
    setSloFormError(null);
    createSloMutation.mutate({
      service_name: sloService,
      environment: sloEnvironment,
      target: Number((targetPercentage / 100).toFixed(6)),
      window_days: windowDays,
      burn_rate_fast_threshold: fastBurn,
      burn_rate_slow_threshold: slowBurn,
      description: sloDescription || undefined,
      sli_outcome: sloSliOutcome.trim() || undefined,
      sli_scope: sloSliScope.trim() || undefined,
      commitment_tier: sloCommitmentTier,
      approval_status: sloApprovalStatus,
    });
  };

  function handleCloneRule(rule: AlertRuleItem) {
    const ext = rule as AlertRuleItem & {
      alert_type?: "threshold" | "deadman" | "change_detection";
      window_secs?: number;
      baseline_offset_secs?: number;
      threshold_percent?: number;
      runbook_url?: string | null;
    };
    const clonedType =
      ext.alert_type === "change_detection" || (!rule.operator && ext.threshold_percent != null)
        ? "change_detection"
        : (rule.operator as string) === "no_data" || ext.alert_type === "deadman"
          ? "deadman"
          : "threshold";
    setFormName(`${rule.name} (copy)`);
    setFormAlertType(clonedType);
    setFormMetric(clonedType === "change_detection" ? "" : rule.metric_name);
    setFormCdMetric(clonedType === "change_detection" ? rule.metric_name : "");
    setFormOperator(rule.operator || "gt");
    setFormThreshold(String(rule.threshold ?? ""));
    if (ext.window_secs != null) setFormWindowSecs(String(ext.window_secs));
    if (ext.baseline_offset_secs != null) setFormBaselineOffsetSecs(String(ext.baseline_offset_secs));
    if (ext.threshold_percent != null) setFormThresholdPercent(String(ext.threshold_percent));
    setFormServiceName(rule.service_name ?? "");
    setSelectedChannels(rule.notification_channels ?? []);
    setAutoTriggerIncident(rule.auto_trigger_incident);
    setFormRunbookUrl(ext.runbook_url ?? "");
    setFormError(null);
    setIsCreating(true);
  }

  function updateAlertsUrl(next: { tab?: "rules" | "slos" | "channels"; filter?: string; q?: string }) {
    void navigate({
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        tab: next.tab ?? activeTab,
        filter: (next.filter ?? ruleFilter) === "all" ? undefined : (next.filter ?? ruleFilter),
        q: (next.q ?? ruleSearch) || undefined,
      }),
      replace: true,
    } as unknown as Parameters<typeof navigate>[0]);
  }

  const rules = data?.items ?? [];
  const slos = sloData?.items ?? [];
  const channels = Array.isArray(channelsData) ? channelsData : [];
  const firingCount = rules.filter((r) => r.state === "active").length;
  const silencedCount = rules.filter((r) => r.silenced).length;
  const suppressedCount = rules.filter((r) => r.suppressed).length;
  const sloBreachCount = slos.filter((slo) => slo.firing).length;
  const latestUpdatedAt = Math.max(rulesUpdatedAt ?? 0, slosUpdatedAt ?? 0);
  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    const base =
      ruleFilter === "firing"
        ? rules.filter((r) => r.state === "active")
        : ruleFilter === "silenced"
          ? rules.filter((r) => r.silenced)
          : ruleFilter === "suppressed"
            ? rules.filter((r) => r.suppressed)
            : rules;
    const searched = q
      ? base.filter(
          (r) =>
            r.name.toLowerCase().includes(q) ||
            r.metric_name.toLowerCase().includes(q) ||
            r.severity.toLowerCase().includes(q) ||
            (r.service_name ?? "").toLowerCase().includes(q),
        )
      : base;
    const sevRank: Record<string, number> = { critical: 0, high: 1, warning: 2, warn: 2, info: 3 };
    return [...searched].sort((a, b) => {
      if (ruleSort === "name") return a.name.localeCompare(b.name);
      if (ruleSort === "severity") {
        return (sevRank[a.severity.toLowerCase()] ?? 9) - (sevRank[b.severity.toLowerCase()] ?? 9);
      }
      return (a.state === "active" ? 0 : 1) - (b.state === "active" ? 0 : 1);
    });
  }, [rules, ruleFilter, ruleSearch, ruleSort]);

  const filteredSlos = useMemo(() => {
    const q = sloSearch.trim().toLowerCase();
    return slos.filter((slo) => {
      if (sloFilter === "burning" && !slo.firing) return false;
      if (sloFilter === "healthy" && slo.firing) return false;
      if (sloFilter === "unapproved" && isSloApproved(slo)) return false;
      if (q) {
        const hay = `${slo.service_name} ${slo.environment} ${slo.description ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [slos, sloSearch, sloFilter]);

  const hasActiveRuleFilters = ruleFilter !== "all" || ruleSearch.trim() !== "";

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Reliability</div>
          <div className="flex flex-wrap items-center gap-3">
            <h1>Alerts &amp; SLOs</h1>
            <DataFreshness dataUpdatedAt={latestUpdatedAt} viewMode="live" />
          </div>
        </div>
      </div>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-4" aria-label="Alert summary">
        <MetricCard label="Total Rules" value={rules.length} tone="info" />
        <MetricCard label="Firing" value={firingCount} tone={firingCount > 0 ? "bad" : "good"} />
        <MetricCard label="Silenced" value={silencedCount} tone={silencedCount > 0 ? "warn" : "info"} />
        <MetricCard label="SLOs" value={slos.length} tone={sloBreachCount > 0 ? "bad" : "info"} />
      </section>

      <Tabs.Root
        value={activeTab}
        onValueChange={(val) => {
          const next = (val as "rules" | "slos" | "channels") || "rules";
          setActiveTab(next);
          updateAlertsUrl({ tab: next });
        }}
      >
        <Tabs.List>
          <Tabs.Tab value="rules">Alert Rules</Tabs.Tab>
          <Tabs.Tab value="slos">SLOs</Tabs.Tab>
          <Tabs.Tab value="channels">Notification Channels</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="rules" className="space-y-4 pt-4">
          <div className="flex flex-wrap items-center gap-3">
            <fieldset
              className="m-0 min-w-0 border-0 p-0 flex items-center gap-1"
              aria-label="Filter alert rules"
            >
              {(["all", "firing", "silenced", "suppressed"] as const).map((f) => {
                const count =
                  f === "all"
                    ? rules.length
                    : f === "firing"
                      ? firingCount
                      : f === "silenced"
                        ? silencedCount
                        : suppressedCount;
                const activeColor =
                  f === "firing"
                    ? "var(--bad)"
                    : f === "silenced"
                      ? "var(--warn)"
                      : f === "suppressed"
                        ? "var(--muted)"
                        : "var(--brand)";
                const isActive = ruleFilter === f;
                return (
                  <button
                    key={f}
                    type="button"
                    onClick={() => {
                      setRuleFilter(f);
                      updateAlertsUrl({ filter: f });
                    }}
                    className={[
                      "flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold border rounded transition-colors",
                      isActive
                        ? ""
                        : "border-[var(--border)] text-[var(--muted)] hover:border-[var(--brand)] hover:text-[var(--text)]",
                    ].join(" ")}
                    style={isActive ? { borderColor: activeColor, color: activeColor } : undefined}
                  >
                    <span className="capitalize">{f === "all" ? "All" : f}</span>
                    <span aria-hidden="true">({count})</span>
                  </button>
                );
              })}
            </fieldset>
            <input
              type="search"
              aria-label="Search alert rules"
              placeholder="Search alert rules…"
              value={ruleSearch}
              onChange={(e) => {
                setRuleSearch(e.target.value);
                updateAlertsUrl({ q: e.target.value });
              }}
              className="min-w-[180px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text)]"
            />
            <Select
              aria-label="Sort alert rules"
              value={ruleSort}
              onChange={(e) => setRuleSort(e.target.value as "status" | "name" | "severity")}
              className="max-w-[140px]"
            >
              <SelectOption value="status">Sort: Status</SelectOption>
              <SelectOption value="name">Sort: Name</SelectOption>
              <SelectOption value="severity">Sort: Severity</SelectOption>
            </Select>
            {hasActiveRuleFilters && (
              <Button
                variant="ghost"
                onClick={() => {
                  setRuleFilter("all");
                  setRuleSearch("");
                  updateAlertsUrl({ filter: "all", q: "" });
                }}
              >
                Clear filters
              </Button>
            )}
            <Toolbar aria-label="Alert actions" className="ml-auto">
              <Button onClick={() => setIsCreating((v) => !v)}>{isCreating ? "Cancel" : "New Rule"}</Button>
            </Toolbar>
          </div>

          {isCreating && (
            <Panel
              title={
                formAlertType === "deadman"
                  ? "Create No-Data Rule"
                  : formAlertType === "change_detection"
                    ? "Create Change Detection Rule"
                    : "Create Threshold Rule"
              }
              eyebrow="Configuration"
            >
              <form
                onSubmit={handleCreateSubmit}
                aria-label="Create alert rule"
                className="flex flex-col gap-3"
              >
                <div className="space-y-1">
                  <label className="text-xs font-bold uppercase text-[var(--muted)]" htmlFor="alert-type">
                    Alert type
                  </label>
                  <Select
                    id="alert-type"
                    value={formAlertType}
                    onChange={(e) =>
                      setFormAlertType(e.target.value as "threshold" | "deadman" | "change_detection")
                    }
                  >
                    <SelectOption value="threshold">Threshold metric</SelectOption>
                    <SelectOption value="deadman">No data</SelectOption>
                    <SelectOption value="change_detection">Change detection</SelectOption>
                  </Select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold uppercase text-[var(--muted)]" htmlFor="rule-name">
                    Rule name
                  </label>
                  <Input
                    id="rule-name"
                    placeholder="e.g. High Error Rate"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label
                    className="text-xs font-bold uppercase text-[var(--muted)]"
                    htmlFor="rule-service-name"
                  >
                    Service name{" "}
                    <span className="font-normal normal-case text-[var(--muted)]">(optional)</span>
                  </label>
                  <Input
                    id="rule-service-name"
                    placeholder="e.g. payments"
                    value={formServiceName}
                    onChange={(e) => setFormServiceName(e.target.value)}
                  />
                </div>

                {formAlertType === "threshold" ? (
                  <>
                    <div className="space-y-1">
                      <label
                        className="text-xs font-bold uppercase text-[var(--muted)]"
                        htmlFor="metric-name"
                      >
                        Metric name
                      </label>
                      <Input
                        id="metric-name"
                        placeholder="e.g. error_rate"
                        value={formMetric}
                        onChange={(e) => setFormMetric(e.target.value)}
                        required
                      />
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-xs font-bold uppercase text-[var(--muted)]" htmlFor="operator">
                          Operator
                        </label>
                        <Select
                          id="operator"
                          value={formOperator}
                          onChange={(e) => setFormOperator(e.target.value)}
                        >
                          <SelectOption value="gt">&gt; (greater than)</SelectOption>
                          <SelectOption value="gte">&ge; (greater than or equal)</SelectOption>
                          <SelectOption value="lt">&lt; (less than)</SelectOption>
                          <SelectOption value="lte">&le; (less than or equal)</SelectOption>
                          <SelectOption value="eq">= (equal)</SelectOption>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <label
                          className="text-xs font-bold uppercase text-[var(--muted)]"
                          htmlFor="threshold"
                        >
                          Threshold value
                        </label>
                        <Input
                          id="threshold"
                          type="number"
                          step="any"
                          value={formThreshold}
                          onChange={(e) => setFormThreshold(e.target.value)}
                          required
                        />
                      </div>
                    </div>
                  </>
                ) : formAlertType === "deadman" ? (
                  <div className="space-y-1">
                    <label
                      className="text-xs font-bold uppercase text-[var(--muted)]"
                      htmlFor="deadman-window"
                    >
                      Window (seconds)
                    </label>
                    <Input
                      id="deadman-window"
                      type="number"
                      step="1"
                      min="1"
                      value={formWindowSecs}
                      onChange={(e) => setFormWindowSecs(e.target.value)}
                      required
                    />
                  </div>
                ) : (
                  <>
                    <div className="space-y-1">
                      <label className="text-xs font-bold uppercase text-[var(--muted)]" htmlFor="cd-metric">
                        Metric name
                      </label>
                      <Input
                        id="cd-metric"
                        placeholder="e.g. error_rate"
                        value={formCdMetric}
                        onChange={(e) => setFormCdMetric(e.target.value)}
                        required
                      />
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label
                          className="text-xs font-bold uppercase text-[var(--muted)]"
                          htmlFor="cd-window"
                        >
                          Window (seconds)
                        </label>
                        <Input
                          id="cd-window"
                          type="number"
                          step="1"
                          min="1"
                          value={formWindowSecs}
                          onChange={(e) => setFormWindowSecs(e.target.value)}
                          required
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          className="text-xs font-bold uppercase text-[var(--muted)]"
                          htmlFor="cd-baseline-offset"
                        >
                          Baseline offset (seconds)
                        </label>
                        <Input
                          id="cd-baseline-offset"
                          type="number"
                          step="1"
                          min="1"
                          value={formBaselineOffsetSecs}
                          onChange={(e) => setFormBaselineOffsetSecs(e.target.value)}
                          required
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label
                        className="text-xs font-bold uppercase text-[var(--muted)]"
                        htmlFor="cd-threshold-percent"
                      >
                        Threshold (%)
                      </label>
                      <Input
                        id="cd-threshold-percent"
                        type="number"
                        step="any"
                        min="0"
                        value={formThresholdPercent}
                        onChange={(e) => setFormThresholdPercent(e.target.value)}
                        required
                      />
                    </div>
                  </>
                )}

                <fieldset
                  className="m-0 min-w-0 border-0 p-0 space-y-1"
                  aria-labelledby="notification-channels-label"
                >
                  <span
                    id="notification-channels-label"
                    className="text-xs font-bold uppercase text-[var(--muted)]"
                  >
                    Notification channels
                  </span>
                  <div className="flex flex-wrap gap-4 pt-1">
                    {channels.map((c) => (
                      <label key={c.channel_id} className="flex items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={selectedChannels.includes(c.channel_id)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedChannels([...selectedChannels, c.channel_id]);
                            } else {
                              setSelectedChannels(selectedChannels.filter((id) => id !== c.channel_id));
                            }
                          }}
                        />
                        {c.name}
                      </label>
                    ))}
                    {channels.length === 0 && (
                      <div className="text-xs italic text-[var(--muted)]">No channels configured.</div>
                    )}
                  </div>
                </fieldset>

                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={autoTriggerIncident}
                    onChange={(e) => setAutoTriggerIncident(e.target.checked)}
                  />
                  Auto-trigger incident on firing
                </label>

                <div className="space-y-1">
                  <label className="text-xs font-bold uppercase text-[var(--muted)]" htmlFor="runbook-url">
                    Runbook URL{" "}
                    <span className="font-normal normal-case text-[var(--muted)]">(optional)</span>
                  </label>
                  <Input
                    id="runbook-url"
                    type="url"
                    placeholder="https://..."
                    value={formRunbookUrl}
                    onChange={(e) => setFormRunbookUrl(e.target.value)}
                  />
                </div>

                {formError && (
                  <div role="alert" className="text-sm font-bold text-[var(--bad)]">
                    {formError}
                  </div>
                )}

                <div className="flex gap-2 pt-2">
                  <Button type="submit" disabled={createMutation.isPending}>
                    {createMutation.isPending ? "Creating…" : "Create Rule"}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setIsCreating(false);
                      setFormError(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </Panel>
          )}

          {silenceError && (
            <div role="alert" className="text-sm font-semibold text-[var(--bad)]">
              {silenceError}
            </div>
          )}

          {isLoading ? (
            <Panel>
              <div role="status">
                <LoadingState>Loading alert rules…</LoadingState>
              </div>
            </Panel>
          ) : rulesError ? (
            <ErrorState
              title="Failed to load alert rules"
              description={rulesErr instanceof Error ? rulesErr.message : undefined}
              onRetry={() => refetchRules()}
            />
          ) : rules.length === 0 ? (
            <EmptyState
              title="No alert rules"
              description="Create a threshold rule to start monitoring metrics."
            />
          ) : filteredRules.length === 0 ? (
            <EmptyState title={`No ${ruleFilter} rules`} description="Try selecting a different filter." />
          ) : (
            <Panel title="Alert rules" eyebrow="Health and performance">
              <div className="overflow-x-auto">
                <table className="w-full text-left" aria-label="Alert rules">
                  <thead>
                    <tr>
                      <th className="pb-3 pr-4">Name</th>
                      <th className="pb-3 pr-4">Metric</th>
                      <th className="pb-3 pr-4">Condition</th>
                      <th className="pb-3 pr-4">Channels</th>
                      <th className="pb-3 pr-4">Severity</th>
                      <th className="pb-3 pr-4">Status</th>
                      <th className="pb-3">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRules.map((rule) => (
                      <AlertRuleRow
                        key={rule.rule_id}
                        rule={rule}
                        channels={channels}
                        onClone={() => handleCloneRule(rule)}
                        onToggleSilence={() =>
                          silenceMutation.mutate({
                            ruleId: rule.rule_id,
                            silenced: !rule.silenced,
                          })
                        }
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </Tabs.Panel>

        <Tabs.Panel value="slos" className="space-y-4 pt-4">
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3" aria-label="SLO summary">
            <MetricCard label="Availability SLOs" value={slos.length} tone="info" />
            <MetricCard label="Burning" value={sloBreachCount} tone={sloBreachCount > 0 ? "bad" : "good"} />
            <MetricCard label="Within Budget" value={slos.length - sloBreachCount} tone="good" />
          </section>

          <Toolbar aria-label="SLO actions" className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                aria-label="Search SLOs"
                placeholder="Search SLOs…"
                value={sloSearch}
                onChange={(e) => setSloSearch(e.target.value)}
                className="min-w-[180px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text)]"
              />
              <Select
                aria-label="Filter SLOs"
                value={sloFilter}
                onChange={(e) => setSloFilter(e.target.value as "all" | "burning" | "healthy" | "unapproved")}
                className="max-w-[160px]"
              >
                <SelectOption value="all">All SLOs</SelectOption>
                <SelectOption value="burning">Burning</SelectOption>
                <SelectOption value="healthy">Within budget</SelectOption>
                <SelectOption value="unapproved">Unapproved</SelectOption>
              </Select>
            </div>
            <Button variant="secondary" onClick={() => setIsCreatingSlo((v) => !v)}>
              {isCreatingSlo ? "Cancel SLO" : "New SLO"}
            </Button>
          </Toolbar>

          {isCreatingSlo && (
            <Panel title="Create Availability SLO" eyebrow="Reliability target">
              <form onSubmit={handleCreateSloSubmit} aria-label="Create SLO" className="flex flex-col gap-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-xs font-bold uppercase text-[var(--muted)]" htmlFor="slo-service">
                      SLO service
                    </label>
                    <Input
                      id="slo-service"
                      value={sloService}
                      onChange={(e) => setSloService(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      className="text-xs font-bold uppercase text-[var(--muted)]"
                      htmlFor="slo-environment"
                    >
                      SLO environment
                    </label>
                    <Input
                      id="slo-environment"
                      value={sloEnvironment}
                      onChange={(e) => setSloEnvironment(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-xs font-bold uppercase text-[var(--muted)]" htmlFor="slo-target">
                      SLO target
                    </label>
                    <Input
                      id="slo-target"
                      type="number"
                      step="0.001"
                      value={sloTarget}
                      onChange={(e) => setSloTarget(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      className="text-xs font-bold uppercase text-[var(--muted)]"
                      htmlFor="slo-description"
                    >
                      SLO description
                    </label>
                    <Input
                      id="slo-description"
                      value={sloDescription}
                      onChange={(e) => setSloDescription(e.target.value)}
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label
                      className="text-xs font-bold uppercase text-[var(--muted)]"
                      htmlFor="slo-window-days"
                    >
                      Window (days)
                    </label>
                    <Input
                      id="slo-window-days"
                      type="number"
                      min="1"
                      value={sloWindowDays}
                      onChange={(e) => setSloWindowDays(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      className="text-xs font-bold uppercase text-[var(--muted)]"
                      htmlFor="slo-fast-burn"
                    >
                      Fast burn
                    </label>
                    <Input
                      id="slo-fast-burn"
                      type="number"
                      step="0.1"
                      min="0.1"
                      value={sloFastBurn}
                      onChange={(e) => setSloFastBurn(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      className="text-xs font-bold uppercase text-[var(--muted)]"
                      htmlFor="slo-slow-burn"
                    >
                      Slow burn
                    </label>
                    <Input
                      id="slo-slow-burn"
                      type="number"
                      step="0.1"
                      min="0.1"
                      value={sloSlowBurn}
                      onChange={(e) => setSloSlowBurn(e.target.value)}
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      className="text-xs font-bold uppercase text-[var(--muted)]"
                      htmlFor="slo-sli-outcome"
                    >
                      SLI outcome
                    </label>
                    <Input
                      id="slo-sli-outcome"
                      placeholder="e.g. HTTP requests succeeding without 5xx"
                      value={sloSliOutcome}
                      onChange={(e) => setSloSliOutcome(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      className="text-xs font-bold uppercase text-[var(--muted)]"
                      htmlFor="slo-sli-scope"
                    >
                      SLI scope
                    </label>
                    <Input
                      id="slo-sli-scope"
                      placeholder="e.g. ingress HTTP spans excluding /healthz"
                      value={sloSliScope}
                      onChange={(e) => setSloSliScope(e.target.value)}
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      className="text-xs font-bold uppercase text-[var(--muted)]"
                      htmlFor="slo-commitment-tier"
                    >
                      Commitment tier
                    </label>
                    <Select
                      id="slo-commitment-tier"
                      value={sloCommitmentTier}
                      onChange={(e) => setSloCommitmentTier(e.target.value as CommitmentTier)}
                    >
                      <SelectOption value="objective">Objective</SelectOption>
                      <SelectOption value="internal_slo">Internal SLO</SelectOption>
                      <SelectOption value="contractual_sla">Contractual SLA</SelectOption>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label
                      className="text-xs font-bold uppercase text-[var(--muted)]"
                      htmlFor="slo-approval-status"
                    >
                      Approval status
                    </label>
                    <Select
                      id="slo-approval-status"
                      value={sloApprovalStatus}
                      onChange={(e) => setSloApprovalStatus(e.target.value as SloApprovalStatus)}
                    >
                      <SelectOption value="draft">Draft (unapproved)</SelectOption>
                      <SelectOption value="approved">Approved</SelectOption>
                    </Select>
                  </div>
                </div>

                {sloFormError && (
                  <div role="alert" className="text-sm font-bold text-[var(--bad)]">
                    {sloFormError}
                  </div>
                )}

                <div className="flex gap-2 pt-2">
                  <Button type="submit" disabled={createSloMutation.isPending}>
                    {createSloMutation.isPending ? "Creating…" : "Create SLO"}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setIsCreatingSlo(false);
                      setSloFormError(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </Panel>
          )}

          {isLoadingSlos ? (
            <Panel>
              <div role="status">
                <LoadingState>Loading SLOs…</LoadingState>
              </div>
            </Panel>
          ) : slosError ? (
            <ErrorState
              title="Failed to load SLOs"
              description={slosErr instanceof Error ? slosErr.message : undefined}
              onRetry={() => refetchSlos()}
            />
          ) : slos.length === 0 ? (
            <EmptyState
              title="No SLOs"
              description="Define a service-level objective to track your reliability."
            />
          ) : filteredSlos.length === 0 ? (
            <EmptyState
              title="No matching SLOs"
              description="Clear or adjust your SLO search or status filter."
            />
          ) : (
            <Panel title="SLO health" eyebrow="Error budget">
              <div className="grid gap-3 lg:grid-cols-2">
                {filteredSlos.map((slo) => (
                  <SloHealthCard key={slo.slo_id} slo={slo} />
                ))}
              </div>
            </Panel>
          )}
        </Tabs.Panel>

        <Tabs.Panel value="channels" className="pt-4">
          <NotificationChannelsList />
        </Tabs.Panel>
      </Tabs.Root>
    </section>
  );
}

function SloHealthCard({ slo }: { slo: SloDefinitionItem }) {
  const target = formatPercent(slo.target);
  const approved = isSloApproved(slo);
  const tierLabel = formatCommitmentTier(slo.commitment_tier);
  const budget = computeSloBudgetSummary(
    slo.target,
    slo as SloDefinitionItem & {
      total_events?: number;
      good_events?: number;
      expected_intervals?: number;
      observed_intervals?: number;
    },
  );
  const status =
    slo.firing || budget.breached
      ? { label: "Burning", tone: "bad" as const }
      : { label: "Within budget", tone: "good" as const };
  const hasAttainment = budget.attainmentPct !== null;
  const progressPct = hasAttainment ? Math.max(0, Math.min(100, budget.attainmentPct ?? 0)) : 0;
  const barColor =
    slo.firing || budget.breached ? "var(--bad)" : hasAttainment ? "var(--good)" : "var(--border-strong)";

  return (
    <article className="border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="mb-2 flex items-start justify-between gap-3">
        <div>
          <div className="text-sm font-bold text-[var(--text-strong)]">
            <CopyableText
              value={slo.description || `${slo.service_name} availability`}
              label="Copy description"
            />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-[var(--muted)]">
            <CopyableText value={slo.service_name} label="Copy service name">
              <Link
                to="/services/$serviceId"
                params={{ serviceId: slo.service_name }}
                className="text-[var(--brand)] no-underline hover:underline"
              >
                {slo.service_name}
              </Link>
            </CopyableText>
            <span aria-hidden="true">·</span>
            <CopyableText value={slo.environment} label="Copy environment" />
            <span aria-hidden="true">·</span>
            <Link
              to="/services/$serviceId/reliability"
              params={{ serviceId: slo.service_name }}
              className="text-[var(--brand)] no-underline hover:underline"
            >
              Reliability →
            </Link>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Badge
            data-testid="slo-commitment-tier"
            tone={slo.commitment_tier === "contractual_sla" ? "warn" : "info"}
          >
            {tierLabel}
          </Badge>
          <Badge data-testid="slo-approval-status" tone={approved ? "good" : "neutral"}>
            {approved ? "Approved" : "Unapproved (Draft)"}
          </Badge>
          <Badge tone={status.tone}>{status.label}</Badge>
        </div>
      </div>
      <div data-testid="slo-sli-definition" className="mb-2 text-xs text-[var(--muted)]">
        {slo.sli_outcome && slo.sli_scope ? (
          <span>
            Outcome: <strong className="text-[var(--text)]">{slo.sli_outcome}</strong> · Scope:{" "}
            <strong className="text-[var(--text)]">{slo.sli_scope}</strong>
          </span>
        ) : (
          <span className="text-[var(--warn)]">
            SLI outcome or calculation scope undefined — cannot be approved
          </span>
        )}
      </div>
      <div className="mb-3 flex items-center gap-2">
        <div
          className="h-1.5 flex-1 overflow-hidden rounded-full"
          style={{ backgroundColor: "var(--border)" }}
          role="progressbar"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={
            hasAttainment
              ? `SLO attainment ${PCT_2_FORMAT.format(progressPct)}% (target ${target})`
              : `SLO target ${target} (unassessed)`
          }
        >
          <div
            className="h-full rounded-full"
            style={{ width: `${progressPct}%`, backgroundColor: barColor }}
          />
        </div>
        <span
          className="text-xs tabular-nums font-bold"
          style={{ color: hasAttainment || slo.firing ? barColor : "var(--muted)" }}
        >
          {target}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-xs">
        <div>
          <dt className="field-label">Window</dt>
          <dd className="m-0 font-bold text-[var(--text-strong)]">{slo.window_days}d</dd>
        </div>
        <div>
          <dt className="field-label">Fast burn</dt>
          <dd className="m-0 font-bold text-[var(--text-strong)]">{slo.burn_rate_fast_threshold}x</dd>
        </div>
        <div>
          <dt className="field-label">Slow burn</dt>
          <dd className="m-0 font-bold text-[var(--text-strong)]">{slo.burn_rate_slow_threshold}x</dd>
        </div>
        <div>
          <dt className="field-label">Attainment</dt>
          <dd data-testid="slo-attainment" className="m-0 font-bold text-[var(--text-strong)]">
            {budget.attainmentPct !== null ? `${PCT_2_FORMAT.format(budget.attainmentPct)}%` : "Unassessed"}
          </dd>
        </div>
        <div>
          <dt className="field-label">Remaining budget</dt>
          <dd data-testid="slo-remaining-budget" className="m-0 font-bold text-[var(--text-strong)]">
            {budget.remainingBudgetPct !== null ? `${PCT_1_FORMAT.format(budget.remainingBudgetPct)}%` : "—"}
          </dd>
        </div>
      </dl>
      {budget.evidenceDisclosure && (
        <div
          data-testid="slo-evidence-disclosure"
          className="mt-2 border-t border-[var(--border)] pt-2 text-xs text-[var(--warn)]"
        >
          {budget.evidenceDisclosure}
        </div>
      )}
    </article>
  );
}

function formatPercent(value: number) {
  return `${Number((value * 100).toFixed(3))}%`;
}

const PCT_2_FORMAT = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const PCT_1_FORMAT = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function AlertRuleRow({
  rule,
  channels,
  onClone,
  onToggleSilence,
}: {
  rule: AlertRuleItem;
  channels: NotificationChannelItem[];
  onClone: () => void;
  onToggleSilence: () => void;
}) {
  const ext = rule as AlertRuleItem & {
    alert_type?: string;
    window_secs?: number;
    baseline_offset_secs?: number;
    threshold_percent?: number;
  };
  const conditionLabel =
    (rule.operator as string) === "no_data" || ext.alert_type === "deadman"
      ? `No data for ${ext.window_secs ?? rule.threshold}s from ${rule.metric_name}`
      : ext.alert_type === "change_detection" || (!rule.operator && rule.threshold === 0)
        ? ext.threshold_percent != null
          ? `Change detection: ±${ext.threshold_percent}% (${ext.window_secs ?? 300}s)`
          : "Change detection"
        : `${rule.operator} ${rule.threshold}`;
  const status = alertStatus(rule);
  const channelNames = (rule.notification_channels ?? [])
    .map((id) => channels.find((c) => c.channel_id === id)?.name)
    .filter(Boolean)
    .join(", ");

  const rowClass = [
    "modern-table-row border-l-2",
    rule.state === "active"
      ? "border-l-[var(--bad)]"
      : rule.silenced
        ? "border-l-[var(--warn)]"
        : "border-l-transparent",
  ].join(" ");

  return (
    <tr className={rowClass}>
      <td className="py-3 pr-4 font-bold text-[var(--text-strong)]">
        <div className="flex flex-col gap-0.5">
          <CopyableText value={rule.name} label="Copy rule name">
            <Link to="/alerts/$ruleId" params={{ ruleId: rule.rule_id }} className="hover:underline">
              {rule.name}
            </Link>
          </CopyableText>
          {rule.service_name && (
            <Link
              to="/services/$serviceId"
              params={{ serviceId: rule.service_name }}
              className="w-fit text-[11px] font-normal text-[var(--brand)] no-underline hover:underline"
            >
              {rule.service_name}
            </Link>
          )}
        </div>
      </td>
      <td className="py-3 pr-4">
        <CopyableText value={rule.metric_name} label="Copy metric name" mono />
      </td>
      <td className="py-3 pr-4">{conditionLabel}</td>
      <td className="py-3 pr-4 text-xs text-[var(--muted)]">{channelNames || "None"}</td>
      <td className="py-3 pr-4">
        <Badge tone={severityTone(rule.severity)}>{rule.severity}</Badge>
      </td>
      <td className="py-3 pr-4">
        <div className="flex items-center gap-1">
          <Badge tone={status.tone}>{status.label}</Badge>
          {rule.suppressed && <Badge tone="neutral">Suppressed</Badge>}
        </div>
      </td>
      <td className="py-3 flex items-center gap-1">
        <Button variant="ghost" onClick={onToggleSilence} className="h-8 py-0">
          {rule.silenced ? "Unsilence" : "Silence"}
        </Button>
        <Button variant="ghost" aria-label={`Clone ${rule.name}`} onClick={onClone} className="h-8 py-0">
          Clone
        </Button>
      </td>
    </tr>
  );
}

function severityTone(severity: string): "good" | "warn" | "bad" | "info" | "neutral" {
  switch (severity?.toLowerCase()) {
    case "critical":
      return "bad";
    case "warning":
    case "warn":
      return "warn";
    case "info":
      return "info";
    default:
      return "neutral";
  }
}

function alertStatus(rule: AlertRuleItem): {
  label: string;
  tone: "good" | "warn" | "bad" | "info" | "neutral";
} {
  switch (rule.state) {
    case "active":
      return { label: "Firing", tone: "bad" };
    case "pending":
      return { label: "Pending", tone: "warn" };
    case "resolved":
      return { label: "Resolved", tone: "good" };
    case "silenced":
      return { label: "Silenced", tone: "neutral" };
    case "suppressed":
      return { label: "Suppressed", tone: "neutral" };
    default:
      return { label: "OK", tone: "good" };
  }
}
