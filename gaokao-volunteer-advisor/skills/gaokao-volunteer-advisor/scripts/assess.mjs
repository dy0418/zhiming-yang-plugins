#!/usr/bin/env node
/**
 * 录取概率与志愿表模拟：按历年录取位次估算每个志愿的录取概率、定冲稳保，再按平行志愿「分数优先、遵循志愿、一轮投档」
 * 的规则模拟整张表，得到滑档、退档、被调剂的概率。输入 JSON 或 CSV，字段见 ../references/locating-and-probability.md。
 *
 * 用法：node assess.mjs <input.json|input.csv> [-o <output.json>] [--rank 15800] [--year 2026] [--slots 96] [--seed 2026]
 */
import { resolve } from "node:path";
import { bool, csvRecords, fail, flushWarnings, listWarnings, num, parseArgs, parseCsv, printTable, readJsonFile, readText, resolveRef, siblingOutput, warn, writeJson } from "./lib/cli.mjs";
import { loadRankTables, rankAtScore } from "./lib/rank.mjs";
import { createNormal, normCdf, sampleSd, weightedMean } from "./lib/stats.mjs";

const USAGE = "node assess.mjs <input.json|input.csv> [-o <output.json>] [--rank 15800] [--year 2026] [--slots 96] [--seed 2026]";
const args = parseArgs(process.argv.slice(2), { booleans: ["help"], aliases: { o: "output" } });
const input = args._[0];
if (!input || args.help) fail(["需要一份输入文件（JSON 或 CSV）"], USAGE);
const inputPath = resolve(input);

// ---------- 常量 ----------
const TIER_ORDER = ["冲", "稳", "保", "垫"];
const Z90 = 1.2815515655446004; // Φ⁻¹(0.9)
const APPETITE = {
  conservative: { name: "保守", reach: [0, 0.15], match: [0.35, 0.5], safety: [0.5, 0.65] },
  balanced: { name: "均衡", reach: [0.15, 0.3], match: [0.4, 0.55], safety: [0.25, 0.4] },
  aggressive: { name: "进取", reach: [0.3, 0.45], match: [0.35, 0.45], safety: [0.15, 0.25] },
};
const STRUCTURAL = /首年|新增|首次|停招|缩招|扩招|更名|转设|升格|合并|校区|选科.{0,4}(变|调)|批次.{0,4}(变|调|合并)|大小年|爆冷|过热/;
const INELIGIBLE = /选科不符|不符合|体检受限|受限|不达标|不可填报|无资格/;

// ---------- 读入 ----------
const ALIASES = {
  id: ["id", "编号", "志愿编号", "序号"],
  school: ["school", "院校名称", "院校", "学校", "大学"],
  major: ["major", "专业名称", "专业", "专业类"],
  group: ["group", "专业组代码", "专业组名称", "院校专业组", "专业组", "组代码"],
  kind: ["kind", "志愿类型", "志愿单位", "类型"],
  obey: ["obey", "服从调剂", "是否服从调剂", "是否服从专业调剂", "调剂"],
  evidence: ["evidence", "可靠度", "数据可靠度", "证据等级", "来源等级"],
  shift: ["shift", "调整", "修正", "位次修正"],
  subject: ["subject", "选科要求", "选考科目", "选科"],
  tuition: ["tuition", "学费", "学费元每年", "学费元"],
  note: ["note", "风险与备注", "备注", "说明"],
  flags: ["flags", "风险标记", "风险点", "标记"],
  source: ["source", "数据来源", "来源", "链接"],
  majors: ["majors", "组内专业志愿", "组内专业", "专业志愿"],
  eligible: ["eligible", "可否填报", "是否符合条件"],
};
const cleanKey = (key) => key.replace(/[\s（）()【】\[\]]/g, "");
const take = (record, names) => {
  for (const name of names) if (record[name] !== undefined && record[name] !== "") return record[name];
  return undefined;
};

