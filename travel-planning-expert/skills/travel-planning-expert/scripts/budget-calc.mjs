#!/usr/bin/env node
/**
 * 旅行预算计算：按人均预算、天数和目的地档推出档位和各类目额度；或把逐项费用加总、对照预算。
 *
 * 用法：
 *   node budget-calc.mjs plan --budget <人均预算> | --total <全队预算> [--travelers 2] [--days 3] [--nights N] [--rooms N]
 *                              --dest <目的地档代码> [--season normal|peak|off] [--transport <人均大交通>]
 *                              [--style auto|compact|comfort|premium] [--profile city|nature|resort|roadtrip] [--json]
 *   node budget-calc.mjs check --budget <人均预算> | --total <全队预算> [--travelers 2] --items <费用.json>
 *                              [--dest <代码>] [--days N] [--transport <人均大交通>] [--json]
 * 依赖：无（Node.js 18 及以上）。
 */
import { readFileSync } from "node:fs";

const NOTE = "区间为 2026 年 12 月的经验值，只用于判断量级；写进行程的票价和房价须联网核验。";
const RESERVE = 0.08;

// 人均日落地预算的经验区间（元），不含大交通
const TIERS = {
  hot: { name: "境内热门目的地", compact: [350, 600], comfort: [600, 1100], premium: [1100, 2500] },
  normal: { name: "境内常规城市与景区", compact: [250, 450], comfort: [450, 850], premium: [850, 2000] },
  niche: { name: "境内小众县域与乡村", compact: [180, 350], comfort: [350, 650], premium: [650, 1500] },
  "se-asia": { name: "东南亚", compact: [250, 450], comfort: [450, 800], premium: [800, 2000] },
  "hk-mo": { name: "香港、澳门", compact: [600, 1000], comfort: [1000, 1800], premium: [1800, 3500] },
  "jp-kr": { name: "日本、韩国", compact: [600, 1000], comfort: [1000, 1800], premium: [1800, 4000] },
  "s-asia": { name: "南亚", compact: [250, 500], comfort: [500, 900], premium: [900, 2000] },
  "ca-asia": { name: "中亚与高加索", compact: [300, 550], comfort: [550, 1000], premium: [1000, 2200] },
  mena: { name: "西亚与中东", compact: [500, 900], comfort: [900, 1600], premium: [1600, 4000] },
  europe: { name: "欧洲", compact: [700, 1100], comfort: [1100, 2200], premium: [2200, 5000] },
  africa: { name: "非洲", compact: [600, 1100], comfort: [1100, 2500], premium: [2500, 6000] },
  namerica: { name: "美国、加拿大", compact: [900, 1500], comfort: [1500, 2800], premium: [2800, 6000] },
  lamerica: { name: "拉美与加勒比", compact: [600, 1000], comfort: [1000, 1800], premium: [1800, 4000] },
  oceania: { name: "澳大利亚、新西兰", compact: [900, 1500], comfort: [1500, 2600], premium: [2600, 5500] },
};
const SEASONS = {
  normal: { name: "平季", factor: 1 },
  peak: { name: "旺季", factor: 1.5 },
  off: { name: "淡季", factor: 0.8 },
};
const STYLES = { compact: "紧凑", comfort: "舒适", premium: "品质" };
const ORDER = ["compact", "comfort", "premium"];

// 落地预算的类目分配比例（%），按档位
const RATIOS = {
  compact: { lodge: 34, food: 26, activity: 24, local: 10, other: 6 },
  comfort: { lodge: 38, food: 21, activity: 27, local: 8, other: 6 },
  premium: { lodge: 44, food: 16, activity: 30, local: 5, other: 5 },
};
// 按行程类型的调整（百分点），调整后重新归一到 100
const PROFILES = {
  city: { name: "城市型", adjust: { lodge: 0, food: 0, activity: 0, local: 0, other: 0 } },
  nature: { name: "自然山水型", adjust: { lodge: -5, food: -2, activity: 4, local: 3, other: 0 } },
  resort: { name: "度假型", adjust: { lodge: 6, food: 0, activity: -3, local: -4, other: 1 } },
  roadtrip: { name: "自驾环线型", adjust: { lodge: -3, food: -3, activity: -4, local: 10, other: 0 } },
};
const GROUND = [
  ["lodge", "住宿"],
  ["food", "餐饮"],
  ["activity", "门票与体验"],
  ["local", "当地交通"],
  ["other", "其他"],
];
const ALIASES = {
  transport: "transport", 大交通: "transport", 交通: "transport",
  lodge: "lodge", 住宿: "lodge",
  food: "food", 餐饮: "food", 吃: "food",
  activity: "activity", 门票与体验: "activity", 门票: "activity", 体验: "activity",
  local: "local", 当地交通: "local", 市内交通: "local",
  other: "other", 其他: "other",
};
const CATEGORY_NAMES = { transport: "大交通", lodge: "住宿", food: "餐饮", activity: "门票与体验", local: "当地交通", other: "其他" };

