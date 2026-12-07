import { render, screen, fireEvent } from "@testing-library/react";
import { expect, test, vi, describe, beforeEach } from "vitest";
import { Home } from "lucide-react";
import { TreeNav, type NavTreeItem } from "./TreeNav";

const testItems: NavTreeItem[] = [
  { id: "home", label: "Home", to: "/", icon: Home },
  { id: "setup", label: "Setup", to: "/setup" },
  {
    id: "signals",
    label: "Signals",
    children: [
      { id: "traces", label: "Traces", to: "/traces" },
      { id: "logs", label: "Logs", to: "/logs" },
    ],
  },
  {
    id: "admin",
    label: "Administration",
    children: [
      { id: "overview", label: "Overview", to: "/admin" },
      { id: "fleet", label: "Fleet management", to: "/admin/fleet" },
      { id: "identity", label: "Identity", to: "/admin/identity" },
    ],
  },
];

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    className,
    children,
    onClick,
  }: {
    to: string;
    className?: string;
    children: React.ReactNode;
    onClick?: () => void;
  }) => (
    <a href={to} className={className} onClick={onClick}>
      {children}
    </a>
  ),
  useLocation: () => ({ pathname: "/" }),
}));

describe("TreeNav", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("renders all top-level items", () => {
    render(<TreeNav items={testItems} pathname="/" />);

    expect(screen.getByText("Home")).toBeInTheDocument();
    expect(screen.getByText("Setup")).toBeInTheDocument();
    expect(screen.getByText("Signals")).toBeInTheDocument();
    expect(screen.getByText("Administration")).toBeInTheDocument();
  });

  test("does not render children by default", () => {
    render(<TreeNav items={testItems} pathname="/" />);

    expect(screen.queryByText("Traces")).not.toBeInTheDocument();
    expect(screen.queryByText("Logs")).not.toBeInTheDocument();
    expect(screen.queryByText("Overview")).not.toBeInTheDocument();
    expect(screen.queryByText("Tenant configuration")).not.toBeInTheDocument();
    expect(screen.queryByText("Fleet management")).not.toBeInTheDocument();
    expect(screen.queryByText("Identity")).not.toBeInTheDocument();
  });

  test("expands parent when toggle is clicked", () => {
    render(<TreeNav items={testItems} pathname="/" />);

    const signalsNode = screen.getByText("Signals").closest(".tree-node");
    const signalsToggle = signalsNode?.querySelector("[aria-expanded='false']");
    if (!signalsToggle) throw new Error("Expected collapsed Signals toggle");
    fireEvent.click(signalsToggle);

    expect(screen.getByText("Traces")).toBeInTheDocument();
    expect(screen.getByText("Logs")).toBeInTheDocument();
  });

  test("collapses parent when toggle is clicked again", () => {
    render(<TreeNav items={testItems} pathname="/" />);

    const signalsNode = screen.getByText("Signals").closest(".tree-node");
    const signalsToggle = signalsNode?.querySelector("[aria-expanded='false']");
    if (!signalsToggle) throw new Error("Expected collapsed Signals toggle");
    fireEvent.click(signalsToggle);
    expect(screen.getByText("Traces")).toBeInTheDocument();

    const collapseToggle = signalsNode?.querySelector("[aria-expanded='true']");
    if (!collapseToggle) throw new Error("Expected expanded Signals toggle");
    fireEvent.click(collapseToggle);

    expect(screen.queryByText("Traces")).not.toBeInTheDocument();
    expect(screen.queryByText("Logs")).not.toBeInTheDocument();
  });

  test("auto-expands parent of active child route", () => {
    render(<TreeNav items={testItems} pathname="/logs" />);

    expect(screen.getByText("Logs")).toBeInTheDocument();
    expect(screen.getByText("Traces")).toBeInTheDocument();
  });

  test("marks active leaf route", () => {
    render(<TreeNav items={testItems} pathname="/setup" />);

    const setupLink = screen.getByText("Setup").closest("a");
    expect(setupLink).toHaveClass("active");
  });

  test("marks parent with has-active-child when child route is active", () => {
    render(<TreeNav items={testItems} pathname="/admin/fleet" />);

    const adminLabel = screen.getByText("Administration").closest("button");
    expect(adminLabel).toHaveClass("has-active-child");
    expect(adminLabel).not.toHaveClass("active");
  });

  test("renders links for items with 'to' prop", () => {
    render(<TreeNav items={testItems} pathname="/" />);

    expect(screen.getByText("Home").closest("a")).toHaveAttribute("href", "/");
    expect(screen.getByText("Setup").closest("a")).toHaveAttribute("href", "/setup");
  });

  test("does not render link for parent-only items", () => {
    render(<TreeNav items={testItems} pathname="/" />);

    expect(screen.getByText("Signals").closest("a")).toBeNull();
    expect(screen.getByText("Signals").closest("button")).toBeInTheDocument();
  });

  test("renders an icon when item.icon is provided", () => {
    render(<TreeNav items={testItems} pathname="/" />);

    const homeLink = screen.getByText("Home").closest("a");
    expect(homeLink?.querySelector("svg")).toBeInTheDocument();
  });

  test("renders no icon element when item.icon is omitted", () => {
    render(<TreeNav items={testItems} pathname="/" />);

    const setupLink = screen.getByText("Setup").closest("a");
    expect(setupLink?.querySelector("svg")).not.toBeInTheDocument();
  });

  test("marks query-matched item active without double-highlighting base path siblings", () => {
    const queryItems: NavTreeItem[] = [
      { id: "service-health", label: "Service Health", to: "/catalog?view=overview" },
      { id: "reporting", label: "Reporting", to: "/catalog?view=review" },
      { id: "catalog", label: "Catalog", to: "/catalog" },
      { id: "cx", label: "Customer Experience", to: "/services?focus=experience" },
      { id: "services", label: "Services", to: "/services" },
    ];

    const { rerender } = render(<TreeNav items={queryItems} pathname="/catalog" search="?view=overview" />);
    expect(screen.getByText("Service Health").closest("a")).toHaveClass("active");
    expect(screen.getByText("Reporting").closest("a")).not.toHaveClass("active");
    expect(screen.getByText("Catalog").closest("a")).not.toHaveClass("active");

    rerender(<TreeNav items={queryItems} pathname="/catalog" search="" />);
    expect(screen.getByText("Catalog").closest("a")).toHaveClass("active");
    expect(screen.getByText("Service Health").closest("a")).not.toHaveClass("active");

    rerender(<TreeNav items={queryItems} pathname="/services" search="?focus=experience" />);
    expect(screen.getByText("Customer Experience").closest("a")).toHaveClass("active");
    expect(screen.getByText("Services").closest("a")).not.toHaveClass("active");
  });

  test("respects exact=true so index item does not match nested sibling routes", () => {
    const exactItems: NavTreeItem[] = [
      {
        id: "admin",
        label: "Administration",
        children: [
          { id: "overview", label: "Overview", to: "/admin", exact: true },
          { id: "fleet", label: "Fleet management", to: "/admin/fleet" },
        ],
      },
    ];
    render(<TreeNav items={exactItems} pathname="/admin/fleet" />);

    expect(screen.getByText("Overview").closest("a")).not.toHaveClass("active");
    expect(screen.getByText("Fleet management").closest("a")).toHaveClass("active");
  });

  test("auto-expands parent group when pathname changes via rerender", () => {
    const { rerender } = render(<TreeNav items={testItems} pathname="/" />);
    expect(screen.queryByText("Traces")).not.toBeInTheDocument();

    rerender(<TreeNav items={testItems} pathname="/logs" />);
    expect(screen.getByText("Traces")).toBeInTheDocument();
    expect(screen.getByText("Logs")).toBeInTheDocument();
  });

  test("labels chevron toggle buttons with the section name and tracks aria-expanded", () => {
    render(<TreeNav items={testItems} pathname="/" />);

    const expandBtn = screen.getByRole("button", { name: "Expand Signals" });
    expect(expandBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(expandBtn);

    const collapseBtn = screen.getByRole("button", { name: "Collapse Signals" });
    expect(collapseBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Signals").closest("button")).toHaveAttribute("aria-expanded", "true");
  });

  test("calls onNavigate when a leaf link is clicked", () => {
    const onNavigate = vi.fn();
    render(<TreeNav items={testItems} pathname="/" onNavigate={onNavigate} />);

    fireEvent.click(screen.getByText("Setup"));
    expect(onNavigate).toHaveBeenCalledOnce();
  });
});
