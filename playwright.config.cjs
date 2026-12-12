const { defineConfig, devices } = require("@playwright/test");
const { siteUrl } = require("./tests/local-site.cjs");

module.exports = defineConfig({
  testDir: "./tests",
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: siteUrl.href,
    serviceWorkers: "block",
    trace: "retain-on-failure"
  },
  projects: [
    { name: "Chromium", use: { ...devices["Pixel 7"] } },
    { name: "WebKit", use: { ...devices["iPhone 13"] } }
  ],
  webServer: {
    command: "node tests/local-site.cjs",
    url: siteUrl.href
  }
});
