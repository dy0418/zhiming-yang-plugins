// 变异验证：把插件复制到临时目录，每次改坏一处关键代码，跑一遍自测，确认自测会失败。
// 用来证明自测真的在检查这些逻辑，而不是代码对错都通过。运行：node test/mutation.mjs
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const plugin = resolve(fileURLToPath(import.meta.url), "..", "..");
const S = "skills/mini-game-hit-pipeline/scripts/";

/** 每一条：改哪个文件、把 find 换成 replace（find 必须在文件里恰好出现 count 次，否则这条变异无效）、它保护的是什么。 */
const MUTATIONS = [
  { id: "retention-sign", file: `${S}lib/retention.mjs`, find: "let b = -numerator / denominator;", replace: "let b = numerator / denominator;", guards: "留存拟合的符号" },
  { id: "retention-percent", file: `${S}lib/retention.mjs`, find: "if (value > 1) {", replace: "if (value > 1000) {", guards: "留存写成百分数的换算" },
  { id: "econ-day0", file: `${S}econ.mjs`, find: "const cumAds = [arpdau(0)];", replace: "const cumAds = [arpdauLater];", guards: "新增当天的广告收入" },
  { id: "econ-verdict", file: `${S}econ.mjs`, find: ": !lowMissed.length", replace: ": lowMissed.length", guards: "临界这个结论的判断" },
  { id: "econ-iap", file: `${S}econ.mjs`, find: "iapTotal = (payers / 1000) * arppu * share;", replace: "iapTotal = (payers / 100) * arppu * share;", guards: "内购收入的算法" },
  { id: "growth-viral", file: `${S}growth.mjs`, find: "const newUsers = direct / (1 - viral);", replace: "const newUsers = direct * (1 - viral);", guards: "裂变带来的新增" },
  { id: "growth-dau", file: `${S}growth.mjs`, find: "dau += active;", replace: "dau += active * 0.5;", guards: "日活的累加" },
  { id: "growth-qps", file: `${S}growth.mjs`, find: "const peakQps = (peakConcurrent * requestsPerSession) / (sessionMinutes * 60);", replace: "const peakQps = (peakConcurrent * requestsPerSession) / (sessionMinutes * 30);", guards: "高峰每秒请求数" },
  { id: "growth-keep", file: `${S}growth.mjs`, find: "const keepInstalls = target / fullLt;", replace: "const keepInstalls = target / (fullLt * 2);", guards: "守住目标需要的日新增" },
  { id: "growth-worst", file: `${S}growth.mjs`, find: "if (cumulative < worst.cash) worst = { cash: cumulative, day: row.day };", replace: "if (cumulative > worst.cash) worst = { cash: cumulative, day: row.day };", guards: "现金最紧的那一天" },
  { id: "scaffold-throttle", file: `${S}scaffold.mjs`, find: "interstitialEveryRounds: 3,", replace: "interstitialEveryRounds: 2,", guards: "生成的配置里的插屏节流" },
  { id: "scaffold-fallback", file: `${S}scaffold.mjs`, find: "rewardedFallbackShare: false,", replace: "rewardedFallbackShare: true,", guards: "兜底分享页默认关闭" },
  { id: "scaffold-overwrite", file: `${S}scaffold.mjs`, find: 'if (existsSync(join(project, "src", "config.js"))) fail(', replace: "if (false) fail(", guards: "不覆盖已有工程" },
  { id: "preflight-eval", file: `${S}preflight.mjs`, find: "if (/\\beval\\s*\\(/.test(code)", replace: "if (/\\bevalZ\\s*\\(/.test(code)", guards: "自检对 eval 的拦截" },
  { id: "preflight-main-limit", file: `${S}preflight.mjs`, find: 'if (sizes.main > info.mainLimit * MB) add("阻断", "包体"', replace: 'if (sizes.main > info.mainLimit * MB * 2) add("阻断", "包体"', guards: "自检对主包上限的判断" },
  { id: "preflight-appid", file: `${S}preflight.mjs`, find: 'if (!appid) add("阻断", "配置"', replace: 'if (!appid) add("警告", "配置"', guards: "没填 appid 判为阻断" },
  { id: "preflight-notice", file: `${S}preflight.mjs`, find: "plain.includes(mark))) hasNotice = true;", replace: "plain.includes(mark))) hasNotice = false;", guards: "健康游戏忠告的检查" },
  { id: "build-compile-type", file: `${S}lib/template/build.js`, find: 'compileType: "minigame"', replace: 'compileType: "miniprogram"', guards: "微信工程配置的编译类型" },
  { id: "build-overflow", file: `${S}lib/template/build.js`, find: "const over = total > info.totalLimit || main > info.mainLimit;", replace: "const over = false;", guards: "构建时的包体上限检查" },
  { id: "build-platform-config", file: `${S}lib/template/build.js`, find: 'writeFileSync(join(dist, "src", "config.js"), platformConfig(platform), "utf8");', replace: 'writeFileSync(join(dist, "src", "config.js"), platformConfig(platform === "douyin" ? "wechat" : platform), "utf8");', guards: "每一端只带自己的配置" },
  { id: "platform-rewarded-pick", file: `${S}lib/template/src/platform.js`, find: 'const create = pick("createRewardedVideoAd", "createRewardedAd");', replace: 'const create = pick("createRewardedVideoAd");', guards: "支付宝的激励视频接口名" },
  { id: "platform-ended", file: `${S}lib/template/src/platform.js`, find: "{ ended: !res || res.isEnded !== false }", replace: "{ ended: true }", guards: "按 isEnded 判断是否看完" },
  { id: "platform-fallback-param", file: `${S}lib/template/src/platform.js`, find: 'if (kind === "wechat" && options && options.disableFallbackSharePage) params.disableFallbackSharePage = true;', replace: "if (false) params.disableFallbackSharePage = true;", guards: "把关闭兜底分享页的参数传给微信" },
  { id: "platform-detect", file: `${S}lib/template/src/platform.js`, find: 'return { kind: "douyin", host: tt };', replace: 'return { kind: "wechat", host: tt };', guards: "识别抖音运行环境" },
  { id: "services-throttle", file: `${S}lib/template/src/services.js`, find: "if (roundsSinceInterstitial < config.interstitialEveryRounds) return Promise.resolve(\"skipped\");", replace: "if (roundsSinceInterstitial <= config.interstitialEveryRounds) return Promise.resolve(\"skipped\");", guards: "插屏按局数节流" },
  { id: "services-ended", file: `${S}lib/template/src/services.js`, find: 'return res.ended ? "rewarded" : "skipped";', replace: 'return "rewarded";', guards: "没看完广告不给奖励" },
  { id: "services-share-query", file: `${S}lib/template/src/services.js`, find: "`challenger=${score}`", replace: "`from=${score}`", guards: "分享卡片带回挑战分数" },
  { id: "main-revive-gate", file: `${S}lib/template/src/main.js`, find: 'if (result === "rewarded") {', replace: 'if (result !== "failed") {', guards: "只有看完广告才复活" },
  { id: "main-pause", file: `${S}lib/template/src/main.js`, find: 'if (ui.screen === "playing") ui.screen = "paused";', replace: 'if (ui.screen === "playing") ui.screen = "ready";', guards: "切后台自动暂停" },
  { id: "game-dt-clamp", file: `${S}lib/template/src/game.js`, find: "dt = Math.min(dt, 0.05);", replace: "dt = Math.max(dt, 0.05);", guards: "一次补进来的时间有上限" },
  { id: "dev-module-name", file: `${S}lib/template/dev.js`, find: '.map((name) => name.replace(/\\.js$/, ""))', replace: ".map((name) => name)", guards: "预览页的模块地址" },
  { id: "dev-leak-ads", file: `${S}lib/template/dev.js`, find: "adUnits: {},", replace: "adUnits: config.adUnits,", guards: "预览配置不带广告位" },
  { id: "ops-done-guard", file: `${S}ops.mjs`, find: 'if (missing.length && !args.bool["allow-missing"]) {', replace: "if (missing.length && false) {", guards: "产物没齐时拒绝标记完成" },
  { id: "ops-stale", file: `${S}ops.mjs`, find: 'state: "stale", at: now() };', replace: 'state: "done", at: now() };', guards: "重开环节后把后面的环节标成需重做" },
  { id: "ops-slug", file: `${S}ops.mjs`, find: "if (!SLUG_PATTERN.test(slug)) fail(", replace: "if (false) fail(", guards: "项目目录名的限制" },
  { id: "cli-rate", file: `${S}lib/cli.mjs`, find: "if (rate && Math.abs(value) > 1 && max <= 1) {", replace: "if (rate && Math.abs(value) > 100 && max <= 1) {", guards: "比例写成百分数的换算" },
  { id: "cli-equal-flag", file: `${S}lib/cli.mjs`, find: 'const eq = body.indexOf("=");', replace: "const eq = -1;", guards: "等号写法的命令行参数" },
  { id: "cli-inline-flag", file: `${S}lib/cli.mjs`, find: "const inline = eq > 0 ? body.slice(eq + 1) : undefined;", replace: 'const inline = eq > 0 ? body.slice(eq + 1) : "";', guards: "不带等号的参数从下一个词取值" },
];

