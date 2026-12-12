const { expect, test, siteUrl, openInventory } = require("./browser.cjs");
const { randomUUID } = require("node:crypto");
const { readFile } = require("node:fs/promises");

const readRpc = "read_zippy_inventory_audit";
const saveRpc = "save_zippy_inventory_audit";
const savedAt = "2026-01-02T12:00:00.000Z";
const revision = {
  monthly: "00000000-0000-4000-8000-000000000001",
  full: "00000000-0000-4000-8000-000000000002"
};

function cloudCopy(key) {
  const occupiedMaster = { fileName: "test.xlsx", importedAt: savedAt, codes: ["QA0002"] };
  return {
    revision,
    rows: [
      {
        sync_key: key, updated_at: savedAt, zippy_revision: revision.monthly,
        payload: { occupiedMaster }
      },
      {
        sync_key: key + "_FULL_AUDIT", updated_at: savedAt, zippy_revision: revision.full,
        payload: {
          occupiedMaster, sessionName: "Remote copy", deletedEntries: [],
          entries: [{ sequence: 1, code: "QA0002", timestamp: savedAt, size: "Crate", condition: "Good", status: "Built" }]
        }
      }
    ]
  };
}

// A page route supplies synthetic RPC replies. The context blocks any other external request.
async function mockCloud(page, reply) {
  const calls = [];
  await page.route("**/rest/v1/rpc/*", async route => {
    const request = route.request();
    const rpc = new URL(request.url()).pathname.split("/").pop();
    const body = request.postDataJSON();
    calls.push({ rpc, body });
    const response = await reply(rpc, body, calls.length);
    if (!response) return route.abort();
    await route.fulfill({
      headers: {
        "access-control-allow-origin": siteUrl.origin,
        "access-control-allow-headers": "apikey, authorization, content-type"
      },
      ...response
    });
  });
  return calls;
}

async function openTab(page, id) {
  const tab = page.locator(id);
  if (await tab.getAttribute("open") === null) await tab.locator(":scope > summary").tap();
}

async function scan(page, code) {
  await openTab(page, "#inventoryAuditTab");
  await page.locator("#containerInput").fill(code);
  await page.locator("#addBtn").tap();
  await expect(page.locator("#lastEntryMetric")).toHaveText(code);
}

async function save(page) {
  const pin = await page.evaluate(() => CLOUD_SAVE_PIN);
  page.once("dialog", dialog => dialog.accept(pin));
  await page.locator("#saveCloudBtn").tap();
}

async function load(page) {
  await openTab(page, "#auditDocumentTab");
  await page.locator("#loadCloudCombinedBtn").tap();
}

test.beforeEach(async ({ page }) => {
  await openInventory(page);
  await scan(page, "QA0001");
});

test("a scan during a cloud save stays unsaved until the next revision is uploaded", async ({ page }) => {
  let releaseSave;
  const hold = new Promise(resolve => { releaseSave = resolve; });
  const calls = await mockCloud(page, async (rpc, body, number) => {
    if (rpc !== saveRpc) return null;
    if (number === 1) await hold;
    const savedRevision = number === 1 ? revision : { monthly: randomUUID(), full: randomUUID() };
    return { json: { revision: savedRevision, saved_at: savedAt } };
  });
  try {
    await save(page);
    await expect.poll(() => calls.length).toBe(1);
    await scan(page, "QA0002");
  } finally {
    releaseSave();
  }
  await expect(page.locator("#saveCloudBtn")).toBeEnabled();
  await expect(page.locator("#cloudSaveBadge")).toContainText(/unsaved/i);
  await page.reload();
  await expect(page.locator("#count")).toHaveText("2");
  await expect(page.locator("#cloudSaveBadge")).toContainText(/unsaved/i);
  await save(page);
  await expect(page.locator("#cloudSaveBadge")).toContainText(/cloud saved/i);
  expect(calls.map(call => call.rpc)).toEqual([saveRpc, saveRpc]);
  expect(calls[0].body.p_expected_revision).toEqual({ monthly: null, full: null });
  expect(calls[1].body.p_expected_revision).toEqual(revision);
  const savedCodes = calls.map(({ body }) => {
    expect(body.p_records).toHaveLength(2);
    const full = body.p_records.find(row => row.sync_key === body.p_sync_key + "_FULL_AUDIT");
    return full.payload.entries.map(entry => entry.code);
  });
  expect(savedCodes).toEqual([["QA0001"], ["QA0001", "QA0002"]]);
  await page.reload();
  await expect(page.locator("#cloudSaveBadge")).toContainText(/cloud saved/i);
  await expect(page.locator("#count")).toHaveText("2");
});

