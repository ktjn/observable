import { dispatch } from "../runtime/requestTransport";

export interface DependencyExposureItem {
  business_service_id: string;
  business_service_name: string;
  criticality: string;
  journeys: string[];
  mapping_status: "confirmed" | "unconfirmed";
  mapping_source: string;
}

export interface DependencyExposureResponse {
  dependency: string;
  confirmed_count: number;
  unconfirmed_count: number;
  immediate_exposure: DependencyExposureItem[];
}

/** `GET /v1/impact/dependencies?dependency=`: who depends on a telemetry-identified service or
 * provider, with confirmed/unconfirmed mapping status (OBS-10-01). */
export async function getDependencyExposure(dependency: string): Promise<DependencyExposureResponse> {
  return dispatch<DependencyExposureResponse>({
    method: "GET",
    path: "/v1/impact/dependencies",
    query: { dependency },
  });
}
