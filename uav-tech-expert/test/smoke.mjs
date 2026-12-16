// 自测：把五个脚本各跑一遍，检查产物、关键数值与合规规则。不联网，不装任何依赖。
// 运行：node test/smoke.mjs
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = resolve(fileURLToPath(import.meta.url), "..");
const skill = join(here, "..", "skills", "uav-tech-expert");
const scripts = join(skill, "scripts");
const work = mkdtempSync(join(tmpdir(), "uav-tech-expert-smoke-"));
const root = join(work, "root"); // 测试用的工作区，所有产物都落在这里
mkdirSync(root, { recursive: true }); // spawnSync 的 cwd 必须真实存在，否则 Windows 下报 ENOENT
const importLib = (name) => import(pathToFileURL(join(scripts, "lib", name)).href);

let passed = 0;
const failures = [];
const ok = (cond, label) => {
  if (cond) passed++;
  else failures.push(label);
};
const section = (name) => process.stdout.write(`\n== ${name}\n`);

/** 跑一个脚本，返回 { status, stdout, stderr } */
function run(script, args, opts = {}) {
  const res = spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: "utf8", cwd: root, timeout: 60000, ...opts });
  if (res.error) throw res.error;
  return res;
}
/** 正常退出并把 stdout 给出来 */
function runOk(script, args, label) {
  const res = run(script, args);
  ok(res.status === 0, `${label}: 退出码 ${res.status}（stderr: ${res.stderr.slice(0, 300)}）`);
  return res.stdout;
}
/** 期望非零退出 */
function runFail(script, args, label) {
  const res = run(script, args);
  ok(res.status !== 0, `${label}: 应当失败，实际退出码 ${res.status}`);
  return res;
}
const includes = (text, needle, label) => ok(String(text).includes(needle), `${label}: 输出里没有「${needle}」`);
/** 从 Markdown 行里抓「| 指标 | 数值 |」的数值 */
function valueOf(md, name) {
  const line = md.split("\n").find((l) => l.startsWith(`| ${name}`));
  if (!line) return null;
  const m = line.split("|")[2] ?? "";
  return Number(m.replace(/[^\d.-]/g, ""));
}
const closeTo = (actual, expected, tol, label) => ok(actual !== null && Math.abs(actual - expected) <= Math.abs(expected) * tol, `${label}: 期望约 ${expected}，实际 ${actual}`);

// ---------- 合规纯函数 ----------
section("classifyOf 边界");
const reg = await importLib("calc-reg.mjs");
ok(reg.classifyOf({ emptyKg: 0.249, mtowKg: 0.3, speedKmh: 35, maxHeightM: 30 }).className === "微型", "249g/35km/h/30m = 微型");
ok(reg.classifyOf({ emptyKg: 0.25, mtowKg: 0.3, speedKmh: 35, maxHeightM: 30 }).className !== "微型", "空机 0.25 kg 不满足 <0.25，不能判微型");
ok(reg.classifyOf({ emptyKg: 0.249, mtowKg: 0.3, speedKmh: 45, maxHeightM: 30 }).className === "轻型", "超 40 km/h 降为轻型");
ok(reg.classifyOf({ emptyKg: 0.2, mtowKg: 0.3 }).className === "轻型", "缺速度/高度：微型从严排除，按重量判轻型");
ok(reg.classifyOf({ emptyKg: 0.2, mtowKg: 0.3, speedKmh: 45, maxHeightM: 30 }).className === "轻型", "速度 45 超 40 上限排除微型，判轻型");
ok(reg.classifyOf({ emptyKg: 3.5, mtowKg: 6, speedKmh: 60 }).className === "轻型", "3.5kg/6kg = 轻型");
ok(reg.classifyOf({ emptyKg: 5, mtowKg: 6, speedKmh: 60 }).className === "小型", "空机 5kg 超 4kg 上限，6kg MTOW 判小型（第62条逐级排除）");
ok(reg.classifyOf({ emptyKg: 12, mtowKg: 20, speedKmh: 60 }).className === "小型", "12kg/20kg = 小型");
ok(reg.classifyOf({ emptyKg: 30, mtowKg: 100, speedKmh: 60 }).className === "中型", "MTOW 100 = 中型");
ok(reg.classifyOf({ emptyKg: 300, mtowKg: 620, speedKmh: 130 }).className === "大型", "MTOW 620 = 大型");