function csvOption(raw) {
  const record = Object.fromEntries(Object.entries(raw).map(([key, value]) => [cleanKey(key), value]));
  const option = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const value = take(record, names);
    if (value !== undefined) option[field] = value;
  }
  option.history = [];
  option.plan = [];
  option.acceptHistory = [];
  for (const [key, value] of Object.entries(record)) {
    const yearMatch = key.match(/(\d{4})/);
    if (!yearMatch || value === "") continue;
    const year = Number(yearMatch[1]);
    const lower = key.toLowerCase();
    if (/accept|可接受/.test(key) && /rank|位次/.test(lower)) option.acceptHistory.push({ year, rank: num(value) });
    else if (/rank|位次/.test(lower)) option.history.push({ year, rank: num(value) });
    else if (/seats|计划/.test(lower)) option.plan.push({ year, seats: num(value) });
    else if (/score|分数|录取分|最低分/.test(lower)) option.history.push({ year, score: num(value) });
  }
  return option;
}

let spec;
if (/\.(csv|txt)$/i.test(input)) spec = { options: csvRecords(parseCsv(readText(inputPath))).map(csvOption) };
else spec = readJsonFile(inputPath);
const candidate = { ...(spec.candidate || {}) };
for (const key of ["year", "rank", "score", "slots", "mode"]) {
  if (args[key] !== undefined) candidate[key] = key === "mode" ? args[key] : num(args[key]);
}
const currentYear = Number(candidate.year);
const rank = Number(candidate.rank);
if (!Number.isInteger(currentYear) || currentYear < 2000) fail([`需要考生的高考年份（candidate.year 或 --year），现在是 ${candidate.year ?? "空"}`], USAGE);
if (!Number.isFinite(rank) || rank < 1) fail([`需要考生的位次（candidate.rank 或 --rank），现在是 ${candidate.rank ?? "空"}。没有位次时先用 rank-convert.mjs 查一分一段表`], USAGE);

const config = {
  mode: ["major", "group"].includes(candidate.mode) ? candidate.mode : "major",
  decay: Number.isFinite(num(spec.decay)) ? num(spec.decay) : 0.7,
  planElasticity: Number.isFinite(num(spec.planElasticity)) ? num(spec.planElasticity) : 0.7,
  seed: Number.isFinite(num(args.seed ?? spec.seed)) ? Number(args.seed ?? spec.seed) : 20260625,
  simulations: Number.isFinite(num(spec.simulations)) ? Math.max(2000, Math.round(num(spec.simulations))) : 20000,
  tiers: { reach: 0.45, match: 0.85, safety: 0.97, ...(spec.tiers || {}) },
  appetite: APPETITE[spec.appetite] ? spec.appetite : "balanced",
  // 没给组内所报专业的录取位次时，默认所报专业的线比组投档线严约 7%。平行志愿下考生多半落在边际的那个组，
  // 这个假设直接决定「录到所报专业」和「被调剂」各占多少，所以能查到专业录取位的，一定要用 acceptHistory 补上
  acceptRatio: Number.isFinite(num(spec.acceptRatio)) ? num(spec.acceptRatio) : 0.93,
};
const rawOptions = Array.isArray(spec.options) ? spec.options : [];
if (!rawOptions.length) fail(["输入里没有 options（志愿列表）"], USAGE);

// ---------- 历史数据的三种写法统一成 [{ year, rank }] ----------
const fallbackYears = Array.isArray(spec.historyYears) ? spec.historyYears : [currentYear - 1, currentYear - 2, currentYear - 3];
const rankList = (value) => {
  const out = [];
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      if (typeof item === "number") out.push({ year: fallbackYears[i], rank: item });
      else if (Array.isArray(item)) out.push({ year: num(item[0]), rank: num(item[1]), seats: num(item[2]) });
      else if (item && typeof item === "object") out.push({ year: num(item.year), rank: num(item.rank ?? item.minRank), score: num(item.score), seats: num(item.seats) });
    });
  } else if (value && typeof value === "object") {
    for (const [year, amount] of Object.entries(value)) out.push({ year: Number(year), rank: Number(amount) });
  }
  return out;
};
const seatsList = (value) => {
  const out = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (Array.isArray(item)) out.push({ year: num(item[0]), seats: num(item[1]) });
      else if (item && typeof item === "object") out.push({ year: num(item.year), seats: num(item.seats ?? item.plan) });
    }
  } else if (value && typeof value === "object") {
    for (const [year, seats] of Object.entries(value)) out.push({ year: Number(year), seats: num(seats) });
  }
  return out;
};
const splitList = (value) => (Array.isArray(value) ? value : typeof value === "string" ? value.split(/[|；;]/) : []).map((item) => String(item).trim()).filter(Boolean);

