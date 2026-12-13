#!/usr/bin/env node
/**
 * 志愿表：把 assess.mjs 的结果排成可以照着填的 Excel，附上风险核对、定位换算、数据来源和口径说明。
 * 不依赖任何第三方包。
 *
 * 用法：node build-plan.mjs <assess.json> [-o <志愿表.xlsx>] [--locate <locate.json>] [--meta <meta.json>] [--as-of 2026-06-26]
 *   --locate  rank-convert.mjs 的输出，有就多一张「定位换算」表
 *   --meta    { province, subject, batch, name, slots, majorsPerGroup }，补在 assess 输出的 candidate 上
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fail, flushWarnings, listWarnings, num, parseArgs, readJsonFile, warn } from "./lib/cli.mjs";
import { Workbook, colName } from "./lib/xlsx.mjs";

const USAGE = "node build-plan.mjs <assess.json> [-o <志愿表.xlsx>] [--locate <locate.json>] [--meta <meta.json>] [--as-of 2026-06-26]";
const args = parseArgs(process.argv.slice(2), { booleans: ["help"], aliases: { o: "output" } });
const input = args._[0];
if (!input || args.help) fail(["需要 assess.mjs 的输出文件"], USAGE);
const assess = readJsonFile(resolve(input));
if (!Array.isArray(assess.options) || !assess.summary) fail(["这个文件不是 assess.mjs 的输出（没有 options 和 summary）"], USAGE);

const candidate = { ...(assess.candidate || {}), ...(args.meta ? readJsonFile(resolve(args.meta)) : {}) };
const locate = args.locate ? readJsonFile(resolve(args.locate)) : null;
if (locate && !Array.isArray(locate.years)) fail(["--locate 指向的文件不是 rank-convert.mjs 的输出"], USAGE);
const asOf = String(args.asOf ?? new Date().toISOString().slice(0, 10));

const options = assess.options;
const summary = assess.summary;
const checks = Array.isArray(assess.checks) ? assess.checks : [];
const mode = assess.config?.mode === "group" ? "group" : "major";
const useGroup = mode === "group" || options.filter((item) => item.kind === "group").length > options.length / 2;
const majorSlots = Math.min(12, Math.max(1, num(candidate.majorsPerGroup) || 0, ...options.map((item) => (item.majors || []).length)));
const years = [...new Set(options.flatMap((item) => item.years || []))].sort();
const shownYears = years.slice(-3);
const fmtInt = (value) => (Number.isFinite(value) ? Number(value) : "—");

// ---------- 样式 ----------
const C = {
  ink: "16202E", text: "1E293B", muted: "64748B", white: "FFFFFF", dark: "334155",
  reach: { text: "B45309", fill: "FDEBD3" },
  match: { text: "1D6FB8", fill: "DCEAF8" },
  safety: { text: "1F7A5C", fill: "DDF1E7" },
  floor: { text: "52606D", fill: "E9EDF1" },
  danger: { text: "B42318", fill: "FBE3E1" },
};
const wb = new Workbook({ title: "高考志愿表", creator: "高考志愿填报专家" });
const S = {
  title: wb.style({ size: 16, bold: true, color: C.ink }),
  subtitle: wb.style({ size: 10, color: C.muted }),
  notice: wb.style({ size: 10, color: "7A4A08", fill: "FFF4D6" }),
  head: wb.style({ bold: true, color: C.white, fill: C.ink, align: "center", valign: "center", wrap: true, border: true }),
  text: wb.style({ color: C.text, valign: "center", wrap: true, border: true }),
  center: wb.style({ color: C.text, align: "center", valign: "center", wrap: true, border: true }),
  number: wb.style({ color: C.text, align: "right", valign: "center", border: true }),
  strong: wb.style({ bold: true, color: C.ink, valign: "center", wrap: true, border: true }),
  muted: wb.style({ size: 9, color: C.muted, valign: "center", wrap: true, border: true }),
  low: wb.style({ color: C.reach.text, align: "center", valign: "center", border: true, percent: true }),
  mid: wb.style({ color: C.dark, align: "center", valign: "center", border: true, percent: true }),
  high: wb.style({ color: C.safety.text, align: "center", valign: "center", border: true, percent: true }),
  label: wb.style({ bold: true, color: C.ink, valign: "top", wrap: true, border: true }),
  body: wb.style({ color: C.text, valign: "top", wrap: true, border: true }),
  dangerText: wb.style({ bold: true, color: C.danger.text, align: "center", valign: "center", border: true }),
};
const tierStyle = {
  冲: wb.style({ bold: true, color: C.reach.text, fill: C.reach.fill, align: "center", valign: "center", border: true }),
  稳: wb.style({ bold: true, color: C.match.text, fill: C.match.fill, align: "center", valign: "center", border: true }),
  保: wb.style({ bold: true, color: C.safety.text, fill: C.safety.fill, align: "center", valign: "center", border: true }),
  垫: wb.style({ bold: true, color: C.floor.text, fill: C.floor.fill, align: "center", valign: "center", border: true }),
};
const none = wb.style({ color: C.muted, align: "center", valign: "center", border: true });
const percentStyle = (value) => (value < 0.45 ? S.low : value < 0.85 ? S.mid : S.high);
const pct = (value) => (Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "—");
const cell = (value, style = S.text) => ({ v: value, s: style });
const numCell = (value, style = S.number) => (Number.isFinite(value) ? { v: Number(value), s: style } : cell("—", none));

// ---------- 表一：志愿表 ----------
const info = [
  candidate.name ? `考生：${candidate.name}` : "",
  candidate.province ? `省份：${candidate.province}` : "",
  candidate.subject ? `选科：${candidate.subject}` : "",
  candidate.batch ? `批次：${candidate.batch}` : "",
  Number.isFinite(num(candidate.score)) ? `分数：${num(candidate.score)}` : "",
  Number.isFinite(num(candidate.rank)) ? `位次：${Number(candidate.rank).toLocaleString("en-US")}` : "",
  summary.slots ? `志愿数：${summary.count} / ${summary.slots}` : `志愿数：${summary.count}`,
  `策略：${summary.appetite}`,
]
  .filter(Boolean)
  .join("　｜　");
const headers = ["序", "梯队", "院校", useGroup ? "专业组" : "专业", "选科要求", ...shownYears.map((year) => `${year} 年位次`), "预估位次", "录取概率", "表内概率"];
if (useGroup) headers.push("录到所报专业", "被调剂", ...Array.from({ length: majorSlots }, (_, i) => `专业 ${i + 1}`), "服从调剂");
headers.push("可靠度", "备注");

const planRows = options.map((item, index) => {
  const tier = item.ok ? item.tier : "";
  const history = new Map((item.years || []).map((year, i) => [year, item.ranks[i]]));
  const row = [cell(index + 1, S.center), cell(item.ok ? tier : "—", tier ? tierStyle[tier] : none), cell(item.school || "（未命名）", S.strong), cell((useGroup ? item.group : item.major) || "—", S.text), cell(item.subject || "", S.muted)];
  for (const year of shownYears) row.push(numCell(history.get(year)));
  if (item.ok) {
    row.push(numCell(item.level), { v: item.p, s: percentStyle(item.p) }, { v: item.pFinal, s: percentStyle(item.pFinal) });
    if (useGroup) {
      row.push({ v: item.pWanted, s: S.mid }, { v: item.pAdjusted, s: S.mid });
      for (let i = 0; i < majorSlots; i += 1) row.push(cell((item.majors || [])[i] || "", S.text));
      row.push(cell(item.obey === false ? "不服从" : "服从", item.obey === false ? S.dangerText : S.center));
    }
  } else {
    row.push(cell("无数据", none), cell("—", none), cell("—", none));
    if (useGroup) for (let i = 0; i < majorSlots + 3; i += 1) row.push(cell("", S.text));
  }
  row.push(cell(item.confidence || "", S.center));
  const notes = [item.eligible === false ? "✗ 不可填报" : "", item.problem || "", item.note || "", ...(item.flags || []), item.pRejected > 0 ? `不服从调剂的退档概率 ${pct(item.pRejected)}` : ""].filter(Boolean).join("；");
  row.push(cell(notes, item.eligible === false ? wb.style({ color: C.danger.text, fill: C.danger.fill, valign: "center", wrap: true, border: true }) : S.body));
  return row;
});

const last = colName(headers.length - 1);
const planSheet = {
  cols: [5, 6, 20, useGroup ? 14 : 18, 13, ...shownYears.map(() => 11.5), 11.5, 9.5, 9.5, ...(useGroup ? [11, 9, ...Array.from({ length: majorSlots }, () => 15), 9] : []), 8, 34].map((width) => ({ width })),
  rows: [
    { cells: [cell(`${Number(candidate.year) || ""} 年${candidate.province || ""}${candidate.batch || ""}志愿表（${useGroup ? "院校专业组" : "专业（类）+院校"}）`, S.title)], height: 34 },
    { cells: [cell(info, S.subtitle)], height: 20 },
    { cells: [cell("录取概率与表内概率是按近年录取位次做的估算，不是承诺。填报前请逐条对照省考试院公布的招生计划、专业目录和选科要求核对。", S.notice)], height: 20 },
    headers.map((header) => cell(header, S.head)),
    ...planRows,
  ],
  freeze: { rows: 4, cols: 3 },
  merges: [`A1:${last}1`, `A2:${last}2`, `A3:${last}3`],
  autofilter: `A4:${last}${4 + planRows.length}`,
  tabColor: "1D6FB8",
};
const foot = [
  `整表模拟（${assess.config?.simulations ?? ""} 次）：录到所报专业 ${pct(summary.wanted)}　被调剂 ${pct(summary.adjusted)}　因不服从调剂退档 ${pct(summary.rejected)}　滑档 ${pct(summary.slide?.independent)}–${pct(summary.slide?.correlated)}`,
  `最可能的录取位置：第 ${(options.findIndex((item) => item.id === summary.outcome?.median) + 1) || "—"} 志愿 ${summary.outcome?.median || ""}（${summary.outcome?.medianTier || ""}），八成落在第 ${options.findIndex((item) => item.id === summary.outcome?.p10) + 1 || "—"}–${options.findIndex((item) => item.id === summary.outcome?.p90) + 1 || "—"} 志愿之间`,
];
planSheet.rows.push([]);
planSheet.rows.push(...foot.map((line) => ({ cells: [cell(line, S.subtitle)], height: 20 })));
for (let i = 0; i < foot.length; i += 1) planSheet.merges.push(`A${planSheet.rows.length - foot.length + 1 + i}:${last}${planSheet.rows.length - foot.length + 1 + i}`);
wb.addSheet("志愿表", planSheet);

// ---------- 表二：风险核对 ----------
const levelStyle = {
  error: cell("必须处理", wb.style({ bold: true, color: C.danger.text, fill: C.danger.fill, align: "center", valign: "center", wrap: true, border: true })),
  warn: cell("建议处理", wb.style({ bold: true, color: C.reach.text, fill: C.reach.fill, align: "center", valign: "center", wrap: true, border: true })),
  info: cell("提示", wb.style({ color: C.muted, align: "center", valign: "center", wrap: true, border: true })),
};
// 检查项的类别代码换成家长看得懂的叫法
const CATEGORY = {
  ineligible: "不可填报", duplicate: "重复志愿", over_slots: "超出志愿数", under_slots: "空位未填满", nothing_evaluated: "无法估算",
  no_data: "缺数据", structure: "梯队比例", few_safety: "保底偏少", no_floor: "缺绝对保底", slide_risk: "滑档风险",
  reject_risk: "退档风险", adjust_risk: "调剂风险", gap: "概率断层", early_safety: "保底排太前", wasted_slot: "顺序倒挂",
  hopeless: "几乎录不到", low_confidence: "可靠度低", assumption: "所用假设",
};
const checkRows = checks.map((check) => [levelStyle[check.level] || levelStyle.info, cell(CATEGORY[check.code] || check.code || "数据", S.center), cell(check.message, S.body), cell((check.ids || []).join("、"), S.body)]);
const warnings = [...(assess.warnings || []), ...listWarnings()].filter((message) => !checks.some((check) => check.message === message));
wb.addSheet("风险核对", {
  cols: [{ width: 11 }, { width: 16 }, { width: 86 }, { width: 26 }],
  rows: [
    { cells: [cell("风险核对：从上到下处理，先清掉「必须处理」", S.title)], height: 30 },
    ["级别", "类别", "说明", "涉及志愿"].map((header) => cell(header, S.head)),
    ...(checkRows.length ? checkRows : [[cell("通过", tierStyle["保"]), cell("", S.center), cell("没有发现结构性问题。", S.body), cell("", S.body)]]),
    ...warnings.map((message) => [levelStyle.info, cell("数据", S.center), cell(message, S.body), cell("", S.body)]),
  ],
  freeze: { rows: 2 },
  merges: ["A1:D1"],
  autofilter: checkRows.length ? `A2:D${2 + checkRows.length}` : "",
  tabColor: "B45309",
});

// ---------- 表三：定位换算 ----------
if (locate) {
  const current = locate.current || {};
  // 位次占比只有在一分一段表覆盖到最低分时才有意义（rankShareOfTable 为数字），否则不提
  const shareText = Number.isFinite(current.rankShareOfTable) ? `；按表内累计人数 ${Number(current.tableTotal).toLocaleString("en-US")} 计，排在同类别考生的前 ${(current.rankShareOfTable * 100).toFixed(1)}%` : "";
  wb.addSheet("定位换算", {
    cols: [{ width: 10 }, { width: 12 }, { width: 24 }, { width: 24 }, { width: 10 }, { width: 14 }],
    rows: [
      { cells: [cell(`定位：${current.year} 年 ${current.score} 分，位次 ${Number(current.rank).toLocaleString("en-US")}`, S.title)], height: 30 },
      { cells: [cell(`${current.score} 分的同分考生位次区间 ${current.sameScoreBand?.[0]}–${current.sameScoreBand?.[1]}${shareText}。等效分取同位次在往年所对应的最低分，偏保守。`, S.subtitle)], height: 20 },
      ["年份", "等效分", "同位次所在分数段", "对照的控制线", "线差", "线差法等效分"].map((header) => cell(header, S.head)),
      ...locate.years.map((row) => [
        cell(row.year, S.center),
        row.beyond ? cell("超出表范围", none) : numCell(row.equivalentScore, S.center),
        cell(row.bandRange ? `${row.bandRange[0] === row.bandRange[1] ? "" : `${row.bandRange[0]}–`}${row.bandRange[1]} 分${Math.abs(row.equivalentScoreFrac - row.bandRange[1]) >= 0.1 ? `（细分 ${row.equivalentScoreFrac}）` : ""}` : "—", S.text),
        cell(row.lineName && Number.isFinite(row.line) ? `${row.lineName} ${row.line} 分` : "", S.muted),
        numCell(row.lineDiff, S.center),
        numCell(row.lineEquivalentScore, S.center),
      ]),
      [],
      { cells: [cell("线差法只作交叉核对；两种方法相差超过 10 分时以位次法为准。", S.subtitle)], height: 20 },
    ],
    freeze: { rows: 3 },
    merges: ["A1:F1", "A2:F2"],
    tabColor: "1F7A5C",
  });
}

// ---------- 表四：数据来源 ----------
const sourceRows = options.flatMap((item) =>
  (item.years || []).length
    ? item.years.map((year, i) => [cell(item.id, S.center), cell(item.school, S.text), cell((useGroup ? item.group : item.major) || "", S.text), cell(year, S.center), numCell(item.ranks[i]), numCell((item.plan || []).find((entry) => entry.year === year)?.seats), cell(item.source || "未注明", S.body), cell(item.confidence, S.center)])
    : [[cell(item.id, S.center), cell(item.school, S.text), cell((useGroup ? item.group : item.major) || "", S.text), cell("—", none), cell("—", none), cell("—", none), cell(item.problem || "", S.body), cell(item.confidence, S.center)]]
);
wb.addSheet("数据来源", {
  cols: [{ width: 8 }, { width: 22 }, { width: 18 }, { width: 9 }, { width: 12 }, { width: 11 }, { width: 60 }, { width: 9 }],
  rows: [
    { cells: [cell("数据来源：每个概率都能回溯到这里", S.title)], height: 30 },
    ["编号", "院校", useGroup ? "专业组" : "专业", "年份", "录取位次", "招生计划", "来源", "可靠度"].map((header) => cell(header, S.head)),
    ...sourceRows,
  ],
  freeze: { rows: 2 },
  merges: ["A1:H1"],
  autofilter: `A2:H${2 + sourceRows.length}`,
});

// ---------- 表五：口径说明 ----------
const config = assess.config || {};
const notes = [
  ["录取概率", "考生位次落在该志愿投档线之内的概率。算法：取近三年的录取位次（招生计划有变化的按 0.7 的弹性折算），在对数尺度上按 0.7 的年衰减加权求中心位次，再假设今年的投档线围绕它波动，波动幅度由历年离散程度和一个保守的先验合成。"],
  [`梯队划分`, `录取概率低于 ${pct(config.tiers?.reach ?? 0.45)} 为冲，低于 ${pct(config.tiers?.match ?? 0.85)} 为稳，低于 ${pct(config.tiers?.safety ?? 0.97)} 为保，其余为垫。`],
  ["表内概率", "把整张表放在一起、按「分数优先、遵循志愿、一轮投档」模拟得到的最终录到该志愿的概率。排在前面的志愿录走了，就轮不到后面，所以稳和保的志愿表内概率会低于单独看的录取概率。"],
  [`整表模拟`, `模拟 ${config.simulations ?? ""} 次。滑档概率给了一个区间：低值假设各校投档线互不相关，高值假设它们同涨同跌。真实情况在两者之间，报志愿时看高值。`],
  ["调剂与退档", "院校专业组模式下：服从调剂时，分数够投档线但不够所报专业线的，会被调剂到组内其他专业；不服从调剂的，直接退档，本批次后面的志愿全部作废。没给组内专业录取位次的，按「所报专业线比投档线严 15%」估算。"],
  ["可靠度", "高：三年数据且来源可靠；中：两年数据或来源一般；低：只有一年数据、来源弱，或办学情况有变动（首年招生、更名、缩招等）。可靠度低的志愿，概率只能当方向看。"],
  ["位次口径", "位次一律指当年同类别（物理类 / 历史类，或老高考的理 / 文）的累计人数位次。新高考首年省份的往年数据按文理对应历史物理，口径有差异，可信度打折。"],
  ["适用边界", "不适用于综合评价、强基计划、艺术体育、军校警校等有校考、政审、体检或综合折算的特殊类型招生；中外合作、专项计划、预科班等单列代码的要单独取数。"],
  ["免责", "概率是统计估算，任何一年都可能出现大小年。最终以省考试院公布的投档结果为准，填报前请逐条核对当年招生计划。"],
];
wb.addSheet("口径说明", {
  cols: [{ width: 14 }, { width: 110 }],
  rows: [{ cells: [cell("这些数字是怎么算出来的", S.title)], height: 30 }, ...notes.map(([name, body]) => [cell(name, S.label), cell(body, S.body)])],
  merges: ["A1:B1"],
});

const output = resolve(args.output || `gaokao-plan-${num(candidate.rank) || "draft"}.xlsx`);
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, wb.toBuffer());
console.log(`已生成：${output}`);
console.log(`共 ${options.length} 个志愿，${summary.evaluated} 个可估算；${checks.filter((check) => check.level === "error").length} 项必须处理，${checks.filter((check) => check.level === "warn").length} 项建议处理。`);
flushWarnings();
