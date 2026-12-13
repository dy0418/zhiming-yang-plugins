#!/usr/bin/env node
/**
 * 考研报考分析：国家线查询、专业代码解释、报考池定位、分段录取率、调剂资格预检。
 *
 * 用法：node analyze.mjs <子命令> [参数]      运行 node analyze.mjs help 查看全部子命令
 * 依赖：无。需要 Node.js 18 及以上。
 *
 * 算出来的把握是模型估计，不是官方数据；内置的国家线只覆盖 2024 至 2026 三个年度，其余年度要联网核对。
 */
import { parseArgs, die, readJson, readText, r1, pct, mdTable, loadData } from "./lib/cli.mjs";
import { nationalLine, lineText, explainCode, adjustCheck, lineYears, fieldOf, disciplines, RULE_SOURCE } from "./lib/rules.mjs";
import { assessCandidate, admitBands, valueScore, decisionScore, scoreTargets, VALUE_DIMS, DEFAULTS, GAMMA, CLIMB, BALANCED, SAFE } from "./lib/model.mjs";

const HELP = `# analyze.mjs

考研报考分析的五个子命令。加 --json 输出 JSON，便于程序读取。

- node analyze.mjs line [--code 代码] --year 年份 [--zone A|B]
  查国家线。给 --code 查一个学科专业；不给 --code 打印该年全表。内置 2024 至 2026 三个年度。
- node analyze.mjs code --code 代码
  解释 4 位或 6 位专业代码：门类、一级学科或专业学位类别、命中的特别规定。
- node analyze.mjs assess --pool 报考池.json
  给报考池里的每个候选专业做定位：历年数据、分数线锚点、把握估计、档位、目标分数拆解、排序参考。
- node analyze.mjs bands --file 逐人数据.csv|json [--step 5|10]
  用复试名单与录取名单整理出的逐人数据，算各分数段的录取率。列：初试总分、是否录取。
- node analyze.mjs adjust --file 调剂.json
  调剂资格预检：按《${RULE_SOURCE.title}》逐条比对，结论分“不符合、需核对、初步符合”三档。
`;