// 只有最低分没有位次时，用一分一段表换算
const rankTables = {};
for (const [year, entry] of Object.entries(loadRankTables(spec.rankTables, inputPath))) rankTables[year] = entry.table;
const rankOfScore = (year, score) => rankAtScore(rankTables[year] || [], score);

// ---------- 单个志愿的阈值：对数正态分布 ----------
function thresholdOf(entries, seatsNow, shift) {
  const logs = entries.map((item) => {
    const planShift = Number.isFinite(item.seats) && item.seats > 0 && Number.isFinite(seatsNow) && seatsNow > 0 ? config.planElasticity * Math.log(seatsNow / item.seats) : 0;
    return { year: item.year, raw: item.rank, log: Math.log(item.rank) + planShift, planShift };
  });
  const weights = logs.map((item) => config.decay ** Math.max(0, currentYear - item.year));
  const mu = weightedMean(logs.map((item) => item.log), weights) + shift;
  const n = logs.length;
  const s = sampleSd(logs.map((item) => item.log));
  const sigma0 = n >= 2 ? 0.16 : 0.25;
  const sigma = Math.min(0.6, Math.max(0.08, Math.sqrt((2 * sigma0 ** 2 + (n - 1) * s ** 2) / (n + 1))));
  return { mu, sigma, planShift: weightedMean(logs.map((item) => item.planShift), weights), volatility: s };
}

