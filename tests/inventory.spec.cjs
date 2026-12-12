const { expect, test } = require("@playwright/test");
const { readFile } = require("node:fs/promises");
const xlsx = require("../vendor/sheetjs-0.20.3.full.min.js");
const { siteUrl } = require("./local-site.cjs");

const excelType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function workbookFile(name, sheets) {
  const workbook = xlsx.utils.book_new();
  for (const [sheetName, rows] of sheets) {
    xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet(rows), sheetName);
  }
  return {
    name,
    mimeType: excelType,
    buffer: Buffer.from(xlsx.write(workbook, { bookType: "xlsx", type: "buffer" }))
  };
}

async function blockExternalRequests(context) {
  await context.route("**/*", route => {
    return new URL(route.request().url()).origin === siteUrl.origin
      ? route.continue()
      : route.abort();
  });
}

async function openInventory(page) {
  await page.goto(siteUrl.href);
  await expect(page.locator("#xlsxBadge")).toHaveText("XLSX Ready");
  await expect(page.locator("#addBtn")).toBeEnabled();
}

async function scan(page, code) {
  const audit = page.locator("#inventoryAuditTab");
  if (await audit.getAttribute("open") === null) await audit.locator(":scope > summary").tap();
  await page.locator("#containerInput").fill(code);
  await page.locator("#addBtn").tap();
}

async function chooseFile(page, selector, file) {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(selector).tap()
  ]);
  await chooser.setFiles(file);
}

async function openAuditDocuments(page) {
  const tab = page.locator("#auditDocumentTab");
  if (await tab.getAttribute("open") === null) await tab.locator(":scope > summary").tap();
}

async function restoreWorkbook(page, file) {
  await openAuditDocuments(page);
  await page.locator("#importPanel > summary").tap();
  await chooseFile(page, "#dropZone", file);
  await expect(page.locator("#previewActiveCount")).toHaveText("2");
  await expect(page.locator("#previewDeletedCount")).toHaveText("1");
  await expect(page.locator("#previewWarningCount")).toHaveText("0");
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#applyImportBtn").tap();
  await expect(page.locator("#status")).toContainText(/import applied successfully/i);
}

async function downloadWorkbook(page, selector, expectedFilename, testInfo) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(selector).tap()
  ]);
  expect(download.suggestedFilename()).toMatch(expectedFilename);
  const destination = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(destination);
  return readFile(destination);
}

function verifyWorkbook(buffer) {
  const workbook = xlsx.read(buffer, { type: "buffer", cellStyles: true });
  expect(workbook.SheetNames).toHaveLength(10);
  expect(workbook.SheetNames).toEqual(expect.arrayContaining([
    "Scanned Units", "Deleted Entry", "Final Report", "Audit Comparison",
    "Full Uploaded Document", "Expected Units Not Scanned"
  ]));
  const scanned = workbook.Sheets["Scanned Units"];
  const codes = sheet => xlsx.utils.sheet_to_json(sheet).map(row => row["Container/Item Number"]);
  expect(codes(scanned)).toEqual(["QA0001", "001234"]);
  expect(codes(workbook.Sheets["Deleted Entry"])).toEqual(["QA0003"]);
  const goodFill = scanned.B2.s.fgColor.rgb;
  const badFill = scanned.B3.s.fgColor.rgb;
  expect(goodFill).toMatch(/^[0-9a-f]{6,8}$/i);
  expect(badFill).toMatch(/^[0-9a-f]{6,8}$/i);
  expect(goodFill).not.toBe(badFill);
  const missingRows = xlsx.utils.sheet_to_json(workbook.Sheets["Expected Units Not Scanned"], { header: 1 });
  expect(missingRows.flat()).toContain("QA0002");
}

test.beforeEach(async ({ context, page }) => {
  await blockExternalRequests(context);
  await openInventory(page);
});

