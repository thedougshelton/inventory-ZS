const { expect, test, openInventory } = require("./browser.cjs");
const { readFile } = require("node:fs/promises");

test.beforeEach(async ({ page }) => {
  await openInventory(page);
});

async function scan(page, code) {
  const tab = page.locator("#inventoryAuditTab");
  if (await tab.getAttribute("open") === null) await tab.locator(":scope > summary").tap();
  await page.locator("#containerInput").fill(code);
  await page.locator("#addBtn").tap();
}

async function editCode(page, code) {
  await page.locator("#list").getByRole("button", { name: "Edit" }).tap();
  await page.locator("#editCode").fill(code);
  await page.locator("#saveEditBtn").tap();
}

// Executed inside the page. A failed put must abort the whole IndexedDB transaction.
function rejectWrites(stores) {
  const write = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    if (stores.includes(this.name)) {
      if (this.name === "auditSnapshots") IDBObjectStore.prototype.put = write;
      throw new DOMException("Synthetic disk-full error", "QuotaExceededError");
    }
    return write.call(this, value, key);
  };
}

test("two rapid audit changes cannot write one audit's entries into another", async ({ page }) => {
  // Give both audits the same revision so the revision check alone cannot catch a wrong key.
  await scan(page, "WH0001");
  await expect(page.locator("#lastEntryMetric")).toHaveText("WH0001");
  await page.locator("#auditDocumentTab > summary").tap();
  const preset = page.locator("#cloudPreset");
  await preset.selectOption("zippy_product_in");
  await expect(page.locator("#count")).toHaveText("0");
  await scan(page, "IN0001");
  await expect(page.locator("#lastEntryMetric")).toHaveText("IN0001");
  await preset.selectOption("zippy_warehouse_audit");
  await expect(page.locator("#lastEntryMetric")).toHaveText("WH0001");

  // Send both changes in the same task, before IndexedDB can finish the first load.
  await preset.evaluate(select => {
    for (const value of ["zippy_product_in", "zippy_product_out"]) {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  await expect(page.locator("#lastEntryMetric")).toHaveText("IN0001");
  await expect(preset).toHaveValue("zippy_product_in");
  await page.locator("#activeEntriesDetails > summary").tap();
  await editCode(page, "IN0002");
  await expect(page.locator("#lastEntryMetric")).toHaveText("IN0002");
  await preset.selectOption("zippy_warehouse_audit");
  await expect(page.locator("#list .code")).toHaveText(["WH0001"]);
  await preset.selectOption("zippy_product_in");
  await expect(page.locator("#list .code")).toHaveText(["IN0002"]);
});

test("a failed draft write on reload keeps saved scans and pending drafts in the backup", async ({ page }, testInfo) => {
  await scan(page, "QA0001");
  await expect(page.locator("#count")).toHaveText("1");
  await page.evaluate(rejectWrites, ["scanDrafts", "auditChanges"]);
  await page.locator("#customerNameInput").fill("Sample");
  await page.locator("#notesInput").fill("Keep this note");
  await scan(page, "QA0002");
  await expect(page.locator("#status")).toContainText(/scan not saved|pending scan/i);

  await page.addInitScript(rejectWrites, ["scanDrafts"]);
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await expect(page.getByRole("button", { name: "Retry QA0002" })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#downloadPendingBackupBtn").tap()
  ]);
  const path = testInfo.outputPath("recovery.json");
  await download.saveAs(path);
  const backup = JSON.parse(await readFile(path, "utf8"));
  expect(backup.entries.map(entry => entry.code)).toEqual(["QA0001"]);
  expect(backup.unsavedScanDrafts).toEqual([
    expect.objectContaining({ code: "QA0002", customerName: "SAMPLE", notes: "KEEP THIS NOTE" })
  ]);
});

test("a stale tab keeps an apparent duplicate pending until retry reads the latest audit", async ({ context, page }) => {
  await scan(page, "QA0001");
  await expect(page.locator("#count")).toHaveText("1");
  const stale = await context.newPage();
  await openInventory(stale);
  await expect(stale.locator("#lastEntryMetric")).toHaveText("QA0001");
  await page.locator("#activeEntriesDetails > summary").tap();
  await editCode(page, "QA0002");
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0002");

  await scan(stale, "QA0001");
  await expect(stale.locator("#status")).toContainText(/another tab|retry|pending scan|newer copy/i);
  await stale.getByRole("button", { name: "Retry QA0001" }).tap();
  await expect(stale.locator("#count")).toHaveText("2");
  await expect(stale.locator("#pendingScansPanel")).toBeHidden();
  await stale.reload();
  await stale.locator("#activeEntriesDetails > summary").tap();
  await expect(stale.locator("#list .code")).toHaveText(["QA0001", "QA0002"]);
  await expect(stale.locator("#pendingScansPanel")).toBeHidden();
});

test("failed edits keep the original scan and the edit draft available for retry", async ({ page }) => {
  await scan(page, "QA0001");
  await expect(page.locator("#count")).toHaveText("1");
  await page.locator("#activeEntriesDetails > summary").tap();
  await page.evaluate(rejectWrites, ["auditSnapshots"]);
  await editCode(page, "QA0002");
  await expect(page.locator("#status")).toHaveClass(/error|warning/);
  await expect(page.locator("#list .code")).toHaveText(["QA0001"]);
  await expect(page.locator("#editCode")).toBeVisible();
  await expect(page.locator("#editCode")).toHaveValue("QA0002");
  await page.locator("#saveEditBtn").tap();
  await expect(page.locator("#list .code")).toHaveText(["QA0002"]);
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0002");
});

test("a failed delete leaves the entry active before and after reopening", async ({ page }) => {
  await scan(page, "QA0001");
  await expect(page.locator("#count")).toHaveText("1");
  await page.locator("#activeEntriesDetails > summary").tap();
  await page.locator("#list").getByRole("button", { name: "Delete" }).tap();
  await page.evaluate(rejectWrites, ["auditSnapshots"]);
  await page.locator("#confirmDeleteBtn").tap();
  await expect(page.locator("#status")).toHaveClass(/error|warning/);
  await expect(page.locator("#list .code")).toHaveText(["QA0001"]);
  await expect(page.locator("#deletedMetric")).toHaveText("0");
  await page.reload();
  await expect(page.locator("#lastEntryMetric")).toHaveText("QA0001");
  await expect(page.locator("#deletedMetric")).toHaveText("0");
});

test("a different tab's pending scan prevents final lock until retry succeeds", async ({ context, page }) => {
  await scan(page, "QA0001");
  await expect(page.locator("#count")).toHaveText("1");
  const other = await context.newPage();
  await openInventory(other);
  await other.evaluate(rejectWrites, ["auditChanges"]);
  await scan(other, "QA0002");
  await expect(other.locator("#status")).toContainText(/scan not saved/i);
  await page.locator("#auditDocumentTab > summary").tap();
  await page.locator("#finalExportBtn").tap();
  await expect(page.locator("#status")).toContainText(/pending scans/i);
  await expect(page.locator("#lockBadge")).toHaveText("Editing Unlocked");
  await expect(page.locator("#finishClearBtn")).toBeDisabled();
  await page.reload();
  await expect(page.locator("#cloudSaveBadge")).toContainText(/pending/i);
  await page.getByRole("button", { name: "Retry QA0002" }).tap();
  await expect(page.locator("#count")).toHaveText("2");
  await expect(page.locator("#pendingScansPanel")).toBeHidden();
});

test("a burst of scans including duplicates survives a reload with distinct codes and notes", async ({ page }) => {
  await page.locator("#inventoryAuditTab > summary").tap();
  const codes = Array.from({ length: 50 }, (_, index) => "QA" + String(index).padStart(4, "0"));
  await page.evaluate(values => {
    const fill = (id, value) => {
      const input = document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    for (const code of values) {
      fill("containerInput", code);
      fill("notesInput", "NOTE " + code);
      document.getElementById("addBtn").click();
    }
  }, [codes[0], ...codes, codes[10]]);
  await expect(page.locator("#pendingScansPanel")).toBeHidden({ timeout: 15000 });
  await expect(page.locator("#count")).toHaveText(String(codes.length));
  await page.reload();
  await expect(page.locator("#count")).toHaveText(String(codes.length));
  await page.locator("#activeEntriesDetails > summary").tap();
  await expect(page.locator("#list .code")).toHaveText([...codes].reverse());
  await expect(page.locator("#list .note-preview")).toHaveText([...codes].reverse().map(code => "Notes: NOTE " + code));
});

test("deleting and restoring an entry preserves the photo, notes and original number", async ({ page }) => {
  await page.locator("#inventoryAuditTab > summary").tap();
  await page.locator("#notesInput").fill("Keep photo");
  await scan(page, "QA0001");
  await expect(page.locator("#count")).toHaveText("1");
  const png = await page.locator("#lockBadge").screenshot();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator("#takeUnitPhotoBtn").tap()
  ]);
  await chooser.setFiles({ name: "unit.png", mimeType: "image/png", buffer: png });
  await expect(page.locator("#unitPhotoStatus")).toContainText(/photo saved/i);
  await page.locator("#activeEntriesDetails > summary").tap();
  const thumbnail = await page.locator("#list img").getAttribute("src");
  expect(thumbnail).toMatch(/^data:image\/jpeg;base64,/);
  await page.locator("#list").getByRole("button", { name: "Delete" }).tap();
  await page.locator("#confirmDeleteBtn").tap();
  await expect(page.locator("#deletedMetric")).toHaveText("1");
  await page.reload();
  await page.locator("#deletedEntriesDetails > summary").tap();
  await page.locator("#deletedList").getByRole("button", { name: "Restore" }).tap();
  await expect(page.locator("#count")).toHaveText("1");
  await page.reload();
  await page.locator("#activeEntriesDetails > summary").tap();
  await expect(page.locator("#list .num")).toHaveText("#1");
  await expect(page.locator("#list .note-preview")).toContainText("KEEP PHOTO");
  await expect(page.locator("#list img")).toHaveAttribute("src", thumbnail);
  await expect(page.locator("#deletedMetric")).toHaveText("0");
});

test("damaged legacy data is protected from edits and remains available as raw backup", async ({ page }) => {
  // Use an uninitialized product slot so the usual migration reads the malformed legacy record.
  await page.evaluate(() => {
    localStorage.setItem("zippy_shell_inventory_entries_v4_zippy_product_in", '[{"sequence":1,"code":"IN0001"},');
  });
  await page.locator("#auditDocumentTab > summary").tap();
  await page.locator("#cloudPreset").selectOption("zippy_product_in");
  await expect(page.locator("#status")).toContainText(/could not be read/i);
  await expect(page.locator("#addBtn")).toBeDisabled();
  await expect(page.locator("#finalExportBtn")).toBeDisabled();
  await page.locator("#importPanel > summary").tap();
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#downloadAuditBackupBtn").tap()]);
  const backup = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(backup.storedEntriesForRecovery.active).toBe('[{"sequence":1,"code":"IN0001"},');
  await page.locator("#cloudPreset").selectOption("zippy_warehouse_audit");
  await expect(page.locator("#addBtn")).toBeEnabled();
});

test("a conflicting pending scan stays recoverable when the user chooses the saved record", async ({ context, page }) => {
  const other = await context.newPage();
  await openInventory(other);
  await scan(page, "QA0001");
  await expect(page.locator("#count")).toHaveText("1");
  await other.locator("#inventoryAuditTab > summary").tap();
  await other.locator("#notesInput").fill("Pending details");
  await scan(other, "QA0001");
  await expect(other.locator("#status")).toContainText(/another tab/i);
  const retry = other.getByRole("button", { name: "Retry QA0001" });
  other.once("dialog", dialog => dialog.dismiss());
  await retry.tap();
  await expect(other.locator("#status")).toContainText(/still pending/i);
  other.once("dialog", dialog => dialog.accept());
  await retry.tap();
  await expect(other.locator("#pendingScansPanel")).toBeHidden();
  await other.reload();
  await expect(other.locator("#count")).toHaveText("1");
  await expect(other.locator("#pendingScansPanel")).toBeHidden();
  await other.locator("#auditDocumentTab > summary").tap();
  await other.locator("#importPanel > summary").tap();
  const [download] = await Promise.all([other.waitForEvent("download"), other.locator("#downloadPriorDeviceBackupBtn").tap()]);
  const backup = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(backup.entries).toMatchObject([{ code: "QA0001", notes: "" }]);
  expect(backup.unsavedScanDrafts).toMatchObject([{ code: "QA0001", notes: "PENDING DETAILS" }]);
});