section("flightCheck 场景矩阵");
const check = (args) => reg.flightCheck({
  className: args.className, who: args.who ?? "个人", zone: args.zone ?? "适飞空域", purpose: args.purpose ?? "非经营",
  heightM: args.heightM, night: false, bvr: false, agriRoutine: Boolean(args.agriRoutine), surveying: Boolean(args.surveying),
  relay: false, hazmat: false, crowd: Boolean(args.crowd), movingVehicle: false, swarm: false,
});
const flat = (result) => result.rows.map((r) => `${r[0]}｜${r[1]}｜${r[2]}`).join("\n");
const micro = flat(check({ className: "微型" }));
ok(micro.includes("第10条"), "微型也要实名登记（第10条）");
ok(micro.includes("无需提出飞行活动申请"), "微轻小适飞空域免申请");
ok(micro.includes("视距内"), "微型全程视距内");
ok(!micro.includes("运营合格证"), "个人微型不触发运营合格证");
const smallBiz = flat(check({ className: "小型", who: "单位", purpose: "经营", zone: "管制空域" }));
ok(smallBiz.includes("第26条") && smallBiz.includes("前1日12时"), "管制空域单位经营须申请，含时限");
ok(smallBiz.includes("运营合格证"), "单位小型须运营合格证");
ok(smallBiz.includes("执照"), "小型须操控员执照");
ok(smallBiz.includes("投保责任保险"), "经营飞行须责任险");
ok(smallBiz.includes("符合强制性国家标准") && !smallBiz.includes("须取得适航许可"), "小型走强标路径而非适航许可");
const lightCrowd = flat(check({ className: "轻型", crowd: true }));
ok(lightCrowd.includes("免申请除外") && lightCrowd.includes("集会人群"), "适飞空域飞越人群触发除外条款");
ok(lightCrowd.includes("第26条"), "除外情形指向第26条申请");
const medium = flat(check({ className: "中型", who: "单位", zone: "管制空域" }));
ok(medium.includes("适航许可"), "中型须适航许可");
ok(medium.includes("投保责任保险"), "中型非经营也须责任险");
const agri = flat(check({ className: "轻型", agriRoutine: true }));
ok(agri.includes("操作证书"), "农用作业要求操作证书");
ok(agri.includes("无需提出飞行活动申请") || agri.includes("免申请"), "常规农用免申请");
ok(!agri.includes("须取得操控员执照"), "农用轻型不要求执照");
const agriMedium = flat(check({ className: "中型", who: "单位", agriRoutine: true, zone: "适飞空域" }));
ok(agriMedium.includes("无需运营合格证"), "MTOW≤150kg 农用机（中型档）豁免运营合格证（第11条）");
ok(!agriMedium.includes("须取得民用无人驾驶航空器运营合格证"), "中型农用机不触发运营合格证义务");
const agriLarge = flat(check({ className: "大型", agriRoutine: true, who: "单位", zone: "管制空域" }));
ok(agriLarge.includes("适航许可"), "大型农用不豁免适航");
const surveying = flat(check({ className: "轻型", surveying: true }));
ok(surveying.includes("测绘资质"), "测绘活动提示测绘资质（第35条）");

section("timelineOf 时间线");
const tl = reg.timelineOf({ takeoff: "2026-12-20 09:00", mode: "常规" });
const tlText = tl.rows.map((r) => r.join("｜")).join("\n");
ok(tlText.includes("2026-12-19 12:00"), "常规申请截止 = 前1日12时");
ok(tlText.includes("2026-12-19 21:00"), "批复时限 = 前1日21时");
ok(tlText.includes("2026-12-20 08:00"), "起飞确认 = 前1小时");
const urgent = reg.timelineOf({ takeoff: "2026-12-20 09:00", mode: "紧急" });
const urgentText = urgent.rows.map((r) => r.join("｜")).join("\n");
ok(urgentText.includes("2026-12-20 08:30"), "紧急申请 = 前30分钟");
ok(urgentText.includes("2026-12-20 08:50"), "紧急批复 = 前10分钟");
ok(reg.timelineOf({ takeoff: "不是日期", mode: "常规" }) === null, "非法日期返回 null");