const assumptions = [];
const duplicates = [];
const seenKeys = new Map();
const options = rawOptions.map((raw, index) => {
  const source = raw && typeof raw === "object" ? raw : {};
  const id = String(source.id ?? `V${String(index + 1).padStart(2, "0")}`).trim();
  const kind = ["major", "group"].includes(source.kind) ? source.kind : source.group || source.majors ? "group" : config.mode;
  const label = String(source.school ?? "").trim();
  const major = String(source.major ?? "").trim();
  const group = String(source.group ?? "").trim();
  const name = kind === "group" ? `${label} ${group}`.trim() : `${label} ${major}`.trim();
  const flags = splitList(source.flags);
  const evidenceRaw = String(source.evidence ?? "").trim().toUpperCase();
  const evidence = /^(A|高|3)/.test(evidenceRaw) ? "A" : /^(B|中|2)/.test(evidenceRaw) ? "B" : /^(C|低|1)/.test(evidenceRaw) ? "C" : "";
  const shift = Number.isFinite(num(source.shift)) ? num(source.shift) : 0;
  const plan = seatsList(source.plan);
  const seatsByYear = new Map(plan.filter((item) => Number.isFinite(item.seats)).map((item) => [item.year, item.seats]));
  const currentSeats = seatsByYear.get(currentYear);

  const history = rankList(source.history)
    .filter((item) => Number.isInteger(item.year) && item.year >= 2000 && item.year <= currentYear)
    .sort((a, b) => a.year - b.year)
    .map((item) => {
      let itemRank = item.rank;
      if (!Number.isFinite(itemRank) && Number.isFinite(item.score)) {
        const found = rankOfScore(item.year, item.score);
        itemRank = found.rank;
        if (!Number.isFinite(itemRank)) warn(`${id} ${name}：${item.year} 年只有最低分 ${item.score}，没有对应的一分一段表（rankTables），该年数据未使用`);
        else if (!found.exact) warn(`${id} ${name}：${item.year} 年的位次由最低分 ${item.score} 按 ${found.width} 分一段的粗表估算`);
      }
      return { year: item.year, rank: itemRank, ...(seatsByYear.has(item.year) ? { seats: seatsByYear.get(item.year) } : item.seats > 0 ? { seats: item.seats } : {}) };
    })
    .filter((item) => Number.isFinite(item.rank) && item.rank >= 1);

  const option = {
    id, kind, school: label, major, group, name,
    majors: splitList(source.majors),
    subject: source.subject === undefined ? "" : String(source.subject),
    tuition: source.tuition === undefined ? "" : Number.isFinite(num(source.tuition)) ? num(source.tuition) : String(source.tuition),
    note: source.note === undefined ? "" : String(source.note),
    flags, source: source.source === undefined ? "" : String(source.source),
    evidence, shift, history, plan,
    structural: flags.filter((flag) => STRUCTURAL.test(flag)),
    eligible: bool(source.eligible) ?? !flags.some((flag) => INELIGIBLE.test(flag)),
  };
  if (kind === "group") {
    option.obey = bool(source.obey);
    if (option.obey === undefined) {
      option.obey = true;
      option.obeyAssumed = true;
    }
  }
  const dupKey = `${label}|${kind === "group" ? group : major}`;
  if (label && seenKeys.has(dupKey)) duplicates.push(`${id} 与 ${seenKeys.get(dupKey)} 是同一个志愿（${dupKey.replace("|", " ")}），重复填报会白占一个名额`);
  else if (label) seenKeys.set(dupKey, id);

  if (!history.length) return { ...option, ok: false, problem: "没有可用的历年录取位次", confidence: "低" };
  const t = thresholdOf(history, currentSeats, shift);
  const z = (t.mu - Math.log(rank)) / t.sigma;
  const p = normCdf(z);
  option.ok = true;
  option.problem = "";
  option.years = history.map((item) => item.year);
  option.ranks = history.map((item) => item.rank);
  option.planShift = t.planShift;
  option.level = Math.round(Math.exp(t.mu));
  option.mu = t.mu;
  option.sigma = t.sigma;
  option.rankFor90 = Math.round(Math.exp(t.mu - Z90 * t.sigma));
  option.rankFor10 = Math.round(Math.exp(t.mu + Z90 * t.sigma));
  option.ratio = Math.exp(t.mu) / rank;
  option.p = p;
  option.tier = p < config.tiers.reach ? "冲" : p < config.tiers.match ? "稳" : p < config.tiers.safety ? "保" : "垫";

  if (kind === "group") {
    const accept = rankList(source.acceptHistory).filter((item) => Number.isFinite(item.rank) && item.rank >= 1 && item.year <= currentYear);
    if (accept.length) {
      const a = thresholdOf(accept, NaN, 0);
      option.acceptMu = a.mu;
      option.acceptSigma = a.sigma;
      option.acceptEstimated = false;
      if (a.mu > t.mu) warn(`${id} ${name}：组内所报专业的录取位次比专业组投档线还宽，口径可能不一致（专业线应不低于投档线），已按两者中较严的算`);
    } else {
      option.acceptMu = t.mu + Math.log(config.acceptRatio);
      option.acceptSigma = t.sigma;
      option.acceptEstimated = true;
    }
  }

  const points = (history.length >= 3 ? 2 : history.length === 2 ? 1 : -1) + (evidence === "A" ? 2 : evidence === "B" ? 1 : 0) - (option.structural.length ? 2 : 0) - (Math.abs(t.planShift) > 0.15 ? 1 : 0);
  option.confidence = points >= 4 ? "高" : points >= 2 ? "中" : "低";
  return option;
});

