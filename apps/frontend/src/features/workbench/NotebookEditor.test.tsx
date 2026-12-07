import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, test, vi, afterEach } from "vitest";
import { NotebookEditor } from "./NotebookEditor";

const editorProps: Array<Record<string, unknown>> = [];
let mockResolvedTheme: "light" | "dark" = "light";

vi.mock("../../lib/theme", () => ({
  useTheme: () => ({ resolvedTheme: mockResolvedTheme }),
}));

vi.mock("@monaco-editor/react", () => ({
  default: (props: Record<string, unknown>) => {
    editorProps.push(props);
    return (
      <textarea
        data-testid="monaco-editor"
        value={String(props.value ?? "")}
        onChange={(event) => (props.onChange as ((value: string) => void) | undefined)?.(event.target.value)}
      />
    );
  },
}));

afterEach(() => {
  editorProps.length = 0;
  mockResolvedTheme = "light";
});

describe("NotebookEditor", () => {
  test("uses plaintext for NLQ mode and json for raw mode", () => {
    render(<NotebookEditor value="latency" mode="nlq" onChange={vi.fn()} />);
    render(<NotebookEditor value='{"operation":"table"}' mode="raw" onChange={vi.fn()} />);

    expect(screen.getAllByTestId("monaco-editor")).toHaveLength(2);
    expect(editorProps[0]?.language).toBe("plaintext");
    expect(editorProps[1]?.language).toBe("json");
  });

  test("passes vs-dark theme to Monaco when resolvedTheme is dark", () => {
    mockResolvedTheme = "dark";
    render(<NotebookEditor value="latency" mode="nlq" onChange={vi.fn()} />);
    expect(editorProps[0]?.theme).toBe("vs-dark");
  });

  test("propagates editor changes back to the parent", () => {
    const onChange = vi.fn();
    render(<NotebookEditor value="" mode="nlq" onChange={onChange} />);

    fireEvent.change(screen.getByTestId("monaco-editor"), {
      target: { value: "p95 latency" },
    });

    expect(onChange).toHaveBeenCalledWith("p95 latency");
  });

  test("triggers onRunShortcut on Cmd/Ctrl+Enter", () => {
    const onRunShortcut = vi.fn();
    render(<NotebookEditor value="latency" mode="nlq" onChange={vi.fn()} onRunShortcut={onRunShortcut} />);
    fireEvent.keyDown(screen.getByTestId("workbench-editor"), { key: "Enter", ctrlKey: true });
    expect(onRunShortcut).toHaveBeenCalledTimes(1);
  });
});
