import { useEffect, useId, useRef, useState } from "react";
import { GripVertical, ChevronUp, ChevronDown } from "lucide-react";
import { Button } from "../../../components/ui/button";

export interface ColumnDef<T extends string> {
  key: T;
  label: string;
}

export interface ColumnPickerControlProps<T extends string> {
  columns: ColumnDef<T>[];
  visibleColumns: T[];
  onToggle: (column: T) => void;
  onReorder: (order: T[]) => void;
}

export function ColumnPickerControl<T extends string>({
  columns,
  visibleColumns,
  onToggle,
  onReorder,
}: ColumnPickerControlProps<T>) {
  const [isOpen, setIsOpen] = useState(false);
  const [dragKey, setDragKey] = useState<T | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();

  useEffect(() => {
    if (!isOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setIsOpen(false);
    }
    function handleMouseDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [isOpen]);

  function handleDrop(targetKey: T) {
    if (dragKey === null || dragKey === targetKey) {
      setDragKey(null);
      return;
    }
    const order = columns.map((c) => c.key);
    const fromIndex = order.indexOf(dragKey);
    const toIndex = order.indexOf(targetKey);
    order.splice(fromIndex, 1);
    order.splice(toIndex, 0, dragKey);
    onReorder(order);
    setDragKey(null);
  }

  function moveBy(key: T, delta: number) {
    const order = columns.map((c) => c.key);
    const fromIndex = order.indexOf(key);
    const toIndex = fromIndex + delta;
    if (toIndex < 0 || toIndex >= order.length) return;
    order.splice(fromIndex, 1);
    order.splice(toIndex, 0, key);
    onReorder(order);
  }

  return (
    <div ref={containerRef} className="relative">
      <Button
        variant="secondary"
        aria-expanded={isOpen}
        aria-haspopup="true"
        aria-controls={listId}
        onClick={() => setIsOpen((v) => !v)}
      >
        Columns
      </Button>
      {isOpen && (
        <div
          id={listId}
          className="absolute right-0 z-10 mt-1 w-48 border border-[var(--border)] bg-[var(--surface)] p-2 shadow-lg"
        >
          {columns.map(({ key, label }, index) => (
            // biome-ignore lint/a11y/noStaticElementInteractions: HTML5 drag-and-drop reordering has no native keyboard equivalent; see the keyboard-reorder gap noted in the PR
            <div
              key={key}
              draggable
              onDragStart={() => setDragKey(key)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => handleDrop(key)}
              onDragEnd={() => setDragKey(null)}
              className="flex items-center gap-1.5 py-1 text-sm"
            >
              <GripVertical
                className="size-3.5 shrink-0 cursor-grab text-[var(--muted)]"
                aria-hidden="true"
              />
              <label className="flex flex-1 items-center gap-2">
                <input
                  type="checkbox"
                  checked={visibleColumns.includes(key)}
                  onChange={() => onToggle(key)}
                />
                {label}
              </label>
              <button
                type="button"
                className="shrink-0 text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-30"
                disabled={index === 0}
                aria-label={`Move ${label} up`}
                onClick={() => moveBy(key, -1)}
              >
                <ChevronUp className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                className="shrink-0 text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-30"
                disabled={index === columns.length - 1}
                aria-label={`Move ${label} down`}
                onClick={() => moveBy(key, 1)}
              >
                <ChevronDown className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
