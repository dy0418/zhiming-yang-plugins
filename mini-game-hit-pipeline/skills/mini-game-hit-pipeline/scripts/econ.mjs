// 单位经济与回本测算：按给定的留存、广告、内购和买量成本，算单个新用户的生命周期价值、各天 ROI 和回本天数，
// 再按日新增算稳态收支。所有数字都来自输入；分成比例、eCPM、CPI 由使用者按核验过的平台规则和真实后台数据填写。
// 用法：node econ.mjs <econ.json> [--out 输出前缀] [--json]
import { bullets, fail, fixed, flags, int, loadJson, money as moneyText, pct, reader, table, today, writeText } from "./lib/cli.mjs";
import { fitRetention, retentionSeries } from "./lib/retention.mjs";

const USAGE = "用法：node econ.mjs <econ.json> [--out 输出前缀] [--json]";
const CHECKPOINTS = [0, 1, 3, 7, 14, 30, 60, 90, 180, 365];

const args = flags(process.argv.slice(2), { usage: USAGE, value: ["out"], bool: ["json"] });
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const [file] = args.positionals;
if (!file) fail(["缺少测算 JSON 文件。", USAGE]);
const input = loadJson(file);
const r = reader();
const currency = String(input.currency ?? "¥").trim() || "¥";
// 负数写成 -¥1.23，而不是 ¥-1.23
const cash = (v, digits = 2) => (Number.isFinite(v) ? `${v < 0 ? "-" : ""}${currency}${moneyText(Math.abs(v), digits)}` : "—");
const perUser = (v) => cash(v, 3);

// ---------- 留存 ----------
const curve = fitRetention(input.retention, { warn: r.warn });
if (curve.error) fail([curve.error]);
const horizon = Math.round(r.get(input, "horizon_days", { name: "推演天数", def: 180, min: 7, max: 3650 }));
const series = retentionSeries(curve, horizon);
// ltSeries[day] = 第 0 到第 day 天的留存之和，也就是到第 day 天为止的累计活跃天数
const ltSeries = [1];
for (let day = 1; day <= horizon; day += 1) ltSeries[day] = ltSeries[day - 1] + series[day];
const ltAt = (day) => ltSeries[Math.min(day, horizon)];

// ---------- 广告：每个活跃用户每天的收入 ----------
const fill = r.get(input, "ad_fill_rate", { name: "广告填充率", def: 1, min: 0, max: 1, rate: true });
const adShare = r.get(input, "ad_dev_share", { name: "广告开发者分成比例", def: 1, min: 0, max: 1, rate: true, note: "未提供广告开发者分成比例，按 eCPM 就是到手收入计算；实际要先乘分成比例，见 platform-facts.md" });
const ads = [];
for (const raw of Array.isArray(input.ads) ? input.ads : []) {
  const name = String(raw.type ?? raw.name ?? "未命名广告位").trim();
  const views = r.need(raw, "views_per_dau", { name: `${name} · 每个活跃用户每天观看次数`, min: 0, max: 200 });
  const viewsDay0 = r.get(raw, "views_day0", { name: `${name} · 新增当天的观看次数`, def: views, min: 0, max: 200, note: `「${name}」没有单独给新增当天的观看次数，按和之后每天一样（${fixed(views, 2)} 次）计算` });
  const ecpm = r.need(raw, "ecpm", { name: `${name} · 千次展示收入 eCPM`, min: 0 });
  ads.push({
    name,
    day0: (viewsDay0 * ecpm * fill * adShare) / 1000,
    later: (views * ecpm * fill * adShare) / 1000,
    basis: `${fixed(viewsDay0, 2)} / ${fixed(views, 2)} 次 × ${cash(ecpm)} ÷ 1000${fill < 1 ? ` × 填充率 ${pct(fill, 0)}` : ""}${adShare < 1 ? ` × 分成 ${pct(adShare, 0)}` : ""}`,
  });
}
if (!ads.length && !input.iap) fail(["既没有 ads 也没有 iap，算不出收入。"], "没有收入来源：");
const arpdauDay0 = ads.reduce((sum, ad) => sum + ad.day0, 0);
const arpdauLater = ads.reduce((sum, ad) => sum + ad.later, 0);
const arpdau = (age) => (age === 0 ? arpdauDay0 : arpdauLater);