const work = mkdtempSync(join(tmpdir(), "mini-game-hit-pipeline-mutation-"));
const results = [];
// 中途出错退出时也要把临时工作区清掉
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

function runOne(mutation) {
  const dir = join(work, mutation.id);
  cpSync(join(plugin, "skills"), join(dir, "skills"), { recursive: true });
  cpSync(join(plugin, "test"), join(dir, "test"), { recursive: true });
  const file = join(dir, mutation.file);
  const before = readFileSync(file, "utf8");
  const occurrences = before.split(mutation.find).length - 1;
  const expected = mutation.count ?? 1;
  if (occurrences !== expected) return { ...mutation, state: "invalid", detail: `要改的代码在文件里出现了 ${occurrences} 次，预期 ${expected} 次` };
  writeFileSync(file, before.split(mutation.find).join(mutation.replace), "utf8");
  return new Promise((ok) => {
    const child = spawn(process.execPath, [join(dir, "test", "smoke.mjs")], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    const timer = setTimeout(() => {
      child.kill();
      ok({ ...mutation, state: "invalid", detail: "自测 5 分钟内没有跑完" });
    }, 300000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      const summary = out.split(/\r?\n/).find((line) => line.startsWith("自测：")) ?? "";
      const first = out.split(/\r?\n/).find((line) => line.startsWith("  - ")) ?? "";
      ok(code === 0 ? { ...mutation, state: "survived", detail: summary } : { ...mutation, state: "caught", detail: `${summary}；${first.slice(0, 90)}` });
    });
  });
}

