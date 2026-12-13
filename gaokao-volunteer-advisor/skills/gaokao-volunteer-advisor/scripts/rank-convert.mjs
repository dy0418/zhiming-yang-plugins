#!/usr/bin/env node
/**
 * 位次换算：用一分一段表把今年的分数 / 位次换算成往年的等效分，并用线差法交叉核对。
 * 输入格式见 ../references/locating-and-probability.md。表只需要包含考生分数附近和对应位次附近的若干行。
 *
 * 用法：node rank-convert.mjs <input.json> [-o <output.json>] [--year 2026] [--score 612] [--rank 15800]
 */
import { resolve } from "node:path";
import { fail, flushWarnings, listWarnings, num, parseArgs, printTable, readJsonFile, siblingOutput, warn, writeJson } from "./lib/cli.mjs";
import { loadRankTables, rankAtScore, scoreAtRank } from "./lib/rank.mjs";

const USAGE = "node rank-convert.mjs <input.json> [-o <output.json>] [--year 2026] [--score 612] [--rank 15800]";
const args = parseArgs(process.argv.slice(2), { booleans: ["help"], aliases: { o: "output" } });
const input = args._[0];
if (!input || args.help) fail(["需要一份输入文件"], USAGE);
const inputPath = resolve(input);
const spec = readJsonFile(inputPath);

// ---------- 读入各年的一分一段表 ----------
const tables = loadRankTables(spec.tables, inputPath);
const years = Object.keys(tables).sort();
if (!years.length) fail(["输入里没有 tables（一分一段表）"], USAGE);
if (!years.length) fail(["输入里没有 tables（一分一段表）"], USAGE);

const year = String(args.year ?? spec.candidate?.year ?? years[years.length - 1]);
if (!tables[year]) fail([`tables 里没有 ${year} 年的一分一段表`], USAGE);
const current = tables[year].table;

// ---------- 考生的分数与位次 ----------
let score = num(args.score ?? spec.candidate?.score);
let rank = num(args.rank ?? spec.candidate?.rank);
if (Number.isFinite(score) && !Number.isFinite(rank)) {
  const found = rankAtScore(current, score);
  if (!Number.isFinite(found.rank)) fail([`${year} 年一分一段表里查不到 ${score} 分（${found.reason}），请补上考生分数附近的行`]);
  rank = found.rank;
  warn(found.exact ? `未提供位次，已按一分一段表取 ${score} 分的累计人数 ${rank}（同分考生中最靠后的位次，偏保守）` : `未提供位次，且一分一段表在 ${score} 分附近是 ${found.width} 分一段，位次 ${rank} 是按段内均匀分布估算的，请以成绩单上的位次为准`);
}
if (Number.isFinite(rank) && !Number.isFinite(score)) {
  const found = scoreAtRank(current, rank);
  if (found.beyond) fail([`位次 ${rank} 超出 ${year} 年一分一段表的累计人数（${found.total}），请补上更低分数的行`]);
  score = found.score;
  if (found.width > 1) warn(`一分一段表在位次 ${rank} 附近是 ${found.width} 分一段，分数按 ${score} 分计，实际可能是 ${score} 到 ${score + found.width - 1} 分`);
}
if (!Number.isFinite(rank) || rank < 1) fail([`需要考生的有效位次（现在得到的是 ${args.rank ?? spec.candidate?.rank ?? "空"}）`], USAGE);

const band = scoreAtRank(current, rank);
if (band.beyond) fail([`位次 ${rank} 超出 ${year} 年一分一段表的累计人数（${band.total}），请补上更低分数的行`]);
const givenScore = score;
score = band.score;
if (Number.isFinite(givenScore) && !(givenScore >= band.score && givenScore < band.score + band.width)) {
  warn(`${year} 年位次 ${rank} 对应的分数是 ${band.score}，与给出的分数 ${givenScore} 不一致，请核对是否同一类别（物理 / 历史、选科）的表`);
}

// 考生位次是直接给出的，就按这个位次精确换算；位次是由分数反推的，同分考生的位次有先后，按整个位次区间换算
const targets = Number.isFinite(num(args.rank ?? spec.candidate?.rank)) ? [rank, rank] : band.band;

// ---------- 往年等效分 ----------
const findLine = (lines, pattern) => {
  if (!lines || typeof lines !== "object") return NaN;
  const key = Object.keys(lines).find((name) => pattern.test(name));
  return key ? num(lines[key]) : NaN;
};
const lineOf = (yearKey, kind) => {
  const lines = spec.lines?.[yearKey];
  return kind === "special" ? findLine(lines, /特/) : findLine(lines, /本科线|本科批|二段|二本|专科/);
};
const specialNow = lineOf(year, "special");
const anchor = ["special", "undergraduate"].includes(spec.anchor) ? spec.anchor : Number.isFinite(specialNow) && score >= specialNow ? "special" : "undergraduate";
const lineName = anchor === "special" ? "特殊类型招生控制线" : "本科线";

