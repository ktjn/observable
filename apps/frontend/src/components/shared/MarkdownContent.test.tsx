import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { MarkdownContent } from "./MarkdownContent";

describe("MarkdownContent", () => {
  test("renders headings, lists, paragraphs, bold text, and inline code", () => {
    render(
      <MarkdownContent
        content={[
          "# Service Runbook",
          "## Triage Steps",
          "### Immediate",
          "- Restart **worker** pod",
          "* Inspect `GET /healthz` logs",
          "Escalate to **on-call** if `5xx > 1%`.",
        ].join("\n")}
      />,
    );

    expect(screen.getByRole("heading", { level: 2, name: "Service Runbook" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Triage Steps" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 4, name: "Immediate" })).toBeInTheDocument();
    expect(screen.getByText("worker").tagName).toBe("STRONG");
    expect(screen.getByText("GET /healthz").tagName).toBe("CODE");
    expect(screen.getByText("on-call").tagName).toBe("STRONG");
    expect(screen.getByText("5xx > 1%").tagName).toBe("CODE");
  });

  test("renders empty fallback text when content is blank", () => {
    render(<MarkdownContent content="   " emptyText="Empty markdown block." />);
    expect(screen.getByText("Empty markdown block.")).toBeInTheDocument();
  });

  test("renders raw HTML tags as literal text without injecting elements", () => {
    const { container } = render(<MarkdownContent content="<script>alert(1)</script>" />);
    expect(screen.getByText("<script>alert(1)</script>")).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
  });
});
