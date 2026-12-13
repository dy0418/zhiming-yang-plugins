// 提审自检：把构建产物交给开发者工具上传之前，检查目录结构、包体大小，以及代码里会在小游戏运行环境出错或被审核打回的写法。
// 这是静态检查，代替不了真机验收。每条规则依据的是哪份官方文档，见 references/platform-facts.md。
// 用法：node preflight.mjs <工程目录> [--platform wechat|douyin|alipay|all] [--out 输出文件] [--json]
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { bullets, fail, flags, table, today, writeText } from "./lib/cli.mjs";

const USAGE = "用法：node preflight.mjs <工程目录> [--platform wechat|douyin|alipay|all] [--out 输出文件] [--json]";
const MB = 1024 * 1024;
const require = createRequire(import.meta.url);
const PLATFORMS = {
  wechat: { label: "微信", mainLimit: 4, totalLimit: 30, projectConfig: "needed" },
  douyin: { label: "抖音", mainLimit: 4, totalLimit: 20, projectConfig: "advised" },
  alipay: { label: "支付宝", mainLimit: 4, totalLimit: 20, projectConfig: "none" },
};
const UPLOADABLE = new Set([".png", ".jpg", ".jpeg", ".gif", ".svg", ".json", ".js", ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".ttf", ".fnt", ".txt", ".bin", ".wasm", ".br", ".plist", ".atlas", ".csv", ".xml", ".mp4", ".heic", ".ico", ".cur"]);
const LEVELS = ["阻断", "警告", "提示"];
const NOTICE_MARKS = ["健康游戏忠告", "合理安排时间"];
const PERSONAL_INFO_CALLS = ["login", "getAuthCode", "getUserInfo", "getPhoneNumber", "getLocation", "chooseImage", "chooseVideo", "getSetting", "setClipboardData", "requestSubscribeMessage"];

const args = flags(process.argv.slice(2), { usage: USAGE, value: ["platform", "out"], bool: ["json"] });
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const [target] = args.positionals;
if (!target) fail(["preflight 后面要跟工程目录（里面有 dist/），或者直接跟某一端的构建目录。", USAGE]);
const wanted = args.value.platform || "all";
if (wanted !== "all" && !PLATFORMS[wanted]) fail([`不认识的平台：${wanted}。可用：${Object.keys(PLATFORMS).join("、")}、all`]);

const root = resolve(target);
if (!existsSync(root)) fail([`目录不存在：${root}`]);
// 传进来的可能是工程根目录（里面有 dist/），也可能直接是某一端的构建目录
const single = existsSync(join(root, "game.js")) ? { dir: root, platform: wanted } : null;
if (single && wanted === "all") fail(["这个目录是单独某一端的构建目录，用 --platform 指明它是哪一端。"]);
const platforms = wanted === "all" ? Object.keys(PLATFORMS) : [wanted];
const rootConfigFile = single ? null : join(root, "src", "config.js");
const rootConfig = rootConfigFile && existsSync(rootConfigFile) ? loadModule(rootConfigFile) : null;

function loadModule(file) {
  try {
    return require(file);
  } catch (error) {
    return null;
  }
}
function readJson(file) {
  if (!existsSync(file)) return { state: "missing" };
  try {
    return { state: "ok", data: JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) };
  } catch (error) {
    return { state: "invalid", error: error.message };
  }
}
function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, base, out);
    else out.push(relative(base, full).replace(/\\/g, "/"));
  }
  return out;
}
const isIgnored = (name) => name.split("/").some((part) => part.startsWith(".") || part === "node_modules") || name.endsWith(".map");

// 去掉注释；blankStrings 为真时连字符串内容也去掉，避免把提示文字里的 window. 当成代码
function stripCode(source, blankStrings) {
  let out = "";
  let state = "code";
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    const next = source[index + 1];
    if (state === "code") {
      if (ch === "/" && next === "/") {
        state = "line";
        out += "  ";
        index += 1;
      } else if (ch === "/" && next === "*") {
        state = "block";
        out += "  ";
        index += 1;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        state = ch;
        out += blankStrings ? " " : ch;
      } else out += ch;
    } else if (state === "line") {
      if (ch === "\n") {
        state = "code";
        out += "\n";
      } else out += " ";
    } else if (state === "block") {
      if (ch === "*" && next === "/") {
        state = "code";
        out += "  ";
        index += 1;
      } else out += ch === "\n" ? "\n" : " ";
    } else if (ch === "\\") {
      out += blankStrings ? "  " : ch + (next ?? "");
      index += 1;
    } else if (ch === state) {
      state = "code";
      out += blankStrings ? " " : ch;
    } else out += blankStrings ? (ch === "\n" ? "\n" : " ") : ch;
  }
  return out;
}

