#!/usr/bin/env node
// 申论批改的客观测量：字数、段落、要点标记、格式要素、要点关键词命中。零依赖，需要 Node.js 18 及以上。
//
//   node shenlun-grade.mjs grade --answer 答案.md --type 归纳概括 --score 20 --limit 200 [--rubric 量表.json] [--genre 倡议书] [--json]
//   node shenlun-grade.mjs rubric --type 贯彻执行 --score 25 --limit 400 --genre 倡议书 --points "完善基础设施|道路" "加强宣传" [--out 量表.json]
//
// 脚本只做能数、能对的客观部分：字数按答题卡格数算（汉字、标点、数字各占一格），要点按关键词匹配。
// 关键词认不出换了说法的要点，所以结果只是给批改者打底——未命中的要点必须人工读一遍再定分。
//
// 题型 --type：归纳概括、综合分析、提出对策、贯彻执行、文章写作。
// 文种 --genre（贯彻执行用）：倡议书、讲话稿、通知、短评、编者按、汇报提纲……用来决定该查哪些格式要素；题干说不要求格式时加 --no-format。
// 量表（--rubric 的 JSON）：
//   { "points": [ { "point": "要点的规范表述", "weight": 2, "keywords": ["关键词", "同义表述"], "match": "any" | "all" } ],
//     "structureScore": 2 }
//   weight 不给就平均分；keywords 不给就标成“待人工评定”；一个要点里有多个关键词时默认含任意一个算命中，match 写 all 要全部含。
// 命令行直接给要点：--points "完善基础设施|道路" "加强宣传"（竖线分隔同义表述，分值平均分）。

import { parseArgs, die, readText, readJson, writeText, pct, r1, num, today } from "./lib/cli.mjs";

const HELP = `申论批改的客观测量

  grade   测量一份答案：字数、段落、要点标记、格式要素、要点关键词命中
          node shenlun-grade.mjs grade --answer 答案.md --type 归纳概括 --score 20 --limit 200 [--rubric 量表.json] [--json]
  rubric  生成评分量表模板
          node shenlun-grade.mjs rubric --type 贯彻执行 --score 25 --limit 400 --genre 倡议书 --points "完善基础设施|道路" "加强宣传" [--out 量表.json]

--answer   答案文件（.md / .txt），一段一行。
--type     题型：归纳概括、综合分析、提出对策、贯彻执行、文章写作。
--score    本题满分，默认 20。--limit 字数上限（必填）。--min 字数下限（文章写作常用，例如 1000）。
--rubric   评分量表 JSON（格式见脚本开头）。--points 直接给要点，可以跟多个，每个要点平均分；也可以不加 --points，直接把要点写成位置参数。
--genre    贯彻执行题的文种，决定查哪些格式要素。--no-format 题干不要求格式时加上。
--structure 量表之外留给条理、格式的分值（只在用 --points 时生效）。
--json     输出 JSON。`;

const TYPES = ["归纳概括", "综合分析", "提出对策", "贯彻执行", "文章写作"];
const TYPE_ALIAS = { 概括: "归纳概括", 归纳: "归纳概括", 概括题: "归纳概括", 分析: "综合分析", 对策: "提出对策", 贯彻: "贯彻执行", 应用文: "贯彻执行", 大作文: "文章写作", 作文: "文章写作", 文章: "文章写作" };

/** 文种 → 需要检查的格式要素。必：缺了要扣分；宜：建议有；可：可有可无；无：这个文种通常不写。 */
const GENRES = [
  [/倡议|公开信|感谢信|道歉信|表扬信|慰问信|回复信|信$/, "书信倡议类", { title: "必", salutation: "必", signature: "必", date: "必" }],
  [/讲话稿|发言稿|致辞|演讲稿|讲解稿|开场白/, "讲话发言类", { title: "宜", salutation: "必", signature: "可", date: "可" }],
  [/通知|通报|公告|通告|方案|建议书|宣传稿|指导意见|办法/, "通知文告类", { title: "必", salutation: "可", signature: "必", date: "必" }],
  [/短评|评论|编者按|导语|引言/, "评论按语类", { title: "必", salutation: "无", signature: "无", date: "无" }],
  [/提纲|汇报|报告|材料|简介|要点|总结|备忘|笔记/, "提纲材料类", { title: "宜", salutation: "无", signature: "无", date: "无" }],
];
const ELEMENTS = [["title", "标题"], ["salutation", "称谓"], ["signature", "落款"], ["date", "日期"]];

