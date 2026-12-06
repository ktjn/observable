import { render, screen, fireEvent } from "@testing-library/react";
import { vi } from "vitest";
import { FacetSidebar } from "./FacetSidebar";

const sampleFacets = {
  service_name: [
    { value: "checkout", count: 42 },
    { value: "payments", count: 18 },
  ],
  status_code: [
    { value: "OK", count: 55 },
    { value: "ERROR", count: 5 },
  ],
};

test("renders nothing when facets are undefined", () => {
  const { container } = render(<FacetSidebar facets={undefined} onFacetClick={vi.fn()} />);
  expect(container.firstChild).toBeNull();
});

test("renders nothing when facets object is empty", () => {
  const { container } = render(<FacetSidebar facets={{}} onFacetClick={vi.fn()} />);
  expect(container.firstChild).toBeNull();
});

test("renders facet groups with field headings and values", () => {
  render(<FacetSidebar facets={sampleFacets} onFacetClick={vi.fn()} />);

  expect(screen.getByText(/service name/i)).toBeInTheDocument();
  expect(screen.getByText("checkout")).toBeInTheDocument();
  expect(screen.getByText("42")).toBeInTheDocument();
  expect(screen.getByText("payments")).toBeInTheDocument();
  expect(screen.getByText("18")).toBeInTheDocument();
});

test("clicking a facet value calls onFacetClick with field and value", () => {
  const handler = vi.fn();
  render(<FacetSidebar facets={sampleFacets} onFacetClick={handler} />);

  fireEvent.click(screen.getByText("checkout"));
  expect(handler).toHaveBeenCalledOnce();
  expect(handler).toHaveBeenCalledWith("service_name", "checkout");
});

// Enter/Space activation used to be hand-rolled via onKeyDown. Facet items are
// now real <button> elements, so the browser provides activation and focus.
// jsdom does not synthesise a click from a keydown, so the keyboard path itself
// is asserted in a real browser by the "activates a facet with the keyboard"
// test in e2e/experience-shell-s3.spec.ts; these assert the native semantics
// that guarantee it.
test("facet items are native buttons, so the browser handles Enter and Space", () => {
  render(<FacetSidebar facets={sampleFacets} onFacetClick={vi.fn()} />);
  const items = screen.getAllByRole("button");
  expect(items.length).toBeGreaterThan(0);
  for (const item of items) {
    expect(item.tagName).toBe("BUTTON");
    expect(item).toBeEnabled();
  }
});

test("facet items are keyboard-focusable", () => {
  render(<FacetSidebar facets={sampleFacets} onFacetClick={vi.fn()} />);
  const first = screen.getAllByRole("button")[0];
  first.focus();
  expect(first).toHaveFocus();
});
