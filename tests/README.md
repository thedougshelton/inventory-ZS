# Inventory release checks

Run these commands from the repository with Node.js 24.

```sh
npm ci
npx playwright install chromium webkit
npm test
```

The tests serve the app at its GitHub Pages subpath and use disposable browser storage and sample workbooks. The shared browser fixture blocks external requests and checks for uncaught browser errors. All cloud responses are simulated. No test needs a live inventory or cloud credentials.

| Test file | Coverage in Chromium and WebKit |
| --- | --- |
| `inventory.spec.cjs` | Audit controls, draft preservation, recovery, merge choices and Excel round trips |
| `storage-safety.spec.cjs` | Rapid scans, competing tabs, switching audits, storage failures, legacy data, edits, deletes and photo restoration |
| `import-safety.spec.cjs` | Empty or damaged backups, replacement and clear failures, recovery downloads, Excel number formatting and failed exports |
| `cloud-safety.spec.cjs` | Version checks, concurrent changes, stale tabs, rollback, list-only setup, timeouts and incomplete responses |

## Recovery checks

After an intentional replacement or clear, open **Audit Document Upload/Download → Inventory Backup and Restore → Download Previous Device Copy**. Each audit keeps one recovery copy in that browser. Save the JSON separately before replacing it again. A JSON backup includes photos and pending scans. The Excel export lists photos and includes only committed scans.

If a save fails, keep the tab open and download the JSON backup before reloading. Use **Retry** under **Pending Scans** to check the latest saved inventory. When a pending scan conflicts with a saved entry, cancel to leave it pending or confirm to keep the saved entry and move the draft to the previous device copy.

In GitHub, set the site's publishing source to **GitHub Actions** under **Settings → Pages → Build and deployment**. The **Inventory release** workflow runs the checks on pull requests, branch pushes, and manual runs. It publishes the checked app from `main` after both browsers pass.

## Physical iPhone and iPad check

On each device, open the live app in a fresh Safari Private tab and confirm it shows zero active entries. Open **Inventory Audit** and type `QA0001`. Close and reopen the tab, confirm the code is still there, then tap **Enter** once. Open **Audit Document Upload/Download** and tap **Download Excel Copy**. Verify that editing stays unlocked.

Open the downloaded workbook from Safari **Downloads** or the **Files** app. Confirm `QA0001` appears in **Scanned Units** using the device's workbook viewer. [Find downloads on iPhone or iPad](https://support.apple.com/en-us/102440)

In a second fresh Private tab, open **Audit Document Upload/Download**, then **Inventory Backup and Restore**, and select the workbook through Files. Verify the preview shows one active entry, apply it, and check for `QA0001`. Record the device model and iOS or iPadOS version with the result.
