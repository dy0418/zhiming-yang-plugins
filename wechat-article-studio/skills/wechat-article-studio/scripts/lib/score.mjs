// 标题评分：内置权重算先验分，样本库够大时按同类数据做校正。
import { cleanTitle, clamp, compactTitle, displayLength, round } from "./text.mjs";
import { VIRAL_READS, contrastTable, viralProfile } from "./corpus.mjs";
import { detectBoosts, detectRisks, lengthBand, matchFormulas } from "./features.mjs";

/** 爆款和非爆款各满这么多条，才做数据校正。 */
export const MIN_ADJUST_N = 20;
/** 爆款满这么多条，才出同类爆款画像。 */
export const MIN_PROFILE_N = 10;
/** 校正项的幅度：满分 8 分，样本越多越接近满分。 */
const ADJUST_SCALE = 8;
/** 每组满这么多条时，校正力度到 100%。 */
const ADJUST_FULL_N = 40;
const LEVEL_ORDER = { block: 0, high: 1, medium: 2, low: 3 };

export function gradeOf(score, grades) {
  if (score >= grades.A) return "A";
  if (score >= grades.B) return "B";
  if (score >= grades.C) return "C";
  return "D";
}

export const GRADE_NOTES = {
  A: "优先采用",
  B: "可用，还能再打磨",
  C: "平庸，缺少记忆点",
  D: "不建议使用",
};

/** 从文件或数组里读出候选标题：.json 取数组，.md / .txt 一行一条。 */
export function readTitles(path, readFn) {
  const extension = path.toLowerCase().split(".").pop();
  const text = readFn(path);
  if (extension === "json") {
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      return { error: `${path} 不是合法 JSON：${error.message}` };
    }
    const list = Array.isArray(data) ? data : data.titles || data.candidates;
    if (!Array.isArray(list)) return { error: `${path} 里没有标题数组：最外层应是字符串数组，或放在 titles 字段下` };
    return { titles: list.map((item) => (typeof item === "string" ? item : item && item.title) || "") };
  }
  const titles = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && !/^#{1,6}\s/u.test(line) && !/^[-=*_·•\s]+$/u.test(line))
    .map((line) => (line.startsWith("|") ? line.split("|").map((cell) => cell.trim()).filter((cell) => cell && !/^:?-{2,}:?$/u.test(cell))[0] || "" : line))
    .filter(Boolean);
  return { titles };
}

/**
 * 用样本库准备评分上下文。records 是已按类目筛过的样本，boosts 是要素表里的加分项。
 * 返回 { profile, adjustment, lifts, shrink }；lifts 是 Map，不写进 JSON。
 */
export function prepareContext(records, { boosts, minAdjustN = MIN_ADJUST_N, minProfileN = MIN_PROFILE_N } = {}) {
  const known = records.filter((record) => record.reads !== null && record.reads !== undefined);
  const viral = known.filter((record) => record.reads >= VIRAL_READS);
  const sub = known.filter((record) => record.reads < VIRAL_READS);
  const shrink = Math.min(1, Math.min(viral.length, sub.length) / ADJUST_FULL_N);
  const profile = viral.length >= minProfileN ? viralProfile(viral, boosts) : null;
  if (viral.length < minAdjustN || sub.length < minAdjustN) {
    return {
      profile,
      lifts: null,
      shrink: 0,
      adjustment: {
        enabled: false,
        nViral: viral.length,
        nSub: sub.length,
        reason: viral.length < minAdjustN ? `爆款样本只有 ${viral.length} 条，不满 ${minAdjustN} 条` : `非爆款样本只有 ${sub.length} 条，不满 ${minAdjustN} 条`,
      },
    };
  }
  const table = contrastTable(viral, sub, boosts);
  return {
    profile,
    lifts: new Map(table.map((row) => [row.id, row])),
    shrink,
    adjustment: { enabled: true, nViral: viral.length, nSub: sub.length, shrink, table },
  };
}

