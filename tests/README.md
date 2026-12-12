# Inventory release checks

Run these commands from the repository with Node.js 24.

```sh
npm ci
npx playwright install chromium webkit
npm test
```

The tests serve the app at its GitHub Pages subpath and use disposable browser storage and sample workbooks. Chromium and WebKit exercise scan persistence, recovery, cloud merge with a simulated backup, Excel import, workbook downloads, and re-import.

In GitHub, set the site's publishing source to **GitHub Actions** under **Settings → Pages → Build and deployment**. The **Inventory release** workflow runs the checks on pull requests, branch pushes, and manual runs. It publishes the checked app from `main` after both browsers pass.

## Physical iPhone and iPad check

On each device, open the live app in a fresh Safari Private tab and confirm it shows zero active entries. Open **Inventory Audit** and type `QA0001`. Close and reopen the tab, confirm the code is still there, then tap **Enter** once. Open **Audit Document Upload/Download** and tap **Download Excel Copy**. Verify that editing stays unlocked.

Open the downloaded workbook from Safari **Downloads** or the **Files** app. Confirm `QA0001` appears in **Scanned Units** using the device's workbook viewer. [Find downloads on iPhone or iPad](https://support.apple.com/en-us/102440)

In a second fresh Private tab, open **Audit Document Upload/Download**, then **Inventory Backup and Restore**, and select the workbook through Files. Verify the preview shows one active entry, apply it, and check for `QA0001`. Record the device model and iOS or iPadOS version with the result.