const results = [];
for (const key of years) {
  if (key === year) continue;
  const target = tables[key].table;
  const best = scoreAtRank(target, targets[0]);
  const worst = scoreAtRank(target, targets[1]);
  const row = { year: Number(key), beyond: false };
  if (best.beyond || worst.beyond) {
    row.beyond = true;
    warn(`位次 ${rank} 超出 ${key} 年一分一段表的累计人数（${(best.beyond ? best : worst).total}），算不出 ${key} 年等效分，请补上更低分数的行`);
    results.push(row);
    continue;
  }
  const coarse = Math.max(best.width, worst.width) > 1;
  row.bandWidth = coarse ? Math.max(best.width, worst.width) : 1;
  row.equivalentScore = coarse ? Math.round(worst.frac) : worst.score;
  row.equivalentScoreFrac = Number(worst.frac.toFixed(1));
  row.bandRange = coarse ? [Math.round(best.frac), Math.round(worst.frac)] : [best.score, worst.score];
  if (coarse) warn(`${key} 年一分一段表在考生位次附近是 ${row.bandWidth} 分一段，等效分按段内均匀分布估算，误差可达 ±${Math.floor(row.bandWidth / 2)} 分`);
  const line = lineOf(key, anchor);
  const lineNow = lineOf(year, anchor);
  const lineDiff = Number.isFinite(lineNow) ? score - lineNow : NaN;
  if (Number.isFinite(line) && Number.isFinite(lineDiff)) {
    row.lineName = lineName;
    row.line = line;
    row.lineDiff = lineDiff;
    row.lineEquivalentScore = line + lineDiff;
  }
  results.push(row);
}
const equivalents = results.filter((row) => !row.beyond).map((row) => row.equivalentScore);
const summary = {
  year: Number(year),
  score,
  rank,
  sameScoreBand: band.band,
  equivalents: Object.fromEntries(results.filter((row) => !row.beyond).map((row) => [row.year, row.equivalentScore])),
  average: equivalents.length ? Math.round((equivalents.reduce((sum, value) => sum + value, 0) / equivalents.length) * 10) / 10 : null,
  min: equivalents.length ? Math.min(...equivalents) : null,
  max: equivalents.length ? Math.max(...equivalents) : null,
  spread: equivalents.length ? Math.max(...equivalents) - Math.min(...equivalents) : null,
};
const tableTotal = current[current.length - 1].cum;
// 只有表覆盖到最低分时，位次占比才是「排在全省前百分之几」
const share = tables[year].complete ? Number((rank / tableTotal).toFixed(4)) : null;

const output = {
  candidate: { ...(spec.candidate || {}), year: Number(year), score, rank },
  anchorLine: anchor,
  current: { year: Number(year), score, rank, sameScoreBand: band.band, tableTotal, rankShareOfTable: share },
  years: results,
  summary,
  warnings: listWarnings(),
};

// ---------- 打印 ----------
console.log(`位次换算　${year} 年 ${score} 分，位次 ${rank}（${score}${band.width > 1 ? `–${score + band.width - 1}` : ""} 分这一档的位次区间 ${band.band[0]}–${band.band[1]}，共 ${band.band[1] - band.band[0] + 1} 人）`);
printTable(
  ["年份", "等效分", "同位次所在分数段", "线差法等效分"],
  results.map((row) => [
    row.year,
    row.beyond ? "超出表范围" : row.bandWidth > 1 ? `${row.equivalentScore}（${row.bandWidth} 分一段，估算）` : Math.abs(row.equivalentScoreFrac - row.equivalentScore) >= 0.1 ? `${row.equivalentScore}（细分 ${row.equivalentScoreFrac}）` : String(row.equivalentScore),
    row.bandRange ? `${row.bandRange[0]}–${row.bandRange[1]}` : "—",
    Number.isFinite(row.lineEquivalentScore) ? `${row.lineEquivalentScore}（线差 ${row.lineDiff}）` : "—",
  ])
);
if (equivalents.length) console.log(`近 ${equivalents.length} 年等效分：${equivalents.join(" / ")}，平均 ${summary.average}，波动 ${summary.spread} 分。`);
if (results.some((row) => Number.isFinite(row.lineEquivalentScore))) console.log(`线差法按${lineName}折算，只作交叉核对：两种方法相差超过 10 分时以位次法为准，并在报告里写明差异。`);
if (share !== null) console.log(`该位次排在 ${year} 年同类别考生的前 ${(share * 100).toFixed(1)}%（表内累计 ${tableTotal} 人）。`);
flushWarnings();

const outputPath = args.output ? resolve(args.output) : siblingOutput(inputPath, ".locate.json");
writeJson(outputPath, output);
console.log(`已写入：${outputPath}`);
