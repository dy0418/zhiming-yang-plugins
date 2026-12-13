// 一分一段表的整理与查询。表里每一行的含义是「分数 → 该分数及以上的累计人数」；低分段常按 5 分或 10 分一段公布，
// 遇到粗段时按段内均匀分布估算。
import { fail, readRankTable, resolveRef, warn } from "./cli.mjs";

/**
 * 读取多年度的一分一段表，返回 { 年份: { table, complete } }。
 * source 可以是 { 2024: 表, 2025: 表 } 或 [{ year: 2024, ...表 }]；每一年的表可以写成文件路径、行数组，
 * 或 { file | rows | table, complete }（complete 表示从满分覆盖到最低分）。
 */
export function loadRankTables(source, basePath = "") {
  const entries = Array.isArray(source) ? source.map((item) => [String(item?.year ?? ""), item]) : Object.entries(source && typeof source === "object" ? source : {});
  const tables = {};
  for (const [label, item] of entries) {
    if (!/^\d{4}$/.test(label)) fail([`一分一段表的年份「${label}」不是四位数年份`]);
    const wrapped = !!item && typeof item === "object" && !Array.isArray(item) && (item.rows || item.table || item.file);
    const body = wrapped ? item.rows ?? item.table ?? item.file : item;
    const rows = readRankTable(typeof body === "string" ? resolveRef(basePath, body) : body);
    tables[label] = { table: normalizeRankTable(rows, label), complete: wrapped && item.complete === true };
  }
  return tables;
}

/** 整理成按分数降序、累计人数单调不减的数组，每一行带上段宽 width（相邻两行相差的分数）。 */
export function normalizeRankTable(rows, year = "") {
  const byScore = new Map();
  for (const item of rows) {
    const row = Array.isArray(item) ? { score: Number(item[0]), cum: Number(item[1]) } : item;
    byScore.set(row.score, Math.max(byScore.get(row.score) ?? 0, row.cum));
  }
  const table = [...byScore.entries()].map(([score, cum]) => ({ score, cum })).sort((a, b) => b.score - a.score);
  let running = 0;
  let fixed = false;
  for (const row of table) {
    if (row.cum < running) {
      row.cum = running;
      fixed = true;
    }
    running = row.cum;
  }
  if (fixed) warn(`${year} 年一分一段表的累计人数有回落（分数越低累计人数应越多），已按累计最大值修正，请核对原表`);
  return table.map((row, index) => {
    const upper = table[index - 1]?.score;
    const lower = table[index + 1]?.score;
    return { ...row, width: Math.max(1, upper !== undefined ? upper - row.score : lower !== undefined ? row.score - lower : 1) };
  });
}

/**
 * 某个位次对应的分数。返回位次所在的那一段（band 是这段覆盖的位次区间）和按段内均匀分布估算的细分分数 frac。
 * 位次超出表的累计人数时 beyond 为 true。
 */
export function scoreAtRank(table, rank) {
  const last = table[table.length - 1];
  if (!last || rank > last.cum) return { beyond: true, lowestScore: last?.score ?? null, total: last?.cum ?? 0 };
  const index = table.findIndex((row) => row.cum >= rank);
  const row = table[index];
  const above = index > 0 ? table[index - 1].cum : 0;
  const frac = row.score + (row.cum > above ? ((row.cum - rank) / (row.cum - above)) * row.width : 0);
  return { beyond: false, score: row.score, frac, width: row.width, band: [above + 1, row.cum] };
}

/**
 * 某个分数对应的累计位次，即同分考生中最靠后的那个位次。表在这一段是粗段或缺这一行时按段内均匀分布估算，此时 exact 为 false。
 * 查不到时 rank 为 NaN，reason 说明原因。
 */
export function rankAtScore(table, score) {
  if (!table.length || !Number.isFinite(score)) return { rank: NaN, exact: false, reason: "一分一段表为空" };
  const index = table.findIndex((row) => row.score === score);
  if (index >= 0) {
    const row = table[index];
    return { rank: row.cum, exact: true, width: row.width, band: [(index > 0 ? table[index - 1].cum : 0) + 1, row.cum] };
  }
  if (score > table[0].score) return { rank: NaN, exact: false, reason: "分数高于表的最高一行" };
  const last = table[table.length - 1];
  if (score < last.score) return { rank: NaN, exact: false, reason: "分数低于表的最低一行" };
  const lowerIndex = table.findIndex((row) => row.score < score);
  const lower = table[lowerIndex];
  const upper = table[lowerIndex - 1];
  const width = upper.score - lower.score;
  return { rank: Math.round(lower.cum - ((lower.cum - upper.cum) * (score - lower.score)) / width), exact: false, width, band: [upper.cum + 1, lower.cum] };
}
