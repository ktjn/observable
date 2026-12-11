import { describe, expect, it } from "vitest";
import { playgroundCatalog } from "./playgroundCatalog";

const TENANT = "00000000-0000-0000-0000-000000000001";

describe("playgroundCatalog", () => {
  it("surfaces an unregistered-provider gap instead of an always-empty list", async () => {
    const { items } = await playgroundCatalog.providerGaps(TENANT);
    expect(items).toHaveLength(1);
    expect(items[0].reason).toBe("unregistered_provider");
    expect(items[0].provider_name).toBe("Twilio SMS Gateway");
  });

  it("surfaces an ownerless asset instead of an always-empty list", async () => {
    const { items } = await playgroundCatalog.ownerlessAssets(TENANT);
    expect(items).toHaveLength(1);
    expect(items[0].owner_state).toBe("none");
  });

  it("confirmDependency/withdrawDependency actually mutate session state, not a silent no-op", async () => {
    const services = await playgroundCatalog.services(TENANT, 0, "");
    const [a, b] = services.items;

    // No assertion available on CatalogRuntime directly; verify through the
    // shared state module these methods are documented to use.
    const { isDependencyConfirmed } = await import("./playgroundDependencies");
    expect(isDependencyConfirmed(a.id, b.id)).toBe(false);

    await playgroundCatalog.confirmDependency(TENANT, a.id, b.id);
    expect(isDependencyConfirmed(a.id, b.id)).toBe(true);

    await playgroundCatalog.withdrawDependency(TENANT, a.id, b.id);
    expect(isDependencyConfirmed(a.id, b.id)).toBe(false);
  });
});
