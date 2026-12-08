import { useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Panel } from "../../components/ui/panel";
import { Badge } from "../../components/ui/badge";
import { CopyButton } from "../../components/ui/copy-button";
import { useRuntime } from "../../hooks/useRuntime";
import { useTenantContext } from "../../hooks/useTenantContext";
import {
  type Language,
  type WizardStep,
  clearOnboardingState,
  readOnboardingState,
  writeOnboardingState,
} from "./onboardingState";

// ── SDK install snippets ──────────────────────────────────────────────────────

export const LANGUAGE_LABELS: Record<Language, string> = {
  nodejs: "Node.js",
  python: "Python",
  java: "Java",
  go: "Go",
  ruby: "Ruby",
  dotnet: ".NET",
  other: "Other",
};

export function getInstallCommand(language: Language): string {
  switch (language) {
    case "nodejs":
      return "npm install @opentelemetry/sdk-node @opentelemetry/auto-instrumentations-node";
    case "python":
      return "pip install opentelemetry-distro opentelemetry-exporter-otlp\nopentelemetry-bootstrap -a install";
    case "java":
      return "curl -OL https://github.com/open-telemetry/opentelemetry-java-instrumentation/releases/latest/download/opentelemetry-javaagent.jar";
    case "go":
      return "go get go.opentelemetry.io/otel go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp";
    case "ruby":
      return "gem install opentelemetry-sdk opentelemetry-exporter-otlp opentelemetry-instrumentation-all";
    case "dotnet":
      return "dotnet add package OpenTelemetry.Exporter.OpenTelemetryProtocol\ndotnet add package OpenTelemetry.Extensions.Hosting";
    case "other":
      return "# Use any OTLP-compatible SDK — point it at the endpoint below.";
  }
}

export function getRunCommand(
  language: Language,
  endpoint: string,
  apiKey: string,
  envName = "production",
  serviceName = "my-service",
): string {
  const safeEnv = envName.trim() || "production";
  const safeSvc = serviceName.trim() || "my-service";
  const envBlock = `OTEL_SERVICE_NAME=${safeSvc}\nOTEL_RESOURCE_ATTRIBUTES="deployment.environment=${safeEnv}"\nOTEL_EXPORTER_OTLP_ENDPOINT=${endpoint}\nOTEL_EXPORTER_OTLP_HEADERS="x-api-key=${apiKey}"`;
  switch (language) {
    case "nodejs":
      return `${envBlock} \\\nnode -r @opentelemetry/auto-instrumentations-node/register your-app.js`;
    case "python":
      return `${envBlock} \\\nopentelemetry-instrument python your_app.py`;
    case "java":
      return `${envBlock} \\\njava -javaagent:opentelemetry-javaagent.jar -jar your-app.jar`;
    case "go":
      return `# Set these environment variables before running your Go app:\n${envBlock}`;
    case "ruby":
      return `${envBlock} \\\nbundle exec opentelemetry-instrument ruby your_app.rb`;
    case "dotnet":
      return `# Set environment variables or configure appsettings.json:\n# ServiceName: ${safeSvc}, Environment: ${safeEnv}\n# "Otlp": { "Endpoint": "${endpoint}", "Headers": "x-api-key=${apiKey}" }`;
    case "other":
      return `# Configure your SDK with:\n# Service:     ${safeSvc}\n# Environment: ${safeEnv}\n# Endpoint:    ${endpoint}\n# Header:      x-api-key: ${apiKey}`;
  }
}

// ── Step 1: Language picker ───────────────────────────────────────────────────

const LANGUAGES: Language[] = ["nodejs", "python", "java", "go", "ruby", "dotnet", "other"];

interface StepLanguageProps {
  onSelect: (lang: Language) => void;
}

function StepLanguage({ onSelect }: StepLanguageProps) {
  const [selected, setSelected] = useState<Language | null>(null);

  return (
    <div>
      <p className="mb-4 text-sm text-[var(--muted)]">
        Choose your service's language or framework so we can show you the right install command.
      </p>
      <div className="mb-6 flex flex-wrap gap-2">
        {LANGUAGES.map((lang) => (
          <button
            key={lang}
            type="button"
            aria-pressed={selected === lang}
            className={`rounded border px-3 py-1.5 text-sm transition-colors ${
              selected === lang
                ? "border-[var(--brand)] bg-[var(--brand)] text-white"
                : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand)]"
            }`}
            onClick={() => setSelected(lang)}
          >
            {LANGUAGE_LABELS[lang]}
          </button>
        ))}
      </div>
      <Button disabled={!selected} onClick={() => selected && onSelect(selected)}>
        Next →
      </Button>
    </div>
  );
}

// ── Step 2: API key generation ────────────────────────────────────────────────

