/**
 * @modelable domain: catalog
 * @modelable name: ServiceDependency
 * @modelable owner: service-management-lead
 * @modelable kind: entity
 * @modelable version: 1
 * @modelable changeKind: additive
 */
export interface CatalogServiceDependencyV1 {
  id: string;
  dependent_service_id: string;
  depends_on_service_id: string;
  confirmed_by: string;
  confirmed_at: string;
}
export type ServiceDependency = CatalogServiceDependencyV1;
