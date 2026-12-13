#!/usr/bin/env node
// 养育决策的加权评分矩阵：把几个备选方案按几条标准打分，算出加权总分、名次，并检查结论稳不稳。
// 零依赖，离线，需要 Node.js 18 及以上。
//
//   node decision-matrix.mjs <方案.json> [--json]
//
// 方案.json 的写法：
//   {
//     "title": "2 岁孩子的照护安排",
//     "scale": "1 完全不满足 …… 5 非常满足",            可省略
//     "options": ["妈妈全职带", "老人帮忙带", "托育机构"],   也可以写成 [{ "name": "…", "note": "…" }]
//     "criteria": [
//       { "name": "孩子的安全感与依恋", "weight": 5 },       weight 是 0–10 的整数
//       { "name": "安全与照护质量", "weight": 5, "must": true }  must 标出不能妥协的标准
//     ],
//     "scores": {
//       "妈妈全职带": { "孩子的安全感与依恋": 5, "安全与照护质量": 4 },
//       "老人帮忙带": { "孩子的安全感与依恋": 4, "安全与照护质量": 3 },
//       "托育机构":   { "孩子的安全感与依恋": 3, "安全与照护质量": 3 }
//     }
//   }
// 打分是主观的，分数高低应该来自证据和这个家庭的实际情况。脚本只负责算得对、把“差距很小”和“结果取决于哪条标准”摆出来，
// 不替家庭做价值判断。

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[i + 1] !== undefined && !args[i + 1].startsWith("--") ? args[++i] : true;
  else pos.push(args[i]);
}
const die = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (flags.help === true || !pos.length) {
  console.log(
    readFileSync(fileURLToPath(import.meta.url), "utf8")
      .split("\n")
      .filter((l) => l.startsWith("//"))
      .map((l) => l.replace(/^\/\/ ?/, ""))
      .join("\n")
  );
  process.exit(pos.length ? 0 : 1);
}
if (!existsSync(pos[0])) die(`找不到文件：${pos[0]}`);
let input;
try {
  input = JSON.parse(readFileSync(pos[0], "utf8"));
} catch (e) {
  die(`文件不是合法 JSON：${e.message}`);
}

// ---------- 校验 ----------

const options = (Array.isArray(input.options) ? input.options : []).map((o) => (typeof o === "string" ? { name: o } : o));
if (options.length < 2) die("options 至少要有 2 个备选方案");
const names = options.map((o) => o && o.name);
if (names.some((n) => typeof n !== "string" || !n.trim())) die("options 里每一项都要有 name");
if (new Set(names).size !== names.length) die("options 里有重名的方案");
const criteria = Array.isArray(input.criteria) ? input.criteria : [];
if (!criteria.length) die("criteria 至少要有 1 条标准");
for (const c of criteria) {
  if (!c || typeof c.name !== "string" || !c.name.trim()) die("criteria 里每一项都要有 name");
  if (!Number.isFinite(c.weight) || c.weight < 0) die(`标准“${c.name}”的 weight 要是 0 或正数`);
}
if (criteria.every((c) => c.weight === 0)) die("所有标准的 weight 都是 0，没法排序");
if (new Set(criteria.map((c) => c.name)).size !== criteria.length) die("criteria 里有重名的标准");
const scores = input.scores ?? {};
const cell = (o, c) => {
  const v = scores[o]?.[c];
  if (!Number.isFinite(v)) die(`scores 里缺“${o}”在“${c}”上的打分`);
  if (v < 1 || v > 5) die(`“${o}”在“${c}”上的打分是 ${v}，应在 1 到 5 之间`);
  return v;
};
for (const o of names) for (const c of criteria.map((x) => x.name)) cell(o, c);

// ---------- 计算 ----------

// 给定一组权重，返回每个方案的加权总分（归一到 0–5，便于横向比较）。
const totals = (weights) => {
  const sum = weights.reduce((a, w) => a + w, 0);
  return Object.fromEntries(names.map((o) => [o, criteria.reduce((a, c, i) => a + cell(o, c.name) * weights[i], 0) / (sum || 1)]));
};
const rank = (t) => Object.entries(t).sort((a, b) => b[1] - a[1]).map(([name]) => name);

const weights = criteria.map((c) => c.weight);
const base = totals(weights);
const order = rank(base);
const top = order[0];
const second = order[1];
const margin = (base[top] - base[second]) / 5; // 归一分值上的领先幅度（0–1）

// 敏感性：把每条标准的权重单独调成 0 或翻倍，看冠军会不会换人。
const decisive = [];
for (let i = 0; i < criteria.length; i++) {
  const flips = [];
  for (const w of [0, weights[i] * 2]) {
    const trial = weights.slice();
    trial[i] = w;
    if (rank(totals(trial))[0] !== top) flips.push(w === 0 ? "去掉这条" : "权重翻倍");
  }
  if (flips.length) decisive.push({ name: criteria[i].name, flips });
}

// 硬伤：被标成 must 的标准上打分不超过 2 分的方案。
const vetoed = [];
for (const o of names) for (const c of criteria) if (c.must && cell(o, c.name) <= 2) vetoed.push(`${o}（${c.name}只有 ${cell(o, c.name)} 分）`);

if (flags.json === true) {
  console.log(JSON.stringify({ title: input.title ?? "", order, totals: base, margin, decisive, vetoed }, null, 2));
  process.exit(0);
}

// ---------- 输出 ----------

const f = (v) => v.toFixed(2);
const lines = [`## 决策矩阵：${input.title ?? "（未命名）"}`, ""];
lines.push(`备选方案 ${names.length} 个，标准 ${criteria.length} 条。打分口径：${input.scale ?? "1 完全不满足、2 较差、3 一般、4 较好、5 非常满足"}。`, "");
lines.push("| 标准（权重） | " + names.join(" | ") + " |", "|---|" + names.map(() => "---").join("|") + "|");
for (const c of criteria) lines.push(`| ${c.name}（${c.weight}${c.must ? "，不可妥协" : ""}） | ${names.map((o) => cell(o, c.name)).join(" | ")} |`);
lines.push(`| **加权总分（满分 5）** | ${names.map((o) => `**${f(base[o])}**`).join(" | ")} |`, "");
lines.push("### 排序", "");
order.forEach((o, i) => lines.push(`${i + 1}. **${o}**：${f(base[o])}${options.find((x) => x.name === o)?.note ? `　${options.find((x) => x.name === o).note}` : ""}`));
lines.push("");
lines.push("### 这个结论稳不稳", "");
if (margin < 0.1) lines.push(`- 前两名只差 ${f((base[top] - base[second]))} 分（不到满分的 10%），**算不上分出高下**。这种情况不值得继续抠分数，更有用的是做小规模试用，或者回到家庭的价值观来定。`);
else lines.push(`- 第一名领先第二名 ${f(base[top] - base[second])} 分。`);
if (decisive.length) {
  lines.push(`- 结果取决于这几条标准的权重，值得和家里人确认是不是真的这么看重：${decisive.map((d) => `${d.name}（${d.flips.join("、")}就会换人）`).join("；")}。`);
} else lines.push("- 任何一条标准的权重去掉或翻倍，第一名都不变，结论对权重不敏感。");
if (vetoed.length) lines.push(`- 有方案在“不可妥协”的标准上得分很低：${vetoed.join("；")}。除非情况有变，不建议选。`);
lines.push("");
lines.push("分数是主观打分，不是测量值。写进文件时，每个分数后面都要说得出依据：是证据、是这家人的实际条件，还是一时感觉。");
console.log(lines.join("\n"));
