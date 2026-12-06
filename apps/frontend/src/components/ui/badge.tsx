import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "./cn";

type BadgeTone = "good" | "warn" | "bad" | "info" | "neutral";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  children: ReactNode;
}

const toneClasses: Record<BadgeTone, string> = {
  good: "text-[var(--good)]",
  warn: "text-[var(--warn)]",
  bad: "text-[var(--bad)]",
  info: "text-[var(--brand)]",
  neutral: "text-[var(--muted)]",
};

export function Badge({ tone = "neutral", className, children, ...props }: BadgeProps) {
  return (
    <span
      role="status"
      className={cn(
        "inline-flex min-h-5 items-center text-[9px] font-bold uppercase tracking-wide",
        toneClasses[tone],
        className
      )}
      {...props}
    >
      {children}
    </span>
  );
}

type HealthState = "healthy" | "watch" | "breach" | "unknown";

// Fills, not text: the dot is the only indicator of state here, so it uses
// the `-solid` role (3:1 against the page background) rather than the text
// role, which is tuned dark enough for 4.5:1 and reads muddy as a 8px block.
const dotClasses: Record<HealthState, string> = {
  healthy: "bg-[var(--status-success-solid)]",
  watch: "bg-[var(--status-warning-solid)]",
  breach: "bg-[var(--status-danger-solid)]",
  unknown: "bg-[var(--muted)]",
};

export function HealthDot({ state }: { state: HealthState }) {
  return (
    <span
      role="img"
      aria-label={state}
      className={cn("inline-block h-2 w-2 flex-shrink-0", dotClasses[state])}
    />
  );
}