const START_MARK = /^(?:第[一二三四五六七八九十\d]{1,3}(?:[，,、.．：:）)]|$)|[一二三四五六七八九十]{1,3}[、，,.．：:）)]|[（(][一二三四五六七八九十\d]{1,3}[)）]|[①-⑳]|\d{1,2}[.、．：:）)]|一是|二是|三是|四是|五是|六是|首先|其次|再次|此外|另外)/;
// 段首的序号（一、1.（一）①第X），不含“一是”这类词
const ORDINAL_MARK = /^(?:第[一二三四五六七八九十\d]{1,3}(?:[，,、.．：:）)]|$)|[一二三四五六七八九十]{1,3}[、，,.．：:）)]|[（(][一二三四五六七八九十\d]{1,3}[)）]|[①-⑳]|\d{1,2}[.、．：:）)）])/;
const INLINE_MARK = /[①-⑳]|(?:^|[。；;！？\s])(?:一是|二是|三是|四是|五是|六是|首先|其次|再次|此外|另外)/g;
const DATE_RE = /^(?:[XxＸ×]{2,4}|\d{2,4})\s*年\s*(?:[XxＸ×]{1,2}|\d{1,2})\s*月\s*(?:[XxＸ×]{1,2}|\d{1,2})\s*日$/;
const SALUT_RE = /^.{2,25}[：:]$/u;
// 以对策动词开头的句子：允许前面带“一是”“1.”“（一）”这类序号
const COUNTER_RE =
  /(?:^|[。；;！？\n])[ \t]*(?:(?:一是|二是|三是|四是|五是|六是|首先|其次|再次|最后)|第[一二三四五六七八九十\d]{1,3}[，,、.．：:）)]?|[（(]?[一二三四五六七八九十\d]{1,3}[)）.、．:：]?|[①-⑳])?[ \t]*(?:加强|完善|建立|健全|推进|强化|加大|鼓励|引导|落实|规范|优化|提升|严格|开展|实施|拓宽|设立|增加|减少|取缔|整治|推广|引入|制定|明确|统筹|压实|创新|丰富|搭建|依托|发动|组织)/g;

const norm = (s) =>
  String(s ?? "")
    .replace(/[\s\p{P}\p{S}]/gu, "")
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .toLowerCase();
const width = (s) => [...s].length;

function detectFormat(paras) {
  const first = paras[0] || "";
  const last = paras[paras.length - 1] || "";
  const prevLast = paras.length > 1 ? paras[paras.length - 2] : "";
  const dateIdx = paras.findIndex((p, i) => i > 0 && DATE_RE.test(p));
  const shortLine = (p) => p && width(p) <= 25 && !/[。！？；，]/.test(p) && !/^\d/.test(p);
  const title = paras.length > 1 && width(first) <= 30 && !/[。！？；]/.test(first) && !SALUT_RE.test(first) && !DATE_RE.test(first);
  return {
    title,
    salutation: paras.slice(0, 4).some((p) => SALUT_RE.test(p)),
    // 落款：末尾（有日期时取日期的上一行）那一行是短句、不带标点
    signature: paras.length >= 3 && (dateIdx === paras.length - 1 ? shortLine(prevLast) : shortLine(last)),
    date: dateIdx !== -1,
  };
}

function measure(text, type) {
  const paras = text.split("\n").map((s) => s.trim()).filter(Boolean);
  const compact = paras.join("");
  const chars = width(compact.replace(/[\p{Zs}\t]/gu, ""));
  const han = (compact.match(/\p{Script=Han}/gu) || []).length;
  const alnum = (compact.match(/[0-9A-Za-z０-９Ａ-Ｚａ-ｚ]/g) || []).length;
  const format = detectFormat(paras);
  // 文章写作的第一行若是标题，统计句子时不算进去
  const body = type === "文章写作" && format.title ? paras.slice(1) : paras;
  const paraWidths = paras.map(width);
  const sentences = body.flatMap((p) => p.split(/[。！？!?]+/).map((s) => s.trim()).filter(Boolean)).map(width);
  const out = {
    chars,
    han,
    alnum,
    punct: chars - han - alnum,
    paragraphs: paras.length,
    paraWidths,
    // 要点标记的总数：段首序号 + “一是、二是、首先、其次”这类词
    pointMarks: body.reduce((a, p) => a + (p.match(INLINE_MARK) || []).length + (ORDINAL_MARK.test(p) ? 1 : 0), 0),
    avgSentence: sentences.length ? r1(sentences.reduce((a, b) => a + b, 0) / sentences.length) : 0,
    maxSentence: sentences.length ? Math.max(...sentences) : 0,
    format,
  };
  if (type === "提出对策") out.counterVerbs = (body.join("\n").match(COUNTER_RE) || []).length;
  return out;
}