test("Inventory Audit toggles totals and scan fields together without losing a draft", async ({ page }) => {
  const toggle = page.locator("#auditDocumentTab + #inventoryAuditTab > summary");
  const totals = page.locator("#occupiedExpectedCount");
  const code = page.locator("#containerInput");
  await expect(toggle).toHaveText("Inventory Audit");
  await expect(totals).toBeHidden();
  await expect(code).toBeHidden();
  await expect(page.locator("#closedAuditStatus")).toBeHidden();
  await toggle.tap();
  await expect(totals).toBeVisible();
  await page.locator("#customerNameInput").fill("Sample Customer");
  await page.locator("#containerSize").selectOption("Crate");
  await page.locator('label:has(input[value="Bad"])').tap();
  await page.locator('label:has(input[value="Flat"])').tap();
  await page.locator("#notesInput").fill("Check label");
  await code.fill("QA0001");
  await toggle.tap();
  await expect(totals).toBeHidden();
  await expect(code).toBeHidden();
  await expect(page.locator("#status")).toBeHidden();
  await expect(page.locator("#toggleContainerKeyboardBtn")).toBeHidden();
  await expect(page.locator("#takeUnitPhotoBtn")).toBeHidden();
  await expect(page.locator("#recentEntriesDetails > summary")).toBeVisible();
  await expect(page.locator("#count")).toHaveText("0");

  await toggle.press("Enter");
  await expect(page.locator("#customerNameInput")).toHaveValue("SAMPLE CUSTOMER");
  await expect(page.locator("#containerSize")).toHaveValue("Crate");
  await expect(page.locator('input[name="containerCondition"]:checked')).toHaveValue("Bad");
  await expect(page.locator('input[name="containerStatus"]:checked')).toHaveValue("Flat");
  await expect(page.locator("#notesInput")).toHaveValue("CHECK LABEL");
  await expect(code).toHaveValue("QA0001");
  await page.reload();
  await expect(code).toBeVisible();
  await expect(code).toHaveValue("QA0001");
  await page.locator("#addBtn").tap();
  await expect(page.locator("#count")).toHaveText("1");
  await toggle.tap();
  await page.locator("#recentEntriesDetails > summary").tap();
  await expect(page.locator("#recentEntriesList")).toContainText("QA0001");
  await expect(code).toBeHidden();
  await page.locator("#entryModeBtn").tap();
  await expect(code).toBeVisible();
  await expect(totals).toBeHidden();
  await page.reload();
  await expect(code).toBeVisible();
  await page.locator("#entryModeBtn").tap();
  await expect(totals).toBeVisible();
  await expect(page.locator("#occupiedExtraCount")).toHaveText("1");
});

test("saves scans and recovers a failed scan in a new tab", async ({ context, page }) => {
  await scan(page, "QA0001");
  await expect(page.locator("#count")).toHaveText("1");

  // Abort one scan write after the separate pending draft has been saved.
  await page.evaluate(() => {
    const write = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === "auditChanges" && value?.entry?.code === "QA0002") {
        IDBObjectStore.prototype.put = write;
        throw new DOMException("Synthetic disk-full error", "QuotaExceededError");
      }
      return write.call(this, value, key);
    };
  });
  await scan(page, "QA0002");
  await expect(page.locator("#status")).toContainText(/scan not saved/i);
  await page.locator("#inventoryAuditTab > summary").tap();
  await expect(page.locator("#containerInput")).toBeHidden();
  await expect(page.locator("#count")).toHaveText("1");
  await expect(page.getByRole("button", { name: "Retry QA0002" })).toBeVisible();

  const reopened = await context.newPage();
  await page.close();
  await openInventory(reopened);
  await expect(reopened.locator("#count")).toHaveText("1");
  await reopened.getByRole("button", { name: "Retry QA0002" }).tap();
  await expect(reopened.locator("#count")).toHaveText("2");
  await expect(reopened.locator("#pendingScansPanel")).toBeHidden();
  await reopened.reload();
  await expect(reopened.locator("#count")).toHaveText("2");
  await expect(reopened.locator("#lastEntryMetric")).toHaveText("QA0002");
});

test("keeps both devices' unique scans and applies the selected deletion locally", async ({ page }) => {
  await page.locator("#saveCloudBtn").tap();
  await expect(page.locator("#closedAuditStatus")).toBeVisible();
  await expect(page.locator("#closedAuditStatus")).toContainText(/nothing to save to cloud/i);
  await scan(page, "QA0001");
  await expect(page.locator("#closedAuditStatus")).toBeHidden();
  await expect(page.locator("#count")).toHaveText("1");
  await scan(page, "QA0002");
  await expect(page.locator("#count")).toHaveText("2");

  const cloudRequests = [];
  const timestamp = "2026-01-01T10:00:00.000Z";
  await page.route("**/rest/v1/rpc/*", async route => {
    const request = route.request();
    const functionName = new URL(request.url()).pathname.split("/").pop();
    cloudRequests.push(functionName);
    if (functionName !== "read_zippy_inventory_audit") {
      await route.abort();
      return;
    }
    const { p_sync_key: key } = request.postDataJSON();
    await route.fulfill({
      headers: {
        "access-control-allow-origin": siteUrl.origin,
        "access-control-allow-headers": "apikey, authorization, content-type"
      },
      json: {
        revision: { full: "00000000-0000-4000-8000-000000000001", monthly: null },
        rows: [{
          sync_key: key + "_FULL_AUDIT",
          updated_at: timestamp,
          payload: {
            sessionName: "Sample remote audit",
            entries: [{
              sequence: 2, code: "QA0003", size: "Pallet", condition: "Good", status: "Built", timestamp
            }],
            deletedEntries: [{
              sequence: 1, code: "QA0001", size: "Pallet", condition: "Good", status: "Built",
              timestamp, deletedAt: "2026-01-01T11:00:00.000Z"
            }]
          }
        }]
      }
    });
  });

  await openAuditDocuments(page);
  await page.locator("#loadCloudCombinedBtn").tap();
  await page.locator("#reviewCloudMergeBtn").tap();
  const conflict = page.locator("#cloudMergeConflicts fieldset");
  await expect(conflict).toHaveCount(1);
  await expect(conflict).toContainText("QA0001");
  await expect(page.locator("#count")).toHaveText("2");
  await expect(page.locator("#deletedMetric")).toHaveText("0");
  await page.locator('label:has(#cloudMergeChoice0-cloud)').tap();
  await page.locator("#applyCloudMergeBtn").tap();
  await expect(page.locator("#status")).toContainText(/merged 2 active and 1 deleted/i);

  await page.reload();
  await expect(page.locator("#count")).toHaveText("2");
  await expect(page.locator("#deletedMetric")).toHaveText("1");
  await page.locator("#activeEntriesDetails > summary").tap();
  await expect(page.locator("#list .code")).toHaveText(["QA0003", "QA0002"]);
  await page.locator("#deletedEntriesDetails > summary").tap();
  await expect(page.locator("#deletedList")).toContainText("QA0001");
  expect(cloudRequests).toEqual(["read_zippy_inventory_audit"]);
});

