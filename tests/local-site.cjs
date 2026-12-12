const { createReadStream } = require("node:fs");
const { createServer } = require("node:http");
const { join } = require("node:path");

const siteUrl = new URL("http://127.0.0.1:4173/inventory-ZS/");
const siteRoot = join(__dirname, "..");

if (require.main === module) {
  createServer((request, response) => {
    const { pathname } = new URL(request.url, siteUrl);
    const asset = pathname.slice(siteUrl.pathname.length);
    const isIndex = pathname === siteUrl.pathname;
    const isScript = pathname.startsWith(siteUrl.pathname) && /^vendor\/[\w.-]+\.js$/.test(asset);
    if (request.method !== "GET" || (!isIndex && !isScript)) {
      response.writeHead(404).end();
      return;
    }

    const file = createReadStream(join(siteRoot, isIndex ? "index.html" : asset));
    file.on("error", () => response.writeHead(404).end());
    file.on("open", () => {
      response.setHeader("Content-Type", isIndex ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8");
      file.pipe(response);
    });
  }).listen(siteUrl.port, siteUrl.hostname);
}

module.exports = { siteUrl };