// ---------- 模拟整张表 ----------
// 能估算且考生有资格填报的志愿才参与模拟和结构检查；不可填报的留在表里，只是为了提醒把它删掉
const live = (item) => item.ok && item.eligible;
// 模拟时不得不做的假设，合并成一两条提示，明细留在输出的 JSON 里
const listed = (items) => `${items.slice(0, 6).map((item) => item.id).join("、")}${items.length > 6 ? " 等" : ""}`;
const acceptEstimated = options.filter((item) => item.acceptEstimated);
if (acceptEstimated.length) assumptions.push(`${acceptEstimated.length} 个院校专业组没有提供组内所报专业的录取位次（acceptHistory），按「所报专业线比组投档线严约 ${Math.round((1 - config.acceptRatio) * 1000) / 10}%」估算调剂风险：${listed(acceptEstimated)}。能查到所报专业录取位的要补上，否则「录到所报专业」和「被调剂」的比例只是粗估`);
const obeyAssumed = options.filter((item) => item.obeyAssumed);
if (obeyAssumed.length) assumptions.push(`${obeyAssumed.length} 个院校专业组没有说明是否服从调剂，按「服从」模拟：${listed(obeyAssumed)}`);
const lnRank = Math.log(rank);
const normal = createNormal(config.seed);
function simulate(rho) {
  const list = options;
  const final = list.map(() => 0);
  const wanted = list.map(() => 0);
  const adjusted = list.map(() => 0);
  const rejected = list.map(() => 0);
  const commonWeight = Math.sqrt(rho);
  const ownWeight = Math.sqrt(1 - rho);
  let slide = 0;
  for (let run = 0; run < config.simulations; run += 1) {
    const common = normal();
    const own = list.map(() => normal());
    let placed = false;
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (!live(item)) continue;
      const groupGap = item.mu + item.sigma * (commonWeight * common + ownWeight * own[i]) - lnRank; // 投档线位次 ÷ 考生位次 的对数
      if (groupGap <= 0) continue;
      final[i] += 1;
      placed = true;
      if (item.kind === "group") {
        const acceptGap = Math.min(groupGap, item.acceptMu + item.acceptSigma * (commonWeight * common + ownWeight * own[i]) - lnRank);
        if (acceptGap > 0) wanted[i] += 1;
        else if (item.obey) adjusted[i] += 1;
        else rejected[i] += 1;
      } else wanted[i] += 1;
      break;
    }
    if (!placed) slide += 1;
  }
  return { final, wanted, adjusted, rejected, slide };
}
const sims = { independent: simulate(0), moderate: simulate(0.5), correlated: simulate(1) };
const main = sims.moderate;
const share = (value) => value / config.simulations;
options.forEach((item, i) => {
  if (!live(item)) return;
  item.pFinal = share(main.final[i]);
  item.pWanted = share(main.wanted[i]);
  item.pAdjusted = share(main.adjusted[i]);
  item.pRejected = share(main.rejected[i]);
});

// ---------- 结构检查 ----------
const checks = [];
const add = (level, code, message, ids = []) => checks.push({ level, code, message, ids });
const evaluated = options.filter((item) => live(item));
const byTier = Object.fromEntries(TIER_ORDER.map((tier) => [tier, evaluated.filter((item) => item.tier === tier).length]));
const idsOf = (predicate) => evaluated.filter(predicate).map((item) => item.id);
const slots = Number.isFinite(num(candidate.slots)) ? Math.round(num(candidate.slots)) : null;

