import { Link, useLocation } from "@tanstack/react-router";
import { useState, useCallback, useEffect } from "react";
import type { LucideIcon } from "lucide-react";

export type NavTreeItem = {
  id: string;
  label: string;
  to?: string;
  exact?: boolean;
  icon?: LucideIcon;
  defaultExpanded?: boolean;
  children?: NavTreeItem[];
};

type TreeNavProps = {
  items: NavTreeItem[];
  pathname?: string;
  search?: string;
  onNavigate?: () => void;
};

function isActive(pathname: string, search: string, to: string, exact?: boolean): boolean {
  const [targetPath, targetQuery] = to.split("?");
  const pathMatch =
    targetPath === "/" || exact
      ? pathname === targetPath
      : pathname === targetPath || pathname.startsWith(`${targetPath}/`);
  if (!pathMatch) return false;

  const currentParams = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (targetQuery) {
    const expectedParams = new URLSearchParams(targetQuery);
    for (const [k, v] of expectedParams.entries()) {
      if (currentParams.get(k) !== v) return false;
    }
    return true;
  }

  if (targetPath === "/catalog") {
    const view = currentParams.get("view");
    if (view === "overview" || view === "review") return false;
  }
  if (targetPath === "/services" && currentParams.get("focus") === "experience") {
    return false;
  }
  return true;
}

function hasActiveChild(pathname: string, search: string, item: NavTreeItem): boolean {
  if (!item.children) return false;
  return item.children.some(
    (child) =>
      (child.to && isActive(pathname, search, child.to, child.exact)) ||
      hasActiveChild(pathname, search, child),
  );
}

function getInitiallyExpanded(items: NavTreeItem[], pathname: string, search: string): Set<string> {
  const expanded = new Set<string>();
  for (const item of items) {
    if (item.children && (item.defaultExpanded || hasActiveChild(pathname, search, item))) {
      expanded.add(item.id);
    }
  }
  return expanded;
}

export function TreeNav({ items, pathname: pathnameProp, search: searchProp, onNavigate }: TreeNavProps) {
  const location = useLocation();
  const pathname = pathnameProp ?? location.pathname;
  const search = searchProp ?? (location as { searchStr?: string }).searchStr ?? "";
  const [expanded, setExpanded] = useState<Set<string>>(() => getInitiallyExpanded(items, pathname, search));

  useEffect(() => {
    const nextActive = getInitiallyExpanded(items, pathname, search);
    if (nextActive.size === 0) return;
    setExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of nextActive) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [items, pathname, search]);

  const toggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  return (
    <nav className="tree-nav" aria-label="Primary navigation">
      {items.map((item) => (
        <TreeNode
          key={item.id}
          item={item}
          depth={0}
          expanded={expanded}
          onToggle={toggle}
          pathname={pathname}
          search={search}
          onNavigate={onNavigate}
        />
      ))}
    </nav>
  );
}

type TreeNodeProps = {
  item: NavTreeItem;
  depth: number;
  expanded: Set<string>;
  onToggle: (id: string) => void;
  pathname: string;
  search: string;
  onNavigate?: () => void;
};

function TreeNode({ item, depth, expanded, onToggle, pathname, search, onNavigate }: TreeNodeProps) {
  const isExpanded = expanded.has(item.id);
  const hasChildren = !!item.children && item.children.length > 0;
  const isItemActive = item.to ? isActive(pathname, search, item.to, item.exact) : false;
  const hasActiveDescendant = hasChildren ? hasActiveChild(pathname, search, item) : false;

  const linkClass =
    `tree-link` +
    `${isItemActive ? " active" : ""}` +
    `${hasActiveDescendant && !isItemActive ? " has-active-child" : ""}` +
    `${depth > 0 ? " indented" : ""}`;

  const Icon = item.icon;

  return (
    <div className="tree-node">
      <div className="tree-node-row">
        <span className="tree-toggle-area">
          {hasChildren && (
            <button
              type="button"
              className={`tree-toggle${isExpanded ? " expanded" : ""}`}
              onClick={() => onToggle(item.id)}
              aria-expanded={isExpanded}
              aria-label={isExpanded ? `Collapse ${item.label}` : `Expand ${item.label}`}
            />
          )}
        </span>
        {item.to ? (
          <Link to={item.to} className={linkClass} onClick={onNavigate}>
            {Icon && <Icon className="tree-link-icon" aria-hidden="true" size={14} />}
            {item.label}
          </Link>
        ) : hasChildren ? (
          <button
            type="button"
            className={linkClass}
            onClick={() => onToggle(item.id)}
            aria-expanded={isExpanded}
          >
            {Icon && <Icon className="tree-link-icon" aria-hidden="true" size={14} />}
            {item.label}
          </button>
        ) : (
          <span className={linkClass}>
            {Icon && <Icon className="tree-link-icon" aria-hidden="true" size={14} />}
            {item.label}
          </span>
        )}
      </div>
      {hasChildren && isExpanded && (
        <div className="tree-node-children">
          {(item.children ?? []).map((child) => (
            <TreeNode
              key={child.id}
              item={child}
              depth={depth + 1}
              expanded={expanded}
              onToggle={onToggle}
              pathname={pathname}
              search={search}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      )}
    </div>
  );
}