test("a failed cloud restore rolls back and a successful retry preserves the previous device copy", async ({ page }) => {
  const calls = await mockCloud(page, (rpc, body) => rpc === readRpc ? { json: cloudCopy(body.p_sync_key) } : null);
  await load(page);
  await expect(page.locator("#cloudReviewSummary")).toContainText("QA0002");
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === "auditSnapshots") {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("Simulated full disk", "QuotaExceededError");
      }
      return put.call(this, value, key);
    };
  });
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#useCloudBackupBtn").tap();
  await expect(page.locator("#status")).toContainText(/failed|could not|storage/i);
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await expect(page.locator("#occupiedExpectedCount")).toHaveText("0");
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await load(page);
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#useCloudBackupBtn").tap();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0002");
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0002");
  await expect(page.locator("#occupiedFoundCount")).toHaveText("1");
  await openTab(page, "#auditDocumentTab");
  await openTab(page, "#importPanel");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#downloadPriorDeviceBackupBtn").tap()
  ]);
  const previous = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(previous.entries.map(row => row.code)).toEqual(["QA0001"]);
  expect(calls.map(call => call.rpc)).toEqual([readRpc, readRpc]);
});

test("a revision conflict opens review and a failed refresh removes the stale choices", async ({ page }) => {
  const calls = await mockCloud(page, (rpc, body, number) => {
    if (rpc === saveRpc) return { status: 409, json: { code: "PT409", message: "Newer cloud revision" } };
    if (number === 2) return { json: cloudCopy(body.p_sync_key) };
    return { status: 503, json: { message: "Service unavailable" } };
  });
  await save(page);
  await expect(page.locator("#cloudReviewSummary")).toContainText("QA0002");
  await page.locator("#reviewCloudMergeBtn").tap();
  await expect(page.locator("#cloudMergePanel")).toBeVisible();
  await load(page);
  await expect(page.locator("#cloudSyncStatus")).toContainText(/failed|unavailable/i);
  await expect(page.locator("#cloudReviewPanel")).toBeHidden();
  await expect(page.locator("#useCloudBackupBtn")).toBeHidden();
  await expect(page.locator("#saveCloudBtn")).toBeEnabled();
  await expect(page.locator("#cloudSaveBadge")).toContainText(/unsaved/i);
  expect(calls.map(call => call.rpc)).toEqual([saveRpc, readRpc, readRpc]);
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
});

test("offline, server errors and partial acknowledgments never mark a two-row save complete", async ({ page }) => {
  const calls = await mockCloud(page, (rpc, body, number) => {
    if (number === 1) return null;
    if (number === 2) return { status: 503, json: { message: "Service unavailable" } };
    return { json: { revision: { full: revision.full, monthly: null }, saved_at: savedAt } };
  });
  for (let attempt = 1; attempt <= 3; attempt++) {
    await save(page);
    await expect.poll(() => calls.length).toBe(attempt);
    await expect(page.locator("#saveCloudBtn")).toBeEnabled();
    await expect(page.locator("#cloudSaveBadge")).toContainText(/unsaved/i);
    await expect(page.locator("#cloudSyncStatus")).toContainText(/failed|unavailable|revision|incomplete/i);
    await page.reload();
    await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
    await expect(page.locator("#cloudSaveBadge")).toContainText(/unsaved/i);
  }
  expect(calls.map(call => call.rpc)).toEqual([saveRpc, saveRpc, saveRpc]);
});

test("a stale device tab cannot send a cloud save after another tab saved locally", async ({ page, context }) => {
  const calls = await mockCloud(page, () => ({ json: { revision, saved_at: savedAt } }));
  const other = await context.newPage();
  await other.goto(siteUrl.href);
  await expect(other.locator("#lastEntryMetric")).toHaveText("QA0001");
  await scan(other, "QA0002");
  await save(page);
  await expect(page.locator("#cloudSyncStatus")).toContainText(/another tab/i);
  expect(calls).toHaveLength(0);
  await page.reload();
  await expect(page.locator("#count")).toHaveText("2");
});

test("a cloud backup containing only a warehouse list leaves existing scans in place", async ({ page }) => {
  await mockCloud(page, (rpc, body) => {
    const data = cloudCopy(body.p_sync_key);
    data.rows[1].payload.entries = [];
    return { json: data };
  });
  await load(page);
  await expect(page.locator("#cloudReviewPanel")).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#useCloudBackupBtn").tap();
  await expect(page.locator("#occupiedExpectedCount")).toHaveText("1");
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await expect(page.locator("#occupiedExtraCount")).toHaveText("1");
});

test("a cloud connection that hangs times out and leaves local inventory accessible", async ({ page }) => {
  await page.evaluate(() => {
    const timeout = window.setTimeout.bind(window);
    window.setTimeout = (fn, delay, ...args) => timeout(fn, delay === 60000 ? 15 : delay, ...args);
    window.fetch = (url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new DOMException("Timeout", "AbortError")));
    });
  });
  await load(page);
  await expect(page.locator("#cloudSyncStatus")).toContainText(/timed out/i);
  await expect(page.locator("#loadCloudCombinedBtn")).toBeEnabled();
  await expect(page.locator("#cloudPreset")).toBeEnabled();
  await scan(page, "QA0002");
  await page.reload();
  await expect(page.locator("#count")).toHaveText("2");
});
