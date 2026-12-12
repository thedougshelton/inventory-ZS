const { test: base, expect } = require("@playwright/test");
const { siteUrl } = require("./local-site.cjs");

async function blockExternalRequests(context) {
  await context.route("**/*", route => new URL(route.request().url()).origin === siteUrl.origin
    ? route.continue() : route.abort());
}

// All tests use fresh storage. Cloud replies are supplied by explicit page routes.
const test = base.extend({
  context: async ({ context }, use) => {
    const errors = [];
    context.on("weberror", event => errors.push(event.error().message));
    await blockExternalRequests(context);
    await use(context);
    expect(errors, "Unhandled errors in the inventory app").toEqual([]);
  }
});

async function openInventory(page) {
  await page.goto(siteUrl.href);
  await expect(page.locator("#xlsxBadge")).toHaveText("XLSX Ready");
  await expect(page.locator("#addBtn")).toBeEnabled();
}

module.exports = { test, expect, siteUrl, blockExternalRequests, openInventory };
