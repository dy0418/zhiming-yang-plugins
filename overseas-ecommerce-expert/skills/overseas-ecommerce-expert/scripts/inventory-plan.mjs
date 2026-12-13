#!/usr/bin/env node
/**
 * 补货计划：各 SKU 的日均销量、销量波动、补货提前期与现有库存 → 安全库存、再订货点、建议补货量与占用资金。
 *
 * 用法：node inventory-plan.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]
 * 只依赖 Node 自带的模块。输入字段见 ../references/scripts-guide.md，完整示例在 ../references/examples/inventory-example.json。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Workbook, makeStyles, colName } from "./lib/xlsx.mjs";
import { parseArgs, loadInput, reader, fail, money, pct, fixed, str, listOf, table, today } from "./lib/cli.mjs";

const USAGE = "用法：node inventory-plan.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]";
const args = parseArgs(process.argv.slice(2), USAGE);
if (args.help) {
  console.log(`${USAGE}

按「安全库存 = z × √（提前期 × 日销量方差 ＋ 日销量² × 提前期方差）」算出每个 SKU 的安全库存和再订货点，
再对照在库与在途给出建议补货量、占用资金和库存状态。波动或提前期没给时按默认比例估算，并在结尾说明。
--xlsx 额外生成一份带公式的 Excel。`);
  process.exit(0);
}
const input = loadInput(args, USAGE);

/** 标准正态分布的分位数：服务水平 p 对应的 z 值（0.95 → 1.645，0.98 → 2.054） */
function zScore(p) {
  if (!(p > 0.5 && p < 1)) return NaN;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const tail = 0.02425;
  let q, r;
  if (p < tail) {
    q = Math.sqrt(-2 * Math.log(p));
    return ((((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1));
  }
  if (p <= 1 - tail) {
    q = p - 0.5;
    r = q * q;
    return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  q = Math.sqrt(-2 * Math.log(1 - p));
  return -((((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1));
}

const STATUS_ORDER = { 立即补货: 0, 接近补货点: 1, 合理: 2, 库存偏高: 3, 无销量: 4 };

function main() {
  const r = reader();
  const items = listOf(input.items).filter((item) => item && typeof item === "object");
  if (!items.length) fail(["至少需要一个 SKU（items）"]);
  const currency = str(input.currency);
  const gService = r.get(input, "serviceLevel", { name: "服务水平", def: 0.95, min: 0.5, max: 0.999, rate: true, note: "未提供服务水平，按 95% 计算（一个补货提前期内不断货的概率）" });
  const gReview = r.get(input, "reviewDays", { name: "补货间隔", def: 14, min: 0, note: "未提供补货间隔（reviewDays），按 14 天计算" });

  const rows = items.map((item, i) => {
    const tag = str(item.name) || `SKU ${i + 1}`;
    const avgDaily = r.need(item, "avgDaily", { name: `${tag} 的日均销量`, min: 0 });
    const dailyStdDev = r.get(item, "dailyStdDev", { name: `${tag} 的日销量标准差`, def: avgDaily * 0.3, min: 0, note: `「${tag}」未提供日销量标准差，按日均销量的 30% 估算` });
    const leadTimeDays = r.need(item, "leadTimeDays", { name: `${tag} 的补货提前期`, min: 0 });
    const leadTimeStdDev = r.get(item, "leadTimeStdDev", { name: `${tag} 的提前期标准差`, def: leadTimeDays * 0.2, min: 0, note: `「${tag}」未提供提前期标准差，按提前期的 20% 估算` });
    const onHand = r.get(item, "onHand", { name: `${tag} 的在库数量`, def: 0, min: 0 });
    // 在途可以写成数字，也可以写成 [{ qty, etaDays }]
    const batches = listOf(item.inbound).map((batch, j) => {
      const label = `${tag} 第 ${j + 1} 批在途`;
      const plain = typeof batch === "number" ? { qty: batch } : batch || {};
      return {
        qty: r.get(plain, "qty", { name: `${label}数量`, def: 0, min: 0 }),
        etaDays: r.get(plain, "etaDays", { name: `${label}预计到达天数`, def: 0, min: 0 }),
      };
    });
    const unitCost = r.get(item, "unitCost", { name: `${tag} 的采购单价`, def: 0, min: 0 });
    const serviceLevel = r.get(item, "serviceLevel", { name: `${tag} 的服务水平`, def: gService, min: 0.5, max: 0.999, rate: true, silent: true });
    const reviewDays = r.get(item, "reviewDays", { name: `${tag} 的补货间隔`, def: gReview, min: 0, silent: true });
    const casePack = r.get(item, "casePack", { name: `${tag} 的箱规`, def: 0, min: 0 });
    const moq = r.get(item, "moq", { name: `${tag} 的起订量`, def: 0, min: 0 });
    const demandFactor = r.get(item, "demandFactor", { name: `${tag} 的需求系数`, def: 1, min: 0, silent: true });

    const d = avgDaily * demandFactor;
    const sd = dailyStdDev * demandFactor;
    const z = zScore(serviceLevel);
    const safety = z * Math.sqrt(leadTimeDays * sd * sd + d * d * leadTimeStdDev * leadTimeStdDev);
    const rop = d * leadTimeDays + safety;
    const target = d * (leadTimeDays + reviewDays) + safety;
    const inboundQty = batches.reduce((sum, batch) => sum + batch.qty, 0);
    const position = onHand + inboundQty;
    const coverDays = d > 0 ? position / d : NaN;
    const daysToRop = d > 0 && position > rop ? (position - rop) / d : 0;
    // 一个提前期内的需求比现有库存多出来的部分：这部分等不及正常补货
    const shortage = Math.max(0, d * leadTimeDays - position);
    let order = Math.max(0, target - position);
    if (order > 0) {
      order = Math.max(order, moq);
      if (casePack > 0) order = Math.ceil(order / casePack) * casePack;
    }
    order = Math.round(order);
    const status = !(d > 0) ? "无销量"
      : position < rop ? "立即补货"
      : daysToRop < reviewDays ? "接近补货点"
      : position > target * 1.5 ? "库存偏高"
      : "合理";
    return {
      name: tag, avgDaily, dailyStdDev, leadTimeDays, leadTimeStdDev, onHand, batches, inboundQty, unitCost, serviceLevel, reviewDays, casePack, moq, demandFactor,
      z, safety, rop, target, position, coverDays, daysToRop, shortage, order, cash: order * unitCost, status,
    };
  });

  const sorted = [...rows].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
  const count = (status) => rows.filter((row) => row.status === status).length;
  const totalOrder = rows.reduce((sum, row) => sum + row.order, 0);
  const totalCash = rows.reduce((sum, row) => sum + row.cash, 0);
  const allNotes = [...r.assumptions.map((n) => `假设：${n}`), ...r.warnings.map((n) => `注意：${n}`)];
  const result = {
    name: str(input.name), date: today(), currency,
    settings: { serviceLevel: gService, reviewDays: gReview },
    items: rows, summary: {
      urgent: count("立即补货"), soon: count("接近补货点"), ok: count("合理"), high: count("库存偏高"), idle: count("无销量"),
      totalOrder, totalCash,
    },
    notes: allNotes,
  };
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else console.log(renderMarkdown(result, sorted));
  if (!args.json) for (const note of allNotes) console.log(note);
  if (args.xlsx) {
    const file = resolve(args.xlsx);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, buildWorkbook(result, sorted));
    // --json 时标准输出只能有 JSON，生成结果改走标准错误输出
    (args.json ? console.error : console.log)(`${args.json ? "已生成" : "Excel 已生成"}：${file}`);
  }
}

function renderMarkdown(result, rows) {
  const cur = result.currency ? ` ${result.currency}` : "";
  const out = [`## 补货计划：${result.name || "未命名"}`, ""];
  out.push(`服务水平 ${pct(result.settings.serviceLevel)}，补货间隔 ${money(result.settings.reviewDays, 0)} 天；计算日期 ${result.date}。提前期要包含生产、国内运输、头程和入库上架的全过程。`);
  out.push("");
  out.push("### 各 SKU 的补货建议");
  out.push("");
  out.push(table(
    ["SKU", "日均销量", "提前期（天）", "安全库存", "再订货点", "目标库存", "在库", "在途", "库存位置", "可售天数", "建议补货", "占用资金", "状态"],
    rows.map((x) => [
      x.name, money(x.avgDaily, 1), money(x.leadTimeDays, 0), money(x.safety, 0), money(x.rop, 0), money(x.target, 0), money(x.onHand, 0), money(x.inboundQty, 0), money(x.position, 0),
      Number.isFinite(x.coverDays) ? money(x.coverDays, 0) : "—", x.order > 0 ? `**${money(x.order, 0)}**` : "0", x.cash > 0 ? `${money(x.cash, 0)}${cur}` : "—", x.status,
    ])
  ));
  out.push("");
  out.push(`库存位置 = 在库 ＋ 在途；可售天数 = 库存位置 ÷ 日均销量。${result.items.some((x) => x.demandFactor !== 1) ? "带需求系数的 SKU，销量已按系数放大后计算。" : ""}`);
  out.push("");
  out.push("### 汇总");
  out.push("");
  const s = result.summary;
  out.push(`- 共 ${result.items.length} 个 SKU：立即补货 ${s.urgent} 个，接近补货点 ${s.soon} 个，库存偏高 ${s.high} 个，状态合理 ${s.ok} 个${s.idle ? `，无销量 ${s.idle} 个` : ""}。`);
  out.push(`- 建议补货合计 **${money(s.totalOrder, 0)} 件**，占用采购资金约 **${money(s.totalCash, 0)}${cur}**${result.items.some((x) => !x.unitCost) ? "（未填采购单价的 SKU 没有计入资金）" : ""}。`);
  out.push("");
  const remarks = [];
  for (const x of rows) {
    if (x.status === "立即补货" && x.shortage > 0) remarks.push(`- **${x.name}**：库存位置 ${money(x.position, 0)} 件，低于提前期 ${money(x.leadTimeDays, 0)} 天内的需求 ${money(x.avgDaily * x.demandFactor * x.leadTimeDays, 0)} 件，缺口约 ${money(x.shortage, 0)} 件。这部分等不及正常补货，建议空运或快递先补缺口，其余走海运。`);
    else if (x.status === "立即补货") remarks.push(`- **${x.name}**：库存位置 ${money(x.position, 0)} 件，已低于再订货点 ${money(x.rop, 0)} 件，现在下单。`);
    else if (x.status === "接近补货点") remarks.push(`- **${x.name}**：约 ${money(x.daysToRop, 0)} 天后触及再订货点，在 ${money(x.reviewDays, 0)} 天的补货间隔内，建议本周期下单。`);
    else if (x.status === "库存偏高") remarks.push(`- **${x.name}**：库存位置 ${money(x.position, 0)} 件，可售 ${money(x.coverDays, 0)} 天，超过目标库存的一半以上。暂停补货，优先做动销或控制后续到货节奏。`);
    else if (x.status === "无销量") remarks.push(`- **${x.name}**：近期没有销量，在库 ${money(x.onHand, 0)} 件。停售款考虑清仓，在售款先查是不是断货或下架导致的。`);
    if (x.shortage > 0 && x.status !== "立即补货") remarks.push(`- **${x.name}**：下一个提前期内需求 ${money(x.avgDaily * x.demandFactor * x.leadTimeDays, 0)} 件，现有 ${money(x.position, 0)} 件，缺口约 ${money(x.shortage, 0)} 件。`);
    if (x.batches.length) remarks.push(`- **${x.name}**：在途 ${x.batches.map((b) => `${money(b.qty, 0)} 件${b.etaDays ? `约 ${money(b.etaDays, 0)} 天后到` : "到达时间未填"}`).join("，")}。`);
  }
  if (remarks.length) {
    out.push("### 逐个说明");
    out.push("");
    out.push(...remarks);
    out.push("");
  }
  out.push("### 公式与口径");
  out.push("");
  out.push("- 安全库存 = z × √（提前期 × 日销量标准差² ＋ 日销量² × 提前期标准差²），z 由服务水平决定。");
  out.push("- 再订货点 = 日均销量 × 提前期 ＋ 安全库存；目标库存 = 日均销量 ×（提前期 ＋ 补货间隔）＋ 安全库存。");
  out.push("- 建议补货 = 目标库存 − 库存位置，低于起订量按起订量，有箱规时向上取整到整箱。");
  out.push("- 日均销量应取剔除断货日后的近期数据；大促、旺季用需求系数放大，或直接给出放大后的日均。");
  return out.join("\n");
}

/** 带公式的 Excel：浅黄色为输入，安全库存到状态全部由公式计算 */
function buildWorkbook(result, rows) {
  const wb = new Workbook({ title: `补货计划：${result.name || "未命名"}`, creator: "海外电商全链路专家" });
  const S = makeStyles(wb);
  const head = ["SKU", "日均销量", "日销量标准差", "提前期（天）", "提前期标准差", "需求系数", "服务水平", "补货间隔（天）", "在库", "在途", "采购单价", "箱规", "起订量", "z 值", "安全库存", "再订货点", "目标库存", "库存位置", "可售天数", "距再订货点（天）", "提前期内缺口", "建议补货", "占用资金", "状态"];
  const sheet = [[{ v: "补货计划", s: S.title }], [{ v: "浅黄色是输入项，改了之后安全库存、补货量和状态自动重算。提前期包含生产、国内运输、头程和入库上架。", s: S.note }], [], head.map((v) => ({ v, s: S.head }))];
  const C = Object.fromEntries(head.map((name, i) => [name, colName(i)]));
  const num = (value) => ({ v: value, s: S.inputNum });
  const int = (value) => ({ v: value, s: S.inputInt });
  rows.forEach((x, i) => {
    const r = sheet.length + 1;
    const ref = (name) => `${C[name]}${r}`;
    const daily = `${ref("日均销量")}*${ref("需求系数")}`;
    sheet.push([
      { v: x.name, s: S.input },
      num(x.avgDaily), num(x.dailyStdDev), int(x.leadTimeDays), num(x.leadTimeStdDev), num(x.demandFactor),
      { v: x.serviceLevel, s: S.inputPct }, int(x.reviewDays), int(x.onHand), int(x.inboundQty), num(x.unitCost), int(x.casePack), int(x.moq),
      { f: `=NORMSINV(${ref("服务水平")})`, v: x.z, s: S.num3 },
      { f: `=${ref("z 值")}*SQRT(${ref("提前期（天）")}*(${ref("日销量标准差")}*${ref("需求系数")})^2+(${daily})^2*${ref("提前期标准差")}^2)`, v: x.safety, s: S.num },
      { f: `=${daily}*${ref("提前期（天）")}+${ref("安全库存")}`, v: x.rop, s: S.num },
      { f: `=${daily}*(${ref("提前期（天）")}+${ref("补货间隔（天）")})+${ref("安全库存")}`, v: x.target, s: S.num },
      { f: `=${ref("在库")}+${ref("在途")}`, v: x.position, s: S.num },
      { f: `=IF(${daily}>0,${ref("库存位置")}/(${daily}),"")`, v: Number.isFinite(x.coverDays) ? x.coverDays : "", s: S.num },
      { f: `=IF(AND(${daily}>0,${ref("库存位置")}>${ref("再订货点")}),(${ref("库存位置")}-${ref("再订货点")})/${daily},0)`, v: x.daysToRop, s: S.num },
      { f: `=MAX(0,${daily}*${ref("提前期（天）")}-${ref("库存位置")})`, v: x.shortage, s: S.num },
      { f: `=IF(${ref("库存位置")}>=${ref("目标库存")},0,IF(${ref("箱规")}>0,CEILING(MAX(${ref("起订量")},${ref("目标库存")}-${ref("库存位置")}),${ref("箱规")}),MAX(${ref("起订量")},${ref("目标库存")}-${ref("库存位置")})))`, v: x.order, s: S.totalNum },
      { f: `=${ref("建议补货")}*${ref("采购单价")}`, v: x.cash, s: S.num },
      {
        f: `=IF(${daily}<=0,"无销量",IF(${ref("库存位置")}<${ref("再订货点")},"立即补货",IF(${ref("距再订货点（天）")}<${ref("补货间隔（天）")},"接近补货点",IF(${ref("库存位置")}>1.5*${ref("目标库存")},"库存偏高","合理"))))`,
        v: x.status, s: S.center,
      },
    ]);
  });
  const first = 5, last = sheet.length;
  const sum = (name) => {
    const c = C[name];
    return { f: `=SUM(${c}${first}:${c}${last})`, v: rows.reduce((s, x) => s + x[NAME_KEY[name]], 0), s: S.totalNum };
  };
  sheet.push([{ v: "合计", s: S.totalText }, "", "", "", "", "", "", "", sum("在库"), sum("在途"), "", "", "", "", "", "", "", sum("库存位置"), "", "", sum("提前期内缺口"), sum("建议补货"), sum("占用资金"), ""]);
  wb.addSheet("补货计划", {
    cols: [{ width: 20 }, ...head.slice(1).map((name) => ({ width: /SKU|状态/.test(name) ? 14 : 12 }))],
    rows: sheet,
    freeze: { rows: 4, cols: 1 },
  });
  return wb.toBuffer();
}

const NAME_KEY = { 在库: "onHand", 在途: "inboundQty", 库存位置: "position", 提前期内缺口: "shortage", 建议补货: "order", 占用资金: "cash" };

main();