// ---------- verify-core 纯函数 ----------
section("verify-core");
const vc = await importLib("verify-core.mjs");
const pageHit = vc.checkPage("<p>最大起飞重量 149.9 公斤</p><script>x()</script>", ["149.9 公斤"]);
ok(pageHit.state === "ok", "checkPage 命中");
const pageMiss = vc.checkPage("<p>其他内容</p>", ["149.9 公斤"]);
ok(pageMiss.state === "missing", "checkPage 缺失");
const openstdRow = "1 GB 42590-2023 民用无人驾驶航空器系统安全要求 强标 现行 2023-05-23 2024-06-01 查看详细";
ok(vc.parseStandardRows(openstdRow)[0]?.status === "现行", "国标行解析");
const openstdOk = vc.checkOpenstd(`<html>${openstdRow}</html>`, [{ no: "GB 42590-2023", name: "民用无人驾驶航空器系统安全要求", status: "现行" }]);
ok(openstdOk.state === "ok", "国标锚点正常");
const openstdChanged = vc.checkOpenstd(`<html>${openstdRow.replace("现行", "被代替")}</html>`, [{ no: "GB 42590-2023", name: "民用无人驾驶航空器系统安全要求", status: "现行" }]);
ok(openstdChanged.state === "changed", "国标状态变化被报出");
const releaseOk = vc.checkRelease({ tag_name: "v1.2", published_at: "2026-01-01" }, "v1.2");
ok(releaseOk.state === "ok", "release 标签一致");
const releaseChanged = vc.checkRelease({ tag_name: "v2.0" }, "v1.2");
ok(releaseChanged.state === "changed", "release 变化被报出");
ok(vc.cnNum("六十二") === 62 && vc.cnNum("十") === 10 && vc.cnNum("一百零三") === 103, "中文条号解析");
const paras = ["第二章 民用无人驾驶航空器及操控员管理", "第一条　民用无人驾驶航空器所有者应当依法进行实名登记。", "本条所称所有者包括单位与个人。", "第二条　违反本条例规定，民用无人驾驶航空器未经实名登记实施飞行活动的，由公安机关责令改正，可以处200元以下的罚款。"];
const articles = vc.segmentArticles(paras);
ok(articles.length === 2 && articles[0].n === 1 && articles[1].n === 2, "段落切成条文（1、2）");
ok(articles[0].text.includes("本条所称所有者"), "条文吸收后续段落");
const law = { articles };
const anchorsOk = vc.checkFlkAnchors(law, [{ article: 1, expect: ["实名登记"] }, { article: 2, expect: ["200元以下的罚款"] }]);
ok(anchorsOk.every((a) => a.state === "ok"), "条文锚点命中");
const anchorsMiss = vc.checkFlkAnchors(law, [{ article: 1, expect: ["不存在的句子"] }, { article: 99, expect: ["x"] }]);
ok(anchorsMiss[0].state === "changed" && anchorsMiss[1].state === "missing", "条文锚点缺短语/缺条文被报出");

// ---------- calc.mjs ----------
section("calc.mjs 分类与合规");
let md = runOk("calc.mjs", ["classify", "--emptyKg", "0.249", "--mtowKg", "0.3", "--speedKmh", "35", "--maxHeightM", "30"], "classify 微型");
includes(md, "「微型」", "classify 结论");
ok(!md.includes("跳过（已命中更轻分类）｜符合"), "无旧版歧义文案");
md = runOk("calc.mjs", ["flightCheck", "--className", "轻型", "--crowd", "1"], "flightCheck 轻型人群");
includes(md, "免申请除外", "flightCheck 除外条款");
includes(md, "第31条", "flightCheck 引条号");
runFail("calc.mjs", ["flightCheck", "--className", "巨型"], "flightCheck 拒绝未知分类");
md = runOk("calc.mjs", ["deadline", "--takeoff", "2026-12-20 09:00"], "deadline 常规");
includes(md, "2026-12-19 12:00", "deadline 申请截止");
md = runOk("calc.mjs", ["deadline", "--takeoff", "2026-12-20 09:00", "--mode", "紧急"], "deadline 紧急");
includes(md, "2026-12-20 08:30", "deadline 紧急申请");

