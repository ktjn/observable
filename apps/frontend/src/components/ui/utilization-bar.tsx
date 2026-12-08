export function UtilizationBar({ value }: { value: number | null }) {
  if (value === null) return <span className="text-[var(--muted)]">--</span>;
  const pct = Math.min(100, Math.max(0, value * 100));
  const role = pct >= 80 ? "danger" : pct >= 60 ? "warning" : "success";
  return (
    <div className="flex items-center gap-2">
      <div className="w-16 h-1 rounded-full overflow-hidden" style={{ backgroundColor: "var(--border)" }}>
        <div
          className="h-full rounded-full"
          style={{ width: `${pct}%`, backgroundColor: `var(--status-${role}-solid)` }}
        />
      </div>
      <span className="text-xs tabular-nums" style={{ color: `var(--status-${role})` }}>
        {pct.toFixed(0)}%
      </span>
    </div>
  );
}
