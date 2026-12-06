import { useEffect, useState } from "react";
import { useGlobalDateRange, PRESET_OPTIONS, type CompareMode } from "../hooks/useGlobalDateRange";

export function GlobalDateRangePicker() {
  const { preset, fromMs, toMs, compare, setPreset, setCustomRange, clearCustomRange, setCompare } =
    useGlobalDateRange();
  const [customOpen, setCustomOpen] = useState(false);
  const [startInput, setStartInput] = useState(() => toDatetimeLocalValue(fromMs));
  const [endInput, setEndInput] = useState(() => toDatetimeLocalValue(toMs));
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (customOpen) {
      setStartInput(toDatetimeLocalValue(fromMs));
      setEndInput(toDatetimeLocalValue(toMs));
      setValidationError(null);
    }
  }, [customOpen, fromMs, toMs]);

  useEffect(() => {
    if (!customOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setCustomOpen(false);
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [customOpen]);

  function handleApplyCustom() {
    const parsedStart = new Date(startInput).getTime();
    const parsedEnd = new Date(endInput).getTime();
    if (!Number.isFinite(parsedStart) || !Number.isFinite(parsedEnd)) {
      setValidationError("Enter valid start and end timestamps.");
      return;
    }
    if (parsedStart >= parsedEnd) {
      setValidationError("Start time must be earlier than end time.");
      return;
    }
    setValidationError(null);
    setCustomRange(parsedStart, parsedEnd);
    setCustomOpen(false);
  }

  const customButton = (
    <button
      type="button"
      className="context-pill"
      aria-label="Custom time range"
      aria-expanded={customOpen}
      onClick={() => setCustomOpen((prev) => !prev)}
    >
      Custom
    </button>
  );

  const customPopover = customOpen && (
    <div
      role="dialog"
      aria-label="Custom time range"
      className="absolute right-0 top-full z-30 mt-1 w-72 rounded border border-[var(--border-strong)] bg-[var(--surface)] p-3 text-xs shadow-md"
    >
      <div className="mb-2 font-bold text-[var(--text-strong)]">Custom time range</div>
      <div className="grid gap-2">
        <label className="grid gap-1">
          <span className="text-[var(--muted)]">Start time</span>
          <input
            type="datetime-local"
            aria-label="Start time"
            className="search-input w-full"
            value={startInput}
            onChange={(e) => setStartInput(e.target.value)}
          />
        </label>
        <label className="grid gap-1">
          <span className="text-[var(--muted)]">End time</span>
          <input
            type="datetime-local"
            aria-label="End time"
            className="search-input w-full"
            value={endInput}
            onChange={(e) => setEndInput(e.target.value)}
          />
        </label>
        {validationError && (
          <div role="alert" className="text-[var(--bad)]">
            {validationError}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="context-pill" onClick={() => setCustomOpen(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="rounded border border-[var(--brand)] bg-[var(--brand)] px-2.5 py-1 font-medium text-[var(--bg)]"
            onClick={handleApplyCustom}
          >
            Apply range
          </button>
        </div>
      </div>
    </div>
  );

  const compareSelect = (
    <select
      aria-label="Baseline comparison"
      className="context-pill themed-select"
      value={compare ?? ""}
      onChange={(e) => setCompare((e.target.value || null) as CompareMode | null)}
    >
      <option value="">No baseline</option>
      <option value="prev">vs Previous window</option>
      <option value="prev_day">vs Previous day</option>
      <option value="prev_week">vs Previous week</option>
    </select>
  );

  if (preset === null) {
    return (
      <div className="relative flex items-center gap-2">
        <span className="context-pill font-mono text-xs">
          {formatMs(fromMs)} → {formatMs(toMs)}
        </span>
        {customButton}
        <button
          type="button"
          className="context-pill"
          aria-label="Reset time range"
          onClick={clearCustomRange}
        >
          Reset range
        </button>
        {compareSelect}
        {customPopover}
      </div>
    );
  }

  return (
    <div className="relative flex items-center gap-2">
      <select
        aria-label="Global time range"
        className="context-pill themed-select"
        value={preset}
        onChange={(e) => setPreset(e.target.value as typeof preset)}
      >
        {PRESET_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      {customButton}
      {compareSelect}
      {customPopover}
    </div>
  );
}

function toDatetimeLocalValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const LOCAL_MINUTE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatMs(ms: number): string {
  const parts = LOCAL_MINUTE_FORMAT.formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}
