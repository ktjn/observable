const RECENT_KEY = "observable.recentEntries";
const MAX_RECENT_ENTRIES = 8;

export interface RecentEntry {
  pathAndSearch: string;
  label: string;
  kind: "service" | "incident" | "investigation" | "dashboard";
  updatedAt: number;
}

export function parsePathAndSearch(pathAndSearch: string): {
  to: string;
  search: Record<string, string>;
} {
  const [rawPath, rawQuery = ""] = pathAndSearch.split("?");
  const search: Record<string, string> = {};
  if (rawQuery) {
    for (const [k, v] of new URLSearchParams(rawQuery).entries()) {
      search[k] = v;
    }
  }
  return { to: rawPath || "/", search };
}

export function readRecentEntries(): RecentEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function recordRecentEntry(entry: Omit<RecentEntry, "updatedAt">): RecentEntry[] {
  const next: RecentEntry[] = [
    { ...entry, updatedAt: Date.now() },
    ...readRecentEntries().filter((e) => e.pathAndSearch !== entry.pathAndSearch),
  ].slice(0, MAX_RECENT_ENTRIES);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors in restricted environments.
  }
  return next;
}
