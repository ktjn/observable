import {
  catalogPageSize,
  type CatalogRuntime,
  type CatalogUnregisteredObserved,
} from "../runtime/catalogContract";

async function get<T>(
  _tenant: string,
  path: string,
  signal?: AbortSignal,
  root = "/v1/catalog/",
): Promise<T> {
  const response = await fetch(`${root}${path}`, {
    credentials: "include",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new CatalogHttpError(response.status);
  }
  return response.json() as Promise<T>;
}

class CatalogHttpError extends Error {
  constructor(readonly status: number) {
    super(`Catalog request failed (${status})`);
  }
}

async function record<T>(
  tenant: string,
  path: string,
  signal?: AbortSignal,
  root?: string,
): Promise<T | null> {
  try {
    return await get<T>(tenant, path, signal, root);
  } catch (error) {
    if (error instanceof CatalogHttpError && error.status === 404) return null;
    throw error;
  }
}

async function send(method: "POST" | "DELETE", path: string): Promise<void> {
  const response = await fetch(`/v1/catalog/${path}`, {
    method,
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) {
    throw new CatalogHttpError(response.status);
  }
}

async function sendJson<T>(method: "POST" | "PUT", path: string, body: unknown): Promise<T> {
  const response = await fetch(`/v1/catalog/${path}`, {
    method,
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new CatalogHttpError(response.status);
  }
  return response.json() as Promise<T>;
}

function paging(offset: number) {
  return new URLSearchParams({ offset: String(offset), limit: String(catalogPageSize) });
}

const reviewRoot = "/v1/review/services/";

export const httpCatalog: CatalogRuntime = {
  services(tenant, offset, query, signal) {
    const params = paging(offset);
    if (query) params.set("q", query);
    return get(tenant, `${query ? "search" : "services"}?${params}`, signal);
  },
  service: (tenant, id, signal) => record(tenant, `services/${encodeURIComponent(id)}`, signal),
  coverage: (tenant, signal) => get(tenant, "coverage", signal),
  assessment: (tenant, id, signal) => record(tenant, `services/${encodeURIComponent(id)}/coverage`, signal),
  gaps: (tenant, signal) => get(tenant, "gaps", signal),
  providers: (tenant, offset, signal) => get(tenant, `providers?${paging(offset)}`, signal),
  provider: (tenant, id, signal) => record(tenant, `providers/${encodeURIComponent(id)}`, signal),
  providerGaps: (tenant, signal) => get(tenant, "providers/gaps", signal),
  ownerlessAssets: (tenant, signal) => get(tenant, "assets?ownerless=true", signal),
  unregisteredObserved: async (tenant, signal) => {
    const response = await get<{ unregistered_observed: CatalogUnregisteredObserved[] }>(
      tenant,
      "exceptions",
      signal,
    );
    return response.unregistered_observed;
  },
  confirmDependency: (_tenant, dependentServiceId, dependsOnServiceId) =>
    send(
      "POST",
      `services/${encodeURIComponent(dependentServiceId)}/dependencies/${encodeURIComponent(dependsOnServiceId)}/confirm`,
    ),
  withdrawDependency: (_tenant, dependentServiceId, dependsOnServiceId) =>
    send(
      "DELETE",
      `services/${encodeURIComponent(dependentServiceId)}/dependencies/${encodeURIComponent(dependsOnServiceId)}`,
    ),
  createService: (_tenant, input) => sendJson("POST", "services", input),
  putBindings: (_tenant, serviceId, bindings) =>
    sendJson("PUT", `services/${encodeURIComponent(serviceId)}/bindings`, { bindings }),
  // The service review is composed by observable-query from catalog, health and objectives.
  review: (tenant, id, environmentClass, signal) =>
    record(
      tenant,
      `${encodeURIComponent(id)}?${new URLSearchParams({ environment_class: environmentClass })}`,
      signal,
      reviewRoot,
    ),
  reviews: (tenant, environmentClass, scope, offset, signal, options) => {
    const params = new URLSearchParams({
      environment_class: environmentClass,
      context: scope,
      offset: String(offset),
    });
    if (options?.from && options?.to) {
      params.set("from", options.from);
      params.set("to", options.to);
    }
    if (options?.accountable) {
      params.set("accountable", "true");
    }
    return get(tenant, `?${params}`, signal, reviewRoot.slice(0, -1));
  },
  overview: (tenant, environmentClass, offset, signal) =>
    get(
      tenant,
      `?${new URLSearchParams({ environment_class: environmentClass, offset: String(offset) })}`,
      signal,
      "/v1/overview/services",
    ),
};
