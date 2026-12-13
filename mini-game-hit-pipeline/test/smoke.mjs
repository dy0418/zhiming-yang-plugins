// 自测：把六个脚本各跑一遍，检查产物和关键输出；再用脚手架生成的工程跑一遍它的无头自测、三端构建、预览服务和提审自检。
// 不需要联网，不装任何依赖。运行：node test/smoke.mjs
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = resolve(fileURLToPath(import.meta.url), "..");
const skill = join(here, "..", "skills", "mini-game-hit-pipeline");
const scripts = join(skill, "scripts");
const examples = join(skill, "references", "examples");
const work = mkdtempSync(join(tmpdir(), "mini-game-hit-pipeline-smoke-"));
// 中途出错退出时也要把临时工作区清掉
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
// 模拟一个工作区：脚本以 CLAUDE_PROJECT_DIR 为基准解析相对路径
const ws = join(work, "workspace");
mkdirSync(ws, { recursive: true });
const env = { ...process.env, CLAUDE_PROJECT_DIR: ws };
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const json = (file) => (existsSync(file) ? JSON.parse(read(file)) : null);
const near = (actual, expected, tolerance = 1e-9) => Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;

let passed = 0;
const failures = [];
const check = (label, ok, detail = "") => {
  if (ok) passed += 1;
  else failures.push(`${label}${detail ? `：${detail}` : ""}`);
};
const run = (script, args, options = {}) => {
  const result = spawnSync(process.execPath, [join(scripts, script), ...args], { cwd: ws, env, encoding: "utf8", ...options });
  return { code: result.status, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
};

// ---------- 语法 ----------
for (const name of ["ops.mjs", "econ.mjs", "growth.mjs", "scaffold.mjs", "preflight.mjs", "lib/cli.mjs", "lib/retention.mjs", "lib/template/build.js", "lib/template/dev.js", "lib/template/src/platform.js", "lib/template/src/services.js", "lib/template/src/game.js", "lib/template/src/main.js", "lib/template/test/run.js", "lib/template/web/boot.js", "lib/template/web/web-shim.js"]) {
  const syntax = spawnSync(process.execPath, ["--check", join(scripts, name)], { encoding: "utf8" });
  check(`语法检查通过：${name}`, syntax.status === 0, `${syntax.stderr}`.slice(0, 200));
}

// ---------- econ ----------
const econ = run("econ.mjs", [join(examples, "econ-example.json"), "--out", "econ-smoke", "--json"]);
check("econ 示例：正常退出", econ.code === 0, econ.out);
const econMd = read(join(ws, "econ-smoke.md"));
const econData = json(join(ws, "econ-smoke.json"));
check("econ 示例：稳态收支按日新增 × LT 和 LTV 算", econMd.includes("| 稳态日活 | 189,338 |") && econData && econMd.includes(`日新增 × LT(180 天) = 20,000 × ${econData.retention.lt.d180.toFixed(2)}`) && econMd.includes(`| 稳态日收入 | ¥${Math.round(econData.ltv.d180 * 20000).toLocaleString("en-US")} |`), econMd.split("\n").filter((line) => line.includes("稳态日活") || line.includes("稳态日收入")).join(" / "));
check("econ 示例：新增当天和之后每天的 ARPDAU 分开", econMd.includes("| 激励视频 | ¥0.126 | ¥0.202 |") && econMd.includes("| 合计 | ¥0.153 | ¥0.229 |"), econ.out);
check("econ 示例：累计表里有当日、到第 7 天、到第 180 天", ["第 0 天（新增当天）", "到第 7 天", "到第 180 天"].every((text) => econMd.includes(text)));
check("econ 示例：结论是临界，并写明原因", econMd.includes("只有低成本那一档过线") && econMd.includes("先把 CPI 压到 ¥0.500 以内") && econMd.includes("CPI ¥1.000 时不过线的原因：当日 ROI 15.3% 低于 30.0%") && econMd.includes("CPI ¥0.500 时三项门槛都过线"), econ.out);
check("econ 示例：广告金和现金分开算，折合每个买量用户 0.4 × 到第 30 天的 LTV", econMd.includes("广告金只能拿去投放，不是现金收入") && econMd.includes("折合每个买量用户 ¥0.377") && econData && near(econData.ad_credit_per_install, 0.4 * econData.ltv.d30, 1e-9), econMd.split("\n").filter((line) => line.includes("广告金")).join(" / ").slice(0, 300));
check("econ 示例：稳态收支按日新增 × LT 和 LTV 算", econMd.includes("| 稳态日活 | 189,338 |") && econData && econMd.includes(`日新增 × LT(180 天) = 20,000 × ${econData.retention.lt.d180.toFixed(2)}`), econMd.split("\n").filter((line) => line.includes("稳态日活") || line.includes("稳态日收入")).join(" / "));
check("econ 示例：算出衰减指数和生命周期", econMd.includes("| 0.553 |") && econMd.includes("180 天内 9.47 天"), econMd.slice(0, 500));
// 手算：新增当天 2.0 × 70 ÷ 1000 × 0.9 + 1.2 × 25 ÷1000 × 0.9 = 0.153；留存之和到第 7 天是 1.5316，之后每天 0.2286
check("econ 示例：JSON 里当日 ROI 与手算一致（0.153 ÷ 0.5 和 ÷ 1.0）", econData && near(econData.roi[0].d0, 0.306) && near(econData.roi[1].d0, 0.153), JSON.stringify(econData?.roi?.map((item) => item.d0)));
check("econ 示例：到第 7 天的 ROI 与手算一致（1.006 和 0.503）", econData && near(econData.roi[0].d7, 1.006, 1e-3) && near(econData.roi[1].d7, 0.503, 1e-3), JSON.stringify(econData?.roi?.map((item) => item.d7)));
check("econ 示例：回本天数是第 7 天和第 35 天", econData && econData.payback_day[0] === 7 && econData.payback_day[1] === 35, JSON.stringify(econData?.payback_day));
check("econ 示例：留存到第 7 天的累计活跃天数与手算一致", econData && near(econData.retention.lt.d7, 2.5316, 2e-3), JSON.stringify(econData?.retention?.lt));

const writeJson = (name, data) => {
  const file = join(ws, name);
  writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
  return file;
};
const base = JSON.parse(read(join(examples, "econ-example.json")));
const noD1 = run("econ.mjs", [writeJson("no-d1.json", { ...base, retention: { d3: 0.2, d7: 0.1 }, ua: { cpi: 1 } })]);
check("econ：没有 d1 时报错并退出 1", noD1.code === 1 && noD1.out.includes("需要 d1"), noD1.out);
const onlyD1 = run("econ.mjs", [writeJson("only-d1.json", { ...base, retention: { d1: 0.4 }, ads: base.ads, ua: { cpi: 1 } })]);
check("econ：只有 d1 时报错并退出 1", onlyD1.code === 1 && onlyD1.out.includes("至少还需要一个"), onlyD1.out);
const noCpi = run("econ.mjs", [writeJson("no-cpi.json", { ...base, ua: undefined })]);
check("econ：没有 CPI 时报错并退出 1", noCpi.code === 1 && noCpi.out.includes("ua.cpi"), noCpi.out);
const percent = run("econ.mjs", [writeJson("percent.json", { ...base, retention: { d1: 40, d7: 14 }, targets: undefined }), "--out", "percent-out", "--json"]);
const percentData = json(join(ws, "percent-out.json"));
check("econ：留存写成 40、14 时按百分比理解并说明", percent.code === 0 && percentData && near(percentData.retention.d1, 0.4) && percent.out.includes("按 40% 理解") && percent.out.includes("按 14% 理解"), percent.out);
const iap = run("econ.mjs", [
  writeJson("iap.json", { ...base, iap: { payers_per_1000_new: 20, arppu: 30, dev_share: 0.6, realize_days: 30 }, ads: [], ad_credit: { rate: 0, days: 30 } }),
  "--out",
  "iap",
  "--json",
]);
const iapData = json(join(ws, "iap.json"));
check("econ：只有内购时按留存曲线摊开，满 180 天等于 20 ÷ 1000 × 30 × 0.6", iap.code === 0 && iapData && near(iapData.ltv.d180, 0.36), `${iap.out} | ${iapData && iapData.ltv.d180}`);
const flat = run("econ.mjs", [writeJson("flat.json", { ...base, retention: { d1: 0.2, d3: 0.3 }, targets: undefined }), "--out", "flat"]);
check("econ：后续留存高于次日留存时提示，并按不衰减处理", flat.code === 0 && flat.out.includes("后续留存高于次日留存"), flat.out);
const noTarget = run("econ.mjs", [writeJson("no-target.json", { ...base, targets: undefined, daily_installs: undefined }), "--out", "no-target"]);
check("econ：没给门槛时只出数字不下结论，也不出稳态收支", noTarget.code === 0 && read(join(ws, "no-target.md")).includes("没有给 targets 门槛") && !read(join(ws, "no-target.md")).includes("稳态收支"), noTarget.out);
const fillPercent = run("econ.mjs", [writeJson("fill-percent.json", { ...base, ad_fill_rate: 90 }), "--out", "fill-percent", "--json"]);
const fillPercentData = json(join(ws, "fill-percent.json"));
check("econ：填充率写成 90 时按 90% 理解，结果和写 0.9 一样", fillPercentData && econData && near(fillPercentData.ltv.d180, econData.ltv.d180) && fillPercent.out.includes("按 90.0% 理解"), fillPercent.out);

// ---------- growth ----------
const growth = run("growth.mjs", [join(examples, "growth-example.json"), "--out", "growth-smoke", "--json"]);
check("growth 示例：正常退出", growth.code === 0, growth.out);
const growthMd = read(join(ws, "growth-smoke.md"));
const growthData = json(join(ws, "growth-smoke.json"));
check("growth 示例：第 247 天达到一千万日活", growthMd.includes("第 247 天日活首次达到 1000.0 万"), growth.out);
// 手算累计买量花费：前九段各 7 天，最后一档 184 天 × 110 万
check("growth 示例：累计买量花费与手算一致（222,175,000）", growthData && growthData.spend_to_reach === 222175000, String(growthData?.spend_to_reach));
// 手算：第 1 天新增 =（40000 ÷ 0.8 + 3000）÷（1 − 0.05）
check("growth 示例：第 1 天的新增与手算一致（55,789）", growthData && growthData.daily[0].new_users > 55789 && growthData.daily[0].new_users < 55790, String(growthData?.daily?.[0]?.new_users));
check("growth 示例：守住目标的三个数", growthMd.includes("| 777,673 人 |") && growthMd.includes("| ¥876,466 |") && growthMd.includes("| ¥2,286,000 |"), growthMd.split("\n").filter((line) => line.includes("777,673") || line.includes("876,466")).join(" / "));
// 手算：一千万 × 10% 同时在线 × 30 个请求 ÷ 300 秒；每天一千万 × 1.5 × 30
check("growth 示例：容量量级与手算一致（每秒 10 万请求，每天 4.5 亿）", growthData && growthData.capacity.peak_qps === 100000 && growthData.capacity.daily_requests === 450000000, JSON.stringify(growthData?.capacity));
check("growth 示例：负数金额的负号在币种前面", growthMd.includes("| ¥40,000 | -¥31,464 | -¥31,464 |"), growthMd.split("\n").filter((line) => /^\| 1 \|/.test(line)).join(" / "));
check("growth 示例：写出现金最紧的一天", growthMd.includes("现金最紧的是第 75 天"), growth.out);
const never = run("growth.mjs", [writeJson("never.json", { ...JSON.parse(read(join(examples, "growth-example.json"))), budget: 20000 }), "--out", "never"]);
const neverMd = read(join(ws, "never.md"));
check("growth：预算太小达不到目标时如实说，并给出最高值", never.code === 0 && neverMd.includes("365 天内达不到") && /最高是第 \d+ 天的 [\d,]+，差 \d+\.\d%/.test(neverMd), never.out);
const drift = run("growth.mjs", [writeJson("drift.json", { ...JSON.parse(read(join(examples, "growth-example.json"))), budget: [{ from_day: 1, daily: 10000 }, { from_day: 8, daily: 100000 }], viral_coef: 0.5 }), "--out", "drift"]);
const driftMd = read(join(ws, "drift.md"));
check("growth：预算一周涨十倍和裂变系数偏高时给出提示", drift.code === 0 && driftMd.includes("预算爬坡偏猛") && drift.out.includes("裂变系数 0.50 偏高"), drift.out);
const badBudget = run("growth.mjs", [writeJson("bad-budget.json", { ...JSON.parse(read(join(examples, "growth-example.json"))), budget: [{ from_day: 1, daily: "abc" }] })]);
check("growth：预算不是数字时报错并退出 1", badBudget.code === 1 && badBudget.out.includes("budget"), badBudget.out);

// ---------- scaffold ----------
const scaffold = run("scaffold.mjs", ["mini-games/dodge-block", "--name", "方块闪避", "--appid-wx", "wx1234567890abcdef", "--ad-wx-rewarded", "adunit-wx-1", "--ad-tt-interstitial", "adunit-tt-2"]);
const project = join(ws, "mini-games", "dodge-block");
check("scaffold：正常退出并生成工程", scaffold.code === 0 && scaffold.out.includes("已生成《方块闪避》"), scaffold.out);
for (const name of ["src/config.js", "src/platform.js", "src/services.js", "src/game.js", "src/main.js", "test/run.js", "build.js", "dev.js", "web/index.html", "web/boot.js", "web/web-shim.js", "README.md"]) check(`scaffold：生成了 ${name}`, existsSync(join(project, name)));
const configText = read(join(project, "src", "config.js"));
const configMarker = configText.indexOf("module.exports = ");
const generatedConfig = JSON.parse(configText.slice(configMarker + "module.exports = ".length).replace(/;\s*$/, ""));
check("scaffold：命令行的 appid 和广告位写进了配置", generatedConfig.appids.wechat === "wx1234567890abcdef" && generatedConfig.adUnits.wechat.rewarded === "adunit-wx-1" && generatedConfig.adUnits.douyin.interstitial === "adunit-tt-2" && generatedConfig.adUnits.alipay.rewarded === "", JSON.stringify(generatedConfig.adUnits));
check("scaffold：插屏三局一次、兜底分享页默认关、横竖屏默认竖屏", generatedConfig.interstitialEveryRounds === 3 && generatedConfig.rewardedFallbackShare === false && generatedConfig.orientation === "portrait", JSON.stringify(generatedConfig));
check("scaffold：拒绝覆盖已有工程", run("scaffold.mjs", ["mini-games/dodge-block", "--name", "x"]).code === 1);
check("scaffold：没有游戏名时报错", run("scaffold.mjs", ["mini-games/another"]).code === 1);
check("scaffold：横屏参数生效", run("scaffold.mjs", ["mini-games/wide-one", "--name", "横屏", "--orientation", "landscape"]).code === 0 && read(join(ws, "mini-games", "wide-one", "src", "config.js")).includes('"orientation": "landscape"'));
check("scaffold：不认识的方向参数报错", run("scaffold.mjs", ["mini-games/bad-one", "--name", "x", "--orientation", "diagonal"]).code === 1);
const equal = run("scaffold.mjs", ["mini-games/equal-one", "--name=等号写法", "--orientation=landscape"]);
const equalConfig = read(join(ws, "mini-games", "equal-one", "src", "config.js"));
check("scaffold：参数用等号的写法也可以", equal.code === 0 && equalConfig.includes('"name": "等号写法"') && equalConfig.includes('"orientation": "landscape"'), equal.out);

// ---------- 生成的工程：无头自测、构建 ----------
const headless = spawnSync(process.execPath, [join(project, "test", "run.js")], { cwd: project, env, encoding: "utf8" });
const headlessOut = `${headless.stdout ?? ""}${headless.stderr ?? ""}`;
check("生成的工程：无头自测全部通过", headless.status === 0 && /无头自测：\d+ 项通过，0 项失败/.test(headlessOut), headlessOut.slice(0, 600));
const build = spawnSync(process.execPath, [join(project, "build.js")], { cwd: project, env, encoding: "utf8" });
const buildOut = `${build.stdout ?? ""}${build.stderr ?? ""}`;
check("生成的工程：三端构建成功", build.status === 0 && ["微信", "抖音", "支付宝"].every((label) => buildOut.includes(label)), buildOut);
for (const platform of ["wechat", "douyin", "alipay"]) {
  check(`生成的工程：dist/${platform} 有入口和配置`, existsSync(join(project, "dist", platform, "game.js")) && existsSync(join(project, "dist", platform, "game.json")) && existsSync(join(project, "dist", platform, "src", "main.js")));
}
const wechatProject = json(join(project, "dist", "wechat", "project.config.json"));
check("生成的工程：微信的工程配置是小游戏类型并带 appid", wechatProject?.compileType === "minigame" && wechatProject?.appid === "wx1234567890abcdef", JSON.stringify(wechatProject));
check("生成的工程：抖音有工程配置，支付宝不生成", existsSync(join(project, "dist", "douyin", "project.config.json")) && !existsSync(join(project, "dist", "alipay", "project.config.json")));
const douyinConfig = read(join(project, "dist", "douyin", "src", "config.js"));
const alipayConfig = read(join(project, "dist", "alipay", "src", "config.js"));
check("生成的工程：每一端只带自己的配置，不带其它端的 appid 和广告位", !douyinConfig.includes("wx1234567890abcdef") && !douyinConfig.includes("adunit-wx-1") && douyinConfig.includes("adunit-tt-2") && !alipayConfig.includes("adunit-wx-1") && !alipayConfig.includes("adunit-tt-2") && alipayConfig.includes('"platform": "alipay"'));
check("生成的工程：game.json 的方向和配置一致", json(join(project, "dist", "wechat", "game.json"))?.deviceOrientation === "portrait");
const single = spawnSync(process.execPath, [join(project, "build.js"), "--platform", "alipay"], { cwd: project, env, encoding: "utf8" });
check("生成的工程：只构建一端时其余两端的产物还在", single.status === 0 && existsSync(join(project, "dist", "wechat", "game.js")) && existsSync(join(project, "dist", "douyin", "game.js")), `${single.stdout}${single.stderr}`);

// ---------- 生成的工程：包体超限时构建报错 ----------
mkdirSync(join(project, "src", "assets"), { recursive: true });
writeFileSync(join(project, "src", "assets", "pad.bin"), Buffer.alloc(4 * 1024 * 1024 + 200 * 1024));
const overflow = spawnSync(process.execPath, [join(project, "build.js")], { cwd: project, env, encoding: "utf8" });
check("生成的工程：主包超过 4 M 时构建报错退出，并指出是主包超限", overflow.status === 1 && `${overflow.stdout}${overflow.stderr}`.includes("有平台的包体超出上限") && `${overflow.stdout}`.includes("主包超出上限"), `${overflow.stdout}${overflow.stderr}`.slice(0, 400));
rmSync(join(project, "src", "assets"), { recursive: true, force: true });
check("生成的工程：去掉大文件后重新构建成功", spawnSync(process.execPath, [join(project, "build.js")], { cwd: project, env, encoding: "utf8" }).status === 0);

// ---------- 生成的工程：预览服务 ----------
async function preview() {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [join(project, "dev.js"), "--port", String(port)], { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stderr.on("data", (chunk) => (log += chunk));
  const base = await new Promise((ok, fail) => {
    let buffer = "";
    const timer = setTimeout(() => fail(new Error(`预览服务 10 秒内没有启动：${log}${buffer}`)), 10000);
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const match = buffer.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        ok(`http://127.0.0.1:${match[1]}`);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`预览服务提前退出（${code}）：${log}${buffer}`));
    });
  });
  try {
    const get = async (path) => {
      const response = await fetch(base + path);
      return { status: response.status, text: await response.text() };
    };
    const index = await get("/?challenger=88");
    check("预览：首页返回 200 并带游戏名", index.status === 200 && index.text.includes("本地预览：方块闪避"), `${index.status} ${index.text.slice(0, 120)}`);
    check("预览：模块地址没有重复的扩展名", index.text.includes('src="/__mg__/main.js"') && index.text.includes('src="/__mg__/config.js"') && !index.text.includes(".js.js"), index.text.split("\n").filter((line) => line.includes("__mg__/")).join(" / "));
    for (const name of ["config", "platform", "services", "game", "main"]) {
      const module = await get(`/__mg__/${name}.js`);
      check(`预览：模块 ${name} 被包成加载器能执行的写法`, module.status === 200 && module.text.startsWith(`__mg.define("${name}.js", function (module, exports, require, __filename, __dirname) {`), `${module.status} ${module.text.slice(0, 80)}`);
    }
    const previewConfig = await get("/__mg__/config.js");
    const body = previewConfig.text.match(/module\.exports = (\{[\s\S]*?\});\s*\}\);\s*$/);
    const parsed = body ? JSON.parse(body[1]) : null;
    check("预览：预览配置是 web 平台，不带任何广告位和服务端地址", parsed && parsed.platform === "web" && Object.keys(parsed.adUnits).length === 0 && parsed.apiBase === "" && parsed.rewardedFallbackShare === false, JSON.stringify(parsed));
    check("预览：加载器和不存在的路径", (await get("/__mg__/boot.js")).status === 200 && (await get("/no-such-file")).status === 404);
    return { modules: await Promise.all(["config", "platform", "services"].map((name) => get(`/__mg__/${name}.js`).then((item) => item.text))) };
  } finally {
    child.kill();
  }
}
const previewed = await preview().catch((error) => {
  check("预览服务能启动", false, error.message);
  return null;
});
if (previewed) {
  // 在 Node 里按浏览器加载器的方式把包好的模块跑起来：验证模块包装、依赖解析和 web 宿主这条路径
  const fakeWindow = {};
  new Function("window", read(join(scripts, "lib", "template", "web", "boot.js")))(fakeWindow);
  const loader = fakeWindow.__mg;
  const memory = {};
  globalThis.__MG_WEB_HOST__ = {
    createCanvas: () => ({}),
    getWindowInfo: () => ({ windowWidth: 390, windowHeight: 800 }),
    setStorageSync: (key, data) => (memory[key] = data),
    getStorageSync: (key) => memory[key],
    getLaunchOptionsSync: () => ({ query: {}, scene: 1001 }),
    onTouchStart() {},
    onTouchMove() {},
    onTouchEnd() {},
    onShow() {},
    onHide() {},
    reportEvent() {},
  };
  for (const wrapped of previewed.modules) new Function("__mg", wrapped)(loader);
  const services = loader.require("services.js").createServices();
  services.save.setBest(42);
  check("预览：包好的模块能被加载器执行，并且走的是 web 宿主", services.kind === "web" && services.save.best() === 42 && memory.best === 42 && services.ads.rewardedUnit === "", `${services.kind} / ${services.save.best()}`);
  const platform = loader.require("platform.js");
  const webApi = platform.createApi(platform.detect());
  const unsupported = await webApi.showRewardedVideo("x").then(
    () => "resolved",
    (error) => error.code,
  );
  check("预览：web 宿主里没有广告接口时按不可用降级，不抛错", unsupported === "unsupported", String(unsupported));
  const viaServices = await services.ads.rewarded();
  check("预览：能力封装把「没有接口」翻译成 unavailable", viaServices === "unavailable", String(viaServices));
  const pending = await webApi.showRewardedVideo("").catch((error) => error.code);
  check("预览：没有广告位时拒绝并给出原因代码", pending === "no_ad_unit", String(pending));
  delete globalThis.__MG_WEB_HOST__;
}

