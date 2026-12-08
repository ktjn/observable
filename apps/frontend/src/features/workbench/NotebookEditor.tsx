import Editor from "@monaco-editor/react";
import { useEffect, useId, useRef } from "react";
import type { WorkbenchMode } from "./workbenchState";
import { ShorthandHint } from "../nlq/ShorthandHint";
import { useTheme } from "../../lib/theme";

interface Props {
  value: string;
  mode: WorkbenchMode;
  onChange: (value: string) => void;
  onRunShortcut?: () => void;
  disabled?: boolean;
}

export function NotebookEditor({ value, mode, onChange, onRunShortcut, disabled = false }: Props) {
  const labelId = useId();
  const { resolvedTheme } = useTheme();
  const language = mode === "raw" ? "json" : "plaintext";
  const shortcutRef = useRef(onRunShortcut);

  useEffect(() => {
    shortcutRef.current = onRunShortcut;
  }, [onRunShortcut]);

  const editor = (
    <div className="overflow-hidden rounded border border-[var(--border)] bg-[var(--surface)]">
      <Editor
        value={value}
        language={language}
        theme={resolvedTheme === "dark" ? "vs-dark" : "vs"}
        onChange={(next) => onChange(next ?? "")}
        height="180px"
        options={{
          readOnly: disabled,
          minimap: { enabled: false },
          wordWrap: "on",
          scrollBeyondLastLine: false,
          fontSize: 13,
          lineNumbers: "off",
          tabSize: 2,
          automaticLayout: true,
        }}
        loading={<div className="p-3 text-sm text-[var(--text-muted)]">Loading editor…</div>}
        className="workbench-monaco"
        onMount={(ed) => {
          if (!disabled) {
            ed.updateOptions({ readOnly: false });
          }
          const maybeCommandEditor = ed as unknown as {
            addCommand?: (keybinding: number, handler: () => void) => void;
          };
          if (typeof maybeCommandEditor.addCommand === "function") {
            maybeCommandEditor.addCommand(2048 | 3, () => {
              shortcutRef.current?.();
            });
          }
        }}
      />
    </div>
  );

  return (
    <fieldset
      className="m-0 min-w-0 border-0 p-0 space-y-2"
      data-testid="workbench-editor"
      aria-labelledby={labelId}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest?.(".monaco-editor")) return;
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !disabled) {
          event.preventDefault();
          onRunShortcut?.();
        }
      }}
    >
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-muted)]">
        <span id={labelId}>{mode === "raw" ? "Raw IR" : "Natural-language query"}</span>
        {mode === "nlq" && (
          <ShorthandHint className="relative z-20 group">
            <span className="cursor-help underline decoration-dotted">Shorthand syntax</span>
          </ShorthandHint>
        )}
      </div>
      {editor}
    </fieldset>
  );
}