section("calc.mjs 飞行性能");
md = runOk("calc.mjs", ["hover", "--mtowKg", "1.4", "--rotors", "4", "--propDiaM", "0.19", "--batteryWh", "50"], "hover 基准");
{
  const G = 9.81, RHO = 1.225;
  const t = (1.4 * G) / 4;
  const area = (Math.PI * 0.19 * 0.19) / 4;
  const vi = Math.sqrt(t / (2 * RHO * area));
  const expectP = (1.4 * G * vi) / 0.7 / 0.85;
  const expectMin = (50 * 0.8) / expectP * 60;
  closeTo(valueOf(md, "估算悬停电功率"), expectP, 0.01, "hover 功率对公式");
  closeTo(valueOf(md, "估算悬停续航"), expectMin, 0.01, "hover 续航对公式");
}
md = runOk("calc.mjs", ["battery", "--cellsS", "4", "--cellsP", "2", "--cellAh", "2", "--cellWeightG", "145", "--maxCurrentA", "70"], "battery 基准");
ok(valueOf(md, "整包电压") === 14.8, "battery 电压 4S");
closeTo(valueOf(md, "整包能量"), 59.2, 0.01, "battery 能量");
ok(valueOf(md, "最大持续放电") === 100, "battery 放电 100A");
md = runOk("calc.mjs", ["endurance", "--batteryWh", "300", "--powerW", "180"], "endurance 基准");
ok(valueOf(md, "续航") === 80, "endurance 240Wh/180W = 80 分钟");
md = runOk("calc.mjs", ["fwRange", "--weightKg", "6", "--speedMs", "24", "--batteryWh", "800", "--liftDrag", "12", "--vtolPenaltyMin", "3"], "fwRange 基准");
{
  const expectP = (6 * 9.81 * 24) / (12 * 0.65 * 0.85);
  const expectH = (800 * 0.8) / expectP - 3 / 60;
  closeTo(valueOf(md, "巡航航程"), expectH * 24 * 3.6, 0.01, "fwRange 航程对公式");
}
md = runOk("calc.mjs", ["payloadRange", "--emptyKg", "3", "--batteryWh", "240", "--rotors", "4", "--propDiaM", "0.35", "--payloadKg", "1"], "payloadRange 基准");
ok(valueOf(md, "挂载悬停续航") < valueOf(md, "空载悬停续航"), "载重使续航变短");
md = runOk("calc.mjs", ["link", "--freqMhz", "5800", "--eirpDbm", "30", "--rxSensDbm", "-85", "--fadeDb", "15"], "link 基准");
{
  const expectKm = Math.pow(10, (30 + 85 - 15 - 32.44 - 20 * Math.log10(5800)) / 20);
  closeTo(valueOf(md, "理论视距距离"), expectKm, 0.03, "link 距离对 FSPL 公式");
}

