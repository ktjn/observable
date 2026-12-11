import { describe, expect, it } from "vitest";
import { confirmDependency, isDependencyConfirmed, withdrawDependency } from "./playgroundDependencies";

describe("playgroundDependencies", () => {
  it("reports an edge as unconfirmed until explicitly confirmed", () => {
    expect(isDependencyConfirmed("checkout-id", "payments-id")).toBe(false);

    confirmDependency("checkout-id", "payments-id");
    expect(isDependencyConfirmed("checkout-id", "payments-id")).toBe(true);

    withdrawDependency("checkout-id", "payments-id");
    expect(isDependencyConfirmed("checkout-id", "payments-id")).toBe(false);
  });

  it("keeps distinct dependency pairs independent", () => {
    confirmDependency("a", "b");
    expect(isDependencyConfirmed("a", "b")).toBe(true);
    expect(isDependencyConfirmed("b", "a")).toBe(false);
    expect(isDependencyConfirmed("a", "c")).toBe(false);
    withdrawDependency("a", "b");
  });
});