function resolveType(value, fallback) {
  const v = String(value || fallback || "").trim();
  if (TYPES.includes(v)) return v;
  if (TYPE_ALIAS[v]) return TYPE_ALIAS[v];
  return null;
}

function resolveGenre(value) {
  const v = String(value || "").trim();
  if (!v) return null;
  const hit = GENRES.find(([re]) => re.test(v));
  return hit ? { name: v, group: hit[1], expect: hit[2] } : { name: v, group: "未收录的文种", expect: null };
}

/** 读取量表：--rubric 文件优先，其次 --points。返回 { points, structureScore, warnings }。 */
function loadRubric(fullScore, extraPoints) {
  const warnings = [];
  if (args.rubric) {
    const data = readJson(String(args.rubric));
    const points = Array.isArray(data) ? data : data.points;
    if (!Array.isArray(points) || !points.length) die(`量表里没有要点：${args.rubric}`);
    const structureScore = Number(data.structureScore ?? 0) || 0;
    if (!(structureScore >= 0 && structureScore < fullScore)) die(`量表的 structureScore 要在 0 到满分之间，收到的是：${data.structureScore}`);
    const toPoint = (p, i) => {
      if (typeof p === "string") return { id: i + 1, point: p, weight: null, keywords: [], match: "any", source: "" };
      const rawWeight = p.weight ?? p.score;
      const weight = rawWeight !== undefined && rawWeight !== null && Number.isFinite(Number(rawWeight)) ? Number(rawWeight) : null;
      const kws = [].concat(p.keywords ?? p.keys ?? []).map(String).filter(Boolean);
      return { id: p.id ?? i + 1, point: String(p.point ?? p.name ?? `要点 ${i + 1}`), weight, keywords: kws, match: p.match === "all" ? "all" : "any", source: p.source || "" };
    };
    const pts = points.map(toPoint);
    const budget = fullScore - structureScore;
    const given = pts.filter((p) => p.weight !== null);
    if (!given.length) {
      // 一个分值都没给：平均分
      for (const p of pts) p.weight = r1(budget / pts.length);
    } else {
      if (given.length < pts.length) {
        // 有的给了、有的没给：没给的按给了的平均分值计，不能当成 0 分
        const mean = given.reduce((a, p) => a + p.weight, 0) / given.length;
        for (const p of pts) if (p.weight === null) p.weight = mean;
        warnings.push(`量表里有 ${pts.length - given.length} 个要点没给分值，已按其余要点的平均分值计。`);
      }
      const sum = pts.reduce((a, p) => a + p.weight, 0);
      if (Math.abs(sum - budget) > 0.05) warnings.push(`量表的要点分值合计 ${r1(sum)} 分，满分去掉条理格式分后是 ${budget} 分；已按比例折算。`);
      for (const p of pts) p.weight = r1((p.weight / sum) * budget);
    }
    return { points: pts, structureScore, warnings };
  }
  if (args.points || extraPoints.length) {
    // --points 后面可以跟多个要点；写在 --points 后面的和直接写成位置参数的都算
    const items = [...[].concat(args.points || []), ...extraPoints].map((s) => String(s).trim()).filter(Boolean);
    const structureScore = Number(args.structure ?? 0) || 0;
    if (!(structureScore >= 0 && structureScore < fullScore)) die(`--structure 要在 0 到满分之间，收到的是：${args.structure}`);
    const w = r1((fullScore - structureScore) / items.length);
    return {
      structureScore,
      warnings: [],
      points: items.map((s, i) => {
        const parts = s.split("|").map((x) => x.trim()).filter(Boolean);
        return { id: i + 1, point: parts[0], weight: w, keywords: parts, match: "any", source: "" };
      }),
    };
  }
  return { points: [], structureScore: 0, warnings: [] };
}

