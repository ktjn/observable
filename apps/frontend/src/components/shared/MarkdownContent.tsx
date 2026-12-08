import type { ReactNode } from "react";
import { cn } from "../ui/cn";

function createKeyAllocator() {
  const counts = new Map<string, number>();
  return (value: string) => {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);
    return `${value}#${count}`;
  };
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  const nextKey = createKeyAllocator();
  return tokens.map((part) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={nextKey(part)}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={nextKey(part)} className="rounded bg-[var(--surface-inset)] px-1 font-mono text-xs">
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}

export interface MarkdownContentProps {
  content: string;
  emptyText?: string;
  className?: string;
}

export function MarkdownContent({ content, emptyText = "No content.", className }: MarkdownContentProps) {
  if (!content.trim()) {
    return <p className={cn("m-0 text-sm text-[var(--muted)]", className)}>{emptyText}</p>;
  }

  const lines = content.split(/\r?\n/);
  const nextKey = createKeyAllocator();

  return (
    <div className={cn("space-y-1.5 text-sm leading-6 text-[var(--text)]", className)}>
      {lines.map((line) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("### ")) {
          return (
            <h4 key={nextKey(trimmed)} className="m-0 text-xs font-bold uppercase text-[var(--text-strong)]">
              {renderInlineMarkdown(trimmed.slice(4))}
            </h4>
          );
        }
        if (trimmed.startsWith("## ")) {
          return (
            <h3 key={nextKey(trimmed)} className="m-0 text-sm font-bold text-[var(--text-strong)]">
              {renderInlineMarkdown(trimmed.slice(3))}
            </h3>
          );
        }
        if (trimmed.startsWith("# ")) {
          return (
            <h2 key={nextKey(trimmed)} className="m-0 text-base font-bold text-[var(--text-strong)]">
              {renderInlineMarkdown(trimmed.slice(2))}
            </h2>
          );
        }
        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
          return (
            <div key={nextKey(trimmed)} className="flex gap-1.5 pl-2">
              <span aria-hidden="true">•</span>
              <span>{renderInlineMarkdown(trimmed.slice(2))}</span>
            </div>
          );
        }
        return trimmed ? (
          <p key={nextKey(trimmed)} className="m-0">
            {renderInlineMarkdown(line)}
          </p>
        ) : null;
      })}
    </div>
  );
}
