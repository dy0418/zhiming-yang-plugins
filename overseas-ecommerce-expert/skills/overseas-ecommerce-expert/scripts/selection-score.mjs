#!/usr/bin/env node
/**
 * 选品评分：按八个维度给候选产品打分，加权排名，标出一票否决项和估分项，给出进入测款、观察或放弃的结论。
 *
 * 用法：node selection-score.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]
 * 只依赖 Node 自带的模块。输入字段见 ../references/scripts-guide.md，完整示例在 ../references/examples/selection-example.json。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Workbook, makeStyles, colName } from "./lib/xlsx.mjs";
import { parseArgs, loadInput, reader, fail, money, pct, str, listOf, table, today } from "./lib/cli.mjs";

const USAGE = "用法：node selection-score.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]";
const args = parseArgs(process.argv.slice(2), USAGE);
if (args.help) {
  console.log(`${USAGE}

给每个候选产品按需求、竞争、利润、供应链、物流、合规、差异化、季节性八个维度打 1 到 10 分（都是越高越好），
加权得出总分并排名；写了否决项的直接否决，没有评分的维度按 5 分估并标出来。
--xlsx 额外生成一份带公式的 Excel，改权重和分数会自动重算。`);
  process.exit(0);
}
const input = loadInput(args, USAGE);

/** 维度：键、简称、全称、1 分是什么样、10 分是什么样 */
const CRITERIA = [
  ["demand", "需求", "需求规模与增速", "搜索量小且在下滑", "搜索量大，稳定或快速增长"],
  ["competition", "竞争", "竞争压力小（分高表示压力小）", "头部垄断、评论数上万、价格战激烈", "头部评论数不高，没有强势品牌"],
  ["profit", "利润", "利润空间", "净利率低于 5%，或算不过账", "净利率不低于 20%"],
  ["supply", "供应链", "供应链可得性", "难找工厂，起订量高，交期长", "产业带成熟，多家工厂可选"],
  ["logistics", "物流", "物流友好度", "大件、重货、易碎或敏感货", "小件、轻、不易碎的普货"],
  ["compliance", "合规", "合规与知识产权风险低", "需要多项认证，专利密集", "没有认证要求，也没有专利风险"],
  ["differentiation", "差异化", "差异化空间", "完全同质化，只能拼价格", "有明确的改良点或人群、场景细分"],
  ["seasonality", "季节性", "季节稳定性", "淡旺季分明", "全年需求稳定"],
];
const KEYS = CRITERIA.map(([key]) => key);
const LABEL = Object.fromEntries(CRITERIA.map(([key, short, full]) => [key, full]));
const PROFILES = {
  balanced: { name: "均衡型", weights: { demand: 0.15, competition: 0.15, profit: 0.2, supply: 0.1, logistics: 0.1, compliance: 0.15, differentiation: 0.1, seasonality: 0.05 } },
  conservative: { name: "谨慎型", weights: { demand: 0.1, competition: 0.1, profit: 0.2, supply: 0.1, logistics: 0.15, compliance: 0.25, differentiation: 0.05, seasonality: 0.05 } },
  aggressive: { name: "进攻型", weights: { demand: 0.25, competition: 0.1, profit: 0.2, supply: 0.1, logistics: 0.05, compliance: 0.1, differentiation: 0.15, seasonality: 0.05 } },
};
const DEFAULT_SCORE = 5;
const EST_LOW = 3, EST_HIGH = 8; // 估分项按 3 分和 8 分各算一遍，得到总分的可信区间