const FLAGS = new Set(["json"]);
const problems = [];
const hints = [];

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
      else if (FLAGS.has(a.slice(2))) out[a.slice(2)] = true;
      else out[a.slice(2)] = argv[++i] ?? "";
    } else out._.push(a);
  }
  return out;
}

function num(value, name, { min = 0, integer = false } = {}) {
  const text = String(value ?? "").replace(/[,，\s元人天晚]/g, "");
  if (!text) return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < min || (integer && !Number.isInteger(n))) {
    problems.push(`${name} 要是${integer ? "整数" : "数字"}${min ? `，且不小于 ${min}` : ""}，收到的是「${value}」`);
    return null;
  }
  return n;
}

const fmt = (n) => Math.round(n).toLocaleString("en-US");
const fail = (messages) => {
  console.error("计算失败：");
  console.error(messages.map((m) => `  - ${m}`).join("\n"));
  process.exit(1);
};

function readBudget(args) {
  const travelers = num(args.travelers ?? 2, "--travelers", { min: 1, integer: true });
  if (problems.length) fail(problems);
  const total = num(args.total, "--total");
  const budget = num(args.budget, "--budget");
  let perPerson = budget;
  if (total != null && budget != null) problems.push("--budget 和 --total 只给一个");
  else if (total != null) perPerson = total / travelers;
  else if (budget == null) problems.push("要给 --budget（人均预算）或者 --total（全队预算）");
  if (perPerson != null && perPerson <= 0) problems.push("预算要大于 0");
  if (problems.length) fail(problems);
  return { travelers, perPerson };
}

// 把落地预算按比例分到类目；比例四舍五入后把差值补在最大的一项上，保证合计等于预算
function allocate(ground, ratios) {
  const keys = Object.keys(ratios);
  const values = {};
  let used = 0;
  for (const key of keys) {
    values[key] = Math.round((ground * ratios[key]) / 100);
    used += values[key];
  }
  const biggest = keys.reduce((a, b) => (ratios[a] >= ratios[b] ? a : b));
  values[biggest] += ground - used;
  return values;
}

function ratiosFor(style, profile) {
  const base = RATIOS[style];
  const adjust = PROFILES[profile].adjust;
  const out = {};
  let sum = 0;
  for (const [key] of GROUND) {
    out[key] = Math.max(0, base[key] + (adjust[key] || 0));
    sum += out[key];
  }
  const keys = Object.keys(out);
  let rounded = 0;
  for (const key of keys) {
    out[key] = Math.round((out[key] * 100) / sum);
    rounded += out[key];
  }
  out[keys.reduce((a, b) => (out[a] >= out[b] ? a : b))] += 100 - rounded;
  return out;
}

function seasonRange(tier, style, factor) {
  return [tier[style][0] * factor, tier[style][1] * factor];
}

