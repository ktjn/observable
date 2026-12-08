import { dispatch } from "../runtime/requestTransport";

export type InfrastructureEntityType = "host" | "cluster" | "namespace" | "pod" | "container";

export interface InfrastructureEntitySummary {
  entity_type: InfrastructureEntityType;
  entity_id: string;
  display_name: string;
  parent_id: string | null;
  parent_display_name: string | null;
  environment: string | null;
  health_state: "healthy" | "watch" | "breach" | "unknown";
  last_seen_unix_nano: number;
  related_services: string[];
  log_rate_per_minute: number | null;
  error_rate: number | null;
  restart_count: number | null;
  cpu_usage: number | null;
  memory_usage: number | null;
  disk_usage: number | null;
  network_io: number | null;
}

export interface InfrastructureInventoryResponse {
  items: InfrastructureEntitySummary[];
}

export interface InfrastructureDetailResponse {
  entity: InfrastructureEntitySummary;
  links: {
    logs: string;
    traces: string;
    metrics: string;
  };
}

export function inferParentEntityType(entityType: InfrastructureEntityType): InfrastructureEntityType | null {
  switch (entityType) {
    case "container":
      return "pod";
    case "pod":
      return "namespace";
    case "namespace":
      return "cluster";
    default:
      return null;
  }
}

export function formatNetworkRate(value: number | null): string {
  if (value === null) return "Unavailable";
  if (value >= 1_048_576) return `${(value / 1_048_576).toFixed(1)} MB/s`;
  if (value >= 1_024) return `${(value / 1_024).toFixed(1)} KB/s`;
  return `${value.toFixed(0)} B/s`;
}

export async function listInfrastructure(
  _tenantId: string,
  params: Record<string, string> = {},
): Promise<InfrastructureInventoryResponse> {
  return dispatch<InfrastructureInventoryResponse>({
    method: "GET",
    path: "/v1/infrastructure",
    query: params,
  });
}

export async function getInfrastructureDetail(
  _tenantId: string,
  entityType: InfrastructureEntityType,
  entityId: string,
  params: {
    environment?: string;
    from?: number;
    to?: number;
    lookback_minutes?: number;
  } = {},
): Promise<InfrastructureDetailResponse> {
  return dispatch<InfrastructureDetailResponse>({
    method: "GET",
    path: `/v1/infrastructure/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
    query: {
      ...(params.environment ? { environment: params.environment } : {}),
      ...(params.from != null ? { from: new Date(params.from).toISOString() } : {}),
      ...(params.to != null ? { to: new Date(params.to).toISOString() } : {}),
      ...(params.lookback_minutes != null ? { lookback_minutes: params.lookback_minutes } : {}),
    },
  });
}
