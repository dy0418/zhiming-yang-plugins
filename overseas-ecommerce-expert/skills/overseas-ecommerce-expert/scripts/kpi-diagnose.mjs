#!/usr/bin/env node
/**
 * KPI 与漏斗诊断：多期的曝光、点击、会话、订单、广告与退货数据 → 各期指标、销售额变化拆解、瓶颈诊断。
 *
 * 用法：node kpi-diagnose.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]
 * 只依赖 Node 自带的模块。输入字段见 ../references/scripts-guide.md，完整示例在 ../references/examples/kpi-example.json。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Workbook, makeStyles, colName } from "./lib/xlsx.mjs";
import { parseArgs, loadInput, reader, fail, money, pct, str, listOf, table, today } from "./lib/cli.mjs";

const USAGE = "用法：node kpi-diagnose.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]";
const args = parseArgs(process.argv.slice(2), USAGE);
if (args.help) {
  console.log(`${USAGE}

把各期的曝光、点击、会话、订单、广告和退货数据放进来，算出点击率、转化率、ACOS、TACOS 等指标，
拆解销售额变化来自流量、转化还是客单价，再按参考区间找出瓶颈。字段缺了就跳过对应的指标。
--xlsx 额外生成一份带公式的 Excel。`);
  process.exit(0);
}
const input = loadInput(args, USAGE);

/** 原始数据字段：键、名称、单位 */
const FIELDS = [
  ["impressions", "曝光量", "次"], ["clicks", "点击量", "次"], ["sessions", "会话数", "个"], ["orders", "订单数", "单"], ["units", "销量", "件"],
  ["revenue", "销售额", ""], ["adImpressions", "广告曝光量", "次"], ["adClicks", "广告点击量", "次"], ["adSpend", "广告花费", ""],
  ["adRevenue", "广告销售额", ""], ["adOrders", "广告订单数", "单"], ["returnedUnits", "退货件数", "件"], ["refundAmount", "退款金额", ""],
  ["stockoutDays", "断货天数", "天"],
];
const LABEL = Object.fromEntries(FIELDS.map(([key, label]) => [key, label]));
const MONEY_FIELDS = ["revenue", "adSpend", "adRevenue", "refundAmount"];
/** 派生指标：键、名称、分子、分母、格式。pct2 是小于 1% 的比率，显示两位小数 */
const METRICS = [
  ["ctr", "点击率（点击 ÷ 曝光）", "clicks", "impressions", "pct2"],
  ["sessionRate", "会话率（会话 ÷ 点击）", "sessions", "clicks", "pct"],
  ["cvr", "转化率（件数 ÷ 会话）", "units", "sessions", "pct"],
  ["orderCvr", "下单转化率（订单 ÷ 会话）", "orders", "sessions", "pct"],
  ["asp", "件均价（销售额 ÷ 件数）", "revenue", "units", "num"],
  ["aov", "客单价（销售额 ÷ 订单）", "revenue", "orders", "num"],
  ["adCtr", "广告点击率", "adClicks", "adImpressions", "pct2"],
  ["cpc", "单次点击成本（CPC）", "adSpend", "adClicks", "num"],
  ["acos", "ACOS（广告费 ÷ 广告销售额）", "adSpend", "adRevenue", "pct"],
  ["roas", "广告投产比（ROAS）", "adRevenue", "adSpend", "num"],
  ["tacos", "TACOS（广告费 ÷ 全部销售额）", "adSpend", "revenue", "pct"],
  ["adOrderShare", "广告订单占比", "adOrders", "orders", "pct"],
  ["adRevenueShare", "广告销售额占比", "adRevenue", "revenue", "pct"],
  ["returnRate", "退货率（退货件数 ÷ 销量）", "returnedUnits", "units", "pct"],
  ["refundRate", "退款金额占比", "refundAmount", "revenue", "pct"],
  ["adPerUnit", "单件广告费", "adSpend", "units", "num"],
];
const isRate = (format) => format === "pct" || format === "pct2";
const rateText = (value) => (value === undefined ? "—" : `${(value * 100).toFixed(Math.abs(value) < 0.01 ? 2 : 1)}%`);
const show = (value, format) => (value === undefined ? "—" : isRate(format) ? rateText(value) : money(value));
/** 首末期的变化值：比率类是百分点之差，其余是相对变化 */
const changeValue = (a, b, format) => (a === undefined || b === undefined ? undefined : isRate(format) ? b - a : a > 0 ? b / a - 1 : undefined);
const changeOf = (a, b, format) => {
  const value = changeValue(a, b, format);
  if (value === undefined) return "—";
  if (isRate(format)) return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(Math.abs(value) < 0.005 ? 2 : 1)} pt`;
  return `${value >= 0 ? "+" : ""}${pct(value)}`;
};
const SCALE_KEYS = ["impressions", "clicks", "sessions", "orders", "units", "revenue", "adSpend", "adRevenue", "returnedUnits", "refundAmount", "stockoutDays"];
const UNIT = Object.fromEntries(FIELDS.map(([key, , unit]) => [key, unit]));

/** 把一个总量的首末变化按乘法结构拆到各因素上：总量 = 因素1 × 因素2 × …，贡献按对数分解 */
function logSplit({ name, from, to, factors }) {
  if (!(from > 0) || !(to > 0)) return null;
  const total = Math.log(to / from);
  const parts = factors.map(([label, a, b, format]) => {
    const ok = a > 0 && b > 0;
    return { label, from: a, to: b, format, change: ok ? b / a - 1 : undefined, contribution: ok ? Math.log(b / a) : NaN };
  });
  const shares = parts.map((part) => (Math.abs(total) > 1e-9 && Number.isFinite(part.contribution) ? part.contribution / total : NaN));
  return { name, from, to, change: to / from - 1, parts, shares, complete: parts.every((part) => Number.isFinite(part.contribution)) };
}

function main() {
  const r = reader();
  const notes = [];
  const periods = listOf(input.periods).filter((p) => p && typeof p === "object");
  if (!periods.length) fail(["至少需要一期数据（periods）"]);
  const data = periods.map((p, i) => {
    const row = { label: str(p.label) || `第 ${i + 1} 期` };
    for (const [key, label] of FIELDS) row[key] = p[key] === undefined || p[key] === null || p[key] === "" ? undefined : r.get(p, key, { name: `${label}（${row.label}）`, min: 0 });
    if (row.units !== undefined && row.orders !== undefined && row.units < row.orders) r.warn(`${row.label}：销量小于订单数，请核对口径（units 填件数，orders 填订单数）`);
    if (row.sessions !== undefined && row.clicks !== undefined && row.sessions > row.clicks) r.warn(`${row.label}：会话数大于点击量。会话按访客去重，通常少于点击，请核对两个字段的来源`);
    return row;
  });
  const metrics = data.map((d) => {
    const out = {};
    for (const [key, , num, den] of METRICS) out[key] = d[num] !== undefined && d[den] > 0 ? d[num] / d[den] : undefined;
    return out;
  });
  const first = data[0], last = data[data.length - 1], prev = data[data.length - 2];
  const fm = metrics[0], lm = metrics[metrics.length - 1], pm = metrics[metrics.length - 2];
  const relative = (a, b) => (a !== undefined && b !== undefined && a > 0 ? b / a - 1 : undefined);
  const changed = (key) => relative(pm?.[key], lm[key]);
  const labels = data.map((d) => d.label);

  // 参考区间：优先用用户给的，没有就用通用经验值并注明
  const bm = input.benchmarks || {};
  const DEFAULTS = { ctr: [0.003, 0.006], cvr: [0.08, 0.15], acos: [0.2, 0.35] };
  const NAMES = { ctr: "点击率", cvr: "转化率", acos: "ACOS" };
  const range = (key) => {
    const raw = listOf(bm[key]).map(Number);
    if (raw.length === 2 && raw.every((n) => Number.isFinite(n) && n >= 0) && raw[0] <= raw[1]) return raw.some((n) => n > 1) ? raw.map((n) => n / 100) : raw;
    if (bm[key] !== undefined) r.warn(`benchmarks.${key} 应为 [下限, 上限] 两个 0 到 1 之间的小数，已改用默认参考区间`);
    r.assume(`未提供「${NAMES[key]}」的参考区间，按通用经验值 ${rateText(DEFAULTS[key][0])}–${rateText(DEFAULTS[key][1])} 判断；品类之间差别很大，请用同类目数据替换`);
    return DEFAULTS[key];
  };
  const single = (key, name, def) => r.get(bm, key, { name, min: 0, max: 1, rate: true, note: `未提供「${name}」，按通用经验值 ${pct(def)} 判断` }) ?? def;
  const bench = {
    ctr: range("ctr"), cvr: range("cvr"), acos: range("acos"),
    returnRate: single("returnRate", "退货率上限", 0.1), adOrderShare: single("adOrderShare", "广告订单占比上限", 0.7),
  };
  const targetTacos = r.get(input, "targetTacos", { name: "目标 TACOS", def: 0.15, min: 0, max: 1, rate: true, note: "未提供目标 TACOS，按 15% 判断；这个数应来自利润测算里可承受的广告费率" });

  // 销售额 = 会话数 × 转化率 × 件均价；会话数 = 曝光量 × 点击率 × 会话率
  const sales = data.length < 2 ? null : logSplit({ name: "销售额", from: first.revenue, to: last.revenue, factors: [["流量（会话数）", first.sessions, last.sessions, "num"], ["转化率", fm.cvr, lm.cvr, "pct"], ["件均价", fm.asp, lm.asp, "num"]] });
  const traffic = data.length < 2 ? null : logSplit({ name: "会话数", from: first.sessions, to: last.sessions, factors: [["曝光量", first.impressions, last.impressions, "num"], ["点击率", fm.ctr, lm.ctr, "pct2"], ["会话率", fm.sessionRate, lm.sessionRate, "pct"]] });

  // ---- 诊断规则：只对有数据的指标下判断 ----
  const findings = [];
  const goods = [];
  const find = (level, title, detail, causes, actions, evidence) => findings.push({ level, title, detail, causes, actions, evidence });
  const stockout = last.stockoutDays > 0 ? last.stockoutDays : 0;
  const drop = (key, limit) => {
    const c = changed(key);
    return c !== undefined && c < -limit ? c : undefined;
  };

  if (lm.ctr !== undefined) {
    if (lm.ctr < bench.ctr[0]) {
      const d = drop("ctr", 0.15);
      find(lm.ctr < bench.ctr[0] / 2 || d !== undefined ? "高" : "中", "点击率偏低",
        `点击率 ${rateText(lm.ctr)}，低于参考区间 ${rateText(bench.ctr[0])}–${rateText(bench.ctr[1])}${d !== undefined ? `，且比上一期下降 ${pct(Math.abs(d))}` : ""}：曝光有了，买家没有点进来。`,
        ["主图在搜索结果页里不突出，或与旁边同类相比没有差异", "价格高于同类，或评分、评论数明显少于同类", "标题前半段没有对上买家的搜索词", "变体主图与买家想找的款式不符"],
        ["按「卖点可视化」重做主图，一次只测一个版本", "对照同类前几名的价格带和评论数，决定跟价还是做差异化", "把核心关键词放进标题前半段"],
        ["搜索结果页截图（移动端和桌面端）", "同类前 10 名的价格、评分、评论数", "业务报告里分 SKU、分父体的会话数据"]);
    } else if (lm.ctr > bench.ctr[1]) goods.push(`点击率 ${rateText(lm.ctr)}，高于参考区间，主图和价格对买家有吸引力`);
  }
  if (lm.cvr !== undefined) {
    if (lm.cvr < bench.cvr[0]) {
      const d = drop("cvr", 0.1);
      find("高", "转化率偏低",
        `转化率 ${rateText(lm.cvr)}，低于参考区间 ${rateText(bench.cvr[0])}–${rateText(bench.cvr[1])}${d !== undefined ? `，且比上一期下降 ${pct(Math.abs(d))}` : ""}：买家进来了，没有下单。${stockout ? `期间断货 ${stockout} 天，会直接拉低转化。` : ""}`,
        ["价格或促销力度不够，到手价高于同类", "评分偏低，或评论数不足以让买家放心", "图片、A+、五点没有回答买家最关心的问题（尺寸、材质、安装、兼容性）", "变体、尺码、颜色不全，买家找不到想要的", "广告带来的词与产品不匹配", "配送时效长或显示缺货"],
        ["对照同类重新核到手价；降价前先用 profit-calc.mjs 算清降价后的利润", "读差评和 QA，把反复出现的问题在图片和五点里正面回答", "补齐变体；检查是否有变体断货", "看广告的搜索词报告，否定不相关的词"],
        ["分 SKU 的转化率，看是整体偏低还是个别变体拖累", "近 30 天差评与 QA 的原因归类", "广告搜索词报告"]);
    } else if (lm.cvr > bench.cvr[1]) goods.push(`转化率 ${rateText(lm.cvr)}，高于参考区间，页面承接得住流量`);
  }
  if (lm.acos !== undefined) {
    if (lm.acos > bench.acos[1]) {
      const cvrLow = lm.cvr !== undefined && lm.cvr < bench.cvr[0];
      const cpcUp = (changed("cpc") ?? 0) > 0.1;
      find(lm.tacos !== undefined && lm.tacos > targetTacos ? "高" : "中", "广告成本偏高",
        `ACOS ${pct(lm.acos)}，高于参考区间 ${pct(bench.acos[0])}–${pct(bench.acos[1])}。${cvrLow ? "转化率同时偏低，根子在页面承接，不在出价。" : cpcUp ? `单次点击成本比上一期上涨 ${pct(changed("cpc"))}，多半是竞价或竞争加剧。` : "点击成本和转化都没有明显恶化，多半是钱花在了不出单的词或广告位上。"}`,
        cvrLow ? ["见「转化率偏低」"] : cpcUp ? ["类目竞争加剧、旺季竞价上浮", "出价高于自己的盈亏平衡出价", "搜索顶部加成给得过高"] : ["关键词或商品定位不精准", "匹配方式过宽", "广告位加成用在了不出单位置"],
        cvrLow ? ["先解决转化问题，再谈降 ACOS"] : cpcUp ? ["用 profit-calc.mjs 算出的「可承受最高广告费率」倒推出价上限", "分广告位看数据，调低不出单位置的加成"] : ["拉搜索词报告，否定花了钱不出单的词", "把出单词单独建精准活动", "收紧广泛匹配"],
        ["广告活动与关键词层的花费、订单、ACOS", "搜索词报告", "分广告位的曝光与转化"]);
    } else if (lm.acos < bench.acos[0]) goods.push(`ACOS ${pct(lm.acos)}，低于参考区间`);
  }
  if (lm.tacos !== undefined && lm.tacos > targetTacos) {
    find(lm.tacos > targetTacos * 1.5 ? "高" : "中", "广告占比超过目标",
      `TACOS ${pct(lm.tacos)}，高于目标 ${pct(targetTacos)}；按本期销售额算，广告比目标多花了约 ${money((lm.tacos - targetTacos) * last.revenue)}。`,
      ["自然排名不稳，销量要靠广告撑", "新品期或推排名阶段，属于计划内投入", "转化率低，只能靠更多点击堆订单"],
      ["处在推广期，就在计划里写明可承受的广告总预算和截止时间", "不在推广期，就先处理「转化率偏低」和「广告成本偏高」"],
      ["自然订单与广告订单的分周走势"]);
  }
  if (lm.adOrderShare !== undefined && lm.adOrderShare > bench.adOrderShare) {
    find("中", "广告依赖度高",
      `广告订单占比 ${pct(lm.adOrderShare)}，高于参考上限 ${pct(bench.adOrderShare)}：停掉广告，大部分订单会跟着消失。`,
      ["关键词自然排名没有建立起来", "评价数量和评分不足以支撑自然转化", "链接权重还浅"],
      ["把广告出单的词当作内容优化的依据，改进标题、五点和图片", "按周跟踪核心词的自然排名"],
      ["核心词自然排名记录", "业务报告里的自然会话与广告会话"]);
  }
  if (data.length >= 2 && lm.sessions !== undefined && pm?.sessions > 0) {
    const s = changed("sessions");
    const c = changed("ctr");
    const impressionsDown = relative(prev.impressions, last.impressions);
    const unitsDown = relative(prev.units, last.units);
    if (s !== undefined && s < -0.1) {
      find("高", "流量下滑", `会话数比上一期减少 ${pct(Math.abs(s))}。${stockout ? `期间断货 ${stockout} 天，断货期间曝光和排名都会掉。` : ""}`,
        [impressionsDown !== undefined && impressionsDown < -0.1 ? `曝光量减少 ${pct(Math.abs(impressionsDown))}：自然排名下降，或广告的曝光、预算减少` : "", c !== undefined && c < -0.1 ? `点击率下降 ${pct(Math.abs(c))}：在同一个位置上被同类比了下去` : "", stockout ? "断货导致链接失去曝光" : ""].filter(Boolean),
        ["查核心词的自然排名变化，以及广告曝光、预算是否触顶", "点击率下降，按「点击率偏低」那条处理", "用 inventory-plan.mjs 重算安全库存，覆盖补货提前期的波动"],
        ["分周的核心词排名", "广告的曝光与预算触顶记录", "库存与断货记录"]);
    } else if (s !== undefined && Math.abs(s) <= 0.05 && unitsDown !== undefined && unitsDown < -0.1) {
      find("中", "流量没少，销量下滑", `会话数基本持平，销量却比上一期减少 ${pct(Math.abs(unitsDown))}：问题出在转化环节，不是流量。`,
        ["见「转化率偏低」"], ["先处理转化率的问题"], ["分 SKU 的会话与销量"]);
    }
  }
  if (lm.asp !== undefined && data.length >= 2 && pm?.asp > 0) {
    const a = changed("asp");
    if (a !== undefined && a < -0.05) find("中", "件均价下行", `件均价从 ${money(pm.asp)} 降到 ${money(lm.asp)}（${pct(a)}）：降价或加大促销换了销量。`,
      ["参与价格战", "促销与 Coupon 叠加，到手价被压低", "低价变体占比上升"],
      ["用 profit-calc.mjs 算一算现在的到手价还剩多少利润", "核对本期所有促销的叠加情况", "看是不是低价变体拉低了均价"],
      ["本期促销与 Coupon 的叠加记录", "分变体的销量与价格"]);
  }
  if (lm.returnRate !== undefined && lm.returnRate > bench.returnRate) {
    find("高", "退货率偏高", `退货率 ${pct(lm.returnRate)}，高于参考上限 ${pct(bench.returnRate)}；退款金额占销售额 ${pct(lm.refundRate)}。`,
      ["尺码、尺寸与描述不符", "实物与图片差距大", "运输破损", "使用说明不清导致误操作"],
      ["把退货原因按类统计，排第一的先解决", "尺码类问题加尺码表和实物参照图；破损多就改包装", "用 profit-calc.mjs 按实际退货率重算利润"],
      ["退货原因报告", "近 30 天差评的原因归类"]);
  }
  // 断货：最新一期断货是急事；之前断货、本期已恢复的也要点出来，因为它解释了走势
  const stockoutAt = [...data].reverse().findIndex((d) => d.stockoutDays > 0);
  if (stockoutAt >= 0) {
    const hit = data[data.length - 1 - stockoutAt];
    const current = stockoutAt === 0;
    find(current ? "高" : "中", current ? "期间断货" : "此前断货",
      current
        ? `${hit.label}断货 ${hit.stockoutDays} 天。断货期间不仅没有销量，恢复后排名和广告权重还要重新积累。`
        : `${hit.label}断货 ${hit.stockoutDays} 天，之后恢复了。断货那段的销量损失已经发生；恢复期的排名和广告权重需要时间回升，更要防止再次断货。`,
      ["补货提前期估计偏短", "销量波动没有留安全库存", "平台仓入库或上架延误"],
      ["用 inventory-plan.mjs 按实际销量波动重算安全库存和再订货点", "把入库上架时间计入提前期", current ? "" : "复盘断货前后的排名和广告表现，判断恢复到什么程度"].filter(Boolean),
      ["历次断货的时间与时长", "采购、头程、上架各环节的实际耗时"]);
  }
  if (!findings.length) notes.push("各项有数据的指标都在参考区间内，没有发现明显瓶颈；可以补更多字段做更完整的诊断");
  const order = { 高: 0, 中: 1, 低: 2 };
  findings.sort((a, b) => order[a.level] - order[b.level]);

  const allNotes = [...r.assumptions.map((n) => `假设：${n}`), ...r.warnings.map((n) => `注意：${n}`), ...notes.map((n) => `说明：${n}`)];
  const result = {
    name: str(input.name), date: today(), currency: str(input.currency),
    periods: data.map((d) => ({ label: d.label, ...d })),
    metrics: data.map((d, i) => ({ label: d.label, ...metrics[i] })),
    benchmarks: { ...bench, targetTacos },
    splits: { sales, traffic },
    findings, strengths: goods, notes: allNotes,
  };
  // --json 时标准输出只能有 JSON，所以提示和生成结果走标准错误输出
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(renderMarkdown(result, labels, data, metrics, sales, traffic));
    for (const note of allNotes) console.log(note);
  }
  if (args.xlsx) {
    const file = resolve(args.xlsx);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, buildWorkbook(result, labels, data, metrics));
    (args.json ? console.error : console.log)(`${args.json ? "已生成" : "Excel 已生成"}：${file}`);
  }
}

const count = (value) => money(value, Number.isInteger(value) ? 0 : 2);
const splitTable = (split) => {
  const lines = [split.change >= 0 ? `${split.name}从 ${count(split.from)} 增加到 ${count(split.to)}，增长 ${pct(split.change)}。` : `${split.name}从 ${count(split.from)} 减少到 ${count(split.to)}，下降 ${pct(Math.abs(split.change))}。`, ""];
  lines.push(table(["因素", "首期", "末期", "变化", `对${split.name}变化的贡献`], split.parts.map((p, i) => [
    p.label, show(p.from, p.format), show(p.to, p.format), p.change === undefined ? "—" : `${p.change >= 0 ? "+" : ""}${pct(p.change)}`, Number.isFinite(split.shares[i]) ? pct(split.shares[i], 0) : "—",
  ])));
  lines.push("");
  lines.push(split.complete ? "各因素贡献之和约为 100%，正数表示推高，负数表示拉低；出现超过 ±100% 的数，说明各因素方向相反、互相抵消。这是恒等式分解，只说明变化发生在哪一环，不代表因果。" : "有因素缺数据，贡献不完整。");
  return lines;
};

function renderMarkdown(result, labels, data, metrics, sales, traffic) {
  const currency = result.currency ? `（${result.currency}）` : "";
  const unit = (key) => (MONEY_FIELDS.includes(key) ? currency : UNIT[key] ? `（${UNIT[key]}）` : "");
  const out = [`## KPI 诊断：${result.name || "未命名"}`, ""];
  out.push(`数据周期：${labels.join(" → ")}（共 ${data.length} 期）；计算日期 ${result.date}。变化列是首期到末期的对比，比率类指标为百分点之差，其余为相对变化。`);
  out.push("");
  out.push("### 规模数据");
  out.push("");
  const changeCol = (a, b, format) => (data.length > 1 ? changeOf(a, b, format) : "—");
  out.push(table(["指标", ...labels, "变化"], SCALE_KEYS.filter((key) => data.some((d) => d[key] !== undefined)).map((key) => [
    `${LABEL[key]}${unit(key)}`, ...data.map((d) => (d[key] === undefined ? "—" : money(d[key], 0))), changeCol(data[0][key], data[data.length - 1][key], "num"),
  ])));
  out.push("");
  out.push("### 比率与效率指标");
  out.push("");
  out.push(table(["指标", ...labels, "变化"], METRICS.filter(([key]) => metrics.some((m) => m[key] !== undefined)).map(([key, label, , , format]) => [
    label, ...metrics.map((m) => show(m[key], format)), changeCol(metrics[0][key], metrics[metrics.length - 1][key], format),
  ])));
  out.push("");
  const b = result.benchmarks;
  out.push(`参考区间（经验值，不是平台官方数据，品类之间差别很大）：点击率 ${rateText(b.ctr[0])}–${rateText(b.ctr[1])}，转化率 ${pct(b.cvr[0])}–${pct(b.cvr[1])}，ACOS ${pct(b.acos[0])}–${pct(b.acos[1])}，退货率不高于 ${pct(b.returnRate)}，广告订单占比不高于 ${pct(b.adOrderShare)}，目标 TACOS ${pct(b.targetTacos)}。`);
  if (sales) {
    out.push("");
    out.push(`### 销售额变化拆解：${labels[0]} → ${labels[labels.length - 1]}`);
    out.push("");
    out.push(...splitTable(sales));
  }
  if (traffic) {
    out.push("");
    out.push(`### 流量再拆一层：会话数 = 曝光量 × 点击率 × 会话率`);
    out.push("");
    out.push(...splitTable(traffic));
  }
  out.push("");
  out.push("### 诊断发现");
  out.push("");
  if (!result.findings.length) out.push("没有发现超出参考区间的问题。");
  result.findings.forEach((f, i) => {
    out.push(`${i + 1}. 【${f.level}】**${f.title}**：${f.detail}`);
    if (f.causes.length) out.push(`   - 可能原因：${f.causes.join("；")}`);
    if (f.actions.length) out.push(`   - 建议动作：${f.actions.join("；")}`);
    if (f.evidence.length) out.push(`   - 下一步取证：${f.evidence.join("；")}`);
  });
  if (result.strengths.length) {
    out.push("");
    out.push("### 做得好的地方");
    out.push("");
    result.strengths.forEach((s) => out.push(`- ${s}`));
  }
  out.push("");
  out.push("### 口径与局限");
  out.push("");
  out.push("- 指标都由输入的原始数据直接相除得出，没有做平滑或估算；缺的字段对应指标不显示，也不对它下判断。");
  out.push("- 诊断是规则判断：把指标和参考区间、上一期做比较。它指出该往哪里查，不替代对 listing、广告报表和竞品的实际查看。");
  return out.join("\n");
}