/** 按关键词逐个要点比对。没有关键词的要点标 manual。 */
function matchPoints(points, paras) {
  const normParas = paras.map(norm);
  const whole = normParas.join("");
  return points.map((p) => {
    if (!p.keywords.length) return { ...p, status: "manual", hit: null, para: null };
    const kws = p.keywords.map(norm).filter(Boolean);
    const hits = kws.filter((k) => whole.includes(k));
    const ok = p.match === "all" ? kws.length > 0 && hits.length === kws.length : hits.length > 0;
    let para = null;
    if (ok) {
      const k = p.match === "all" ? kws[kws.length - 1] : hits[0];
      const idx = normParas.findIndex((t) => t.includes(k));
      para = idx + 1;
    }
    return { ...p, status: ok ? "hit" : "miss", hit: ok ? (p.match === "all" ? kws.join("＋") : hits[0]) : null, para };
  });
}

/** 把测量结果变成一行行问题清单。 */
function findings(m, { type, limit, min, genre, noFormat }) {
  const out = [];
  const push = (level, text) => out.push({ level, text });
  if (limit) {
    if (m.chars > limit) push("high", `超出字数 ${m.chars - limit} 字：答题卡格子不够，超出的部分写不上去；删修饰语、合并同类项`);
    else if (min && m.chars < min) push("high", `字数不足：${m.chars} 字，离下限 ${min} 字还差 ${min - m.chars} 字；多半是论证没展开或要点没写全`);
    else if (!min && m.chars < limit * 0.75) push("low", `只写了 ${m.chars} 字，不到上限的 ${pct(0.75)}：可能是要点不全，也可能概括得太简，逐条对照材料再找一遍`);
    else if (type === "文章写作") push("ok", `字数 ${m.chars} 字，没有超出${min ? ` ${min}–${limit} 字的要求` : `上限 ${limit} 字`}`);
  }
  if (type === "文章写作") {
    if (!m.format.title) push("high", "没有检测到标题（首行应是不带句号的一行短句）");
    const body = m.paragraphs - (m.format.title ? 1 : 0);
    if (m.paragraphs > 1 && body < 5) push("high", `正文只有 ${body} 段，通常是开头、三个分论点、结尾共五段以上；分论点可能没有分开写`);
    const widths = m.format.title ? m.paraWidths.slice(1) : m.paraWidths;
    if (widths.length >= 4) {
      if (widths[0] > 260) push("mid", `开头 ${widths[0]} 字，偏长；开头控制在 150–200 字，尽快亮出总论点`);
      if (widths[widths.length - 1] > 260) push("low", `结尾 ${widths[widths.length - 1]} 字，偏长；结尾 100–150 字收束即可`);
      const thin = widths.slice(1, -1).filter((w) => w < 150).length;
      if (thin) push("mid", `有 ${thin} 个中间段不足 150 字，论证没有展开：每段补一个例证或道理分析`);
    }
  } else {
    if (m.paragraphs === 1 && m.chars > 80) {
      if (m.pointMarks) push("low", "要点都写在一行里：已有“一是、二是”的条理，誊写时每个要点另起一行更醒目");
      else push("mid", "只有一段，也没有序号：小题按要点分条写（序号加关键词），阅卷按点找分");
    }
    if (m.paragraphs > 1 && m.pointMarks === 0) push("mid", "分段了但没有序号或“一是、二是”这类标记，要点不醒目");
    if (m.avgSentence > 35) push("low", `平均句长 ${m.avgSentence} 字，偏长；一句一个要点，长句拆短`);
  }
  if (type === "提出对策" && m.counterVerbs === 0) push("mid", "没有识别到以“加强、完善、建立”这类动词开头的句子：对策要写成“动词＋做什么”，不要只描述问题");
  if (type === "贯彻执行" && !noFormat) {
    const f = m.format;
    if (genre && genre.expect) {
      for (const [key, name] of ELEMENTS) {
        const e = genre.expect[key];
        if (e === "必" && !f[key]) push("high", `缺${name}：${genre.name}必须有${name}`);
        else if (e === "宜" && !f[key]) push("low", `没有${name}：${genre.name}一般要写${name}`);
        else if (e === "无" && f[key]) push("low", `写了${name}：${genre.name}通常不写${name}`);
      }
    } else if (!f.title) push("low", "没有检测到标题；题干没说不要求格式时，应用文一般要有标题");
  }
  if (!out.length) push("ok", "客观项目没有发现明显问题");
  return out;
}