function main() {
  const r = reader();
  const profileKey = PROFILES[input.profile] ? input.profile : "balanced";
  if (input.profile !== undefined && !PROFILES[input.profile]) r.warn(`profile「${input.profile}」不认识，可选 balanced、conservative、aggressive，已改用均衡型`);
  if (input.profile === undefined) r.assume("未指定评分画像（profile），按均衡型权重计算");

  // 权重：先取画像，再用用户给的权重覆盖；被覆盖之外的维度按原比例分摊剩余权重，合计保持为 1
  const custom = input.weights && typeof input.weights === "object" ? input.weights : {};
  const overrides = {};
  for (const [key, raw] of Object.entries(custom)) {
    if (!KEYS.includes(key)) {
      r.warn(`weights 里的「${key}」不是评分维度，已忽略`);
      continue;
    }
    const value = r.get(custom, key, { name: LABEL[key], min: 0, max: 1, rate: true, silent: true });
    if (value !== undefined) overrides[key] = value;
  }
  const overrideSum = Object.values(overrides).reduce((a, b) => a + b, 0);
  if (overrideSum > 1 + 1e-9) fail(["weights 合计超过 100%，请调低后再算"]);
  const restKeys = KEYS.filter((key) => !(key in overrides));
  const restBase = restKeys.reduce((sum, key) => sum + PROFILES[profileKey].weights[key], 0);
  const weights = {};
  for (const key of KEYS) weights[key] = key in overrides ? overrides[key] : restBase > 0 ? (PROFILES[profileKey].weights[key] / restBase) * (1 - overrideSum) : 0;
  if (Object.keys(overrides).length) r.assume(`权重覆盖了 ${Object.keys(overrides).map((key) => LABEL[key]).join("、")}，其余维度按${PROFILES[profileKey].name}的原比例分摊剩余权重`);

  const passLine = r.get(input, "passLine", { name: "进入测款的分数线", def: 7, min: 0, max: 10, silent: true });
  const watchLine = r.get(input, "watchLine", { name: "观察分数线", def: 5.5, min: 0, max: 10, silent: true });
  if (watchLine > passLine) fail(["watchLine（观察线）不应高于 passLine（进入测款的分数线）"]);
  if (input.passLine === undefined || input.watchLine === undefined) r.assume(`分数线未提供，按进入测款 ${money(passLine, 1)} 分、观察 ${money(watchLine, 1)} 分判断`);

  const candidates = listOf(input.candidates).filter((c) => c && typeof c === "object");
  if (!candidates.length) fail(["至少需要一个候选产品（candidates）"]);
  const rows = candidates.map((candidate, i) => {
    const name = str(candidate.name) || `候选 ${i + 1}`;
    const given = candidate.scores && typeof candidate.scores === "object" ? candidate.scores : {};
    for (const key of Object.keys(given)) if (!KEYS.includes(key)) r.warn(`「${name}」的评分里「${key}」不是评分维度，已忽略`);
    const scores = {};
    const estimated = new Set();
    for (const key of KEYS) {
      if (given[key] === undefined || given[key] === null || given[key] === "") {
        scores[key] = DEFAULT_SCORE;
        estimated.add(key);
        r.assume(`「${name}」的「${LABEL[key]}」没有评分，按 ${DEFAULT_SCORE} 分估`);
      } else scores[key] = r.need(given, key, { name: `「${name}」的「${LABEL[key]}」评分`, min: 1, max: 10 });
    }
    for (const key of listOf(candidate.estimated)) {
      if (KEYS.includes(key)) estimated.add(key);
      else r.warn(`「${name}」的 estimated 里「${key}」不是评分维度，已忽略`);
    }
    const vetoes = listOf(candidate.vetoes).map((item) => str(item)).filter(Boolean);
    const weighted = KEYS.reduce((sum, key) => sum + weights[key] * scores[key], 0);
    const low = KEYS.reduce((sum, key) => sum + weights[key] * (estimated.has(key) ? EST_LOW : scores[key]), 0);
    const high = KEYS.reduce((sum, key) => sum + weights[key] * (estimated.has(key) ? EST_HIGH : scores[key]), 0);
    const weakest = CRITERIA.map(([key, short]) => ({ key, label: short, score: scores[key], weight: weights[key] })).filter((item) => item.score < 6).sort((a, b) => a.score - b.score || b.weight - a.weight).slice(0, 3);
    let verdict, next;
    if (vetoes.length) {
      verdict = "否决";
      next = `先处理否决项：${vetoes.join("；")}。处理不了就不做。`;
    } else if (weighted >= passLine && !estimated.size) {
      verdict = "进入测款";
      next = "小批量测款：备货量控制在能拿到点击率、转化率和广告成本数据的最低水平，先跑 profit-calc.mjs 确认单位经济成立。";
    } else if (weighted >= passLine) {
      verdict = "有希望，先补证据";
      next = `先补这几项的证据再定：${[...estimated].map((key) => LABEL[key]).join("、")}。`;
    } else if (weighted >= watchLine) {
      verdict = "观察";
      next = `补强最弱的两项：${weakest.slice(0, 2).map((item) => item.label).join("、")}；或者换个切入角度再评一次。`;
    } else {
      verdict = "放弃";
      next = "得分低于观察线，除非换方向，否则不再投入时间。";
    }
    return {
      name, scores, estimated: [...estimated], vetoes, weighted, low, high, weakest, verdict, next,
      note: str(candidate.note), margin: typeof candidate.margin === "number" ? candidate.margin : undefined,
    };
  });

  const order = { 进入测款: 0, "有希望，先补证据": 1, 观察: 2, 放弃: 3, 否决: 4 };
  const ranked = [...rows].sort((a, b) => order[a.verdict] - order[b.verdict] || b.weighted - a.weighted);
  // 名次只在没有被否决的候选里排
  ranked.forEach((row, i) => {
    row.rank = row.vetoes.length ? "" : ranked.slice(0, i).filter((x) => !x.vetoes.length).length + 1;
  });
  const count = (verdict) => rows.filter((row) => row.verdict === verdict).length;
  const allNotes = [...r.assumptions.map((n) => `假设：${n}`), ...r.warnings.map((n) => `注意：${n}`)];
  const result = {
    name: str(input.name), date: today(),
    profile: { key: profileKey, name: PROFILES[profileKey].name, weights },
    lines: { passLine, watchLine },
    candidates: ranked,
    summary: { pass: count("进入测款"), pending: count("有希望，先补证据"), watch: count("观察"), drop: count("放弃"), veto: count("否决") },
    notes: allNotes,
  };
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else console.log(renderMarkdown(result, ranked));
  if (!args.json) for (const note of allNotes) console.log(note);
  if (args.xlsx) {
    const file = resolve(args.xlsx);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, buildWorkbook(result, ranked));
    // --json 时标准输出只能有 JSON，生成结果改走标准错误输出
    (args.json ? console.error : console.log)(`${args.json ? "已生成" : "Excel 已生成"}：${file}`);
  }
}