// ---------- preflight ----------
const fresh = run("preflight.mjs", ["mini-games/dodge-block", "--out", "fresh-report", "--json"]);
const freshReport = read(join(ws, "fresh-report.md"));
check("preflight：没填 appid 时判为阻断并退出 1", fresh.code === 1 && fresh.out.includes("还没有填抖音的 appid") && fresh.out.includes("还没有填支付宝的 appid"), fresh.out);
check("preflight：报告里有三端总览和退出提示", freshReport.includes("## 总览") && freshReport.includes("先改再提") && freshReport.includes("**有阻断项"), freshReport.slice(0, 400));
const freshData = json(join(ws, "fresh-report.json"));
check("preflight：JSON 可解析并带阻断标记", freshData?.blocked === true && freshData.platforms.length === 3, JSON.stringify(freshData?.blocked));

writeFileSync(join(project, "src", "risky.js"), "// 看起来像浏览器的写法\nconst w = window.innerWidth;\nconst f = eval('1 + 1');\nwx.login({});\nlocalStorage.setItem('a', 1);\n// 注释里的 document 不算：document.title\nconst s = '字符串里的 window 也不算';\nmodule.exports = { w, f };\n", "utf8");
spawnSync(process.execPath, [join(project, "build.js")], { cwd: project, env, encoding: "utf8" });
const risky = run("preflight.mjs", ["mini-games/dodge-block", "--platform", "wechat"]);
check("preflight：扫出 window、eval、localStorage 和绕过适配层的调用", ["eval 或 new Function", "document、window 或 localStorage", "绕过了平台适配层"].every((text) => risky.out.includes(text)), risky.out);
check("preflight：注释和字符串里的 window、document 不算违规", !risky.out.includes("document.title") && (risky.out.match(/\[阻断·代码\]/g) || []).length === 2, risky.out);
rmSync(join(project, "src", "risky.js"), { recursive: true, force: true });

