import { keepPreviousData } from "@tanstack/react-query";

export const LIVE_VIEW_REFRESH_INTERVAL_MS = 5_000;

export const liveViewQueryOptions = {
  refetchInterval: LIVE_VIEW_REFRESH_INTERVAL_MS,
  refetchIntervalInBackground: false,
  // useGlobalDateRange() advances fromMs/toMs every LIVE_VIEW_REFRESH_INTERVAL_MS
  // for any relative ("Last Xh") preset, so a query keying on those values gets a
  // brand-new, uncached query every tick. Without this, the page drops to empty/
  // loading and rebuilds from scratch each interval -- a visible full-screen
  // flicker, not just a background refetch. Keeping the previous page's data
  // visible while the new one loads removes that, even though this still isn't
  // push-based (ADR-046 SSE requires backend ViewQuery kinds this page's
  // endpoint doesn't have yet).
  placeholderData: keepPreviousData,
} as const;
