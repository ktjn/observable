import { expect, test } from "@playwright/test";

test("catalog works through the offline playground runtime", async ({ page }) => {
  const catalogRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/v1/catalog/")) catalogRequests.push(request.url());
  });
  await page.goto("./#/catalog");
  const search = page.getByRole("searchbox", { name: "Search services" });
  await search.fill("orders");
  await search.press("Enter");
  await page.getByRole("link", { name: "Checkout", exact: true }).click();
  await expect(page.getByText("Checkout operations (Active)")).toBeVisible();
  await expect(page.getByText("No active objective")).toBeVisible();
  expect(catalogRequests).toEqual([]);
});

// Proves GET /v1/impact/dependencies and the confirm action run against the
// real DuckDB-WASM topology instead of throwing "no wasm handler registered"
// (the panel was dead in playground mode until this route was added).
test("service detail page shows dependents from the real topology and lets an owner confirm one", async ({
  page,
}) => {
  await page.goto("./#/catalog");
  const search = page.getByRole("searchbox", { name: "Search services" });
  await search.fill("payment");
  await search.press("Enter");
  await page.getByRole("link", { name: "Payment Service", exact: true }).click();

  const panel = page.getByRole("table", { name: "Services depending on this service" });
  await expect(panel).toBeVisible({ timeout: 15_000 });
  const checkoutRow = panel.getByRole("row", { name: /Checkout/ });
  await expect(checkoutRow).toBeVisible();
  await expect(checkoutRow.getByText("Unconfirmed (observed)")).toBeVisible();

  await checkoutRow.getByRole("button", { name: "Confirm dependency from Checkout" }).click();
  await expect(checkoutRow.getByText("Confirmed")).toBeVisible();
});

// Proves the register-and-bind flow actually creates a catalog record in the playground's
// in-memory dataset (playgroundCatalog.ts) rather than only appearing to -- it must be
// findable afterward through the same search this page already uses for every other service.
test("a discovered service can be registered and is then a real, searchable catalog record", async ({
  page,
}) => {
  await page.goto("./#/catalog");
  await page.getByRole("link", { name: "Discovered services" }).click();

  const row = page.getByRole("row", { name: /legacy-session-cache/ });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Register" }).click();

  const dialog = page.getByRole("dialog", { name: "Register discovered service" });
  await expect(dialog).toBeVisible();
  const businessNameInput = dialog.getByLabel("Business name");
  await expect(businessNameInput).toHaveValue("Legacy Session Cache");
  await dialog.getByRole("button", { name: "Register" }).click();
  await expect(dialog).not.toBeVisible();

  await page.getByRole("link", { name: "Service records" }).click();
  const search = page.getByRole("searchbox", { name: "Search services" });
  await search.fill("legacy session");
  await search.press("Enter");
  await expect(page.getByRole("link", { name: "Legacy Session Cache", exact: true })).toBeVisible();
});