const clean = run("scaffold.mjs", ["mini-games/clean-one", "--name", "干净工程", "--appid-wx", "wx1234567890abcdef", "--appid-tt", "tt1234567890", "--appid-my", "2021003183672360", "--ad-wx-rewarded", "adunit-wx-1", "--ad-wx-interstitial", "adunit-wx-2", "--ad-tt-rewarded", "adunit-tt-1", "--ad-tt-interstitial", "adunit-tt-2", "--ad-my-rewarded", "adunit-my-1", "--ad-my-interstitial", "adunit-my-2"]);
const cleanProject = join(ws, "mini-games", "clean-one");
spawnSync(process.execPath, [join(cleanProject, "build.js")], { cwd: cleanProject, env, encoding: "utf8" });
const ok = run("preflight.mjs", ["mini-games/clean-one"]);
check("preflight：配置齐全的工程没有阻断项并退出 0", clean.code === 0 && ok.code === 0 && !ok.out.includes("[阻断"), ok.out);
check("preflight：模板里登载了健康游戏忠告，不会被误报", !ok.out.includes("健康游戏忠告"), ok.out);
check("preflight：配置齐全时不再提示缺广告位和缺 appid", !ok.out.includes("没有配置激励视频广告位") && !ok.out.includes("没有配置插屏广告位") && !ok.out.includes("appid"), ok.out);
check("preflight：始终提醒真机验收（写在报告里）", read(join(cleanProject, "preflight-report.md")).includes("静态检查覆盖不到的"), read(join(cleanProject, "preflight-report.md")).slice(-400));
mkdirSync(join(cleanProject, "dist", "alipay", "pad"), { recursive: true });
writeFileSync(join(cleanProject, "dist", "alipay", "pad", "big.bin"), Buffer.alloc(4 * 1024 * 1024 + 100 * 1024));
const big = run("preflight.mjs", ["mini-games/clean-one", "--platform", "alipay"]);
check("preflight：主包超限判为阻断", big.code === 1 && big.out.includes("[阻断·包体]"), big.out);
rmSync(join(cleanProject, "dist", "alipay", "pad"), { recursive: true, force: true });
writeFileSync(join(cleanProject, "dist", "alipay", "game.json"), "{ not json", "utf8");
check("preflight：game.json 不是合法 JSON 时判为阻断", run("preflight.mjs", ["mini-games/clean-one", "--platform", "alipay"]).out.includes("game.json 不是合法的 JSON"));
spawnSync(process.execPath, [join(cleanProject, "build.js")], { cwd: cleanProject, env, encoding: "utf8" });
const direct = run("preflight.mjs", [join(cleanProject, "dist", "wechat")]);
check("preflight：直接检查某一端的构建目录，不指定平台时报错", direct.code === 1 && direct.out.includes("--platform"), direct.out);
const directOk = run("preflight.mjs", [join(cleanProject, "dist", "wechat"), "--platform", "wechat"]);
check("preflight：指定平台后可以直接检查构建目录", directOk.code === 0 && !directOk.out.includes("[阻断"), directOk.out);
const missing = run("preflight.mjs", ["mini-games/clean-one", "--platform", "douyin"], { env: { ...env } });
check("preflight：平台名不认识时报错", run("preflight.mjs", ["mini-games/clean-one", "--platform", "qq"]).code === 1);
check("preflight：单独检查抖音也通过", missing.code === 0, missing.out);

