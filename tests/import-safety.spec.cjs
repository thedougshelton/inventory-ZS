const { expect, test, openInventory } = require("./browser.cjs");
const { readFile } = require("node:fs/promises");
const xlsx = require("../vendor/sheetjs-0.20.3.full.min.js");

test.beforeEach(async ({ page }) => {
  await openInventory(page);
  await page.locator("#inventoryAuditTab > summary").tap();
  await page.locator("#customerNameInput").fill("Sample Customer");
  await page.locator("#containerInput").fill("QA0001");
  await page.locator("#addBtn").tap();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await page.locator("#auditDocumentTab > summary").tap();
});

async function previewBackup(page, data) {
  const panel = page.locator("#importPanel");
  if (await panel.getAttribute("open") === null) await panel.locator(":scope > summary").tap();
  await page.locator("#backupFileInput").setInputFiles({
    name: "sample-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data))
  });
  await expect(page.locator("#selectedFileInfo")).not.toContainText(/reading/i);
}

async function failNextSave(page) {
  // Simulate a full device while IndexedDB is committing the next audit revision.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === "auditHeads") {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("Synthetic disk-full error", "QuotaExceededError");
      }
      return put.call(this, value, key);
    };
  });
}

async function previousDeviceBackup(page) {
  await page.locator("#auditDocumentTab > summary").tap();
  await page.locator("#importPanel > summary").tap();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#downloadPriorDeviceBackupBtn").tap()
  ]);
  return JSON.parse(await readFile(await download.path(), "utf8"));
}

async function finalExport(page) {
  await Promise.all([
    page.waitForEvent("download"),
    page.locator("#finalExportBtn").tap()
  ]);
}

test("empty and pending-only backups cannot replace saved entries", async ({ page }) => {
  await previewBackup(page, { entries: [], deletedEntries: [] });
  await expect(page.locator("#applyImportBtn")).toBeDisabled();
  await previewBackup(page, {
    entries: [], deletedEntries: [],
    unsavedScanDrafts: [{ code: "QA0002", size: "Crate", condition: "Good", containerStatus: "Built" }]
  });
  await expect(page.locator("#restorePendingScansBtn")).toBeVisible();
  await expect(page.locator("#applyImportBtn")).toBeDisabled();
  await page.locator("#restorePendingScansBtn").tap();
  await expect(page.getByRole("button", { name: "Retry QA0002" })).toBeVisible();
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await expect(page.getByRole("button", { name: "Retry QA0002" })).toBeVisible();
});

test("a failed import keeps the original, a successful import preserves a downloadable copy", async ({ page }) => {
  const replacement = { entries: [{ sequence: 1, code: "QA0002" }], deletedEntries: [] };
  await previewBackup(page, replacement);
  await failNextSave(page);
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#applyImportBtn").tap();
  await expect(page.locator("#status")).toHaveClass(/error|warning/);
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await page.locator("#auditDocumentTab > summary").tap();
  await previewBackup(page, replacement);
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#applyImportBtn").tap();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0002");
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0002");
  const previous = await previousDeviceBackup(page);
  expect(previous.entries).toMatchObject([{ code: "QA0001", customerName: "SAMPLE CUSTOMER" }]);
});

test("a failed final lock never enables clearing", async ({ page }) => {
  await failNextSave(page);
  await finalExport(page);
  await expect(page.locator("#status")).toHaveClass(/error|warning/);
  await expect(page.locator("#lockBadge")).toHaveText("Editing Unlocked");
  await expect(page.locator("#finishClearBtn")).toBeDisabled();
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await expect(page.locator("#lockBadge")).toHaveText("Editing Unlocked");
  await expect(page.locator("#finishClearBtn")).toBeDisabled();
});

test("a failed clear leaves inventory intact and a confirmed clear keeps a recovery copy", async ({ page }) => {
  await finalExport(page);
  await expect(page.locator("#lockBadge")).toHaveText("Editing Locked");
  await failNextSave(page);
  await page.locator(".finish-clear > summary").tap();
  await page.locator("#finishConfirm").fill("FINISHED");
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#finishClearBtn").tap();
  await expect(page.locator("#status")).toHaveClass(/error|warning/);
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await expect(page.locator("#lockBadge")).toHaveText("Editing Locked");
  await page.locator(".finish-clear > summary").tap();
  await page.locator("#finishConfirm").fill("FINISHED");
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#finishClearBtn").tap();
  await expect(page.locator("#count")).toHaveText("0");
  await page.reload();
  await expect(page.locator("#addBtn")).toBeEnabled();
  await expect(page.locator("#count")).toHaveText("0");
  const previous = await previousDeviceBackup(page);
  expect(previous.entries).toMatchObject([{ code: "QA0001", customerName: "SAMPLE CUSTOMER" }]);
});

test("Excel uploads use the displayed six-digit code instead of a six-letter size", async ({ page }) => {
  const sheet = xlsx.utils.aoa_to_sheet([["Unit", "Type"], [1234, "Pallet"]]);
  sheet.A2.z = "000000";
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, sheet, "Warehouse");
  await page.locator("#occupiedFileInput").setInputFiles({
    name: "formatted.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(xlsx.write(book, { bookType: "xlsx", type: "buffer" }))
  });
  await expect(page.locator("#occupiedExpectedCount")).toHaveText("1");
  await page.locator("#containerSize").selectOption("Pallet");
  await page.locator("#containerInput").fill("001234");
  await page.locator("#addBtn").tap();
  await expect(page.locator("#occupiedFoundCount")).toHaveText("1");
  await page.reload();
  await expect(page.locator("#occupiedFoundCount")).toHaveText("1");
  await expect(page.locator("#count")).toHaveText("2");
});

test("an invalid list or malformed workbook cannot remove the last valid uploaded list", async ({ page }) => {
  const upload = (name, contents) => page.locator("#occupiedFileInput").setInputFiles({
    name, mimeType: "text/csv", buffer: Buffer.from(contents)
  });
  await upload("list.csv", "Unit,Type\nQA0001,ZM\nQA0002,Pallet");
  await expect(page.locator("#occupiedExpectedCount")).toHaveText("2");
  await upload("bad.csv", "Unit,Type\n1234,Pallet");
  await expect(page.locator("#status")).toContainText(/upload failed/i);
  await expect(page.locator("#occupiedExpectedCount")).toHaveText("2");
  await upload("broken.xlsx", "unreadable");
  await expect(page.locator("#occupiedFileInput")).toHaveValue("");
  await expect(page.locator("#status")).toContainText(/upload failed/i);
  await previewBackup(page, { entries: [{ code: "QA0003" }], occupiedMaster: { codes: ["QA0001", "1234"] } });
  await expect(page.locator("#applyImportBtn")).toBeDisabled();
  await page.reload();
  await expect(page.locator("#occupiedExpectedCount")).toHaveText("2");
  await expect(page.locator("#occupiedFoundCount")).toHaveText("1");
});

test("a workbook construction error leaves the audit unlocked and saved", async ({ page }) => {
  await page.evaluate(() => {
    window.XLSX.utils.book_new = () => { throw new Error("Simulated writer error"); };
  });
  await page.locator("#finalExportBtn").tap();
  await expect(page.locator("#status")).toContainText(/export failed/i);
  await expect(page.locator("#finishClearBtn")).toBeDisabled();
  await page.reload();
  await expect(page.locator("#lockBadge")).toHaveText("Editing Unlocked");
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
});