// 一次跑三个；命令行里给了变异 id 时只跑这几条
const only = new Set(process.argv.slice(2));
const queue = MUTATIONS.filter((item) => !only.size || only.has(item.id));
const workers = Array.from({ length: 3 }, async () => {
  while (queue.length) {
    const mutation = queue.shift();
    results.push(await runOne(mutation));
    const last = results[results.length - 1];
    console.log(`${last.state.padEnd(8)} ${last.id}  (${last.guards})`);
  }
});
await Promise.all(workers);

const caught = results.filter((item) => item.state === "caught").length;
const survived = results.filter((item) => item.state === "survived");
const invalid = results.filter((item) => item.state === "invalid");
rmSync(work, { recursive: true, force: true });
if (only.size) for (const id of only) if (!MUTATIONS.some((item) => item.id === id)) invalid.push({ id, guards: "（没有这条变异）", detail: "不认识的变异 id" });
console.log(`变异验证：${results.length} 处改坏，自测抓到 ${caught} 处，漏掉 ${survived.length} 处，无效 ${invalid.length} 处`);
for (const item of survived) console.log(`  漏掉：${item.id}（${item.guards}）${item.detail}`);
for (const item of invalid) console.log(`  无效：${item.id}（${item.guards}）：${item.detail}`);
process.exit(survived.length || invalid.length ? 1 : 0);