for (const item of options.filter((option) => !option.eligible)) add("error", "ineligible", `${item.id} ${item.name}：${item.flags.filter((flag) => INELIGIBLE.test(flag)).join("、") || "标记为不可填报"}，应从表里删掉或换成符合条件的志愿`, [item.id]);
for (const item of options.filter((option) => !option.ok)) add("warn", "no_data", `${item.id} ${item.name} 没有可用的历年录取位次，无法估算，模拟时已跳过`, [item.id]);
if (slots) {
  if (options.length > slots) add("error", "over_slots", `共 ${options.length} 个志愿，超过本省可填的 ${slots} 个`);
  else if (options.length < slots) add("warn", "under_slots", `共 ${options.length} 个志愿，还有 ${slots - options.length} 个空位`);
}
const tierShare = (tiers) => (evaluated.length ? tiers.reduce((sum, tier) => sum + byTier[tier], 0) / evaluated.length : 0);
const reach = tierShare(["冲"]);
const match = tierShare(["稳"]);
const safety = tierShare(["保", "垫"]);
if (!evaluated.length) add("error", "nothing_evaluated", "没有任何一个志愿能估算（都缺少历年录取位次），先补数据再谈排表");
const appetite = APPETITE[config.appetite];
const structureRows = [["冲", "reach", reach], ["稳", "match", match], ["保", "safety", safety]];
for (const [label, key, value] of structureRows) {
  const [low, high] = appetite[key];
  if (evaluated.length >= 5 && (value < low - 0.02 || value > high + 0.02)) add("info", "structure", `「${label}」占 ${(value * 100).toFixed(0)}%，与「${appetite.name}」策略的常见比例 ${low * 100}%–${high * 100}% 不一致。这不是错误，但要确认是有意为之`);
}
const safeties = evaluated.filter((item) => item.p >= config.tiers.match);
if (evaluated.length && safeties.length < 3) add("warn", "few_safety", `录取概率 85% 以上的志愿只有 ${safeties.length} 个，保底偏少`);
if (evaluated.length && !evaluated.some((item) => item.p >= config.tiers.safety)) add("warn", "no_floor", "没有一个概率 97% 以上的绝对保底，末尾风险不够稳");
const slide = { independent: share(sims.independent.slide), moderate: share(sims.moderate.slide), correlated: share(sims.correlated.slide) };
if (evaluated.length) {
  if (slide.correlated > 0.1) add("error", "slide_risk", `整张表全部落空（滑档）的概率最高可达 ${(slide.correlated * 100).toFixed(1)}%，必须加保底`);
  else if (slide.correlated > 0.02) add("warn", "slide_risk", `整张表全部落空（滑档）的概率为 ${(slide.independent * 100).toFixed(1)}%–${(slide.correlated * 100).toFixed(1)}%，建议再加保底`);
}
const rejectedTotal = share(main.rejected.reduce((sum, value) => sum + value, 0));
if (rejectedTotal > 0) add(rejectedTotal > 0.02 ? "warn" : "info", "reject_risk", `因不服从调剂而被退档的概率 ${(rejectedTotal * 100).toFixed(1)}%${rejectedTotal > 0.02 ? "，偏高" : ""}`, idsOf((item) => item.pRejected > 0));
const adjustedTotal = share(main.adjusted.reduce((sum, value) => sum + value, 0));
if (adjustedTotal > 0) add(adjustedTotal > 0.1 ? "warn" : "info", "adjust_risk", `被调剂到组内其他专业的概率 ${(adjustedTotal * 100).toFixed(1)}%`, idsOf((item) => item.pAdjusted > 0));
const sorted = [...evaluated].sort((a, b) => a.p - b.p);
for (let i = 1; i < sorted.length; i += 1) {
  if (sorted[i].p - sorted[i - 1].p > 0.25) add("info", "gap", `${sorted[i - 1].id}（${(sorted[i - 1].p * 100).toFixed(0)}%）到 ${sorted[i].id}（${(sorted[i].p * 100).toFixed(0)}%）之间概率断层，中间档位没有志愿`, [sorted[i - 1].id, sorted[i].id]);
}
const early = options.filter((item, index) => live(item) && item.p >= config.tiers.match && index < Math.ceil(options.length / 3));
for (const item of early) add("info", "early_safety", `${item.id} ${item.name}（概率 ${(item.p * 100).toFixed(0)}%）排在表的前三分之一，一旦投档到这里，后面更想去的志愿就没有机会了`, [item.id]);
const low = options.filter((item) => item.ok && item.confidence === "低");
if (low.length) add("info", "low_confidence", `${low.length} 个志愿的估算可靠度低（只有一年数据、来源弱或办学情况有变动）：${low.map((item) => item.id).join("、")}`, low.map((item) => item.id));
for (const message of new Set(assumptions)) add("info", "assumption", message);
for (const message of duplicates) add("error", "duplicate", message);
const hopeless = idsOf((item) => item.p < 0.03);
if (hopeless.length) add("info", "hopeless", `${hopeless.length} 个志愿的录取概率不足 3%，几乎不可能录到：${hopeless.join("、")}。冲也要冲得有意义，优先换成有把握的志愿`, hopeless);
// 顺序倒挂：平行志愿按顺序检索，一个冲或稳的志愿排在明显更稳的志愿后面，就基本轮不到。
// 表尾的保底志愿表内概率低是正常的，不在此列；这里只看录取概率不到 85% 的志愿
const misplaced = [];
options.forEach((item, index) => {
  if (!live(item) || item.p >= config.tiers.match) return;
  const ahead = options.slice(0, index).find((other) => live(other) && other.p >= item.p + 0.15);
  if (ahead && item.pFinal < 0.03) misplaced.push(`${item.id}（单独看 ${(item.p * 100).toFixed(0)}%，表内只有 ${(item.pFinal * 100).toFixed(1)}%）排在 ${ahead.id}（${(ahead.p * 100).toFixed(0)}%）之后`);
});
if (misplaced.length) add("info", "wasted_slot", `${misplaced.length} 个冲或稳的志愿排在更稳的志愿后面，基本轮不到：${misplaced.join("；")}。想去的应移到排它前面的那个志愿之前；不打算去的可以删掉，把名额让给更想去的地方`, misplaced.map((message) => message.split("（")[0]));

