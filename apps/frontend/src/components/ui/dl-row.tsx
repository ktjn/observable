import type { MouseEvent, ReactNode } from "react";
import { Check, Columns3, Copy, FunnelPlus, FunnelX } from "lucide-react";
import { cn } from "./cn";
import { useCopyToClipboard } from "./copy-button";

export interface DlRowProps {
  label: string;
  children: ReactNode;
  copyValue?: string;
  /** Filters on this property's value: `exclude=false` keeps matches, `exclude=true` drops them. */
  onFilter?: (exclude: boolean) => void;
  /** Toggles this property as a table column. Omit when not applicable. */
  onToggleColumn?: () => void;
  /** Whether this property is currently visible as a table column. */
  columnVisible?: boolean;
}

/**
 * One definition-list row. All row actions (copy, filter for/out, column toggle) share a single
 * hover toolbar anchored to the row, so there is one hover target per row instead of separate
 * affordances on the label and the value. The parent `<dl>` must be a two-column grid.
 */
export function DlRow({ label, children, copyValue, onFilter, onToggleColumn, columnVisible }: DlRowProps) {
  const { state, copy } = useCopyToClipboard();
  const copied = state === "copied";
  const hasActions = copyValue !== undefined || onFilter !== undefined || onToggleColumn !== undefined;
  const filterValue = copyValue ?? "";
  const toggleLabel = columnVisible ? `Remove ${label} column` : `Add ${label} as a column`;

  return (
    <div className="group relative col-span-2 grid grid-cols-subgrid">
      <dt className="break-all font-bold text-[var(--muted)]">{label}</dt>
      <dd className="m-0 min-w-0 break-all text-[var(--text)]">{children}</dd>
      {hasActions && (
        <div
          role="toolbar"
          aria-label={`${label} actions`}
          className={cn(
            "absolute -top-1 right-0 z-10 flex items-center gap-0.5 border border-[var(--border)] bg-[var(--surface)] p-0.5 shadow-sm transition-opacity",
            "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
            copied && "opacity-100",
          )}
        >
          {copyValue !== undefined && (
            <RowAction label={copied ? "Copied" : `Copy ${label}`} onClick={() => void copy(copyValue)}>
              {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
            </RowAction>
          )}
          {onFilter && filterValue !== "" && (
            <>
              <RowAction label={`Filter for ${label} = ${filterValue}`} onClick={() => onFilter(false)}>
                <FunnelPlus className="size-3" />
              </RowAction>
              <RowAction
                label={`Filter out ${label} = ${filterValue}`}
                onClick={() => onFilter(true)}
                className="hover:text-[var(--bad)]"
              >
                <FunnelX className="size-3" />
              </RowAction>
            </>
          )}
          {onToggleColumn && (
            <RowAction label={toggleLabel} onClick={onToggleColumn} pressed={columnVisible}>
              <Columns3 className="size-3" />
            </RowAction>
          )}
        </div>
      )}
    </div>
  );
}

function RowAction({
  label,
  onClick,
  pressed,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        e.preventDefault();
        onClick();
        // A mouse click leaves the button :focus'd, which keeps the row's :focus-within true and
        // the toolbar visible after the pointer leaves. Keyboard users still get :focus-visible.
        e.currentTarget.blur();
      }}
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center text-[var(--muted)] outline-none hover:bg-[var(--surface-subtle)] hover:text-[var(--brand)]",
        "focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)]",
        pressed && "text-[var(--brand)]",
        className,
      )}
    >
      {children}
    </button>
  );
}