// ---------- ops ----------
const root = join(ws, "mini-game-ops");
const game = join(root, "dodge-block");
const empty = run("ops.mjs", ["status", "--root", root]);
check("ops：没有项目时给出新建提示", empty.code === 0 && empty.out.includes("还没有项目"), empty.out);
check("ops：init 建出八个环节目录", run("ops.mjs", ["init", game, "--name", "方块闪避", "--platforms", "wechat,douyin"]).code === 0 && ["01-concept", "02-prototype", "03-build", "04-integrate", "05-launch", "06-test", "07-scale", "08-operate"].every((dir) => existsSync(join(game, dir))));
check("ops：status 指出第一步和过线条件", run("ops.mjs", ["status", game]).out.includes("下一步：立项选品（concept）") && run("ops.mjs", ["status", game]).out.includes("一句话玩法"));
const tooEarly = run("ops.mjs", ["done", game, "concept"]);
check("ops：产物没齐时拒绝标记完成", tooEarly.code === 1 && tooEarly.out.includes("还缺这些文件：concept.md"), tooEarly.out);
writeFileSync(join(game, "01-concept", "concept.md"), "# 立项方案\n", "utf8");
check("ops：产物齐了可以标记完成", run("ops.mjs", ["done", game, "concept"]).out.includes("下一步：原型验证"));
check("ops：允许缺产物标记完成，并留下备注", run("ops.mjs", ["done", game, "prototype", "--allow-missing", "--note", "真机待验"]).code === 0 && run("ops.mjs", ["status", game]).out.includes("真机待验"));
check("ops：reopen 把后面的环节标成需重做", run("ops.mjs", ["reopen", game, "concept"]).out.includes("原型验证") && run("ops.mjs", ["status", game]).out.includes("需重做"));
check("ops：重做完成前面的环节后，后面需重做的环节保持「需重做」，直到它自己被重做", run("ops.mjs", ["done", game, "concept"]).code === 0 && run("ops.mjs", ["status", game]).out.includes("需重做") && run("ops.mjs", ["done", game, "prototype", "--allow-missing", "--note", "重做"]).code === 0 && !run("ops.mjs", ["status", game]).out.includes("需重做"));
check("ops：记录周期阶段", run("ops.mjs", ["lifecycle", game, "testing"]).code === 0 && run("ops.mjs", ["status", game]).out.includes("周期阶段：testing（测试期"));
run("ops.mjs", ["assume", game, "--note", "先只上微信"]);
run("ops.mjs", ["decide", game, "--note", "纯广告变现"]);
const noted = run("ops.mjs", ["status", game]).out;
check("ops：status 列出决策和假设", noted.includes("决策") && noted.includes("纯广告变现") && noted.includes("先只上微信"), noted);
check("ops：记下代码目录", run("ops.mjs", ["code", game, "mini-games/dodge-block"]).code === 0 && run("ops.mjs", ["status", game]).out.includes("代码目录：mini-games/dodge-block"));
check("ops：项目列表显示进度和代码目录", run("ops.mjs", ["status", "--root", root]).out.includes("方块闪避") && run("ops.mjs", ["status", "--root", root]).out.includes("已完成 2/7") && run("ops.mjs", ["status", "--root", root]).out.includes("代码：mini-games/dodge-block"));
check("ops：gate 给出过线条件", run("ops.mjs", ["gate", game, "test"]).out.includes("CPI、留存、首周 ROI 过线"));
check("ops：不认识的环节和阶段报错", run("ops.mjs", ["done", game, "nope"]).code === 1 && run("ops.mjs", ["lifecycle", game, "nope"]).code === 1 && run("ops.mjs", ["nope", game]).code === 1);
check("ops：目录名不合规时报错", run("ops.mjs", ["init", join(root, "Bad Name"), "--name", "x"]).code === 1);
check("ops：重复 init 报错", run("ops.mjs", ["init", game, "--name", "x"]).code === 1);
check("ops：缺产物又没说明原因时仍拒绝", run("ops.mjs", ["done", game, "build"]).code === 1);

