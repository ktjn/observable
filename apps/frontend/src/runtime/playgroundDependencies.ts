/** Session-local confirmed-dependency state shared between `playgroundCatalog.ts`
 * (confirm/withdraw mutations) and `wasmTransport.ts`'s `/v1/impact/dependencies` handler
 * (reads it to mark an edge confirmed/unconfirmed). Resets on reload: the playground has no
 * backend to persist a catalog mutation to, unlike the sqlite-backed repositories used for
 * incidents/alerts/saved-views, which simulate a real store. */

const confirmed = new Set<string>();

function key(dependentServiceId: string, dependsOnServiceId: string): string {
  return `${dependentServiceId}:${dependsOnServiceId}`;
}

export function isDependencyConfirmed(dependentServiceId: string, dependsOnServiceId: string): boolean {
  return confirmed.has(key(dependentServiceId, dependsOnServiceId));
}

export function confirmDependency(dependentServiceId: string, dependsOnServiceId: string): void {
  confirmed.add(key(dependentServiceId, dependsOnServiceId));
}

export function withdrawDependency(dependentServiceId: string, dependsOnServiceId: string): void {
  confirmed.delete(key(dependentServiceId, dependsOnServiceId));
}