const scoreText = (row, key) => (row.estimated.includes(key) ? `${row.scores[key]}估` : String(row.scores[key]));

function renderMarkdown(result, ranked) {
  const out = [`## 选品评分：${result.name || "未命名"}`, ""];
  out.push(`权重画像：${result.profile.name}；进入测款线 ${money(result.lines.passLine, 1)} 分，观察线 ${money(result.lines.watchLine, 1)} 分；计算日期 ${result.date}。带「估」的分数没有数据支撑，结论里会提示先补证据。`);
  out.push("");
  out.push("### 排名与结论");
  out.push("");
  out.push(table(
    ["排名", "候选产品", "加权得分", "可信区间", "结论", "需要先处理的事", "备注"],
    ranked.map((row, i) => [
      row.vetoes.length ? "—" : String(row.rank), row.name, `**${money(row.weighted, 1)}**`,
      row.estimated.length ? `${money(row.low, 1)}–${money(row.high, 1)}` : "—",
      row.verdict, row.vetoes.length ? row.next : row.weakest.length ? `弱项：${row.weakest.map((item) => `${item.label} ${money(item.score, 0)} 分`).join("、")}` : "没有明显弱项",
      [row.vetoes.length ? `否决项：${row.vetoes.join("；")}` : "", row.note, row.margin !== undefined ? `净利率 ${pct(row.margin)}` : ""].filter(Boolean).join("；"),
    ])
  ));
  out.push("");
  out.push("可信区间：把估分项分别按 3 分和 8 分各算一遍得到的总分范围。区间跨过分数线的，结论以补到证据后为准。");
  out.push("");
  const s = result.summary;
  out.push(`**小结：**${s.pass} 个可以进入测款，${s.pending} 个有希望但要先补证据，${s.watch} 个观察，${s.drop} 个放弃，${s.veto} 个被否决。`);
  out.push("");
  out.push("### 分数明细");
  out.push("");
  out.push(table(["候选产品", ...CRITERIA.map(([key, short]) => `${short} ${pct(result.profile.weights[key], 0)}`), "加权得分"], ranked.map((row) => [row.name, ...KEYS.map((key) => scoreText(row, key)), `**${money(row.weighted, 1)}**`])));
  out.push("");
  out.push("表头括号里是权重。分数都是越高越好，其中「竞争」分高表示压力小，「合规」分高表示风险低。");
  out.push("");
  out.push("### 下一步");
  out.push("");
  ranked.forEach((row) => out.push(`- **${row.name}**（${row.verdict}）：${row.next}`));
  out.push("");
  out.push("### 评分口径");
  out.push("");
  out.push(table(["维度", "全称", "1 分", "10 分"], CRITERIA.map(([, short, full, low, high]) => [short, full, low, high])));
  out.push("");
  out.push("评分是把调研结果收敛成一个判断的工具：每一分都应该能说出依据（搜索量、头部评论数、利润测算结果、工厂报价、认证要求等）。说不出来依据的，标成估分。评分不能替代利润测算和合规核查，这两项不过关的产品，分数再高也不做。");
  return out.join("\n");
}