// ---------- 参考文件 ----------
for (const name of ["lifecycle.md", "platform-facts.md", "api-matrix.md", "compliance.md", "metrics.md", "scripts-guide.md", "01-concept.md", "02-prototype.md", "03-build.md", "04-integrate.md", "05-launch.md", "06-test.md", "07-scale.md", "08-operate.md"]) {
  check(`参考文件存在且不为空：${name}`, read(join(skill, "references", name)).length > 800);
}
const skillText = read(join(skill, "SKILL.md"));
check("技能说明里有触发描述和全部环节", skillText.includes("description:") && ["立项选品", "原型验证", "多端开发", "能力接入", "提审上架", "冷启动测试", "规模放量", "长线运营"].every((name) => skillText.includes(name)));
// 环节 id、产物名在技能说明、状态脚本和环节手册里要一致
const opsSource = read(join(scripts, "ops.mjs"));
for (const [id, artifact] of [["01-concept", "concept.md"], ["02-prototype", "prototype.md"], ["03-build", "tech-plan.md"], ["04-integrate", "capabilities.md"], ["05-launch", "launch-checklist.md"], ["06-test", "test-plan.md"], ["07-scale", "scale-plan.md"]]) {
  const manual = read(join(skill, "references", `${id}.md`));
  check(`${id} 的产物名和状态脚本一致`, opsSource.includes(`"${artifact}"`) && manual.includes(artifact) && skillText.includes(artifact), artifact);
}
const facts = read(join(skill, "references", "platform-facts.md"));
check("平台事实页带核验日期和三种标注", facts.includes("核验日期：2026-12-13") && ["〔核〕", "〔转〕", "〔未核〕"].every((mark) => facts.includes(mark)));