test("imports an audit and backup, downloads an Excel copy, and restores the final export", async ({ browser, page }, testInfo) => {
  await expect(page.locator("#auditDocumentTab > summary")).toHaveText("Audit Document Upload/Download");
  await expect(page.locator("#chooseOccupiedFileBtn")).toBeHidden();
  await openAuditDocuments(page);

  const audit = workbookFile("warehouse-list.xlsx", [
    ["Main", [["Unit", "Type"], ["QA0001", "Pallet"], ["001234", "Boxed Item"]]],
    ["Annex", [["Unit", "Type"], ["QA0002", "Pallet"]]]
  ]);
  await chooseFile(page, "#chooseOccupiedFileBtn", audit);
  await expect(page.locator("#closedAuditStatus")).toContainText(/3 expected containers/i);
  await page.locator("#inventoryAuditTab > summary").tap();
  await expect(page.locator("#occupiedExpectedCount")).toBeVisible();
  await expect(page.locator("#occupiedExpectedCount")).toHaveText("3");

  const header = [
    "Entry Number", "Container/Item Number", "Customer Name",
    "Container/Item Size", "Container/Item Condition", "Container/Item Status"
  ];
  const backup = workbookFile("inventory-backup.xlsx", [
    ["Scanned Units", [
      header,
      [1, "QA0001", "Sample Alpha", "Pallet", "Good", "Built"],
      [2, "001234", "Sample Beta", "Boxed Item", "Bad", "Flat"]
    ]],
    ["Deleted Entry", [
      [...header, "Deleted By"],
      [3, "QA0003", "Sample Gamma", "Pallet", "Good", "Built", "Test deletion"]
    ]]
  ]);
  await restoreWorkbook(page, backup);
  await expect(page.locator("#occupiedFoundCount")).toHaveText("2");
  await expect(page.locator("#occupiedMissingCount")).toHaveText("1");

  const copy = await downloadWorkbook(page, "#downloadExcelCopyBtn", /_inventory_.*\.xlsx$/i, testInfo);
  verifyWorkbook(copy);
  await expect(page.locator("#status")).toContainText(/excel copy exported/i);
  await expect(page.locator("#lockBadge")).toHaveText("Editing Unlocked");
  await expect(page.locator("#addBtn")).toBeEnabled();

  const final = await downloadWorkbook(page, "#finalExportBtn", /_FINAL_.*\.xlsx$/i, testInfo);
  verifyWorkbook(final);
  await expect(page.locator("#lockBadge")).toHaveText("Editing Locked");
  await page.reload();
  await expect(page.locator("#lockBadge")).toHaveText("Editing Locked");

  const cleanContext = await browser.newContext({
    serviceWorkers: "block",
    hasTouch: true
  });
  try {
    await blockExternalRequests(cleanContext);
    const newPage = await cleanContext.newPage();
    await openInventory(newPage);
    await restoreWorkbook(newPage, { name: "final-export.xlsx", mimeType: excelType, buffer: final });
    await newPage.reload();
    await expect(newPage.locator("#count")).toHaveText("2");
    await expect(newPage.locator("#deletedMetric")).toHaveText("1");
    await expect(newPage.locator("#lastEntryMetric")).toHaveText("001234");
  } finally {
    await cleanContext.close();
  }
});
