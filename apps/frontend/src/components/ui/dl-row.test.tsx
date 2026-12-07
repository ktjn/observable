import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import { DlRow } from "./dl-row";

test("renders label and value without an action toolbar by default", () => {
  render(
    <dl>
      <DlRow label="service">checkout-api</DlRow>
    </dl>,
  );
  expect(screen.getByText("service")).toBeInTheDocument();
  expect(screen.getByText("checkout-api")).toBeInTheDocument();
  expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("groups copy, filter and column actions in one hover toolbar for the row", () => {
  render(
    <dl>
      <DlRow
        label="service.name"
        copyValue="checkout"
        onFilter={() => {}}
        onToggleColumn={() => {}}
        columnVisible={false}
      >
        checkout
      </DlRow>
    </dl>,
  );

  const toolbars = screen.getAllByRole("toolbar");
  expect(toolbars).toHaveLength(1);
  const toolbar = toolbars[0];
  expect(toolbar).toHaveAccessibleName("service.name actions");
  expect(toolbar.className).toContain("opacity-0");
  expect(toolbar.className).toContain("group-hover:opacity-100");
  expect(toolbar.closest("dt, dd")).toBeNull();

  const names = Array.from(toolbar.querySelectorAll("button")).map((b) => b.getAttribute("aria-label"));
  expect(names).toEqual([
    "Copy service.name",
    "Filter for service.name = checkout",
    "Filter out service.name = checkout",
    "Add service.name as a column",
  ]);
  expect(screen.getAllByRole("button")).toHaveLength(4);
});

test("copy action writes the value and confirms", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  render(
    <dl>
      <DlRow label="trace_id" copyValue="trace-abc-123">
        trace-abc…
      </DlRow>
    </dl>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Copy trace_id" }));
  expect(writeText).toHaveBeenCalledWith("trace-abc-123");
  await waitFor(() => expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument());
  expect(screen.getByRole("toolbar").className).toMatch(/(^|\s)opacity-100(\s|$)/);
});

test("filter actions pass include and exclude", () => {
  const onFilter = vi.fn();
  render(
    <dl>
      <DlRow label="log.error.type" copyValue="TimeoutError" onFilter={onFilter}>
        TimeoutError
      </DlRow>
    </dl>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Filter for log.error.type = TimeoutError" }));
  fireEvent.click(screen.getByRole("button", { name: "Filter out log.error.type = TimeoutError" }));
  expect(onFilter.mock.calls).toEqual([[false], [true]]);
});

test("filter actions are omitted for an empty value", () => {
  render(
    <dl>
      <DlRow label="log.error.type" copyValue="" onFilter={() => {}}>
        {""}
      </DlRow>
    </dl>,
  );

  expect(screen.getByRole("button", { name: "Copy log.error.type" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Filter / })).not.toBeInTheDocument();
});

test("column action adds or removes the column", () => {
  const onToggleColumn = vi.fn();
  const { rerender } = render(
    <dl>
      <DlRow label="log.error.type" onToggleColumn={onToggleColumn} columnVisible={false}>
        TimeoutError
      </DlRow>
    </dl>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Add log.error.type as a column" }));
  expect(onToggleColumn).toHaveBeenCalledTimes(1);

  rerender(
    <dl>
      <DlRow label="log.error.type" onToggleColumn={onToggleColumn} columnVisible={true}>
        TimeoutError
      </DlRow>
    </dl>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove log.error.type column" }));
  expect(onToggleColumn).toHaveBeenCalledTimes(2);
});
