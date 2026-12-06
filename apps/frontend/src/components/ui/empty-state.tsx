import type { HTMLAttributes, ReactNode } from "react";
import { EmptyState as DesignedEmptyState } from "@ktjn/designed-react";
import { cn } from "./cn";

export interface EmptyStateProps extends HTMLAttributes<HTMLDivElement> {
  title: string;
  /** Override the title's heading level, e.g. "h3" when nesting inside a panel that already has its own h2 title. Defaults to h2. */
  titleAs?: "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
  description?: string;
  metadata?: string[];
  actions?: ReactNode;
  compact?: boolean;
}

export function EmptyState({
  title,
  titleAs,
  description,
  metadata = [],
  actions,
  className,
  compact = false,
  ...props
}: EmptyStateProps) {
  return (
    <DesignedEmptyState
      title={title}
      titleAs={titleAs}
      description={description}
      action={actions && <div className="modern-toolbar justify-center">{actions}</div>}
      classNames={{
        title: cn("font-extrabold", compact ? "text-base" : "text-[22px]"),
        description: "m-0 max-w-xl text-sm text-[var(--muted)]",
      }}
      className={cn(
        "modern-panel grid content-center justify-items-center gap-3 text-center",
        compact ? "min-h-0 p-4" : "min-h-[240px] p-7",
        className,
      )}
      {...props}
    >
      {metadata.length > 0 && (
        <div className="flex flex-wrap justify-center gap-2 text-[13px] text-[var(--muted)]">
          {metadata.map((item) => (
            <span key={item} className="border border-[var(--border)] px-2 py-1.5">
              {item}
            </span>
          ))}
        </div>
      )}
    </DesignedEmptyState>
  );
}