function resolveOtlpHttpEndpoint(): string {
  const configured = import.meta.env.VITE_OTLP_HTTP_ENDPOINT;
  if (typeof configured === "string" && configured.trim()) {
    return configured.trim().replace(/\/+$/, "");
  }
  if (typeof window !== "undefined") {
    const { protocol, hostname } = window.location;
    if (hostname && hostname !== "localhost" && hostname !== "127.0.0.1") {
      return `${protocol}//${hostname}:4318`;
    }
  }
  return "http://localhost:4318";
}

interface StepApiKeyProps {
  language: Language;
  tenantId: string;
  initialPlaintext: string | null;
  onKeyReady: (tokenId: string, plaintext: string) => void;
  onBack: () => void;
  onNext: () => void;
}

function StepApiKey({ language, tenantId, initialPlaintext, onKeyReady, onBack, onNext }: StepApiKeyProps) {
  const qc = useQueryClient();
  const runtime = useRuntime();
  const [envName, setEnvName] = useState("production");
  const [serviceName, setServiceName] = useState("my-service");
  const [formError, setFormError] = useState<string | null>(null);
  const [plaintext, setPlaintext] = useState<string | null>(initialPlaintext);

  const createMutation = useMutation({
    mutationFn: () =>
      runtime.tokens.create(tenantId, { name: `onboarding-${language}`, environment: envName.trim() }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["tokens", tenantId] });
      setPlaintext(res.plaintext);
      onKeyReady(res.id, res.plaintext);
    },
    onError: () => setFormError("Failed to create API key. Please try again."),
  });

  const otlpEndpoint = resolveOtlpHttpEndpoint();
  const installCmd = getInstallCommand(language);
  const runCmd = plaintext
    ? getRunCommand(language, otlpEndpoint, plaintext, envName, serviceName)
    : getRunCommand(language, otlpEndpoint, "<your-api-key>", envName, serviceName);

  return (
    <div>
      <p className="mb-4 text-sm text-[var(--muted)]">
        Create an API key that binds your service to this tenant. The key will be shown once — copy it now.
      </p>

      {!plaintext ? (
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium" htmlFor="onboarding-service">
              Service name
            </label>
            <Input
              id="onboarding-service"
              value={serviceName}
              onChange={(e) => setServiceName(e.target.value)}
              placeholder="my-service"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium" htmlFor="onboarding-env">
              Environment
            </label>
            <Input
              id="onboarding-env"
              value={envName}
              onChange={(e) => setEnvName(e.target.value)}
              placeholder="production"
            />
          </div>
          <Button
            onClick={() => {
              if (!envName.trim()) {
                setFormError("Environment is required.");
                return;
              }
              setFormError(null);
              createMutation.mutate();
            }}
            disabled={createMutation.isPending}
          >
            {createMutation.isPending ? "Creating…" : "Create API key"}
          </Button>
          {formError && (
            <p role="alert" className="w-full text-xs text-[var(--bad)]">
              {formError}
            </p>
          )}
        </div>
      ) : (
        <div className="mb-4 rounded border border-[var(--border)] bg-[var(--surface-raised)] p-3">
          <p className="mb-1 text-xs font-semibold text-[var(--muted)]">
            Your API key — copy it now. It will not be shown again.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 break-all text-xs">{plaintext}</code>
            <CopyButton value={plaintext} label="Copy API key" visibility="always" size="sm" />
          </div>
        </div>
      )}

      <div className="mb-4">
        <p className="mb-1 text-xs font-semibold text-[var(--muted)]">1. Install the SDK</p>
        <div className="relative rounded border border-[var(--border)] bg-[var(--surface-raised)] p-3">
          <pre className="overflow-x-auto text-xs">{installCmd}</pre>
          <CopyButton
            value={installCmd}
            label="Copy install command"
            visibility="always"
            className="absolute right-2 top-2"
          />
        </div>
      </div>

      <div className="mb-6">
        <p className="mb-1 text-xs font-semibold text-[var(--muted)]">2. Configure and run your service</p>
        <div className="relative rounded border border-[var(--border)] bg-[var(--surface-raised)] p-3">
          <pre className="overflow-x-auto text-xs">{runCmd}</pre>
          <CopyButton
            value={runCmd}
            label="Copy run command"
            visibility="always"
            className="absolute right-2 top-2"
          />
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button variant="secondary" onClick={onBack}>
          ← Back
        </Button>
        <Button disabled={!plaintext} onClick={onNext}>
          My SDK is configured →
        </Button>
      </div>
    </div>
  );
}

// ── Step 3: Waiting for first signal ─────────────────────────────────────────

