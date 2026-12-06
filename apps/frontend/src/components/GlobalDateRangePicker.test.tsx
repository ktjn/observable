import { render, screen, fireEvent } from "@testing-library/react";
import { vi, expect, test, beforeEach } from "vitest";

const mockSetPreset = vi.fn();
const mockSetCustomRange = vi.fn();
const mockClearCustomRange = vi.fn();
const mockSetCompare = vi.fn();

vi.mock("../hooks/useGlobalDateRange", () => ({
  useGlobalDateRange: vi.fn(() => ({
    preset: "1h",
    fromMs: 1000,
    toMs: 4600000,
    compare: null,
    compareRange: null,
    setPreset: mockSetPreset,
    setCustomRange: mockSetCustomRange,
    clearCustomRange: mockClearCustomRange,
    setCompare: mockSetCompare,
  })),
  PRESET_OPTIONS: [
    { value: "5m", label: "Last 5 min" },
    { value: "15m", label: "Last 15 min" },
    { value: "30m", label: "Last 30 min" },
    { value: "1h", label: "Last 1 hour" },
    { value: "3h", label: "Last 3 hours" },
    { value: "12h", label: "Last 12 hours" },
  ],
}));

import { GlobalDateRangePicker } from "./GlobalDateRangePicker";
import { useGlobalDateRange } from "../hooks/useGlobalDateRange";

beforeEach(() => {
  vi.clearAllMocks();
});

test("renders a dropdown with preset options when no custom range", () => {
  render(<GlobalDateRangePicker />);
  const select = screen.getByRole("combobox", { name: /time range/i });
  expect(select).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Last 1 hour" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Last 5 min" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Last 12 hours" })).toBeInTheDocument();
});

test("selecting a different preset calls setPreset", () => {
  render(<GlobalDateRangePicker />);
  fireEvent.change(screen.getByRole("combobox", { name: /time range/i }), { target: { value: "3h" } });
  expect(mockSetPreset).toHaveBeenCalledWith("3h");
});

test("selecting a baseline comparison calls setCompare", () => {
  render(<GlobalDateRangePicker />);
  fireEvent.change(screen.getByRole("combobox", { name: /baseline comparison/i }), {
    target: { value: "prev" },
  });
  expect(mockSetCompare).toHaveBeenCalledWith("prev");
});

test("shows custom range label and reset button when preset is null", () => {
  vi.mocked(useGlobalDateRange).mockReturnValue({
    preset: null,
    fromMs: 1746100800000,
    toMs: 1746104400000,
    compare: null,
    compareRange: null,
    setPreset: mockSetPreset,
    setCustomRange: mockSetCustomRange,
    clearCustomRange: mockClearCustomRange,
    setCompare: mockSetCompare,
  });
  render(<GlobalDateRangePicker />);
  expect(screen.queryByRole("combobox", { name: /time range/i })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /reset/i })).toBeInTheDocument();
});

test("reset button calls clearCustomRange", () => {
  vi.mocked(useGlobalDateRange).mockReturnValue({
    preset: null,
    fromMs: 1746100800000,
    toMs: 1746104400000,
    compare: null,
    compareRange: null,
    setPreset: mockSetPreset,
    setCustomRange: mockSetCustomRange,
    clearCustomRange: mockClearCustomRange,
    setCompare: mockSetCompare,
  });
  render(<GlobalDateRangePicker />);
  fireEvent.click(screen.getByRole("button", { name: /reset/i }));
  expect(mockClearCustomRange).toHaveBeenCalledOnce();
});

test("opens custom range popover, validates start before end, and applies range", () => {
  vi.mocked(useGlobalDateRange).mockReturnValue({
    preset: "1h",
    fromMs: 1746100800000,
    toMs: 1746104400000,
    compare: null,
    compareRange: null,
    setPreset: mockSetPreset,
    setCustomRange: mockSetCustomRange,
    clearCustomRange: mockClearCustomRange,
    setCompare: mockSetCompare,
  });
  render(<GlobalDateRangePicker />);

  fireEvent.click(screen.getByRole("button", { name: "Custom time range" }));
  expect(screen.getByRole("dialog", { name: "Custom time range" })).toBeInTheDocument();

  const startInput = screen.getByLabelText("Start time");
  const endInput = screen.getByLabelText("End time");

  fireEvent.change(startInput, { target: { value: "2026-05-01T12:00" } });
  fireEvent.change(endInput, { target: { value: "2026-05-01T11:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply range" }));
  expect(screen.getByRole("alert")).toBeInTheDocument();
  expect(mockSetCustomRange).not.toHaveBeenCalled();

  fireEvent.change(startInput, { target: { value: "2026-05-01T10:00" } });
  fireEvent.change(endInput, { target: { value: "2026-05-01T11:30" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply range" }));

  const expectedStart = new Date("2026-05-01T10:00").getTime();
  const expectedEnd = new Date("2026-05-01T11:30").getTime();
  expect(mockSetCustomRange).toHaveBeenCalledWith(expectedStart, expectedEnd);
  expect(screen.queryByRole("dialog", { name: "Custom time range" })).not.toBeInTheDocument();
});
