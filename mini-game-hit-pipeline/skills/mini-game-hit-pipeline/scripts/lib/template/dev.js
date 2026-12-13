// 本地预览：起一个只监听本机的静态服务，在浏览器里玩同一套代码。手机和三端的开发者工具都验证不了的东西，这里只能验证玩法和流程。
// 用法：node dev.js [--port 7457]
// 浏览器地址栏里可以带 ?challenger=88 这样的启动参数，和线上的分享卡片进入时的 query 一样。
const http = require("node:http");
const { existsSync, readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");

const args = process.argv.slice(2);
const at = args.indexOf("--port");
const firstPort = at >= 0 ? Number(args[at + 1]) : 7457;
const root = __dirname;
const config = require("./src/config.js");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8" };

// 预览时的配置：平台记为 web，没有广告位和账号
const previewConfig = {
  name: config.name,
  platform: "web",
  appid: "",
  adUnits: {},
  interstitialEveryRounds: config.interstitialEveryRounds,
  rewardedFallbackShare: Boolean(config.rewardedFallbackShare),
  apiBase: "",
  share: config.share || {},
  legal: config.legal || {},
};
// 把 CommonJS 源码包一层，交给浏览器里的加载器（web/boot.js）
const wrap = (name, source) => `__mg.define(${JSON.stringify(name)}, function (module, exports, require, __filename, __dirname) {\n${source}\n});\n`;
const read = (file) => readFileSync(join(root, file), "utf8");
const modules = () => readdirSync(join(root, "src")).filter((name) => name.endsWith(".js") && name !== "config.js").map((name) => name.replace(/\.js$/, ""));

function handle(request, response) {
  const pathname = new URL(request.url, "http://127.0.0.1").pathname;
  try {
    if (pathname === "/") {
      const tags = ["config", ...modules()].map((name) => `<script src="/__mg__/${name}.js"></script>`).join("\n  ");
      const html = read("web/index.html").replace("<!--MODULES-->", tags).replace(/__GAME_NAME__/g, config.name);
      response.writeHead(200, { "content-type": TYPES[".html"], "cache-control": "no-store" });
      response.end(html);
      return;
    }
    if (pathname === "/web-shim.js" || pathname === "/__mg__/boot.js") {
      response.writeHead(200, { "content-type": TYPES[".js"], "cache-control": "no-store" });
      response.end(read(pathname === "/web-shim.js" ? "web/web-shim.js" : "web/boot.js"));
      return;
    }
    const match = pathname.match(/^\/__mg__\/([a-z]+)\.js$/);
    if (match) {
      const name = match[1];
      const source = name === "config" ? `module.exports = ${JSON.stringify(previewConfig, null, 2)};\n` : modules().includes(name) ? read(`src/${name}.js`) : null;
      if (source === null) throw new Error("not found");
      response.writeHead(200, { "content-type": TYPES[".js"], "cache-control": "no-store" });
      response.end(wrap(`${name}.js`, source));
      return;
    }
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("没有这个文件");
  } catch (error) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end(`没有这个文件：${pathname}`);
  }
}

function listen(port, triesLeft) {
  const server = http.createServer(handle);
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE" && triesLeft > 0) listen(port + 1, triesLeft - 1);
    else console.error(`预览服务没有起来：${error.message}`);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`《${config.name}》本地预览：http://127.0.0.1:${port}`);
    console.log("浏览器里会用假的广告和分享面板代替真机能力。按 Ctrl+C 结束。");
  });
}
listen(firstPort, 20);