function plan(args) {
  const { travelers, perPerson } = readBudget(args);
  const days = num(args.days ?? 3, "--days", { min: 1 }) ?? 3;
  const transport = num(args.transport ?? 0, "--transport") ?? 0;
  const style = String(args.style ?? "auto");
  const profile = String(args.profile ?? "city");
  const season = String(args.season ?? "normal");
  const dest = String(args.dest ?? "");
  if (!TIERS[dest]) problems.push(`--dest 要取以下代码之一：${Object.keys(TIERS).join("、")}`);
  if (!SEASONS[season]) problems.push(`--season 要取 ${Object.keys(SEASONS).join("、")} 之一`);
  if (style !== "auto" && !STYLES[style]) problems.push(`--style 要取 auto、${ORDER.join("、")} 之一`);
  if (!PROFILES[profile]) problems.push(`--profile 要取 ${Object.keys(PROFILES).join("、")} 之一`);
  if (problems.length) fail(problems);
  const nights = num(args.nights, "--nights", { min: 0 }) ?? Math.max(0, days - 1);
  const rooms = num(args.rooms, "--rooms", { min: 1, integer: true }) ?? Math.ceil(travelers / 2);

  const tier = TIERS[dest];
  const factor = SEASONS[season].factor;
  const reserve = perPerson * RESERVE;
  const ground = perPerson - transport - reserve;
  if (ground <= 0) {
    fail([
      `人均预算 ${fmt(perPerson)} 元扣掉大交通 ${fmt(transport)} 元和备用金 ${fmt(reserve)} 元后没有余下（大交通占了 ${Math.round((transport / perPerson) * 100)}%）。`,
      "加预算、缩短天数，或者换一个近一些的目的地。",
    ]);
  }
  const perDay = ground / days;

  // 判断落在哪一档
  const limits = ORDER.map((key) => ({ key, range: seasonRange(tier, key, factor) }));
  const budgetAt = (daily) => (daily * days + transport) / (1 - RESERVE);
  let band;
  let verdictStyle = style;
  let line;
  const next = (key) => ORDER[Math.min(ORDER.length - 1, ORDER.indexOf(key) + 1)];
  if (style === "auto") {
    band = perDay < limits[0].range[0] ? "below" : limits.find((l) => perDay <= l.range[1]).key;
    verdictStyle = band === "below" ? "compact" : band;
    const [lo, hi] = seasonRange(tier, verdictStyle, factor);
    if (band === "below") {
      const [floor] = limits[0].range;
      line = `档位判断：低于「紧凑」档的下限 ${fmt(floor)} 元，这个组合走起来会处处加钱。三个调法：人均预算加到约 ${fmt(budgetAt(floor))} 元；天数缩到 ${Math.max(1, Math.floor(ground / floor))} 天；或者换到低一档的目的地。`;
    } else {
      line = `档位判断：落在「${STYLES[band]}」档的经验区间 ${fmt(lo)}–${fmt(hi)} 元之内。`;
      if (band === "premium") line += "预算宽裕，可以住得更好、多请讲解，或者加一项稀缺的体验。";
      else {
        const up = seasonRange(tier, next(band), factor)[0];
        line += `升到「${STYLES[next(band)]}」档，人均总预算约需 ${fmt(budgetAt(up))} 元。`;
        if (band === "comfort") line += `按「紧凑」档的上限排，人均可省约 ${fmt(perPerson - budgetAt(lo))} 元。`;
      }
    }
  } else {
    band = perDay < limits.find((l) => l.key === style).range[0] ? "short" : style;
    const [lo, hi] = seasonRange(tier, style, factor);
    line = `按「${STYLES[style]}」档排：这一档的经验区间是 ${fmt(lo)}–${fmt(hi)} 元。`;
    if (band === "short") {
      const need = budgetAt(lo);
      line += `预算撑不住：人均日预算还差 ${fmt(lo - perDay)} 元，人均总预算还差约 ${fmt(need - perPerson)} 元。下表按这一档的分配比例给出，供对照。`;
      hints.push(`「${STYLES[style]}」档的预算有缺口，要么加预算，要么改用 --style compact 或 comfort。`);
    } else line += "预算撑得住。";
  }

  const ratios = ratiosFor(verdictStyle, profile);
  const values = allocate(ground, ratios);
  const roomNight = nights > 0 && rooms > 0 ? (values.lodge * travelers) / rooms / nights : 0;

  if (!transport) hints.push("没有给 --transport，大交通没有扣除，算出来的日预算偏高。");
  if (season === "peak" && perDay < limits[0].range[0] * 1.2) hints.push("旺季的目的地，预算贴着下限，住宿和机票要早订。");

  const rows = [
    { key: "transport", name: "大交通", per: transport, share: transport / perPerson, note: "按给定的人均大交通" },
    ...GROUND.map(([key, name]) => ({
      key,
      name,
      per: values[key],
      share: ratios[key] / 100,
      note:
        key === "lodge" && roomNight
          ? `${rooms} 间 × ${nights} 晚，约 ${fmt(roomNight)} 元一间一晚`
          : key === "food" || key === "activity" || key === "local"
            ? `日均约 ${fmt(values[key] / days)} 元一人`
            : "",
    })),
    { key: "reserve", name: "备用金", per: reserve, share: RESERVE, note: "人均预算的 8%，不预先分" },
  ];

  const result = {
    travelers,
    perPerson,
    days,
    nights,
    rooms,
    dest,
    season,
    profile,
    style: verdictStyle,
    band,
    transport,
    reserve,
    ground,
    perDay,
    ranges: Object.fromEntries(limits.map((l) => [l.key, l.range.map((v) => Math.round(v))])),
    rows: rows.map((r) => ({ key: r.key, name: r.name, perPerson: Math.round(r.per), group: Math.round(r.per * travelers), share: r.share })),
    ratio: ratios,
  };

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const out = [];
  out.push("## 预算推演", "");
  out.push(
    `**口径**：${travelers} 人 ${days} 天 ${nights} 晚，人均预算 ${fmt(perPerson)} 元（含大交通，不含购物）；目的地档「${tier.name}」，${SEASONS[season].name}，${STYLES[verdictStyle]}档玩法（${PROFILES[profile].name}）。`,
    "",
  );
  out.push(
    transport
      ? `- 扣掉大交通 ${fmt(transport)} 元和备用金 ${fmt(reserve)} 元，人均落地预算 ${fmt(ground)} 元，日均 ${fmt(perDay)} 元。`
      : `- 没有计入大交通；扣掉备用金 ${fmt(reserve)} 元后，人均落地预算 ${fmt(ground)} 元，日均 ${fmt(perDay)} 元。`,
  );
  out.push(`- ${line}`, "");
  out.push("| 类目 | 人均 | 全队 | 占比 | 折算 |", "|---|---:|---:|---:|---|");
  for (const r of rows) out.push(`| ${r.name} | ${fmt(r.per)} | ${fmt(r.per * travelers)} | ${Math.round(r.share * 100)}% | ${r.note} |`);
  out.push(`| 合计 | ${fmt(perPerson)} | ${fmt(perPerson * travelers)} | 100% | |`, "");
  out.push("住宿到其他的占比按落地预算算，大交通和备用金按人均预算算。", "");
  out.push(`> ${NOTE}`);
  console.log(out.join("\n"));
}