/** 给一个标题打分。 */
export function scoreOne(rawTitle, context) {
  const { library, features, boosts, formulas, lifts, shrink } = context;
  const title = cleanTitle(rawTitle);
  const length = displayLength(title);
  const band = lengthBand(length, library.title.length);
  const matched = detectBoosts(title, features);
  const risks = detectRisks(title, features);
  const raw = 50 + band.points + matched.reduce((sum, item) => sum + item.weight, 0) - risks.reduce((sum, item) => sum + item.weight, 0);
  const score = clamp(Math.round(raw), 0, 100);
  let adjusted = score;
  let delta = 0;
  const drivers = [];
  if (lifts) {
    let total = 0;
    for (const item of matched) {
      const row = lifts.get(item.id);
      if (!row) continue;
      const logLift = clamp(Math.log(row.lift), -1.5, 1.5);
      total += logLift;
      if (Math.abs(logLift) >= 0.3) {
        drivers.push({ id: item.id, label: item.label, lift: row.lift, points: Math.round(ADJUST_SCALE * shrink * logLift) });
      }
    }
    delta = Math.round(ADJUST_SCALE * shrink * clamp(total, -2.5, 2.5));
    adjusted = clamp(score + delta, 0, 100);
  }
  return {
    title,
    length,
    band: band.band,
    bandLabel: band.label,
    score,
    adjusted,
    delta,
    grade: gradeOf(adjusted, library.title.grades),
    boosts: matched.map(({ id, label }) => ({ id, label })),
    risks: risks.map(({ id, label, level, word }) => ({ id, label, level, word })),
    worstRisk: risks.length ? risks.reduce((worst, item) => (LEVEL_ORDER[item.level] < LEVEL_ORDER[worst.level] ? item : worst)).level : null,
    formulas: matchFormulas(title, formulas),
    drivers,
    empty: !title,
  };
}

/** 给一批候选标题打分并排名。重复的标题只保留第一条。 */
export function scoreTitles(rawTitles, context) {
  const seen = new Set();
  const items = [];
  let duplicates = 0;
  rawTitles.forEach((raw) => {
    const item = scoreOne(raw, context);
    const key = compactTitle(item.title);
    if (item.empty) return;
    if (seen.has(key)) {
      duplicates += 1;
      return;
    }
    seen.add(key);
    items.push(item);
  });
  // 排序：校正分优先，其次先验分，最后风险轻的在前。
  [...items]
    .sort((a, b) => b.adjusted - a.adjusted || b.score - a.score || riskOrder(a) - riskOrder(b))
    .forEach((item, index) => {
      item.rank = index + 1;
    });
  return { items, duplicates };
}

function riskOrder(item) {
  return item.worstRisk === null ? LEVEL_ORDER.low + 1 : LEVEL_ORDER[item.worstRisk];
}

function cell(value) {
  return String(value ?? "").replace(/\|/gu, "｜").replace(/\n/gu, " ");
}

/** 把评分结果写成 Markdown：说明、同类爆款画像、排名表。 */
export function renderTitlesMarkdown(report, { topic = "" } = {}) {
  const lines = [];
  lines.push(`# 标题评分｜${topic || "候选标题"}`, "");
  lines.push(`> ${report.note}`, "");
  const corpus = report.corpus || {};
  if (corpus.profile) {
    const { length, features } = corpus.profile;
    lines.push("## 同类爆款画像（来自样本库）", "");
    lines.push(`- 样本：${corpus.category ? `类目「${corpus.category}」的` : ""}10w+ 爆款 ${corpus.profile.n} 条`);
    lines.push(`- 标题长度：最短 ${length.min} 字，中间一半在 ${Math.round(length.q1)}—${Math.round(length.q3)} 字，中位 ${Math.round(length.median)} 字，最长 ${length.max} 字`);
    lines.push(`- 最常出现的要素：${features.filter((feature) => feature.n > 0).slice(0, 6).map((feature) => `${feature.label} ${feature.rate}%`).join("、") || "无"}`, "");
  } else {
    lines.push("## 同类爆款画像", "", corpus.exists ? `- 样本库里同类爆款不足 ${MIN_PROFILE_N} 条，本次只按内置经验库评分，没有用到样本数据。` : "- 样本库还是空的，本次只按内置经验库评分，没有用到样本数据。", "");
  }
  const adjustment = corpus.adjustment || {};
  lines.push(`- 数据校正：${adjustment.enabled ? `已启用（爆款 ${adjustment.nViral} 条，非爆款 ${adjustment.nSub} 条，力度 ${Math.round(adjustment.shrink * 100)}%）` : `未启用，${adjustment.reason || "没有可用的对照样本"}`}`, "");
  lines.push("| 排名 | 标题 | 字数 | 指数 | 等级 | 爆款要素 | 风险 | 像哪种公式 |", "|---|---|---|---|---|---|---|---|");
  for (const item of report.titles) {
    const score = item.delta ? `${item.adjusted}（先验 ${item.score}）` : String(item.adjusted);
    lines.push(
      `| ${item.rank} | ${cell(item.title)} | ${item.length} | ${score} | ${item.grade} | ${cell(item.boosts.map((boost) => boost.label).join("、")) || "无"} | ${cell(item.risks.map((risk) => `${risk.label}「${risk.word}」`).join("、")) || "无"} | ${cell(item.formulas.map((formula) => formula.name).join("、")) || "—"} |`,
    );
  }
  lines.push("", "等级：A 优先采用 · B 可用，还能再打磨 · C 平庸 · D 不建议使用。指数用来排序和解释原因，不代表阅读量。", "");
  return lines.join("\n");
}