interface StepWaitingProps {
  tenantId: string;
  plaintext?: string | null;
  onBack: () => void;
  onDetected: (counts: { traces: number; logs: number; metrics: number }) => void;
}

function StepWaiting({ tenantId, plaintext, onBack, onDetected }: StepWaitingProps) {
  const runtime = useRuntime();
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ["onboarding-signal", tenantId],
    queryFn: () => runtime.setup.getFirstSignalStatus(tenantId),
    refetchInterval: 3000,
    retry: false,
  });

  useEffect(() => {
    if (data?.state === "detected") {
      onDetected({ traces: data.traces, logs: data.logs, metrics: data.metrics });
    }
  }, [data, onDetected]);

  return (
    <div className="flex flex-col items-center gap-4 py-8 text-center">
      {plaintext && (
        <div className="w-full rounded border border-[var(--border)] bg-[var(--surface-raised)] p-3 text-left">
          <p className="mb-1 text-xs font-semibold text-[var(--muted)]">
            Your API key — copy it now. It will not be shown again.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 break-all text-xs">{plaintext}</code>
            <CopyButton value={plaintext} label="Copy API key" visibility="always" size="sm" />
          </div>
        </div>
      )}
      <div
        className="h-8 w-8 motion-safe:animate-pulse rounded-full bg-[var(--brand)]"
        aria-label="Waiting for signal"
        role="status"
      />
      <p className="text-sm text-[var(--muted)]">Waiting for your first telemetry signal…</p>
      <p className="text-xs text-[var(--muted)]">
        Start your instrumented service and send a request. We'll detect it automatically.
      </p>
      {(isError || data?.state === "error") && (
        <p role="alert" className="text-xs text-[var(--bad)]">
          Signal status check failed. Retrying automatically.
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button variant="secondary" onClick={onBack}>
          ← Back
        </Button>
        <Button variant="secondary" disabled={isFetching} onClick={() => void refetch()}>
          {isFetching ? "Checking…" : "Check now"}
        </Button>
      </div>
    </div>
  );
}

// ── Step 4: Success ───────────────────────────────────────────────────────────

interface StepDoneProps {
  counts: { traces: number; logs: number; metrics: number } | null;
  onFinish: () => void;
  onReset: () => void;
}

function StepDone({ counts, onFinish, onReset }: StepDoneProps) {
  return (
    <div className="flex flex-col items-center gap-4 py-8 text-center">
      <div className="text-4xl" aria-hidden="true">
        🎉
      </div>
      <h2 className="text-lg font-semibold">Your first signal arrived!</h2>
      {counts ? (
        <div className="flex gap-4">
          {counts.traces > 0 && (
            <Badge tone="good">
              {counts.traces} trace{counts.traces !== 1 ? "s" : ""}
            </Badge>
          )}
          {counts.logs > 0 && (
            <Badge tone="good">
              {counts.logs} log{counts.logs !== 1 ? "s" : ""}
            </Badge>
          )}
          {counts.metrics > 0 && (
            <Badge tone="good">
              {counts.metrics} metric{counts.metrics !== 1 ? "s" : ""}
            </Badge>
          )}
        </div>
      ) : (
        <p className="text-sm text-[var(--muted)]">Telemetry signals were detected for your tenant.</p>
      )}
      <div className="flex items-center gap-2">
        <Button variant="secondary" onClick={onReset}>
          Start over
        </Button>
        <Button onClick={onFinish}>Go to Services →</Button>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-4 text-xs">
        <Link to="/traces" className="text-[var(--brand)] hover:underline">
          View Traces
        </Link>
        <Link to="/logs" className="text-[var(--brand)] hover:underline">
          View Logs
        </Link>
        <Link to="/metrics" className="text-[var(--brand)] hover:underline">
          View Metrics
        </Link>
      </div>
    </div>
  );
}

// ── Main wizard ───────────────────────────────────────────────────────────────

const STEP_LABELS: Record<WizardStep, string> = {
  language: "Choose language",
  apikey: "Get API key",
  waiting: "Send data",
  done: "Done",
};

const STEP_ORDER: WizardStep[] = ["language", "apikey", "waiting", "done"];

export function OnboardingWizard() {
  const { tenantId } = useTenantContext();
  const navigate = useNavigate();
  const runtime = useRuntime();

  const [step, setStep] = useState<WizardStep>(() => readOnboardingState().step);
  const [language, setLanguage] = useState<Language | null>(() => readOnboardingState().language);
  const [tokenPlaintext, setTokenPlaintext] = useState<string | null>(null);
  const [signalCounts, setSignalCounts] = useState<{ traces: number; logs: number; metrics: number } | null>(
    null,
  );

  // A fresh browser session (no persisted wizard progress) can still land on
  // an already-established tenant -- e.g. a different device, a cleared
  // profile, or a tenant set up by someone else. Local wizard-completion
  // state alone can't tell those apart from a genuinely new tenant, so check
  // whether the tenant already has services reporting telemetry.
  const isFreshWizardState = step === "language" && language === null;
  const { data: existingServicesData } = useQuery({
    queryKey: ["onboarding-existing-services", tenantId],
    // A 30-day window, not the services.list default of the last hour: this
    // check is "has this tenant ever been set up", not "is it active right
    // now", so a quiet-but-established tenant should still be recognized.
    queryFn: () => runtime.services.list(tenantId, { from: Date.now() - 30 * 24 * 60 * 60 * 1000 }),
    enabled: isFreshWizardState,
  });
  const existingServiceCount = existingServicesData?.items?.length ?? 0;
  const hasExistingTelemetry = isFreshWizardState && existingServiceCount > 0;

  function goTo(s: WizardStep) {
    setStep(s);
    writeOnboardingState({ step: s });
  }

  function handleLanguageSelected(lang: Language) {
    setLanguage(lang);
    writeOnboardingState({ language: lang });
    goTo("apikey");
  }

  function handleKeyReady(tokenId: string, plaintext: string) {
    writeOnboardingState({ tokenId });
    setTokenPlaintext(plaintext);
  }

  function handleResetWizard() {
    clearOnboardingState();
    setLanguage(null);
    setTokenPlaintext(null);
    setSignalCounts(null);
    setStep("language");
  }

  function handleDetected(counts: { traces: number; logs: number; metrics: number }) {
    setSignalCounts(counts);
    goTo("done");
  }

  function handleFinish() {
    writeOnboardingState({ complete: true });
    void navigate({ to: "/services" });
  }

  function handleDismiss() {
    writeOnboardingState({ complete: true });
    void navigate({ to: "/" });
  }

  const currentIndex = STEP_ORDER.indexOf(step);

  return (
    <section className="page-stack" aria-labelledby="onboarding-heading">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Onboarding</div>
          <h1 id="onboarding-heading">Getting Started</h1>
        </div>
        <Button variant="ghost" onClick={handleDismiss}>
          Skip wizard
        </Button>
      </div>

      {hasExistingTelemetry && (
        <div className="rounded border border-[var(--border)] bg-[var(--surface-1)] px-3 py-2 text-sm text-[var(--text)]">
          <span role="status">
            Telemetry is already flowing for {existingServiceCount} service
            {existingServiceCount === 1 ? "" : "s"} on this tenant.
          </span>{" "}
          You can{" "}
          <button type="button" className="underline hover:no-underline" onClick={handleDismiss}>
            jump straight to the dashboard
          </button>
          , or continue this walkthrough to add another source.
        </div>
      )}

      {/* Progress bar */}
      <section className="mb-6 flex gap-2" aria-label="Wizard progress">
        {STEP_ORDER.map((s, i) => (
          <div key={s} className="flex items-center gap-2">
            <div
              className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
                i < currentIndex
                  ? "bg-[var(--brand)] text-white"
                  : i === currentIndex
                    ? "border-2 border-[var(--brand)] text-[var(--brand)]"
                    : "border border-[var(--border)] text-[var(--muted)]"
              }`}
              aria-current={i === currentIndex ? "step" : undefined}
            >
              {i < currentIndex ? "✓" : i + 1}
            </div>
            <span className={`text-xs ${i === currentIndex ? "font-semibold" : "text-[var(--muted)]"}`}>
              {STEP_LABELS[s]}
            </span>
            {i < STEP_ORDER.length - 1 && (
              <div className="mx-1 h-px w-6 bg-[var(--border)]" aria-hidden="true" />
            )}
          </div>
        ))}
      </section>

      <Panel eyebrow={`Step ${currentIndex + 1} of ${STEP_ORDER.length}`} title={STEP_LABELS[step]}>
        {(step === "language" || (step === "apikey" && !language)) && (
          <StepLanguage onSelect={handleLanguageSelected} />
        )}
        {step === "apikey" && language && (
          <StepApiKey
            language={language}
            tenantId={tenantId}
            initialPlaintext={tokenPlaintext}
            onKeyReady={handleKeyReady}
            onBack={() => goTo("language")}
            onNext={() => goTo("waiting")}
          />
        )}
        {step === "waiting" && (
          <StepWaiting
            tenantId={tenantId}
            plaintext={tokenPlaintext}
            onBack={() => goTo(language ? "apikey" : "language")}
            onDetected={handleDetected}
          />
        )}
        {step === "done" && (
          <StepDone counts={signalCounts} onFinish={handleFinish} onReset={handleResetWizard} />
        )}
      </Panel>
    </section>
  );
}