/** 带公式的 Excel：改权重和分数，总分、排名和结论自动重算 */
function buildWorkbook(result, ranked) {
  const wb = new Workbook({ title: `选品评分：${result.name || "未命名"}`, creator: "海外电商全链路专家" });
  const S = makeStyles(wb);
  const guess = wb.style({ fmt: "0.0", border: true, fill: "FDE8D0", color: "7A4E00", align: "center" });
  const head = ["候选产品", ...CRITERIA.map(([key, short]) => `${short}（${LABEL[key]}）`), "加权得分", "排名", "否决项", "估分项数", "结论"];
  const C = Object.fromEntries(head.map((_, i) => [i, colName(i)]));
  const firstScore = colName(1), lastScore = colName(KEYS.length);
  const rows = [[{ v: "选品评分", s: S.title }], []];
  // 每推入一行，rows.length 就是这一行的 Excel 行号；公式里的行号一律从这里取，不写死
  rows.push([{ v: "进入测款的分数线", s: S.text }, { v: result.lines.passLine, s: S.inputNum }, "", "", "", "", "", "", "", "", { v: "浅黄色可以修改：权重、分数线、分数、否决项、估分项数。橙色格子是估分。", s: S.note }]);
  const passRef = `$B$${rows.length}`;
  rows.push([{ v: "观察分数线", s: S.text }, { v: result.lines.watchLine, s: S.inputNum }]);
  const watchRef = `$B$${rows.length}`;
  rows.push([]);
  rows.push([{ v: "权重", s: S.head }, ...KEYS.map((key) => ({ v: result.profile.weights[key], s: S.inputPct })), { f: `=SUM(B${rows.length + 1}:${lastScore}${rows.length + 1})`, v: 1, s: S.pct }, "", "", "", "", ""]);
  const weightRow = rows.length;
  rows.push([]);
  rows.push(head.map((v) => ({ v, s: S.head })));
  const firstRow = rows.length + 1;
  for (const row of ranked) {
    const r = rows.length + 1;
    rows.push([
      { v: row.name, s: S.input },
      ...KEYS.map((key) => ({ v: row.scores[key], s: row.estimated.includes(key) ? guess : S.inputInt })),
      { f: `=SUMPRODUCT($${firstScore}$${weightRow}:$${lastScore}$${weightRow},${firstScore}${r}:${lastScore}${r})`, v: row.weighted, s: S.totalNum },
      { v: row.rank, s: S.num0 },
      { v: row.vetoes.join("；"), s: S.input },
      { v: row.estimated.length, s: S.inputInt },
      { v: row.verdict, s: S.center },
    ]);
  }
  const lastRow = rows.length;
  // 排名和结论补成公式：排名只在没有被否决的候选里比
  const total = C[KEYS.length + 1], rankCol = C[KEYS.length + 2], vetoCol = C[KEYS.length + 3], guessCol = C[KEYS.length + 4];
  for (let i = firstRow; i <= lastRow; i += 1) {
    const cells = rows[i - 1];
    const range = (col) => `$${col}$${firstRow}:$${col}$${lastRow}`;
    cells[KEYS.length + 2] = { f: `=IF(${vetoCol}${i}<>"","",COUNTIFS(${range(vetoCol)},"",${range(total)},">"&${total}${i})+1)`, v: cells[KEYS.length + 2].v, s: S.num0 };
    cells[KEYS.length + 5] = {
      f: `=IF(${vetoCol}${i}<>"","否决",IF(AND(${total}${i}>=${passRef},${guessCol}${i}>0),"有希望，先补证据",IF(${total}${i}>=${passRef},"进入测款",IF(${total}${i}>=${watchRef},"观察","放弃"))))`,
      v: cells[KEYS.length + 5].v,
      s: S.center,
    };
  }
  wb.addSheet("评分卡", { cols: [{ width: 26 }, ...KEYS.map(() => ({ width: 13 })), { width: 12 }, { width: 8 }, { width: 30 }, { width: 11 }, { width: 20 }], rows, freeze: { rows: firstRow - 1, cols: 1 } });

  // 评分口径
  const guide = [[{ v: "评分口径", s: S.title }], [], ["维度", "全称", "1 分", "10 分"].map((v) => ({ v, s: S.head }))];
  for (const [, short, full, low, high] of CRITERIA) guide.push([{ v: short, s: S.text }, { v: full, s: S.text }, { v: low, s: S.text }, { v: high, s: S.text }]);
  guide.push([]);
  guide.push([{ v: "说明", s: S.boldText }, { v: "每一分都应该说得出依据；说不出的标成估分。评分不能替代利润测算和合规核查。", s: S.muted }]);
  wb.addSheet("评分口径", { cols: [{ width: 14 }, { width: 30 }, { width: 36 }, { width: 36 }], rows: guide });
  return wb.toBuffer();
}

main();