// ---------- 汇总 ----------
let cumulative = 0;
const median = { index: -1, p10: -1, p90: -1 };
options.forEach((item, i) => {
  if (!live(item)) return;
  cumulative += item.pFinal;
  if (median.p10 < 0 && cumulative >= 0.1) median.p10 = i;
  if (median.index < 0 && cumulative >= 0.5) median.index = i;
  if (median.p90 < 0 && cumulative >= 0.9) median.p90 = i;
});
const at = (index) => (index >= 0 ? options[index].id : "");
const summary = {
  count: options.length,
  evaluated: evaluated.length,
  slots,
  appetite: appetite.name,
  byTier,
  structure: { reach, match, safety },
  slide,
  rejected: rejectedTotal,
  adjusted: adjustedTotal,
  wanted: share(main.wanted.reduce((sum, value) => sum + value, 0)),
  safetyCount: safeties.length,
  safetyBest: evaluated.length ? Math.max(...evaluated.map((item) => item.p)) : null,
  outcome: { median: at(median.index), medianTier: median.index >= 0 ? options[median.index].tier : "", p10: at(median.p10), p90: at(median.p90) },
};

const output = {
  candidate: { ...candidate, year: currentYear, rank },
  config: { ...config, tiers: config.tiers },
  options,
  summary,
  checks,
  warnings: listWarnings(),
};

// ---------- 打印 ----------
console.log(`录取概率估算　${currentYear} 年　位次 ${rank.toLocaleString("en-US")}　共 ${options.length} 个志愿（可估算 ${evaluated.length} 个）　策略：${appetite.name}`);
printTable(
  ["序", "编号", "梯队", "院校与专业", "历年位次", "预估位次", "90%把握需", "录取概率", "表内概率", "可靠度"],
  options.map((item, index) => [
    index + 1,
    item.id,
    item.ok ? (item.eligible ? item.tier : "不可填报") : "—",
    item.name || "（未命名）",
    item.ok ? item.ranks.map((value) => value.toLocaleString("en-US")).join(" / ") : "无数据",
    item.ok ? item.level.toLocaleString("en-US") : "—",
    item.ok ? item.rankFor90.toLocaleString("en-US") : "—",
    live(item) ? `${(item.p * 100).toFixed(1)}%` : "—",
    live(item) ? `${(item.pFinal * 100).toFixed(1)}%` : "—",
    item.confidence,
  ]),
  { left: [3] }
);
console.log(`梯队：${TIER_ORDER.map((tier) => `${tier} ${byTier[tier]}`).join("　")}（冲 ${(reach * 100).toFixed(0)}% / 稳 ${(match * 100).toFixed(0)}% / 保+垫 ${(safety * 100).toFixed(0)}%）`);
console.log(`模拟 ${config.simulations} 次：录到所报志愿 ${(summary.wanted * 100).toFixed(1)}%，被调剂 ${(adjustedTotal * 100).toFixed(1)}%，退档 ${(rejectedTotal * 100).toFixed(1)}%，滑档 ${(slide.independent * 100).toFixed(1)}%–${(slide.correlated * 100).toFixed(1)}%（低值假设各校线互不相关，高值假设同步波动）。`);
if (median.index >= 0) console.log(`最可能的录取位置：第 ${median.index + 1} 志愿 ${at(median.index)}（${options[median.index].tier}），八成落在第 ${median.p10 + 1}–${median.p90 + 1} 志愿之间。`);
for (const check of checks) console.log(`${check.level === "error" ? "✗ 必须处理" : check.level === "warn" ? "△ 建议" : "· 提示"}：${check.message}`);
flushWarnings();
const outputPath = args.output ? resolve(args.output) : siblingOutput(inputPath, ".assess.json");
writeJson(outputPath, output);
console.log(`已写入：${outputPath}`);