const args = parseArgs();
const command = args._[0] || (args.help ? "help" : "");
const ratioText = (v) => (v == null ? "—" : `${r1(v)} : 1`);
// 模型估计的百分比不说满：两端写成“不到 1%”“超过 99%”。正常情况带一个前导空格，接在“保守分对应”后面。
const estText = (p) => (p < 0.005 ? "不到 1%" : p > 0.995 ? "超过 99%" : ` ${pct(p)}`);
const estCell = (p) => estText(p).trim();
const aboutText = (p) => (p < 0.005 || p > 0.995 ? estText(p) : `约 ${pct(p)}`);
const sourceOf = (y) => (/^https?:\/\//.test(y.source) ? `[${y.year}](${y.source})` : `${y.year}：${y.source}`);
const out = (text) => process.stdout.write(text.endsWith("\n") ? text : text + "\n");

function zoneArg() {
  const z = String(args.zone || "A").trim().toUpperCase();
  if (z !== "A" && z !== "B") die("--zone 只能是 A（一区）或 B（二区）");
  return z;
}

// ---------- line：国家线 ----------
function cmdLine() {
  const years = lineYears();
  const year = args.year == null ? years[years.length - 1] : String(args.year);
  const zone = zoneArg();
  if (args.code != null) {
    const line = nationalLine(args.code, args.year == null ? year : args.year, zone);
    if (args.json) return out(JSON.stringify(line, null, 2));
    if (!line.ok) return out(`查不到：${line.message}\n`);
    const notes = [];
    if (line.clinical) notes.push(`这是临床医学类专业学位：${line.clinicalNote}`);
    if (line.note) notes.push(line.note);
    if (line.minority != null) notes.push(`“少数民族高层次骨干人才计划”和享受少数民族照顾政策考生的总分要求：${line.minority}（单科要求由招生单位或当年文件规定）`);
    notes.push(`来源：教育部《${line.year}年全国硕士研究生招生考试考生进入复试的初试成绩基本要求》，${line.published} 发布，${line.url}`);
    notes.push("国家线是进入复试的底线；招生单位（或学院）可以在国家线基础上抬高要求，自主划线院校自行划定。");
    return out([lineText(line) + "。", ...notes.map((n) => `- ${n}`)].join("\n") + "\n");
  }
  const data = loadData("national-lines.json");
  const block = data.years[year];
  if (!block) return out(`内置表只有 ${years.join("、")} 三个年度的国家线，没有 ${year} 年。请联网查教育部或研招网当年公布的文件。\n`);
  const labelOf = (r) =>
    r.group === "all" ? "各学科专业" : r.group === "care" ? "工学照顾专业" : r.group === "other" ? "其他学科专业" : (r.codes || []).map((c) => (fieldOf(c) ? `${fieldOf(c).name}[${c}]` : `[${c}]`)).join("、");
  const rows = block.rows.map((r) => {
    const v = zone === "A" ? r.a : r.b;
    const disc = disciplines().find((d) => d.code === r.disc);
    return [`${disc ? disc.name : ""}[${r.disc}]`, labelOf(r), v[0], v[1], v[2], r.minority == null ? "—" : r.minority];
  });
  const head = `${year} 年${zone === "A" ? "一区（A类考生）" : "二区（B类考生）"}国家线`;
  out(`# ${head}\n\n${mdTable(["门类", "学科专业", "总分", "单科（满分=100 分）", "单科（满分>100 分）", "专项与照顾政策总分"], rows)}\n\n来源：教育部，${block.published} 发布，${block.url}。${block.minorityPolicy && block.minorityPolicy.note ? "少数民族照顾政策与骨干计划：" + block.minorityPolicy.note + "\n\n" : ""}招生单位（或学院）可以在国家线基础上抬高要求，自主划线院校自行划定。\n`);
}

// ---------- code：专业代码 ----------
function cmdCode() {
  if (args.code == null) die("用法：node analyze.mjs code --code 代码（4 位或 6 位）");
  const r = explainCode(args.code);
  if (args.json) return out(JSON.stringify(r, null, 2));
  if (!r.ok) return out(`查不到：${r.message}\n`);
  const lines = [`${r.code}：${r.discipline.name}[${r.discipline.code}]`];
  lines.push(r.field ? `一级学科或专业学位类别：${r.field.name}[${r.field.code}]，${r.type}` : `四位代码 ${r.code.slice(0, 4)} 不在 2022 年版目录里，类型未知`);
  for (const f of r.flags) lines.push(`- 命中规定：${f}`);
  for (const n of r.notes) lines.push(`- ${n}`);
  lines.push(`依据：《研究生教育学科专业目录（2022年）》（学位〔2022〕15号），2026-12-13 核对；目录如有增补，以招生单位当年招生章程为准。`);
  out(lines.join("\n") + "\n");
}

// ---------- assess：报考池定位 ----------
function cmdAssess() {
  if (!args.pool) die("用法：node analyze.mjs assess --pool 报考池.json");
  const pool = readJson(String(args.pool));
  if (!Array.isArray(pool.candidates) || !pool.candidates.length) die("报考池里没有 candidates 数组，或数组为空");
  const profile = pool.profile || {};
  const goal = profile.goal || "";
  const risk = profile.risk || BALANCED;
  const nationalOf = (c, year) => nationalLine(c.code, year, c.zone || "A");

  const results = pool.candidates.map((c) => {
    const lineOf = (y) => {
      const r = nationalOf(c, y.year);
      return r.ok ? r.total : null;
    };
    const r = assessCandidate(c, profile, { lineOf });
    const base = { id: c.id || "", school: c.school || "", college: c.college || "", major: c.major || "", code: c.code || "", type: c.type || "", mode: c.mode || "", city: c.city || "", zone: c.zone || "A", selfLine: !!c.selfLine, blockers: c.blockers || [], unknowns: c.unknowns || [], notes: c.notes || "", thisYear: c.thisYear || null };
    if (r.status !== "ok") return { ...base, ...r };
    const value = valueScore(c.value, goal);
    const decision = decisionScore(value && value.score, r.p && r.p.total, risk);
    let targets = null;
    let lineNote = "";
    if (r.score) {
      const latest = lineYears()[lineYears().length - 1];
      const line = nationalOf(c, latest);
      if (line.ok) {
        targets = scoreTargets(c, r.anchors, line);
        lineNote = `单科线按 ${line.year} 年${line.zoneName}国家线；招生单位的单科要求可能更高`;
      } else {
        targets = scoreTargets(c, r.anchors, {});
        lineNote = `查不到 ${c.code} 的国家线（${line.message}），单科线暂按 0 处理，联网核对后再用`;
      }
    }
    return { ...base, ...r, value, decision, targets, lineNote, hasScore: !!r.score };
  });

  // 数据置信度低的候选不参与排序：估计本身不可靠，排在前面的参考分没有意义，单列出来提醒先补数据
  const rankable = results.filter((r) => r.status === "ok" && r.hasScore && !r.blockers.length);
  const ranked = rankable.filter((r) => r.confidence !== "低").sort((a, b) => (b.decision ?? 0) - (a.decision ?? 0) || b.p.total - a.p.total);
  const lowConfidence = rankable.filter((r) => r.confidence === "低");
  const blocked = results.filter((r) => r.status === "ok" && r.blockers.length);
  const unusable = results.filter((r) => r.status !== "ok");
  const noscore = results.filter((r) => r.status === "ok" && !r.hasScore && !r.blockers.length);
  const result = {
    generatedOn: new Date().toISOString().slice(0, 10),
    meta: pool.meta || {},
    profile: { goal, risk, hasEst: !!(profile.est || pool.candidates.some((c) => (c.subjects || []).some((s) => s.est) || c.est)) },
    params: DEFAULTS,
    ranked,
    lowConfidence,
    blocked,
    noScore: noscore,
    unusable,
    results,
  };
  if (args.json) return out(JSON.stringify(result, null, 2));

  const lines = [];
  const title = pool.meta && pool.meta.title ? pool.meta.title : "报考定位测算";
  lines.push(`# ${title}`);
  const asOf = (pool.meta && pool.meta.asOf) || result.generatedOn;
  lines.push(`生成日期 ${result.generatedOn}｜数据截至 ${asOf}｜报考年度 ${(pool.meta && pool.meta.cycle) || "未注明"}`);
  lines.push("");
  lines.push("> 把握是模型估计，不是官方数据，也不是承诺。估计的前提和局限见文末，写进报告时不要删。");
  lines.push("");

  lines.push("## 一、一览");
  const name = (r) => [r.school, r.college, r.major].filter(Boolean).join(" ");
  const lineList = (r) => r.years.map((y) => y.line).join(" / ");
  lines.push(
    mdTable(
      ["候选专业", "代码", "复试线（历年）", "预计复试线", "稳妥分", "正常估分", "把握估计", "档位", "数据置信度", "价值分", "参考分", "备注"],
      results.map((r) => {
        if (r.status !== "ok") return [name(r), r.code, "—", "—", "—", "—", "—", "—", "—", "—", "—", r.reason];
        return [
          name(r),
          r.code || "—",
          lineList(r),
          r.anchors ? r1(r.anchors.line) : "—",
          r.anchors ? r1(r.anchors.avg) : "—",
          r.score ? r.score.exp : "未给估分",
          r.p ? estCell(r.p.total) : "—",
          r.band || "—",
          r.confidence,
          r.value ? r.value.score : "未评",
          r.decision == null ? "—" : r.decision,
          r.blockers.length ? `硬性不符合 ${r.blockers.length} 项` : r.confidence === "低" ? "数据不足，不参与排序" : r.quality.length ? `提示 ${r.quality.length} 条` : "",
        ];
      })
    )
  );
  lines.push("");

  // 章节按出现的顺序编号，空的章节跳过、不占号
  const sections = [
    ["排序参考", ranked, `按“价值分 × 把握估计的 ${GAMMA[risk] ?? GAMMA[BALANCED]} 次方”排序。价值分是五维评分折成的 0 到 100 分；稳健偏好的指数更大，更看重考得上，进取偏好的指数更小，更看重考上了值不值。数据置信度低的候选不参与排序，单列在下一节。排序只供参考，最终要看每个候选的硬性条件、你的约束和预案。\n`],
    ["数据不足的候选（不参与排序）", lowConfidence, "这些候选的历史数据太少，把握估计只能当参考。先按「数据质量与风险提示」把数据补齐，再看它的位置。\n"],
    ["有硬性不符合项的候选", blocked, "先解决表里列出的硬性不符合项，否则后面的测算没有意义。\n"],
    ["没给估分的候选", noscore, "考生没有给这些候选估分，只列出锚点，不给把握估计。\n"],
    ["没法测算的候选", unusable, ""],
  ].filter(([, list]) => list.length);
  const CN = ["一", "二", "三", "四", "五", "六", "七", "八", "九"];
  let index = 1;
  for (const [heading, list, intro] of sections) {
    index += 1;
    lines.push(`## ${CN[index - 1]}、${heading}`);
    if (intro) lines.push(intro);
    for (const r of list) lines.push(candidateBlock(r));
  }
  index += 1;
  lines.push(`## ${CN[index - 1]}、口径与假设`);
  lines.push(assumptions(result));
  out(lines.join("\n") + "\n");
}

function candidateBlock(r) {
  const L = [];
  const head = [r.school, r.college, r.major].filter(Boolean).join(" ") + (r.code ? `（${r.code}${r.type ? "，" + r.type : ""}${r.mode ? "，" + r.mode : ""}）` : "") + (r.city ? `｜${r.city}` : "");
  L.push(`### ${head}`);
  if (r.status !== "ok") {
    L.push(`没法测算：${r.reason}`);
    L.push("");
    return L.join("\n");
  }
  L.push("**历年数据**（口径：统考，不含推免）");
  L.push(
    mdTable(
      ["年份", "统考录取", "推免", "报考", "报录比", "进入复试", "复录比", "复试线", "国家线", "线差", "录取最低", "录取均分", "均分高出线"],
      r.years.map((y) => [y.year, y.admitted ?? "未公布", y.recommended ?? "未公布", y.applicants ?? "未公布", ratioText(y.ratio), y.retest ?? "未公布", ratioText(y.retestRatio), y.line, y.national ?? "—", y.lineGap == null ? "—" : (y.lineGap > 0 ? "+" : "") + y.lineGap, y.admitMin ?? "未公布", y.admitAvg ?? "未公布", y.cushion == null ? "—" : r1(y.cushion)])
    )
  );
  const sources = r.years.filter((y) => y.source).map(sourceOf);
  L.push(sources.length ? `来源：${sources.join("　")}` : "来源：未注明");
  L.push("");
  L.push("**定位**");
  const a = r.anchors;
  L.push(`- 预计今年复试线约 ${r1(a.line)} 分（历年 ${a.lineMin} 到 ${a.lineMax}，按最近的权重高加权）；录取边缘分约 ${r1(a.min)} 分；稳妥分约 ${r1(a.avg)} 分；数据置信度：${r.confidence}`);
  if (r.thisYear && r.thisYear.plan != null) L.push(`- 今年公布的招生计划：${r.thisYear.plan} 人${r.thisYear.note ? "（" + r.thisYear.note + "）" : ""}`);
  if (r.score) {
    L.push(`- 你的估分：保守 ${r.score.low} ／ 正常 ${r.score.exp} ／ 乐观 ${r.score.high}${r.score.bySubject ? "（由各科估分相加得到：正常是各科正常估分之和，保守和乐观是总分分布的 10% 和 90% 分位）" : ""}`);
    L.push(`- 把握估计：${aboutText(r.p.total)}（保守分对应${estText(r.p.low)}，乐观分对应${estText(r.p.high)}），档位：${r.band}`);
    L.push(`- 要有一半把握，初试约需 ${r.need.half} 分；要有 ${pct(DEFAULTS.safe)} 把握，约需 ${r.need.safe} 分`);
  }
  L.push(`- 模型参数：复试成绩占比 ${pct(r.params.wRetest)}，复录比 ${r1(r.params.ratio)}，贴线进复试的胜出率约 ${pct(r.params.p0)}`);
  if (r.value) L.push(`- 价值分 ${r.value.score}${r.value.partial ? "（" + r.value.missing.map((k) => VALUE_DIMS.find((d) => d[0] === k)[1]).join("、") + "未评分）" : ""}；参考分 ${r.decision == null ? "—" : r.decision}`);
  L.push("");
  if (r.quality.length) {
    L.push("**数据质量与风险提示**");
    for (const q of r.quality) L.push(`- ${q}`);
    L.push("");
  }
  if (r.blockers.length || r.unknowns.length) {
    L.push("**硬性筛选**");
    for (const b of r.blockers) L.push(`- 不符合：${b}`);
    for (const u of r.unknowns) L.push(`- 待核实：${u}`);
    L.push("");
  }
  if (r.targets) {
    L.push(`**目标分数拆解**（${r.lineNote}）`);
    L.push(mdTable(["科目", "满分", "现在估分", "过线目标", "稳妥目标", "还差", "单科线"], r.targets.rows.map((t) => [t.name, t.full, t.est, t.pass, t.safe, t.gap > 0 ? "+" + t.gap : t.gap, t.need])));
    L.push(`合计：过线目标 ${r.targets.passTotal} 分，稳妥目标 ${r.targets.safeTotal} 分。`);
    L.push("");
  } else if (r.score && !r.lineNote.startsWith("查不到")) {
    L.push("没有分科估分，做不了目标分数拆解。");
    L.push("");
  }
  if (r.notes) {
    L.push(`备注：${r.notes}`);
    L.push("");
  }
  return L.join("\n");
}

function assumptions(result) {
  const P = result.params;
  const L = [];
  L.push(`- 复试线预测：历年复试线按 ${P.weights.join("、")} 的权重加权（最近的在最前），波动的标准差取“历年标准差”与 ${P.sigmaFloor} 分中较大的一个；只有一两年数据、统考名额不超过 10 人、今年招生计划变动超过 ${pct(P.planChange)} 时，再追加波动。`);
  L.push(`- 边缘分与稳妥分：优先用“录取最低分比复试线高多少”“录取均分比最低分高多少”的历史差值；缺数据时按上浮 ${P.cushionDefault} 分、再上浮 ${P.spreadDefault} 分估计，并在提示里注明。`);
  L.push(`- 复试胜出率：贴线进复试的人，胜出率由复试成绩占比和复录比决定；初试等于边缘分时按 ${pct(P.pAtMin)}，达到录取均分时按 ${pct(P.pAtAvg)}。`);
  L.push(`- 档位：把握低于 ${pct(P.climb)} 是「${CLIMB}」，${pct(P.climb)} 到 ${pct(P.safe)} 之间是「${BALANCED}」，${pct(P.safe)} 以上是「${SAFE}」。`);
  L.push(`- 国家线来自内置的 ${lineYears().join("、")} 年官方表；其他年份要联网核对后，把数字填进报考池的 national 字段。`);
  L.push(`- 报录比只在招生单位公布了报考人数时才有；没公布不等于不热门，可以用复录比和线差判断竞争程度。`);
  L.push(`- 报考池里的每个数字都应带着年份和来源；没有来源的数字不能进报告。`);
  return L.join("\n") + "\n";
}

// ---------- bands：分段录取率 ----------
function parseRows(text, file) {
  if (/\.json$/i.test(file)) {
    const data = JSON.parse(text);
    const rows = Array.isArray(data) ? data : data.rows;
    if (!Array.isArray(rows)) die("JSON 文件应是一个数组，或带有 rows 数组的对象");
    return rows;
  }
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^\uFEFF/, "").trim()).filter(Boolean);
  if (!lines.length) die("文件是空的");
  const split = (l) => l.split(/[,;|\t ]+/).filter(Boolean);
  const first = split(lines[0]);
  let scoreIdx = 0;
  let admIdx = 1;
  let start = 0;
  if (Number.isNaN(Number(first[0]))) {
    start = 1;
    const find = (re) => first.findIndex((h) => re.test(h));
    const s = find(/初试|分数|成绩|score/i);
    const a = find(/录取|结果|是否|admit|status|拟录/i);
    if (s >= 0) scoreIdx = s;
    if (a >= 0) admIdx = a;
  }
  return lines.slice(start).map((l) => {
    const cells = split(l);
    return { score: cells[scoreIdx], admitted: cells[admIdx] };
  });
}