function grade(extraPoints) {
  const type = resolveType(args.type);
  if (!type) die(`--type 要填题型：${TYPES.join("、")}（收到的是：${args.type || "未填"}）`);
  if (!args.answer) die("必须给答案文件：--answer 答案.md");
  const text = readText(String(args.answer));
  if (!text.trim()) die(`答案文件是空的：${args.answer}`);
  const fullScore = num(args.score, "--score（本题满分）", { min: 1, max: 200, fallback: 20 });
  const limit = Number(args.limit);
  if (!(limit > 0)) die("必须给字数上限：--limit（看题干“不超过 X 字”）");
  const min = args.min !== undefined ? num(args.min, "--min（字数下限）", { min: 0 }) : null;
  const genre = type === "贯彻执行" ? resolveGenre(args.genre) : null;
  const { points, structureScore, warnings } = loadRubric(fullScore, extraPoints);
  const m = measure(text, type);
  const paras = text.split("\n").map((s) => s.trim()).filter(Boolean);
  const matched = matchPoints(points, paras);
  const sum = (status) => r1(matched.filter((p) => status.includes(p.status)).reduce((a, p) => a + p.weight, 0));
  const confirmed = sum(["hit"]);
  const pending = sum(["miss", "manual"]);
  const issues = findings(m, { type, limit, min, genre, noFormat: !!args["no-format"] });
  const result = {
    generated: today(),
    answer: String(args.answer),
    type,
    genre: genre ? { name: genre.name, group: genre.group, expect: genre.expect } : null,
    fullScore,
    wordLimit: limit,
    wordMin: min,
    measured: m,
    rubric: matched,
    score: { confirmed, pending, structure: structureScore, low: confirmed, high: r1(confirmed + pending + structureScore) },
    findings: issues,
    warnings,
  };
  if (args.json) return console.log(JSON.stringify(result, null, 2));
  console.log(render(result));
}

function render(r) {
  const m = r.measured;
  const out = [`# 申论批改测量：${r.type}（${r.fullScore} 分${r.genre ? "，" + r.genre.name : ""}）`, ""];
  out.push("## 一、客观测量");
  const range = r.wordMin ? `${r.wordMin}–${r.wordLimit} 字` : `不超过 ${r.wordLimit} 字`;
  const verdict = m.chars > r.wordLimit ? `超出 ${m.chars - r.wordLimit} 字` : r.wordMin && m.chars < r.wordMin ? `比下限少 ${r.wordMin - m.chars} 字` : "符合";
  const rows = [
    ["字数（按答题卡格数，含标点）", `${m.chars}`, range, verdict],
    ["其中汉字／标点符号／数字字母", `${m.han}／${m.punct}／${m.alnum}`, "", ""],
    ["段落数（非空行）", `${m.paragraphs}`, r.type === "文章写作" ? "含标题在内 6–8 段为常见结构" : "按要点分条", ""],
  ];
  if (r.type !== "文章写作") rows.push(["识别到的要点标记", `${m.pointMarks} 个`, "", ""]);
  rows.push(["平均句长／最长句", `${m.avgSentence}／${m.maxSentence} 字`, "平均句长 30 字以内", ""]);
  if (r.type === "提出对策") rows.push(["以对策动词开头的句子", `${m.counterVerbs}`, "", ""]);
  if (r.type === "贯彻执行") {
    const f = m.format;
    const mark = (k) => (f[k] ? "有" : "无");
    const nameOf = Object.fromEntries(ELEMENTS);
    const expectNote = r.genre && r.genre.expect ? `（${r.genre.name}：${Object.entries(r.genre.expect).map(([k, v]) => `${nameOf[k]}${v}`).join("，")}）` : "（按文种）";
    rows.push(["格式要素：标题／称谓／落款／日期", `${mark("title")}／${mark("salutation")}／${mark("signature")}／${mark("date")}`, expectNote, ""]);
  }
  if (r.type === "文章写作") {
    rows.push(["标题", m.format.title ? "有" : "没有检测到", "", ""]);
    rows.push(["各段字数", m.paraWidths.join("／"), "", ""]);
  }
  out.push("| 项目 | 结果 | 要求 | 判断 |");
  out.push("| --- | --- | --- | --- |");
  for (const row of rows) out.push(`| ${row[0]} | ${row[1]} | ${row[2]} | ${row[3]} |`);
  out.push("");
  if (r.rubric.length) {
    out.push("## 二、要点比对（脚本按关键词匹配，结果要人工复核）");
    out.push("| # | 要点 | 分值 | 命中关键词 | 结果 |");
    out.push("| --- | --- | --- | --- | --- |");
    for (const p of r.rubric) {
      const st = p.status === "hit" ? `命中（第 ${p.para} 段）` : p.status === "miss" ? "未命中，需人工判断" : "无关键词，待人工评定";
      out.push(`| ${p.id} | ${p.point} | ${p.weight} | ${p.hit || "—"} | ${st} |`);
    }
    out.push("");
    out.push("## 三、分数区间");
    out.push(`- 关键词能确认的：${r.score.confirmed} 分`);
    if (r.score.pending) out.push(`- 待人工评定的：${r.score.pending} 分（未命中的要点要读原文确认是否换了说法；没有关键词的条目整体由批改者评定）`);
    if (r.score.structure) out.push(`- 条理与格式：最多 ${r.score.structure} 分，由批改者评定`);
    out.push(`- 区间：${r.score.low} 到 ${r.score.high} 分（满分 ${r.fullScore}）`, "");
  } else out.push("没有给评分量表（--rubric 或 --points），只做了客观测量，不估分。", "");
  out.push(`## ${r.rubric.length ? "四" : "二"}、脚本发现的问题`);
  for (const f of r.findings) out.push(`- ${f.level === "high" ? "【要改】" : f.level === "mid" ? "【注意】" : f.level === "low" ? "【可改】" : "【正常】"}${f.text}`);
  for (const w of r.warnings) out.push(`- 【提醒】${w}`);
  out.push("");
  out.push("说明：字数按答题卡格数计算，汉字、标点、数字、字母各占一格；关键词匹配认不出换了说法的要点，未命中不等于没写到。");
  return out.join("\n");
}