function check(args) {
  const { travelers, perPerson } = readBudget(args);
  const source = String(args.items ?? "").trim();
  if (!source) fail(["要给 --items：一个费用 JSON 文件的路径，或者直接是一段 JSON"]);
  let items;
  try {
    items = JSON.parse(/^\[|\{/.test(source) ? source : readFileSync(source, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    fail([`读取或解析费用数据失败：${error.message}`]);
  }
  if (!Array.isArray(items) || !items.length) fail(["费用数据要是一个非空的数组"]);

  const rows = items.map((raw, i) => {
    const item = raw && typeof raw === "object" ? raw : {};
    const category = ALIASES[String(item.category ?? "").trim()];
    if (!category) problems.push(`第 ${i + 1} 项的 category「${item.category}」不认识，取 ${Object.keys(CATEGORY_NAMES).join("、")} 之一`);
    const amount = Number(item.amount);
    if (!Number.isFinite(amount) || amount < 0) problems.push(`第 ${i + 1} 项的 amount「${item.amount}」要是非负数字`);
    const scope = String(item.scope ?? "person").trim();
    if (scope !== "person" && scope !== "group") problems.push(`第 ${i + 1} 项的 scope「${item.scope}」只能是 person 或 group`);
    const rate = item.rate != null ? Number(item.rate) : 1;
    if (!Number.isFinite(rate) || rate <= 0) problems.push(`第 ${i + 1} 项的 rate「${item.rate}」要是正数字`);
    if (problems.length) return null;
    const group = scope === "group" ? amount * rate : amount * rate * travelers;
    return { name: String(item.name ?? `第 ${i + 1} 项`).trim(), category, scope, group, per: group / travelers, note: String(item.note ?? "").trim(), day: item.day };
  });
  if (problems.length) fail(problems);

  const totals = Object.fromEntries(Object.keys(CATEGORY_NAMES).map((key) => [key, 0]));
  for (const row of rows) totals[row.category] += row.per;
  const listed = rows.reduce((n, row) => n + row.per, 0);

  // 推演额度：给了目的地档、天数和大交通时，按舒适档的比例给一组对照
  const profile = String(args.profile ?? "city");
  if (!PROFILES[profile]) problems.push(`--profile 要取 ${Object.keys(PROFILES).join("、")} 之一`);
  let planned = null;
  if (args.dest && TIERS[args.dest]) {
    const days = num(args.days ?? 3, "--days", { min: 1 }) ?? 3;
    const transport = num(args.transport ?? 0, "--transport") ?? 0;
    const reserve = perPerson * RESERVE;
    const ground = perPerson - transport - reserve;
    if (ground > 0) {
      const values = allocate(ground, ratiosFor("comfort", profile));
      planned = { transport, ...values };
    } else hints.push("大交通和备用金已经用完了预算，没法给出推演额度。");
  } else if (args.dest) problems.push(`--dest 要取以下代码之一：${Object.keys(TIERS).join("、")}`);
  if (problems.length) fail(problems);

  const result = {
    travelers,
    perPerson,
    listed: Math.round(listed),
    remaining: Math.round(perPerson - listed),
    used: listed / perPerson,
    categories: Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, { name: CATEGORY_NAMES[key], perPerson: Math.round(value), group: Math.round(value * travelers) }])),
    planned: planned ? Object.fromEntries(Object.entries(planned).map(([key, value]) => [key, Math.round(value)])) : null,
    items: rows.map((row) => ({ name: row.name, category: row.category, perPerson: Math.round(row.per), group: Math.round(row.group), note: row.note })),
  };
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const out = [];
  out.push("## 费用核对", "");
  out.push(`**口径**：${travelers} 人，人均预算 ${fmt(perPerson)} 元（含大交通，不含购物）；已列 ${rows.length} 项费用。`, "");
  const head = planned ? ["类目", "已列人均", "全队", "推演额度（人均）", "差额（人均）"] : ["类目", "已列人均", "全队"];
  out.push(`| ${head.join(" | ")} |`, `|${head.map((_, i) => (i ? "---:" : "---")).join("|")}|`);
  let plannedTotal = 0;
  for (const [key, name] of Object.entries(CATEGORY_NAMES)) {
    const value = totals[key];
    if (!value && !planned?.[key]) continue;
    const cells = [name, fmt(value), fmt(value * travelers)];
    if (planned) {
      plannedTotal += planned[key];
      cells.push(fmt(planned[key]), fmt(value - planned[key]));
    }
    out.push(`| ${cells.join(" | ")} |`);
  }
  const totalCells = ["合计", fmt(listed), fmt(listed * travelers)];
  if (planned) totalCells.push(fmt(plannedTotal), fmt(listed - plannedTotal));
  out.push(`| ${totalCells.join(" | ")} |`, "");
  out.push(`- 已列费用人均 ${fmt(listed)} 元，占人均预算的 ${Math.round((listed / perPerson) * 100)}%，${result.remaining >= 0 ? `还剩 ${fmt(result.remaining)} 元` : `超出 ${fmt(-result.remaining)} 元`}。`);
  if (result.remaining > perPerson * 0.1) out.push("- 没列价的部分还不少，把门票、餐、当地交通补上之后再定稿。");
  else if (result.remaining < 0) out.push("- 已经超了，先砍门票与体验里排位靠后的项目，或者把住宿降半档。");
  if (planned) out.push("- 推演额度按舒适档的城市型比例给出，只用来对照量级。");
  out.push("");
  out.push("| 费用 | 类目 | 人均 | 全队 | 备注 |", "|---|---|---:|---:|---|");
  for (const row of rows) out.push(`| ${row.name} | ${CATEGORY_NAMES[row.category]} | ${fmt(row.per)} | ${fmt(row.group)} | ${row.note} |`);
  out.push("");
  out.push(`> ${NOTE}`);
  console.log(out.join("\n"));
}

const args = parseArgs(process.argv.slice(2));
const command = args._[0];
if (command === "plan") plan(args);
else if (command === "check") check(args);
else {
  console.error("用法：node budget-calc.mjs plan --budget 5000 --travelers 2 --days 5 --dest hot [--season peak] [--transport 1200]");
  console.error("      node budget-calc.mjs check --budget 5000 --travelers 2 --items 费用.json [--dest hot --days 5 --transport 1200]");
  console.error("目的地档代码：", Object.entries(TIERS).map(([key, tier]) => `${key}（${tier.name}）`).join("、"));
  process.exit(command ? 1 : 0);
}
for (const hint of hints) console.error(`提示：${hint}`);