function cmdBands() {
  if (!args.file) die("用法：node analyze.mjs bands --file 逐人数据.csv [--step 5|10]");
  const step = args.step == null ? 10 : Number(args.step);
  if (![1, 2, 5, 10, 20].includes(step)) die("--step 只能是 1、2、5、10 或 20");
  const r = admitBands(parseRows(readText(String(args.file)), String(args.file)), step);
  if (!r) die("文件里没有可用的行（需要初试总分和是否录取两列）");
  if (args.json) return out(JSON.stringify(r, null, 2));
  const L = [];
  L.push(`# 分段录取率（${step} 分一段）`);
  L.push("");
  L.push(`样本 ${r.total} 人，其中录取 ${r.admittedTotal} 人；初试分数从 ${r.min} 到 ${r.max}。`);
  L.push("");
  const show = r.total >= 30; // 样本不足 30 人不给百分比，只给人数
  L.push(mdTable(["初试分数段", "人数", "录取", "本段录取率", "该段下限及以上人数", "其中录取", "及以上录取率"], r.bands.map((b) => [`${b.from} 到 ${b.to}`, b.n, b.admitted, show && b.n >= 5 ? pct(b.admitted / b.n) : "样本少", b.aboveN, b.aboveAdmitted, show && b.aboveN >= 5 ? pct(b.aboveAdmitted / b.aboveN) : "样本少"])));
  L.push("");
  L.push(show ? "人数少于 5 人的分数段不列百分比；这是往年的经验数据，今年考生不同，不要当成承诺。" : "样本不足 30 人：本表不给百分比，不要据此下定量结论；能拿到更多年份的逐人数据时合并后再算。");
  if (r.unknown) L.push(`有 ${r.unknown} 行的“是否录取”一栏写法认不出，已按未录取处理，请核对。`);
  out(L.join("\n") + "\n");
}