// ---------- 文档：表格各行的列数要和表头一致（不计反引号里和转义的竖线），没有残留的错别字变体 ----------
const docFiles = ["SKILL.md", ...["01-concept.md", "02-prototype.md", "03-build.md", "04-integrate.md", "05-launch.md", "06-test.md", "07-scale.md", "08-operate.md", "lifecycle.md", "platform-facts.md", "api-matrix.md", "compliance.md", "metrics.md", "scripts-guide.md"].map((name) => join("references", name))];
const columnCount = (line) => {
  let text = line.replace(/`[^`]*`/g, "code").replace(/\\\|/g, "esc");
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").length;
};
// 检查器自己也要能被证明有效：下面三种写法的列数分别是 2、1、2
check("自测本身：列数检查器认得正常行、缺列的行、反引号和转义里的竖线", columnCount("| a | b |") === 2 && columnCount("| a |") === 1 && columnCount("| `x|y` | \\| |") === 2, `${columnCount("| a | b |")} / ${columnCount("| a |")} / ${columnCount("| `x|y` | \\| |")}`);
for (const name of docFiles) {
  const lines = read(join(skill, name)).split(/\r?\n/);
  let fence = false;
  let header = null;
  const bad = [];
  const stray = [];
  lines.forEach((line, index) => {
    if (line.startsWith("```")) {
      fence = !fence;
      return;
    }
    if (fence) return;
    if (line.startsWith("|")) {
      if (header === null) header = columnCount(line);
      else if (columnCount(line) !== header) bad.push(`第 ${index + 1} 行有 ${columnCount(line)} 列，表头 ${header} 列`);
    } else header = null;
    if (/対| also /.test(line)) stray.push(`第 ${index + 1} 行`);
  });
  check(`文档的表格列数一致：${name}`, !bad.length, bad.join("；"));
  check(`文档里没有残留的错别字变体：${name}`, !stray.length, stray.join("；"));
}
// 文件里不该留下写作过程的痕迹或待办标记
for (const name of ["SKILL.md", ...["lifecycle.md", "platform-facts.md", "api-matrix.md", "compliance.md", "metrics.md", "scripts-guide.md"].map((item) => `references/${item}`)]) {
  const text = read(join(skill, name));
  check(`没有残留的写作痕迹：${name}`, !/(^|\n)\s*(Hmm|Wait,|Let me |I need to|I'll )|\bFIXME\b/.test(text) && !text.includes("```js\n"), name);
}

rmSync(work, { recursive: true, force: true });
console.log(`自测：${passed} 项通过，${failures.length} 项失败`);
for (const failure of failures) console.log(`  - ${failure}`);
process.exit(failures.length ? 1 : 0);