// ---------- 内购：按每个新用户计的累计付费，随留存逐步实现 ----------
let iapTotal = 0;
let iapRealizeDays = 30;
let iapBasis = "未计入";
if (input.iap && typeof input.iap === "object") {
  const payers = r.need(input.iap, "payers_per_1000_new", { name: "内购 · 每千个新用户中的付费人数", min: 0, max: 1000 });
  const arppu = r.need(input.iap, "arppu", { name: "内购 · 每个付费用户的累计付费", min: 0 });
    const share = r.get(input.iap, "dev_share", { name: "内购开发者分成比例", def: 1, min: 0, max: 1, rate: true, note: "未提供内购开发者分成比例，按流水就是到手收入计算" });
  iapRealizeDays = Math.round(r.get(input.iap, "realize_days", { name: "内购 · 累计付费的实现天数", def: 30, min: 1, max: horizon }));
  iapTotal = (payers / 1000) * arppu * share;
  iapBasis = `${fixed(payers, 1)} / 1000 人付费 × 人均 ${cash(arppu)}${share < 1 ? ` × 分成 ${pct(share, 0)}` : ""}，按留存曲线在 ${iapRealizeDays} 天内逐步实现`;
}
const iapBase = ltAt(iapRealizeDays);
const iapAt = (day) => (iapBase > 0 ? iapTotal * Math.min(1, ltAt(day) / iapBase) : 0);

// ---------- 买量成本与广告金 ----------
const cpiRaw = input.ua?.cpi ?? input.cpi;
if (cpiRaw === undefined || cpiRaw === "" || cpiRaw === null) fail(["缺少买量成本 ua.cpi（可以写成 [低, 高]）"]);
const cpiList = Array.isArray(cpiRaw) ? cpiRaw : [cpiRaw, cpiRaw];
const cpis = cpiList.map((value, index) => r.need({ cpi: value }, "cpi", { name: `单用户获取成本 CPI（${index ? "高" : "低"}档）`, min: 0.0001 }));
const creditRate = r.get(input.ad_credit, "rate", { name: "广告金比例", def: 0, min: 0, max: 1, rate: true });
const creditDays = Math.round(r.get(input.ad_credit, "days", { name: "广告金覆盖天数", def: 30, min: 0, max: horizon }));

// ---------- 逐日累计 ----------
const cumAds = [arpdau(0)];
const cumCredit = [arpdau(0) * creditRate];
for (let day = 1; day <= horizon; day += 1) {
  cumAds[day] = cumAds[day - 1] + series[day] * arpdau(day);
  cumCredit[day] = cumCredit[day - 1] + (day <= creditDays ? series[day] * arpdau(day) * creditRate : 0);
}
const ltvAt = (day) => cumAds[day] + iapAt(day);
const firstDayReaching = (threshold, valueAt) => {
  for (let day = 0; day <= horizon; day += 1) if (valueAt(day) >= threshold) return day;
  return null;
};
const payback = cpis.map((cpi) => ({
  cash: firstDayReaching(cpi, ltvAt),
  withCredit: creditRate > 0 ? firstDayReaching(cpi, (day) => ltvAt(day) + cumCredit[day]) : null,
}));

// ---------- 结论 ----------
const targets = input.targets && typeof input.targets === "object" ? input.targets : {};
// 口径：ROI(0) 是新增当天的累计收入 ÷ CPI（常说的「首日 ROI」）；ROI(7) 是第 0 到第 7 天的累计收入 ÷ CPI
const targetD0 = r.get(targets, "roi_d0", { name: "门槛 · 当日 ROI（第 0 天累计）", min: 0 });
const targetD7 = r.get(targets, "roi_d7", { name: "门槛 · 第 7 日累计 ROI", min: 0 });
const targetPayback = r.get(targets, "payback_days", { name: "门槛 · 回本天数", min: 0, max: horizon });
const hasTargets = targetD0 !== undefined || targetD7 !== undefined || targetPayback !== undefined;
const missed = (cpi, index) => {
  const list = [];
  if (targetD0 !== undefined && ltvAt(0) / cpi < targetD0) list.push(`当日 ROI ${pct(ltvAt(0) / cpi)} 低于 ${pct(targetD0)}`);
  if (targetD7 !== undefined && ltvAt(7) / cpi < targetD7) list.push(`第 7 日累计 ROI ${pct(ltvAt(7) / cpi)} 低于 ${pct(targetD7)}`);
  if (targetPayback !== undefined && (payback[index].cash === null || payback[index].cash > targetPayback)) {
    list.push(payback[index].cash === null ? `${horizon} 天内不回本` : `第 ${payback[index].cash} 天才回本，晚于 ${targetPayback} 天`);
  }
  return list;
};
const lowMissed = missed(cpis[0], 0);
const highMissed = missed(cpis[cpis.length - 1], cpis.length - 1);
const verdict = !hasTargets
  ? "没有给 targets 门槛，这次只出数字、不下结论。"
  : !highMissed.length
    ? "按这套假设，两档成本都过线：可以放量，放量后用真实数据替换假设再算一遍。"
    : !lowMissed.length
      ? `按这套假设，只有低成本那一档过线：属于临界，先把 CPI 压到 ${perUser(cpis[0])} 以内或把 LTV 提上去，再谈放量。`
      : "按这套假设，两档成本都不过线：先不要放量，回到留存和变现上找原因。";

