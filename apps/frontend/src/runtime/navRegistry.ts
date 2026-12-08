import {
  Home as HomeIcon,
  Database,
  Workflow,
  LayoutDashboard,
  BellRing,
  Siren,
  Settings,
  Server,
  HeartPulse,
  Search,
  Users,
  FileBarChart2,
} from "lucide-react";
import type { NavTreeItem } from "../components/TreeNav";
import { catalogModule } from "../features/catalog/module";

export interface AdminSectionEntry {
  id: string;
  to: string;
  label: string;
  exact?: boolean;
  adminOnly?: boolean;
}

export interface CommandPalettePageEntry {
  type: "nav";
  label: string;
  path: string;
}

export const ADMIN_SECTIONS: readonly AdminSectionEntry[] = [
  { id: "admin-overview", to: "/admin", label: "Overview", exact: true },
  { id: "admin-members", to: "/admin/members", label: "Members" },
  { id: "admin-identity", to: "/admin/identity", label: "Identity", adminOnly: true },
  { id: "admin-fleet", to: "/admin/fleet", label: "Fleet" },
  { id: "setup-ingest", to: "/setup", label: "Ingest", exact: true },
  { id: "setup-tokens", to: "/setup/tokens", label: "Tokens" },
  { id: "setup-llm", to: "/setup/llm", label: "LLM" },
];

export function buildNavTree(showGettingStarted: boolean): NavTreeItem[] {
  const base: NavTreeItem[] = [
    { id: "home", label: "Home", to: "/", exact: true, icon: HomeIcon },
    { id: "service-health", label: "Service Health", to: "/catalog?view=overview", icon: HeartPulse },
    { id: "services", label: "Services", to: "/services", icon: Workflow },
    {
      id: "customer-experience",
      label: "Customer Experience",
      to: "/services?focus=experience",
      icon: Users,
    },
    catalogModule.navigation,
    { id: "reporting", label: "Reporting", to: "/catalog?view=review", icon: FileBarChart2 },
    { id: "infrastructure", label: "Infrastructure", to: "/infrastructure", icon: Server },
    {
      id: "investigation",
      label: "Investigation",
      to: "/traces",
      exact: true,
      icon: Search,
      defaultExpanded: true,
      children: [
        { id: "traces", label: "Traces", to: "/traces" },
        { id: "logs", label: "Logs", to: "/logs" },
        { id: "metrics", label: "Metrics", to: "/metrics" },
        { id: "change-events", label: "Change Events", to: "/change-events" },
        { id: "workbench", label: "Workbench", to: "/workbench", icon: Database },
      ],
    },
    { id: "dashboards", label: "Dashboards", to: "/dashboards", icon: LayoutDashboard },
    { id: "incidents", label: "Incidents", to: "/incidents", icon: Siren },
    { id: "alerts", label: "Alerts & SLOs", to: "/alerts", icon: BellRing },
    {
      id: "admin",
      label: "Administration",
      icon: Settings,
      children: ADMIN_SECTIONS.map((section) => ({
        id: section.id,
        label: section.label,
        to: section.to,
        exact: section.exact,
      })),
    },
  ];
  if (showGettingStarted) {
    return [{ id: "getting-started", label: "Getting Started ✦", to: "/getting-started" }, ...base];
  }
  return base;
}

export const COMMAND_PALETTE_PAGES: readonly CommandPalettePageEntry[] = [
  { type: "nav", label: "Home", path: "/" },
  { type: "nav", label: "Getting Started", path: "/getting-started" },
  { type: "nav", label: "Service Health", path: "/catalog?view=overview" },
  { type: "nav", label: "Services", path: "/services" },
  { type: "nav", label: "Customer Experience", path: "/services?focus=experience" },
  { type: "nav", label: "Catalog", path: "/catalog" },
  { type: "nav", label: "Reporting", path: "/catalog?view=review" },
  { type: "nav", label: "Infrastructure", path: "/infrastructure" },
  { type: "nav", label: "Traces", path: "/traces" },
  { type: "nav", label: "Compare Traces", path: "/traces/compare" },
  { type: "nav", label: "Logs", path: "/logs" },
  { type: "nav", label: "Metrics", path: "/metrics" },
  { type: "nav", label: "Change Events", path: "/change-events" },
  { type: "nav", label: "Query Workbench", path: "/workbench" },
  { type: "nav", label: "Dashboards", path: "/dashboards" },
  { type: "nav", label: "Incidents", path: "/incidents" },
  { type: "nav", label: "Alerts & SLOs", path: "/alerts" },
  ...ADMIN_SECTIONS.map((section) => ({
    type: "nav" as const,
    label: `Admin: ${section.label}`,
    path: section.to,
  })),
];
