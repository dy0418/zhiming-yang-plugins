// 三端构建：把 src/ 分别打成微信、抖音、支付宝三个目录，每个目录都能直接导入各自的开发者工具。
// 用法：node build.js [--platform wechat|douyin|alipay|all]   默认 all
// 包体上限来自三家的官方文档（微信：主包 4M、合计 30M；抖音、支付宝：主包 4M、合计 20M），超过就报错退出。
const { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { extname, join, resolve } = require("node:path");

const args = process.argv.slice(2);
const at = args.indexOf("--platform");
const wanted = at >= 0 ? args[at + 1] : "all";
const MB = 1024 * 1024;
const PLATFORMS = {
  wechat: { label: "微信", mainLimit: 4 * MB, totalLimit: 30 * MB, ide: "微信开发者工具：导入 dist/wechat" },
  douyin: { label: "抖音", mainLimit: 4 * MB, totalLimit: 20 * MB, ide: "抖音开发者工具：导入 dist/douyin" },
  alipay: { label: "支付宝", mainLimit: 4 * MB, totalLimit: 20 * MB, ide: "支付宝小程序开发者工具或 minidev：工程路径用 dist/alipay（game.js 所在目录）" },
};
// 各家只允许上传白名单里的文件类型；不在名单里的文件开发工具里能访问，但传不上去
const UPLOADABLE = new Set([".png", ".jpg", ".jpeg", ".gif", ".svg", ".json", ".js", ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".ttf", ".fnt", ".txt", ".bin", ".wasm", ".br", ".plist", ".atlas", ".csv", ".xml", ".mp4", ".heic", ".ico", ".cur"]);

const root = resolve(__dirname);
const config = require("./src/config.js");
const targets = wanted === "all" ? Object.keys(PLATFORMS) : [wanted];
if (targets.some((name) => !PLATFORMS[name])) {
  console.error(`不认识的平台：${wanted}。可用：${Object.keys(PLATFORMS).join("、")}、all`);
  process.exit(1);
}

// 写出某一端的配置：只带这一段的账号和广告位
function platformConfig(platform) {
  const body = {
    name: config.name,
    platform,
    appid: (config.appids && config.appids[platform]) || "",
    adUnits: { [platform]: (config.adUnits && config.adUnits[platform]) || {} },
    interstitialEveryRounds: config.interstitialEveryRounds,
    rewardedFallbackShare: Boolean(config.rewardedFallbackShare),
    apiBase: config.apiBase || "",
    share: config.share || {},
    legal: config.legal || {},
  };
  return `// 由 build.js 生成：只带 ${platform} 这一段配置。\nmodule.exports = ${JSON.stringify(body, null, 2)};\n`;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const rows = [];
let overflow = false;
for (const platform of targets) {
  const info = PLATFORMS[platform];
  const dist = join(root, "dist", platform);
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  cpSync(join(root, "src"), join(dist, "src"), { recursive: true });
  writeFileSync(join(dist, "src", "config.js"), platformConfig(platform), "utf8");
  writeFileSync(join(dist, "game.js"), "// 小游戏入口：三端都以根目录的 game.js 为入口\nrequire('./src/main.js');\n", "utf8");

  // game.json：三端都认 deviceOrientation
  const gameJson = { deviceOrientation: config.orientation || "portrait" };
  if (platform === "wechat") gameJson.networkTimeout = { request: 10000 };
  writeFileSync(join(dist, "game.json"), `${JSON.stringify(gameJson, null, 2)}\n`, "utf8");

  if (platform === "wechat") {
    writeFileSync(join(dist, "project.config.json"), `${JSON.stringify({ compileType: "minigame", appid: config.appids?.wechat || "touristappid", projectname: config.name, setting: { es6: true, enhance: true, minified: true, urlCheck: false } }, null, 2)}\n`, "utf8");
  } else if (platform === "douyin") {
    // appid 字段是按微信的习惯写的，抖音官方示例只给了 description 和 setting；导入后以开发者工具里显示的为准
    writeFileSync(join(dist, "project.config.json"), `${JSON.stringify({ description: config.name, appid: config.appids?.douyin || "", setting: { es6: true } }, null, 2)}\n`, "utf8");
  }

  const files = walk(dist).filter((file) => UPLOADABLE.has(extname(file).toLowerCase()) && !/(^|[\\/])\.[^\\/]+([\\/]|$)/.test(file.slice(dist.length + 1)) && !file.endsWith(".map"));
  const sizeOf = (file) => statSync(file).size;
  const total = files.reduce((sum, file) => sum + sizeOf(file), 0);
  // 主包 = 总包减去 subpackages 里声明的目录和文件
  const roots = (Array.isArray(gameJson.subpackages) ? gameJson.subpackages : []).map((item) => String(item?.root ?? "").replace(/\/+$/, "")).filter(Boolean);
  const inSubpackage = (file) => {
    const rel = file.slice(dist.length + 1).replace(/\\/g, "/");
    return roots.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`));
  };
  const main = files.reduce((sum, file) => sum + (inSubpackage(file) ? 0 : sizeOf(file)), 0);
  const over = total > info.totalLimit || main > info.mainLimit;
  overflow = overflow || over;
  rows.push({
    platform: `${info.label}（${platform}）`,
    files: files.length,
    size: `主包 ${(main / 1024).toFixed(1)} KB，合计 ${(total / 1024).toFixed(1)} KB`,
    limit: `主包 ≤ ${(info.mainLimit / MB).toFixed(0)} M，合计 ≤ ${(info.totalLimit / MB).toFixed(0)} M`,
    note: main > info.mainLimit ? "主包超出上限" : total > info.totalLimit ? "合计超出上限" : "ok",
    ide: info.ide,
  });
}

const width = Math.max(...rows.map((row) => row.platform.length));
for (const row of rows) {
  console.log(`${row.platform.padEnd(width)}  ${row.files} 个文件  ${row.size}  ${row.limit}  ${row.note}`);
  console.log(`  ${row.ide}`);
}
if (overflow) {
  console.error("有平台的包体超出上限：把首屏用不到的资源拆进分包（在 game.json 的 subpackages 里声明），或改从网络加载，再重新构建。");
  process.exit(1);
}