section("calc.mjs 作业与商业");
md = runOk("calc.mjs", ["gsd", "--altitudeM", "100", "--focalMm", "24", "--pixelPitchUm", "3.3", "--imgWpx", "5280", "--imgHpx", "3956"], "gsd 基准");
closeTo(valueOf(md, "GSD"), 1.375, 0.01, "gsd = 1.375 cm");
md = runOk("calc.mjs", ["survey", "--in", join(skill, "references", "examples", "survey-example.json")], "survey 示例");
{
  const photos = valueOf(md, "估算照片数") ?? 0;
  ok(photos === 107, `survey 照片数对公式（333333m² ÷ 3133m² 有效足迹 = 107 张，实际 ${photos}）`);
}
ok((valueOf(md, "需要架次") ?? 0) >= 1, "survey 有架次");
md = runOk("calc.mjs", ["agri", "--in", join(skill, "references", "examples", "agri-example.json")], "agri 示例");
closeTo(valueOf(md, "单架次覆盖"), 25, 0.001, "agri 50L/2L每亩=25亩");
closeTo(valueOf(md, "作业效率"), 155.2, 0.01, "agri 每小时亩数对换算公式");
closeTo(valueOf(md, "每天作业量"), 930.9, 0.01, "agri 日作业量 = 每小时 × 6");
md = runOk("calc.mjs", ["patrol", "--routeKm", "40", "--cruiseKmh", "40", "--points", "30", "--enduranceMin", "40"], "patrol 基准");
ok(valueOf(md, "需要架次") === 4, "patrol (60+60)*1.15=138 → 4 架次");
md = runOk("calc.mjs", ["tco", "--priceCny", "45000", "--accessoriesCny", "5000", "--years", "3", "--resaleCny", "6000", "--sortiesPerYear", "300"], "tco 基准");
closeTo(valueOf(md, "每架次成本"), 44000 / 3 / 300, 0.01, "tco 每架次成本");
md = runOk("calc.mjs", ["roi", "--capexCny", "60000", "--annualRevenue", "90000", "--annualCost", "50000"], "roi 基准");
closeTo(valueOf(md, "基准回本"), 18, 0.01, "roi 回本 18 个月");
md = runOk("calc.mjs", ["roi", "--capexCny", "60000", "--annualRevenue", "1000", "--annualCost", "50000"], "roi 不回本口径");
includes(md, "不回本", "roi 给出不回本结论");
md = runOk("calc.mjs", ["fleet", "--sortiesPerDay", "40", "--sortieMin", "6", "--turnaroundMin", "6", "--chargeMin", "12", "--batteriesPerCraft", "4"], "fleet 基准");
ok(valueOf(md, "建议机队") === 2, "fleet 336min/12min=28 架次/机 → 2 台");
runFail("calc.mjs", ["hover", "--mtowKg", "1.4"], "hover 缺参数要报错");

// ---------- products.mjs ----------
section("products.mjs");
md = runOk("products.mjs", ["forms", "--root", root], "forms");
includes(md, "消费级航拍机", "forms 有形态");
md = runOk("products.mjs", ["list", "--form", "agri", "--root", root], "list agri");
includes(md, "dji-agras-t100", "list 有大疆 T100");
includes(md, "xag-p150-ultra-2026", "list 有极飞 P150 Ultra");
md = runOk("products.mjs", ["list", "--evidence", "lead", "--root", root], "list 线索条目");
includes(md, "lead-vtol-mapping", "线索条目在列");
md = runOk("products.mjs", ["show", "ehang-eh216s", "--root", root], "show 亿航");
includes(md, "型号合格证", "show 显示适航信息");
includes(md, "airworthiness", "show 显示来源链接");
md = runOk("products.mjs", ["compare", "dji-agras-t100", "xag-p150-ultra-2026", "--root", root], "compare 两台农业机");
includes(md, "核验清单", "compare 有核验清单");
ok(!md.includes("待核候选"), "已核机型不出待核提示");
md = runOk("products.mjs", ["compare", "dji-agras-t100", "lead-vtol-mapping", "--root", root], "compare 含线索条目");
includes(md, "待核候选", "线索条目触发待核提示");
runFail("products.mjs", ["compare", "dji-agras-t100", "lead-vtol-mapping", "--strict", "--root", root], "compare --strict 拒绝未核条目");
// add 登记一条到工作区登记表并覆盖内置
const addFile = join(work, "add.json");
writeFileSync(addFile, JSON.stringify({ products: [{ id: "dji-agras-t100", name: "大疆 T100（工作区登记）", vendor: "DJI", country: "CN", form: "agri", kind: "aircraft", summary: "登记测试条目。", specs: {}, num: {}, status: "on-sale", evidence: "secondary" }] }));
md = runOk("products.mjs", ["add", addFile, "--replace", "--root", root], "add 覆盖登记");
includes(md, "已登记 1 条", "add 成功");
md = runOk("products.mjs", ["show", "dji-agras-t100", "--root", root], "show 覆盖后的条目");
includes(md, "工作区登记", "工作区条目优先于内置");
runOk("products.mjs", ["check", "--root", root], "check 体检");