// ---------- 稳态 ----------
const installs = r.get(input, "daily_installs", { name: "日新增（买量）", min: 0 });
const steadyLt = ltAt(horizon);
const steadyLtv = ltvAt(horizon);

// ---------- 输出 ----------
const lines = [];
lines.push("# 单位经济与回本测算（脚本生成）", "");
lines.push(`- 生成日期：${today()}；币种：${currency}`);
lines.push("- 口径：以一个新用户为单位，第 0 天是新增当天。LTV(H) 是第 0 到第 H 天累计的到手收入；ROI(H) = LTV(H) ÷ CPI，其中 ROI(0) 就是常说的「首日 ROI」。");
lines.push("- 表里的数字都来自输入的假设，不是预测。分成比例按 `platform-facts.md` 里核验过的现行规则填；eCPM、CPI、留存以自己的后台数据为准。", "");

lines.push("## 一、留存与生命周期", "");
const retentionRows = curve.days.map((day) => [`第 ${day} 天`, pct(series[day])]);
retentionRows.push(["衰减指数 b（越小留存越稳）", fixed(curve.b, 3)]);
retentionRows.push(["生命周期 LT（一个新用户合计活跃多少天）", [7, 14, 30, 90, 180, horizon].filter((day, index, all) => all.indexOf(day) === index).map((day) => `${day} 天内 ${fixed(ltAt(Math.min(day, horizon)), 2)} 天`).join("；")]);
lines.push(table(["指标", "数值"], retentionRows), "");

lines.push("## 二、每个活跃用户每天带来的收入（ARPDAU）", "");
lines.push(table(["来源", "新增当天", "之后每天", "计算口径"], [...ads.map((ad) => [ad.name, perUser(ad.day0), perUser(ad.later), ad.basis]), ...(iapTotal > 0 ? [["内购（按整个生命周期摊到每天）", perUser(iapTotal / steadyLt), perUser(iapTotal / steadyLt), iapBasis]] : []), ["合计", perUser(arpdauDay0 + (iapTotal > 0 ? iapTotal / steadyLt : 0)), perUser(arpdauLater + (iapTotal > 0 ? iapTotal / steadyLt : 0)), ""]]), "");

lines.push("## 三、单个新用户的累计收入与回本", "");
const head = ["天数", "当日留存", "累计广告收入", "累计内购收入", "累计 LTV", ...cpis.map((cpi, index) => `累计 ROI（CPI ${cpis.length > 1 ? (index ? "高" : "低") + "档 " : ""}${perUser(cpi)}）`)];
const rows = CHECKPOINTS.filter((day) => day <= horizon).map((day) => [
  day === 0 ? "第 0 天（新增当天）" : `到第 ${day} 天`,
  pct(series[day]),
  perUser(cumAds[day]),
  perUser(iapAt(day)),
  perUser(ltvAt(day)),
  ...cpis.map((cpi) => pct(ltvAt(day) / cpi)),
]);
lines.push(table(head, rows), "");
lines.push("「到第 7 天」是第 0 到第 7 天的累计；留存是当天还活跃的比例。", "");
lines.push(`满 ${horizon} 天的 LTV 是 ${perUser(steadyLtv)}。`, "");
lines.push("- 回本天数（只算现金）：" + cpis.map((cpi, index) => `CPI ${perUser(cpi)} → ${payback[index].cash === null ? `${horizon} 天内不回本` : `第 ${payback[index].cash} 天`}`).join("；"));
if (creditRate > 0) {
    lines.push(`- 广告金：买量带来的用户前 ${creditDays} 天广告流水的 ${pct(creditRate, 0)} 以广告金返还，折合每个买量用户 ${perUser(cumCredit[horizon])}。广告金只能拿去投放，不是现金收入；把它算进去后的等效回本天数：` + cpis.map((cpi, index) => `CPI ${perUser(cpi)} → ${payback[index].withCredit === null ? `${horizon} 天内不回本` : `第 ${payback[index].withCredit} 天`}`).join("；") + "。");
}
lines.push("");