function checkPlatform(platform) {
  const info = PLATFORMS[platform];
  const dir = single ? single.dir : join(root, "dist", platform);
  const findings = [];
  const add = (level, tag, text) => findings.push({ level, tag, text });
  const sizes = { files: 0, total: 0, main: 0, subpackages: [] };

  if (!existsSync(dir)) {
    add("阻断", "结构", `没有构建产物 ${dir}。先运行 node build.js --platform ${platform}。`);
    return { findings, sizes };
  }
  const all = walk(dir);
  const files = all.filter((name) => UPLOADABLE.has(extname(name).toLowerCase()) && !isIgnored(name));
  sizes.files = files.length;
  sizes.total = files.reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);

  // ---------- 结构 ----------
  if (!files.includes("game.js")) add("阻断", "结构", "根目录下没有入口文件 game.js。");
  const gameJson = readJson(join(dir, "game.json"));
  if (gameJson.state !== "ok") add("阻断", "结构", gameJson.state === "missing" ? "根目录下没有配置文件 game.json。" : `game.json 不是合法的 JSON：${gameJson.error}`);
  const orientation = gameJson.data?.deviceOrientation;
  if (gameJson.state === "ok" && !["portrait", "landscape", "landscapeLeft", "landscapeRight"].includes(orientation)) add("警告", "结构", `game.json 里的 deviceOrientation 是 ${JSON.stringify(orientation ?? null)}，应该是 portrait 或 landscape。`);
  // 分包：主包 = 总包减去 subpackages 里声明的目录和文件
  const roots = (Array.isArray(gameJson.data?.subpackages) ? gameJson.data.subpackages : []).map((item) => String(item?.root ?? "").replace(/\/+$/, "")).filter(Boolean);
  sizes.subpackages = roots;
  sizes.main = sizes.total - files.reduce((sum, name) => sum + (roots.some((prefix) => name === prefix || name.startsWith(`${prefix}/`)) ? statSync(join(dir, name)).size : 0), 0);

  if (info.projectConfig !== "none") {
    const project = readJson(join(dir, "project.config.json"));
    if (project.state === "missing" && info.projectConfig === "needed") add("警告", "结构", "没有 project.config.json。微信开发者工具靠它识别项目，导入时需要有。");
    else if (project.state === "invalid") add("阻断", "结构", `project.config.json 不是合法的 JSON：${project.error}`);
    else if (project.state === "ok" && platform === "wechat") {
      if (project.data.compileType !== "minigame") add("警告", "结构", `project.config.json 的 compileType 是 ${JSON.stringify(project.data.compileType ?? null)}，小游戏应该是 "minigame"。`);
      const appid = String(project.data.appid ?? "");
      if (!appid || appid === "touristappid") add("阻断", "配置", "project.config.json 里还是测试号（touristappid）或没有 appid，测试号不能上传发布。");
      else if (!/^wx[0-9a-f]{16}$/.test(appid)) add("阻断", "配置", `project.config.json 里的 appid「${appid}」不像微信小游戏的 appid（wx 加 16 位小写字母数字）。`);
    }
  }
  const skipped = all.filter((name) => !files.includes(name));
  if (skipped.length) add("提示", "包体", `这些文件不会被打包上传（类型不在白名单，或者是隐藏文件、source map）：${skipped.slice(0, 8).join("、")}${skipped.length > 8 ? " 等" : ""}。`);

  // ---------- 配置 ----------
  const configFile = join(dir, "src", "config.js");
  const config = existsSync(configFile) ? loadModule(configFile) : null;
  if (!config) add("提示", "配置", "没有读到 src/config.js，跳过了 appid 和广告位检查（不是用本插件脚手架生成的工程，这一项可以忽略）。");
  else {
    const appid = String(config.appid ?? (config.appids && config.appids[platform]) ?? "");
    if (!appid) add("阻断", "配置", `还没有填${info.label}的 appid。`);
    const units = (config.adUnits && (config.adUnits[platform] || config.adUnits)) || {};
    for (const type of ["rewarded", "interstitial"]) {
      if (!units[type]) add("警告", "配置", `没有配置${type === "rewarded" ? "激励视频" : "插屏"}广告位，对应功能会降级为不可用。`);
    }
    if (!config.legal || !config.legal.isbn) add("提示", "合规", "没有填版号（legal.isbn）。有版号的游戏要在开始画面显著位置标明出版号和软著登记号；没有版号的按各平台的备案要求办理。");
    if (!config.legal || !config.legal.softwareCopyright) add("警告", "合规", "没有填软著登记号（legal.softwareCopyright）。有版号的游戏要在开始画面显著位置标明著作权登记号；没有版号的至少要有软著登记号。");
    if (platform === "alipay" && !(config.legal && config.legal.ageRating)) add("警告", "合规", "没有填适龄提示（legal.ageRating）。支付宝要求在游戏开始画面的显著位置标明适龄提示。");
    if (rootConfig && rootConfig.appids) {
      for (const other of Object.keys(PLATFORMS)) {
        if (other === platform) continue;
        const secrets = [rootConfig.appids[other], ...Object.values(rootConfig.adUnits?.[other] || {})].filter(Boolean).map(String);
        for (const secret of secrets) {
          if (files.some((name) => name.endsWith(".js") && readFileSync(join(dir, name), "utf8").includes(secret))) {
            add("警告", "配置", `${info.label}的包里带着 ${PLATFORMS[other].label}的配置（${secret.slice(0, 6)}…），重新构建时只应带本端的配置。`);
            break;
          }
        }
      }
    }
  }

  // ---------- 包体 ----------
  const limitText = `主包不超过 ${info.mainLimit} M，合计不超过 ${info.totalLimit} M`;
  if (sizes.main > info.mainLimit * MB) add("阻断", "包体", `主包 ${(sizes.main / MB).toFixed(2)} M，超过上限。${limitText}。把首屏用不到的资源拆进分包，或改成从网络加载。`);
  if (sizes.total > info.totalLimit * MB) add("阻断", "包体", `合计 ${(sizes.total / MB).toFixed(2)} M，超过上限。${limitText}。`);
  if (sizes.main > info.mainLimit * MB * 0.7 && sizes.main <= info.mainLimit * MB) add("提示", "包体", `主包已到 ${(sizes.main / MB).toFixed(2)} M，超过上限的七成。首包越小启动越快，官方的说法是 4 秒内加载完能少流失约三成玩家。`);

  // ---------- 代码 ----------
  const uses = new Set();
  let hasNotice = false;
  for (const name of files.filter((item) => item.endsWith(".js"))) {
    const source = readFileSync(join(dir, name), "utf8");
    const plain = stripCode(source, false);
    const code = stripCode(source, true);
    const isAdapter = /platform\.js$|adapter/i.test(name);
    if (/\beval\s*\(/.test(code) || /\bnew\s+Function\s*\(/.test(code)) add("阻断", "代码", `${name}：用了 eval 或 new Function。小游戏运行环境出于安全考虑不支持动态执行代码。`);
    if (!isAdapter && /\b(document|window|localStorage|navigator|XMLHttpRequest)\s*[.[\]]/.test(code)) add("阻断", "代码", `${name}：用了 document、window 或 localStorage。小游戏运行环境没有 BOM 和 DOM，真机上会直接报错。`);
    if (!isAdapter) {
      const direct = new Set();
      for (const match of code.matchAll(/\b(wx|tt|my)\.([A-Za-z_$][\w$]*)\s*\(/g)) direct.add(match[1]);
      if (direct.size) add("警告", "代码", `${name}：直接调用了 ${[...direct].join("、")}. 接口，绕过了平台适配层，放到别的端会报错。`);
    }
    for (const match of plain.matchAll(/\brequire\s*\(\s*["']([^"']+)["']/g)) {
      if (!match[1].startsWith(".")) add("警告", "代码", `${name}：require 了 "${match[1]}"，不是相对路径。小游戏不支持直接引用 node_modules，要把代码拷进项目里。`);
    }
    for (const match of plain.matchAll(/\bhttp:\/\/[^\s"'`)]+/g)) add("警告", "代码", `${name}：用了 http 地址 ${match[0].slice(0, 50)}。网络请求和资源地址要用 https。`);
    for (const call of PERSONAL_INFO_CALLS) if (new RegExp(`\\b${call}\\s*[(."]`).test(code)) uses.add(call);
    if (NOTICE_MARKS.every((mark) => plain.includes(mark))) hasNotice = true;
  }
  if (!hasNotice) add("警告", "合规", "代码里没有找到《健康游戏忠告》的全文。各平台都要求在游戏开始画面登载。");
  if (uses.size) add("提示", "合规", `用到了涉及个人信息的接口（${[...uses].join("、")}）。提审时在用户隐私保护指引里逐项声明用途，并确保用户同意后才调用。`);
  const apiBase = config && config.apiBase;
  if (apiBase) add("提示", "配置", `服务端地址是 ${apiBase}。到各平台的开发者后台把它加进服务器域名白名单，否则真机上请求会被拦下。`);
  add("提示", "验收", "静态检查覆盖不到的：广告能否拉到、分享卡片、登录、支付、切后台恢复。上传前在真机上逐项过一遍。");

  findings.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
  return { findings, sizes };
}

// ---------- 跑一遍并输出 ----------
const results = platforms.map((platform) => ({ platform, ...PLATFORMS[platform], dir: single ? single.dir : join(root, "dist", platform), ...checkPlatform(platform) }));
const countOf = (list, level) => list.filter((item) => item.level === level).length;
const blocked = results.some((result) => countOf(result.findings, "阻断") > 0);

const lines = [];
lines.push("# 提审自检（脚本生成）", "");
lines.push(`- 生成日期：${today()}；检查对象：${root}`);
lines.push("- 这是静态检查，只能发现结构和写法上的问题；广告、分享、登录、支付要在真机上验收。");
lines.push("- 规则的依据（包体上限、接口限制、审核要求）见 `references/platform-facts.md`，都带核验日期。", "");
lines.push("## 总览", "");
lines.push(
  table(
    ["平台", "目录", "包体（主包 / 合计）", "上限", "阻断", "警告", "提示", "结论"],
    results.map((result) => [
      `${result.label}（${result.platform}）`,
      result.dir,
      result.sizes.files ? `${(result.sizes.main / 1024).toFixed(1)} KB / ${(result.sizes.total / 1024).toFixed(1)} KB` : "—",
      `${result.mainLimit} M / ${result.totalLimit} M`,
      countOf(result.findings, "阻断"),
      countOf(result.findings, "警告"),
      countOf(result.findings, "提示"),
      !result.sizes.files && countOf(result.findings, "阻断") ? "没有产物" : countOf(result.findings, "阻断") ? "先改再提" : "可以提审",
    ]),
  ),
  "",
);
for (const result of results) {
  lines.push(`## ${result.label}（${result.dir}）`, "");
  if (!result.findings.length) lines.push("没有发现问题。", "");
  for (const level of LEVELS) {
    const items = result.findings.filter((item) => item.level === level);
    if (items.length) lines.push(...bullets(items.map((item) => `[${item.tag}] ${item.text}`)), "");
  }
}
if (blocked) lines.push("**有阻断项：改完重新构建，再跑一遍自检。**", "");

// --out 没写扩展名时补上 .md
const outFile = args.value.out ? (/[.]md$/i.test(args.value.out) ? args.value.out : `${args.value.out}.md`) : join(root, "preflight-report.md");
const written = [writeText(outFile, `${lines.join("\n")}\n`)];
if (args.bool.json) {
  const data = { generated: today(), blocked, platforms: results.map((result) => ({ platform: result.platform, sizes: result.sizes, findings: result.findings })) };
  written.push(writeText(`${outFile.replace(/\.md$/i, "")}.json`, `${JSON.stringify(data, null, 2)}\n`));
}

for (const result of results) {
  console.log(`${result.label}：阻断 ${countOf(result.findings, "阻断")}，警告 ${countOf(result.findings, "警告")}，提示 ${countOf(result.findings, "提示")}`);
  for (const item of result.findings.filter((entry) => entry.level !== "提示")) console.log(`  [${item.level}·${item.tag}] ${item.text}`);
}
console.log(`已写入：${written.join("、")}`);
process.exit(blocked ? 1 : 0);