// ---------- chain.mjs 全周期 ----------
section("chain.mjs");
const proj = join(root, "uav", "vineyard-spray-pilot");
runOk("chain.mjs", ["init", proj, "--name", "果园植保试点", "--mode", "fly-ops", "--root", root], "init 项目");
runOk("chain.mjs", ["form", proj, "agri", "--root", root], "form 记形态");
runFail("chain.mjs", ["done", proj, "brief", "--root", root], "done 缺产物要拒绝");
writeFileSync(join(proj, "00-brief", "brief.md"), "# brief\n任务：2000 亩果园植保。\n");
runOk("chain.mjs", ["done", proj, "brief", "--root", root], "done brief");
runOk("chain.mjs", ["template", proj, "--form", "agri", "--root", root], "template 覆盖卡");
runFail("chain.mjs", ["done", proj, "design", "--root", root], "design 缺文件要拒绝");
writeFileSync(join(proj, "02-design", "chain.md"), "# 全链路设计\n全外购。\n");
runFail("chain.mjs", ["done", proj, "design", "--root", root], "design 覆盖卡待定要拒绝");
const cardPath = join(proj, "02-design", "chain.json");
const card = JSON.parse(readFileSync(cardPath, "utf8"));
for (const node of Object.keys(card.nodes)) card.nodes[node] = { approach: "buy", decision: "外购整机", owner: "", open: "" };
card.nodes.register = { approach: "na", decision: "", owner: "", open: "整机厂商侧完成登记，运营方核对" };
writeFileSync(cardPath, JSON.stringify(card, null, 2));
md = runOk("chain.mjs", ["cover", cardPath, "--root", root], "cover 全外购卡");
includes(md, "二十环都有结论", "cover 通过");
writeFileSync(join(proj, "01-select", "form.md"), "# form\n选多旋翼农业机。\n");
runOk("chain.mjs", ["done", proj, "select", "--root", root], "done select");
runOk("chain.mjs", ["done", proj, "design", "--root", root], "done design");
runOk("chain.mjs", ["skip", proj, "sim", "--note", "外购整机，不涉及自研仿真", "--root", root], "skip sim");
md = runOk("chain.mjs", ["status", proj, "--root", root], "status");
includes(md, "已跳过", "status 显示跳过");
runOk("chain.mjs", ["reopen", proj, "design", "--root", root], "reopen design");
md = runOk("chain.mjs", ["asks", "reg", "--root", root], "asks reg 段");
includes(md, "R1 分类定级", "asks 列出环");
md = runOk("chain.mjs", ["status", "--root", root], "status 无目录列项目");
includes(md, "果园植保试点", "status 列出项目名");