// ---------- adjust：调剂资格预检 ----------
function cmdAdjust() {
  if (!args.file) die("用法：node analyze.mjs adjust --file 调剂.json");
  const r = adjustCheck(readJson(String(args.file)));
  if (!r.ok) return out(`没法预检：${r.message}\n`);
  if (args.json) return out(JSON.stringify(r, null, 2));
  const L = [];
  L.push(`# 调剂资格预检（${r.year} 年口径）`);
  L.push("");
  L.push(`第一志愿：${[r.first.discipline, r.first.field].filter(Boolean).join(" ")}（${r.first.code}），${r.first.plan}${r.first.total != null ? `，初试总分 ${r.first.total}` : "，未提供初试成绩"}`);
  L.push("");
  for (const o of r.results) {
    L.push(`## ${o.school || "招生单位未填"} ${o.name || o.field || o.code}${o.code ? `（${o.code}，${o.zone === "B" ? "二区" : "一区"}${o.plan !== "普通" ? "，" + o.plan : ""}）` : ""}：${o.verdict}`);
    for (const it of o.items) L.push(`- ${it.level === "不符合" ? "✗ " : it.level === "需核对" ? "? " : "✓ "}${it.text}`);
    L.push("");
  }
  L.push("## 不要忘了");
  for (const t of r.reminders) L.push(`- ${t}`);
  L.push("");
  L.push(`依据：教育部《${RULE_SOURCE.title}》（${RULE_SOURCE.document}），${RULE_SOURCE.verifiedOn} 核对，${RULE_SOURCE.url}`);
  out(L.join("\n") + "\n");
}

const table = { help: () => out(HELP), line: cmdLine, code: cmdCode, assess: cmdAssess, bands: cmdBands, adjust: cmdAdjust };
if (!table[command]) {
  process.stderr.write(`不认识的子命令：${command || "（空）"}\n\n` + HELP);
  process.exit(2);
}
table[command]();