/** 原始数据 → 带公式的 Excel：原始数据、KPI、诊断 */
function buildWorkbook(result, labels, data, metrics) {
  const wb = new Workbook({ title: `KPI 诊断：${result.name || "未命名"}`, creator: "海外电商全链路专家" });
  const S = makeStyles(wb);
  const pctStyle = (format) => (format === "pct2" ? wb.style({ fmt: "0.00%", border: true, align: "right", valign: "center" }) : S.pct);
  const pctStyles = {};
  const rateStyle = (format) => (pctStyles[format] ||= pctStyle(format));
  // 原始数据里第 key 行、第 j 期的单元格
  const ref = (key, j) => `'原始数据'!$${colName(2 + j)}$${5 + FIELDS.findIndex(([k]) => k === key)}`;

  // 原始数据
  const raw = [[{ v: "原始数据", s: S.title }], [{ v: "浅黄色单元格可以修改，「KPI」表会自动重算。缺数据的格子留空。", s: S.note }], [], ["指标", "单位", ...labels].map((v) => ({ v, s: S.head }))];
  for (const [key, label, unit] of FIELDS) raw.push([{ v: label, s: S.text }, { v: MONEY_FIELDS.includes(key) ? result.currency : unit, s: S.center }, ...data.map((d) => (d[key] === undefined ? { v: "", s: S.inputNum } : { v: d[key], s: S.inputNum }))]);
  wb.addSheet("原始数据", { cols: [{ width: 20 }, { width: 10 }, ...labels.map(() => ({ width: 15 }))], rows: raw, freeze: { rows: 4, cols: 1 } });

  // KPI
  const kpi = [[{ v: "KPI", s: S.title }], [{ v: "比率类指标的变化是首末期之差（百分点），其余是相对变化。", s: S.note }], [], ["指标", ...labels, "首期 → 末期变化"].map((v) => ({ v, s: S.head }))];
  const addRow = (label, formulas, values, format) => {
    const row = kpi.length + 1;
    // 本表第一列是指标名，各期数据从 B 列起：首期在 B 列，末期在 labels.length 对应的列，变化再往右一列
    const c0 = `B${row}`, cn = `${colName(labels.length)}${row}`;
    const change = changeValue(values[0], values[labels.length - 1], format);
    // 整数的量（曝光、订单）不带小数位
    const style = isRate(format) ? rateStyle(format) : values.every((value) => value === undefined || Number.isInteger(value)) ? S.num0 : S.num;
    kpi.push([
      { v: label, s: S.text },
      ...values.map((value, j) => ({ f: formulas[j], v: value === undefined ? "" : value, s: style })),
      labels.length > 1
        ? {
            f: isRate(format) ? `=IF(AND(ISNUMBER(${c0}),ISNUMBER(${cn})),${cn}-${c0},"")` : `=IF(AND(ISNUMBER(${c0}),${c0}<>0,ISNUMBER(${cn})),${cn}/${c0}-1,"")`,
            v: change === undefined ? "" : change,
            s: isRate(format) ? style : S.pct,
          }
        : "",
    ]);
  };
  for (const key of SCALE_KEYS) addRow(LABEL[key], data.map((d, j) => `=IF(${ref(key, j)}="","",${ref(key, j)})`), data.map((d) => d[key]), "num");
  for (const [key, label, num, den, format] of METRICS) addRow(label, data.map((d, j) => `=IF(${ref(den, j)}>0,${ref(num, j)}/${ref(den, j)},"")`), metrics.map((m) => m[key]), format);
  wb.addSheet("KPI", { cols: [{ width: 30 }, ...labels.map(() => ({ width: 15 })), { width: 20 }], rows: kpi, freeze: { rows: 4, cols: 1 } });

  // 诊断
  const b = result.benchmarks;
  const rows = [[{ v: "诊断发现", s: S.title }], [{ v: `参考区间：点击率 ${rateText(b.ctr[0])}–${rateText(b.ctr[1])}，转化率 ${pct(b.cvr[0])}–${pct(b.cvr[1])}，ACOS ${pct(b.acos[0])}–${pct(b.acos[1])}。诊断由脚本按规则生成，改数据后本表不会重算。`, s: S.note }], [], ["级别", "发现", "依据", "可能原因", "建议动作", "下一步取证"].map((v) => ({ v, s: S.head }))];
  for (const f of result.findings) rows.push([{ v: f.level, s: f.level === "高" ? S.bad : S.mid }, { v: f.title, s: S.boldText }, { v: f.detail, s: S.text }, { v: f.causes.join("\n"), s: S.text }, { v: f.actions.join("\n"), s: S.text }, { v: f.evidence.join("\n"), s: S.text }]);
  if (result.strengths.length) rows.push([{ v: "好", s: S.good }, { v: "做得好的地方", s: S.boldText }, { v: result.strengths.join("\n"), s: S.text }, "", "", ""]);
  wb.addSheet("诊断", { cols: [{ width: 8 }, { width: 18 }, { width: 48 }, { width: 40 }, { width: 40 }, { width: 32 }], rows });
  return wb.toBuffer();
}

main();