// ---------- verify.mjs（离线）与 build-docx.mjs ----------
section("verify.mjs 离线 与 build-docx.mjs");
md = runOk("verify.mjs", ["--offline", "--root", root], "verify 离线");
runOk("verify.mjs", ["--list"], "verify --list");
const sampleMd = join(work, "sample.md");
writeFileSync(sampleMd, "# 测试方案\n\n**日期：** 2026-12-14\n\n## 一、结论\n\n选 T100 喷洒 2000 亩。\n\n| 项目 | 数值 |\n|---|---|\n| 架次 | 80 |\n\n> 依据：条例第 11 条。\n\n---\n\n## 二、明细\n\n1. 先核空域\n2. 再排期\n");
const docx = join(work, "sample.docx");
runOk("build-docx.mjs", [sampleMd, docx, "--title", "测试方案"], "build-docx 生成");
ok(existsSync(docx), "docx 存在");
{
  const buf = readFileSync(docx);
  ok(buf.subarray(0, 2).toString("latin1") === "PK", "docx 是 zip");
  // 取 word/document.xml 并做最小 XML 闭合检查
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  let xml = null;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    if (buf.subarray(p + 46, p + 46 + nlen).toString("utf8") === "word/document.xml") {
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
      const data = buf.subarray(start, start + csize);
      xml = (method === 0 ? data : inflateRawSync(data)).toString("utf8");
      break;
    }
    p += 46 + nlen + elen + clen;
  }
  ok(xml !== null, "docx 里有 word/document.xml");
  const stack = [];
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<\/([^\s>]+)|<([^\s/>]+)([^>]*)>/g;
  let m;
  let badXml = "";
  while ((m = re.exec(xml))) {
    if (m[1] !== undefined) {
      const top = stack.pop();
      if (top !== m[1]) { badXml = `</${m[1]}> 对不上 <${top}>`; break; }
    } else if (m[2] !== undefined && !/\/\s*$/.test(m[3])) stack.push(m[2]);
  }
  ok(!badXml && !stack.length, `document.xml 标签闭合（${badXml || (stack.length ? `未闭合 <${stack[0]}>` : "ok")}）`);
  ok(xml.includes("T100") && xml.includes("条例第 11 条"), "docx 含正文与引用");
}

// ---------- 数据一致性 ----------
section("数据一致性");
const chainJson = JSON.parse(readFileSync(join(skill, "data", "chain.json"), "utf8"));
const nodes = chainJson.segments.flatMap((s) => s.nodes);
ok(nodes.length === 20, `链路是 20 环（实际 ${nodes.length}）`);
ok(chainJson.stages.length === 11, "11 个阶段");
const taxonomy = JSON.parse(readFileSync(join(skill, "data", "taxonomy.json"), "utf8"));
const products = JSON.parse(readFileSync(join(skill, "data", "products.json"), "utf8"));
const sources = JSON.parse(readFileSync(join(skill, "data", "sources.json"), "utf8"));
const formIds = new Set(taxonomy.forms.map((f) => f.id));
const kindIds = new Set(Object.keys(taxonomy.kinds));
const sourceIds = new Set(sources.sources.map((s) => s.id));
const badProducts = products.products.filter((p) => !formIds.has(p.form) || !kindIds.has(p.kind) || (p.sourceId && !sourceIds.has(p.sourceId)));
ok(badProducts.length === 0, `产品条目的 form/kind/sourceId 都能对上（问题条目：${badProducts.map((p) => p.id).join("、")}）`);
const verifiedProducts = products.products.filter((p) => p.evidence === "verified");
ok(verifiedProducts.every((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.verified ?? "") && sourceIds.has(p.sourceId ?? "")), "已核条目带核验日期与来源");
const flkSource = sources.sources.find((s) => s.id === "flk-uav-regulation");
ok(flkSource?.anchors?.length >= 20, "条例锚点 ≥20 个条号");
ok(sources.sources.some((s) => s.type === "openstd") && sources.sources.filter((s) => s.type === "manual").length >= 4, "国标与人工来源在列");
// SKILL.md 里引用的参考文件都要存在
const skillText = readFileSync(join(skill, "SKILL.md"), "utf8");
for (const ref of ["reg.md", "chain.md", "process.md", "products.md", "industries.md", "qa.md", "fact-checking.md", "scripts-guide.md"]) {
  ok(existsSync(join(skill, "references", ref)), `references/${ref} 存在`);
}
for (const ref of ["reg.md", "chain.md", "process.md"]) ok(skillText.includes(`references/${ref}`) || skillText.includes(ref.replace(".md", "")), `SKILL.md 提到 ${ref}`);

// ---------- 收尾 ----------
rmSync(work, { recursive: true, force: true, maxRetries: 3 });
process.stdout.write(`\n结果：${passed} 项通过${failures.length ? `，${failures.length} 项失败：\n${failures.map((f) => `  - ${f}`).join("\n")}` : ""}\n`);
process.exit(failures.length ? 1 : 0);