if (installs !== undefined) {
  lines.push("## 四、按日新增的稳态收支", "");
  lines.push(`稳态指按这个节奏持续买量 ${horizon} 天之后，日活不再随时间变化。`, "");
  const dau = installs * steadyLt;
  const revenue = installs * steadyLtv;
  lines.push(
    table(
      ["项", "数值", "算法"],
      [
        ["日新增（买量）", `${int(installs)} 人`, "输入"],
        ["日买量花费", cpis.map((cpi) => cash(installs * cpi, 0)).join(" – "), "日新增 × CPI"],
        ["稳态日活", int(dau), `日新增 × LT(${horizon} 天) = ${int(installs)} × ${fixed(steadyLt, 2)}`],
        ["稳态日收入", cash(revenue, 0), `日新增 × LTV(${horizon} 天)`],
        ["每日净额", cpis.map((cpi) => cash(revenue - installs * cpi, 0)).join(" – "), "日收入 − 日买量花费（不含人力和服务器）"],
      ],
    ),
    "",
  );
}

lines.push("## 五、结论", "", verdict, "");
if (hasTargets) {
  const notes = [];
  if (highMissed.length) notes.push(`CPI ${perUser(cpis[cpis.length - 1])} 时不过线的原因：${highMissed.join("；")}`);
  if (lowMissed.length) notes.push(`CPI ${perUser(cpis[0])} 时不过线的原因：${lowMissed.join("；")}`);
  if (!lowMissed.length && highMissed.length) notes.push(`CPI ${perUser(cpis[0])} 时三项门槛都过线`);
  lines.push(...bullets(notes), "");
}
if (r.assumptions.length || r.warnings.length) {
  lines.push("## 六、假设与提示", "");
  lines.push(...bullets([...r.assumptions.map((note) => `假设：${note}`), ...r.warnings.map((note) => `提示：${note}`)]), "");
}

const outPrefix = args.value.out || file.replace(/\.[^./\\:]+$/, "");
const written = [writeText(`${outPrefix}.md`, `${lines.join("\n")}\n`)];
if (args.bool.json) {
  const data = {
    generated: today(),
    currency,
    horizon_days: horizon,
    retention: { d1: curve.d1, b: curve.b, lt: Object.fromEntries([7, 14, 30, 90, 180, horizon].filter((day, index, all) => all.indexOf(day) === index && day <= horizon).map((day) => [`d${day}`, ltAt(day)])) },
    arpdau: { day0: arpdauDay0, later: arpdauLater },
    cpi: cpis,
    ltv: Object.fromEntries(CHECKPOINTS.filter((day) => day <= horizon).map((day) => [`d${day}`, ltvAt(day)])),
    roi: cpis.map((cpi) => Object.fromEntries(CHECKPOINTS.filter((day) => day <= horizon).map((day) => [`d${day}`, ltvAt(day) / cpi]))),
    payback_day: payback.map((item) => item.cash),
    ad_credit_per_install: cumCredit[horizon],
    verdict,
  };
  written.push(writeText(`${outPrefix}.json`, `${JSON.stringify(data, null, 2)}\n`));
}
console.log(`LTV(${horizon} 天) ${perUser(steadyLtv)}；` + cpis.map((cpi, index) => `CPI ${perUser(cpi)} 时当日 ROI ${pct(ltvAt(0) / cpi)}、到第 7 天 ${pct(ltvAt(7) / cpi)}，${payback[index].cash === null ? `${horizon} 天内不回本` : `第 ${payback[index].cash} 天回本`}`).join("；"));
console.log(`结论：${verdict}`);
for (const note of r.assumptions) console.log(`假设：${note}`);
for (const note of r.warnings) console.log(`提示：${note}`);
console.log(`已写入：${written.join("、")}`);