function rubric(extraPoints) {
  const type = resolveType(args.type);
  if (!type) die(`--type 要填题型：${TYPES.join("、")}`);
  const fullScore = num(args.score, "--score（本题满分）", { min: 1, max: 200, fallback: 20 });
  const limit = Number(args.limit);
  if (!(limit > 0)) die("必须给字数上限：--limit");
  const genre = type === "贯彻执行" ? resolveGenre(args.genre) : null;
  if (type === "贯彻执行" && !genre) die("贯彻执行题请用 --genre 给文种（例如 倡议书、讲话稿、短评），用来提示格式要素");
  const structureScore = Number(args.structure ?? (type === "贯彻执行" ? Math.round(fullScore * 0.2) : 0)) || 0;
  if (!(structureScore >= 0 && structureScore < fullScore)) die(`--structure 要在 0 到满分之间，收到的是：${args.structure}`);
  const items = [...[].concat(args.points || []), ...extraPoints].map((s) => String(s).trim()).filter(Boolean);
  const budget = r1(fullScore - structureScore);
  const points = items.length
    ? items.map((s, i) => {
        const parts = s.split("|").map((x) => x.trim()).filter(Boolean);
        return { id: i + 1, point: parts[0], weight: r1(budget / items.length), keywords: parts, match: "any", source: "" };
      })
    : [{ id: 1, point: "要点的规范表述（写参考答案里的说法）", weight: budget, keywords: ["关键词", "同义表述"], match: "any", source: "材料第几段" }];
  const doc = { type, genre: genre ? genre.name : undefined, fullScore, wordLimit: limit, structureScore, points };
  const json = JSON.stringify(doc, null, 2);
  if (args.out) {
    writeText(String(args.out), json + "\n");
    console.log(`量表模板已写入：${args.out}`);
  } else console.log(json);
}

// ---------- 入口（放在文件末尾，上面的常量都已初始化） ----------

const args = parseArgs();
// 子命令可省略：省略时位置参数全是要点
const positional = ["grade", "rubric"].includes(args._[0]) ? args._.slice(1) : args._;
const cmd = args._[0] === "rubric" ? "rubric" : "grade";
if (args.help) {
  console.log(HELP);
  process.exit(0);
}
try {
  if (cmd === "rubric") rubric(positional);
  else grade(positional);
} catch (e) {
  die(e.code ? e.message : `脚本出错：${e.message}`);
}
