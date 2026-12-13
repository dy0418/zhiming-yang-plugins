// 画像的纯函数部分：解析、检查、评分、引语匹配、网页正文提取。
// 不联网、不读写文件，方便测试。画像格式见 references/profile-schema.md。

import { pdfToText } from "./pdf-text.mjs";

export const SECTIONS = [
  { key: "axioms", title: "1. 内核：世界怎么运转", prefix: "A", min: 3, refCol: "出处" },
  { key: "values", title: "2. 价值排序：要什么，拿什么换", prefix: "V", min: 2, refCol: "出处" },
  { key: "models", title: "3. 思维模型库", prefix: "M", min: 5, refCol: "出处", cols: ["用在什么时候", "什么时候会失效"] },
  { key: "steps", title: "4. 决策程序", prefix: "D", min: 4, refCol: "出处", cols: ["判断标准"] },
  { key: "questions", title: "5. 最先问的问题", prefix: "H", min: 3, refCol: "出处" },
  { key: "anti", title: "6. 反面清单：不做什么", prefix: "X", min: 3, refCol: "出处" },
  { key: "ops", title: "7. 行动与组织机制", prefix: "O", min: 2, refCol: "出处" },
  { key: "evolution", title: "8. 演化与矛盾", prose: true },
  { key: "limits", title: "9. 边界、盲区与批评", prose: true },
  { key: "fit", title: "10. 适用判断", prose: true },
  { key: "quotes", title: "11. 原话摘录", prefix: "Q", refCol: "出处", cols: ["原文", "译文", "核对"] },
  { key: "evidence", title: "12. 证据台账", prefix: "E", cols: ["类型", "标题", "日期", "层级", "链接", "状态"] },
];

export const TYPES = ["著作", "文章", "演讲", "访谈", "公开信", "讲话", "社媒", "传记", "报道", "研究", "语录", "影像", "记录", "其他"];
// 一手：本人直接表达（署名文章、演讲、访谈、公开信、本人社媒）；记录：公开的行为、决策与结果的事实记录；
// 二手：他人的转述与研究（传记、权威报道、学术）；三手：语录汇编、自媒体、名言网站，只能当线索。
export const TIERS = ["一手", "记录", "二手", "三手"];
export const READ_STATES = ["已读", "仅摘要"];
export const CHECK_STATES = ["已核对原文", "近似匹配", "人工核对", "未核对", "存疑", "未匹配", "取不到页面"];
export const VERIFIED_STATES = ["已核对原文", "近似匹配", "人工核对"];
export const DOUBT_STATES = ["未核对", "存疑"];
export const ORIGINS = ["builtin", "researched"];
export const DEPTHS = ["quick", "standard", "deep"];

// ---------- Markdown 解析 ----------

export function splitCells(line) {
  const cells = [];
  let cur = "";
  for (let j = 0; j < line.length; j++) {
    const c = line[j];
    if (c === "\\" && line[j + 1] === "|") {
      cur += "|";
      j++;
    } else if (c === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  cells.push(cur.trim());
  if (cells.length && cells[0] === "") cells.shift();
  if (cells.length && cells[cells.length - 1] === "") cells.pop();
  return cells;
}

export function parseScalar(value) {
  const v = String(value ?? "").trim();
  if (/^\[.*\]$/.test(v)) {
    return v
      .slice(1, -1)
      .split(/[,，]/)
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }
  return v.replace(/^["']|["']$/g, "");
}

export function parseProfile(text) {
  const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
  const doc = { lines, meta: {}, metaEnd: -1, title: "", sections: {} };
  let i = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) {
      for (let k = 1; k < end; k++) {
        const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(lines[k]);
        if (m) doc.meta[m[1]] = parseScalar(m[2]);
      }
      doc.metaEnd = end;
      i = end + 1;
    }
  }
  let current = null;
  for (; i < lines.length; i++) {
    const t = lines[i].trim();
    const h2 = /^##\s+(.+)$/.exec(t);
    if (h2) {
      current = h2[1].trim();
      if (!doc.sections[current]) doc.sections[current] = { title: current, tables: [], prose: [] };
      continue;
    }
    const h1 = /^#\s+(.+)$/.exec(t);
    if (h1 && !current) {
      doc.title = h1[1].trim();
      continue;
    }
    if (t.startsWith("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const table = { section: current, header: splitCells(t), rows: [] };
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        table.rows.push({ cells: splitCells(lines[i].trim()), line: i });
        i++;
      }
      i--;
      if (current && doc.sections[current]) doc.sections[current].tables.push(table);
      continue;
    }
    if (current && t && !t.startsWith("|")) doc.sections[current].prose.push(t);
  }
  return doc;
}

/** 把画像整理成按小节取用的结构：rows[key] 是该小节的行，col[列名] 是单元格。 */
export function buildModel(text) {
  const doc = parseProfile(text);
  const model = { doc, meta: doc.meta, title: doc.title, rows: {}, quotes: [], evidence: [], byId: new Map(), allRows: [] };
  for (const s of SECTIONS) {
    const rows = [];
    const sec = doc.sections[s.title];
    const table = sec ? sec.tables.find((t) => t.header[0] === "ID") : undefined;
    if (table) {
      for (const r of table.rows) {
        const col = {};
        table.header.forEach((h, k) => (col[h] = r.cells[k] ?? ""));
        const row = { id: r.cells[0] ?? "", line: r.line, cells: r.cells, header: table.header, col, section: s.key };
        rows.push(row);
        model.allRows.push(row);
        model.byId.set(row.id, row);
      }
    }
    model.rows[s.key] = rows;
    if (s.key === "quotes") model.quotes = rows;
    if (s.key === "evidence") model.evidence = rows;
  }
  return model;
}

export function refsIn(text) {
  return [...String(text ?? "").matchAll(/\b([AVMDHXQE])(\d+)\b/g)].map((m) => m[1] + m[2]);
}

// ---------- 检查与评分 ----------

export function gradeOf(stats, depth, errorCount) {
  const { quotes, evidence, backed } = stats;
  if (!quotes.total || !evidence.total) return "C";
  const usable = quotes.usable / quotes.total;
  const firstHand = evidence.tiers["一手"] / evidence.total;
  let grade = "C";
  if (
    quotes.total >= 6 &&
    evidence.total >= 5 &&
    usable >= 0.6 &&
    firstHand >= 0.2 &&
    evidence.types >= 2 &&
    quotes.doubtful === 0 &&
    backed.share >= 0.5
  ) {
    grade = "B";
  }
  const needEvidence = depth === "deep" ? 15 : 8;
  const needQuotes = depth === "deep" ? 20 : 12;
  if (
    errorCount === 0 &&
    quotes.total >= needQuotes &&
    evidence.total >= needEvidence &&
    usable >= 0.85 &&
    firstHand >= 0.5 &&
    evidence.types >= 3 &&
    evidence.tiers["记录"] >= 1 &&
    quotes.doubtful === 0 &&
    backed.share >= 0.8 &&
    stats.proseFilled >= 3
  ) {
    grade = "A";
  }
  if (depth === "quick" && grade === "A") grade = "B";
  return grade;
}

export function checkProfile(text) {
  const model = buildModel(text);
  const { meta } = model;
  const errors = [];
  const warnings = [];
  const err = (m) => errors.push(m);
  const warn = (m) => warnings.push(m);

  for (const k of ["name", "slug", "origin", "depth", "built"]) if (!String(meta[k] ?? "").trim()) err(`元数据缺「${k}」`);
  if (meta.origin && !ORIGINS.includes(meta.origin)) err(`元数据 origin 只能是 ${ORIGINS.join(" 或 ")}`);
  if (meta.depth && !DEPTHS.includes(meta.depth)) err(`元数据 depth 只能是 ${DEPTHS.join("、")}`);
  if (meta.built && !/^\d{4}-\d{2}-\d{2}$/.test(meta.built)) err("元数据 built 应写成 YYYY-MM-DD");
  if (!model.title) err("缺少一级标题（# 姓名 · 思维操作系统）");

  for (const s of SECTIONS) {
    const sec = model.doc.sections[s.title];
    if (!sec) {
      err(`缺少小节「${s.title}」`);
      continue;
    }
    if (s.prose) continue;
    const table = sec.tables.find((t) => t.header[0] === "ID");
    if (!table) {
      err(`「${s.title}」里没有首列为 ID 的表格`);
      continue;
    }
    for (const col of ["ID", ...(s.cols || []), ...(s.refCol ? [s.refCol] : [])]) {
      if (!table.header.includes(col)) err(`「${s.title}」的表格缺「${col}」列`);
    }
    const rows = model.rows[s.key];
    if (!rows.length) err(`「${s.title}」还是空的`);
    else if (rows.length < s.min) warn(`「${s.title}」只有 ${rows.length} 条，建议不少于 ${s.min} 条`);
    rows.forEach((r, i) => {
      if (!new RegExp(`^${s.prefix}\\d+$`).test(r.id)) err(`「${s.title}」第 ${i + 1} 行的 ID 应写成 ${s.prefix} 加数字，现在是「${r.id}」`);
      if (r.cells.length !== table.header.length) err(`「${s.title}」第 ${i + 1} 行有 ${r.cells.length} 格，表头有 ${table.header.length} 格`);
    });
  }

  const seen = new Map();
  for (const r of model.allRows) seen.set(r.id, (seen.get(r.id) || 0) + 1);
  for (const [id, n] of seen) if (id && n > 1) err(`ID「${id}」出现了 ${n} 次`);
  const missing = (owner, ref) => err(`「${owner}」引用的「${ref}」不存在`);

  // 1 到 7 节：每条都要有出处，出处指向的引语必须可用。
  let backedTotal = 0;
  let backedVerified = 0;
  const pending = [];
  const weak = [];
  for (const s of SECTIONS) {
    if (!s.refCol || s.key === "quotes") continue;
    for (const r of model.rows[s.key]) {
      if (!r.id) continue;
      const refs = refsIn(r.col[s.refCol]);
      if (!refs.length) {
        err(`「${r.id}」没有出处`);
        continue;
      }
      for (const x of refs) if (!model.byId.has(x)) missing(r.id, x);
      backedTotal++;
      const usableQuote = refs.some((x) => x[0] === "Q" && VERIFIED_STATES.includes(model.byId.get(x)?.col["核对"]));
      if (usableQuote) backedVerified++;
      else if (refs.some((x) => x[0] === "Q")) pending.push(r.id);
      else {
        const states = refs.filter((x) => x[0] === "E").map((x) => model.byId.get(x)?.col["状态"]);
        if (!states.length || states.every((st) => st !== "已读")) weak.push(r.id);
      }
    }
  }
  if (pending.length) warn(`有 ${pending.length} 条引用的引语还没核对通过，核对前只能算转述：${pending.join("、")}`);
  if (weak.length) warn(`有 ${weak.length} 条只挂在没读过的来源上，依据偏弱：${weak.join("、")}`);

  // 8 到 10 节：正文里用 [E3]、[E3,Q4] 标出处。
  let proseFilled = 0;
  for (const key of ["evolution", "limits", "fit"]) {
    const s = SECTIONS.find((x) => x.key === key);
    const sec = model.doc.sections[s.title];
    if (!sec) continue;
    const lines = sec.prose.filter((l) => !/^>/.test(l) && !/^```/.test(l));
    if (lines.length) proseFilled++;
    else warn(`「${s.title}」还是空的`);
    const refs = [...lines.join("\n").matchAll(/\[([^\]\n]{1,60})\]/g)].flatMap((m) => refsIn(m[1]));
    if (lines.length && !refs.length && key !== "fit") warn(`「${s.title}」通篇没有标注出处`);
    for (const x of refs) if (!model.byId.has(x)) missing(s.title, x);
  }

  // 原话摘录
  const byStatus = {};
  for (const q of model.quotes) {
    if (!q.id) continue;
    const { 原文, 译文, 出处, 核对 } = q.col;
    if (!原文) err(`「${q.id}」没有原文`);
    if (!/^E\d+$/.test(出处)) err(`「${q.id}」的出处应写一个 E 编号，现在是「${出处}」`);
    else if (!model.byId.has(出处)) missing(q.id, 出处);
    if (!CHECK_STATES.includes(核对)) err(`「${q.id}」的核对状态「${核对}」不在允许的范围里`);
    if (!译文) warn(`「${q.id}」没有译文`);
    if (loose(原文).length < 8) warn(`「${q.id}」的原话太短，不到 8 个字，核对通过也要自己确认不是碰巧对上`);
    byStatus[核对] = (byStatus[核对] || 0) + 1;
  }

  // 证据台账
  const tiers = {};
  const typeSet = new Set();
  const years = [];
  for (const e of model.evidence) {
    if (!e.id) continue;
    const { 类型, 标题, 日期, 层级, 链接, 状态 } = e.col;
    if (!/^https?:\/\/\S+$/.test(链接)) err(`「${e.id}」的链接不是完整的 http(s) 地址`);
    if (!TYPES.includes(类型)) err(`「${e.id}」的类型「${类型}」应从这些里选：${TYPES.join("、")}`);
    if (!TIERS.includes(层级)) err(`「${e.id}」的层级「${层级}」应从这些里选：${TIERS.join("、")}`);
    if (!READ_STATES.includes(状态)) err(`「${e.id}」的状态「${状态}」只能是 ${READ_STATES.join(" 或 ")}`);
    // 日期：2024、2024-06、2024-06-01；公元前的年份写成 -0512。
    if (!/^-?\d{1,4}(-\d{2}(-\d{2})?)?$/.test(日期)) err(`「${e.id}」的日期「${日期}」应写成 2024、2024-06 或 2024-06-01，公元前的写成 -0512`);
    else years.push(parseInt(日期, 10));
    if (!标题) err(`「${e.id}」没有标题`);
    tiers[层级] = (tiers[层级] || 0) + 1;
    if (类型) typeSet.add(类型);
  }

  const usable = model.quotes.filter((q) => VERIFIED_STATES.includes(q.col["核对"])).length;
  const doubtful = model.quotes.filter((q) => DOUBT_STATES.includes(q.col["核对"])).length;
  const quotes = { total: model.quotes.filter((q) => q.id).length, byStatus, usable, doubtful };
  const evidence = { total: model.evidence.filter((e) => e.id).length, tiers, types: typeSet.size, years };
  const backed = { total: backedTotal, verified: backedVerified, share: backedTotal ? backedVerified / backedTotal : 0 };
  const stats = { counts: Object.fromEntries(SECTIONS.map((s) => [s.key, model.rows[s.key].length])), quotes, evidence, backed, proseFilled };

  if (meta.depth !== "quick") {
    const needEvidence = meta.depth === "deep" ? 15 : 8;
    const needQuotes = meta.depth === "deep" ? 20 : 12;
    if (evidence.total && evidence.total < needEvidence) warn(`证据只有 ${evidence.total} 条，${meta.depth === "deep" ? "深度" : "标准"}画像建议不少于 ${needEvidence} 条`);
    if (quotes.total && quotes.total < needQuotes) warn(`原话只有 ${quotes.total} 句，${meta.depth === "deep" ? "深度" : "标准"}画像建议不少于 ${needQuotes} 句`);
  }
  if (evidence.total && evidence.types < 3) warn(`证据只有 ${evidence.types} 类，同一个说法最好有两种以上不同类型的来源`);
  if (evidence.total && tiers["一手"] / evidence.total < 0.5) warn(`一手来源只占 ${Math.round((tiers["一手"] / evidence.total) * 100)}%，其余是转述，建议补本人的演讲、文章或访谈`);
  if (evidence.total && !tiers["记录"]) warn("证据全是言论，没有一条行为记录，「言行」里的「行」还缺证据");
  if (years.length && meta.depth !== "quick" && Math.max(...years) - Math.min(...years) < 8) {
    warn(`证据只覆盖 ${Math.min(...years)}–${Math.max(...years)} 年，看不到思想的来路和变化`);
  }
  if (meta.verified && !/^\d{4}-\d{2}-\d{2}$/.test(meta.verified)) err("元数据 verified 应写成 YYYY-MM-DD");

  const grade = gradeOf(stats, meta.depth, errors.length);
  if (meta.grade && meta.grade !== grade) warn(`元数据里的 grade 是 ${meta.grade}，按现在的内容应为 ${grade}（用 check --write 更新）`);
  return { model, errors, warnings, stats, grade };
}

// ---------- 引语匹配 ----------

const mapChars = (s, from, to) => [...from].reduce((acc, c) => acc.split(c).join(to), s);

/** 统一全半角、引号、破折号和空白，保留大小写；正文和关键词各做一遍，位置一一对应。 */
export function canon(s) {
  let out = String(s)
    .normalize("NFKC")
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, "");
  out = mapChars(out, "\u2018\u2019\u201a\u201b\u2032`´", "'");
  out = mapChars(out, "\u201c\u201d\u201e\u201f\u2033", '"');
  out = mapChars(out, "\u2010\u2011\u2012\u2013\u2014\u2015\u2212", "-");
  return out
    .replace(/\s+/g, " ")
    .trim();
}

/** 再统一大小写，用来容忍排版差异。 */
export const norm = (s) => canon(s).toLowerCase();

/** 再去掉全部空白和标点，只比字。 */
export const loose = (s) => norm(s).replace(/[\s\p{P}\p{S}]+/gu, "");

export function prepText(raw) {
  const flat = canon(raw);
  return { raw, flat, norm: flat.toLowerCase(), loose: loose(flat) };
}

function bigrams(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const k = s.charCodeAt(i) * 65536 + s.charCodeAt(i + 1);
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}

function dice(a, b) {
  let na = 0;
  let nb = 0;
  let inter = 0;
  for (const v of a.values()) na += v;
  for (const v of b.values()) nb += v;
  if (!na || !nb) return 0;
  for (const [k, v] of a) {
    const w = b.get(k);
    if (w) inter += Math.min(v, w);
  }
  return (2 * inter) / (na + nb);
}

export const FUZZY_THRESHOLD = 0.9;

// 在去掉标点的正文里找和引语最像的一段：先按开头几个字找落点，找不到再从头到尾粗扫。
function fuzzy(prep, q) {
  const text = prep.loose;
  const qb = bigrams(q);
  const L = q.length;
  let best = { score: 0, start: -1, len: L };
  const lens = [L, Math.max(4, Math.round(L * 0.9)), Math.round(L * 1.1)];
  const consider = (start, len) => {
    if (start + len > text.length) return;
    const score = dice(qb, bigrams(text.slice(start, start + len)));
    if (score > best.score) best = { score, start, len };
  };
  const head = q.slice(0, Math.min(8, L));
  const anchors = [];
  if (head.length >= 2) {
    for (let i = text.indexOf(head); i >= 0 && anchors.length < 60; i = text.indexOf(head, i + 1)) anchors.push(i);
  }
  const step = Math.max(1, Math.floor(L / 10));
  for (const a of anchors) {
    const from = Math.max(0, a - Math.round(L * 0.5));
    const to = Math.min(text.length, a + L);
    for (let s = from; s <= to; s += step) for (const len of lens) consider(s, len);
  }
  if (best.score < FUZZY_THRESHOLD) {
    const coarse = Math.max(1, Math.floor(L / 8));
    for (let s = 0; s + 8 <= text.length; s += coarse) for (const len of lens) consider(s, len);
  }
  if (best.start < 0) return { ...best, snippet: "" };
  // 展示时尽量换回带标点的原文，读得懂。
  const at = prep.flat.search(new RegExp([...head].join("\\s*"), "i"));
  const snippet = at >= 0 ? prep.flat.slice(at, at + Math.round(best.len * 1.4)) : text.slice(best.start, best.start + best.len);
  return { ...best, snippet };
}

/** 在正文里找一个片段的确切位置：1 逐字（只差空白和引号字形），2 只差大小写，3 只差标点。 */
function locate(prep, frag) {
  const cf = canon(frag);
  const a = cf ? prep.flat.indexOf(cf) : -1;
  if (a >= 0) return { level: 1, at: a, len: cf.length };
  const nf = cf.toLowerCase();
  const b = nf ? prep.norm.indexOf(nf) : -1;
  if (b >= 0) return { level: 2, at: b, len: nf.length };
  const lf = loose(frag);
  if (lf.length >= 4 && prep.loose.includes(lf)) return { level: 3, at: -1, len: lf.length };
  return null;
}

export const LEVEL_NAMES = { 1: "逐字", 2: "只差大小写", 3: "只差标点", 4: "近似" };

/**
 * 在已提取的正文里核对一句原话。带省略号的原话按「…」拆成几段，每段都要找到。
 * 返回 status（已核对原文 / 近似匹配 / 未匹配）、level（1 逐字，2 只差大小写，3 只差标点，4 近似）、
 * score（近似时的相似度）、missing（没找到的段）和 snippet（页面上最接近的一段）。
 */
export function matchQuote(prep, quote) {
  const parts = String(quote)
    .split(/\s*(?:\[\s*(?:\.\.\.|…)\s*\]|\.\.\.|…)\s*/u)
    .map((s) => s.trim())
    .filter((s) => loose(s).length > 0);
  if (!parts.length) return { status: "未匹配", level: 0, score: 0, snippet: "", parts: [], missing: [] };
  const missing = [];
  let level = 1;
  let score = 1;
  let snippet = "";
  for (const part of parts) {
    const hit = locate(prep, part);
    if (hit) {
      level = Math.max(level, hit.level);
      if (!snippet && hit.at >= 0) snippet = prep.flat.slice(Math.max(0, hit.at - 60), hit.at + hit.len + 60);
      continue;
    }
    const lf = loose(part);
    const fz = lf.length < 8 ? { score: 0, start: -1, len: lf.length, snippet: "" } : fuzzy(prep, lf);
    if (fz.score >= FUZZY_THRESHOLD) {
      level = Math.max(level, 4);
      score = Math.min(score, fz.score);
      snippet ||= fz.snippet;
      continue;
    }
    missing.push(part);
    score = Math.min(score, fz.score);
    snippet = fz.snippet || snippet; // 没找到的那一段最值得看
  }
  if (missing.length) return { status: "未匹配", level: 0, score, snippet, parts, missing };
  return { status: level <= 3 ? "已核对原文" : "近似匹配", level, score, snippet, parts, missing };
}

// ---------- 报告引用核对 ----------

const squeeze = (s) => String(s ?? "").replace(/[\s·•*_`]/g, "").toLowerCase();

/** 引号里的话与画像的一行对不对得上：它得是译文或原文里连续的一段；用 … 隔开的几段，每段都要原样出现在同一栏里。 */
function quoteMatches(quoted, row) {
  const parts = String(quoted)
    .split(/\s*(?:\.\.\.|…)\s*/u)
    .map((part) => loose(part))
    .filter((part) => part.length >= 4);
  if (!parts.length) return true;
  return [row.col["译文"], row.col["原文"]].some((cell) => {
    const text = loose(cell);
    return Boolean(text) && parts.every((part) => text.includes(part));
  });
}

/** 编号前面紧挨着的那对引号里的话。引号可以嵌套，所以从收尾的引号往前找配对的起头。 */
function quotedBefore(text) {
  const t = String(text).replace(/[，。：；、（）()\s]+$/, "");
  const close = t[t.length - 1];
  const open = { "」": "「", "”": "“", '"': '"' }[close];
  if (!open) return "";
  if (open === close) {
    const i = t.lastIndexOf(open, t.length - 2);
    return i < 0 ? "" : t.slice(i + 1, -1);
  }
  let depth = 0;
  for (let i = t.length - 1; i >= 0; i--) {
    if (t[i] === close) depth++;
    else if (t[i] === open && --depth === 0) return t.slice(i + 1, -1);
  }
  return "";
}

/**
 * 核对一份报告里的引用编号：编号在画像里存在、引语核对过、紧跟编号的引号里的话与画像对得上。
 * 只有一份画像时编号直接写 [Q3]；有多份画像时要写明是谁的，如 [芒格·Q3]、[格雷厄姆:Q3,Q5]。
 * 返回 { issues, citations, distinct, skipped }；skipped 是引号太短、只核对了编号没有核对内容的行号。
 */
export function checkCitations(reportText, profiles) {
  const issues = [];
  const citations = { total: 0 };
  const distinct = new Set();
  const skipped = [];
  const multi = profiles.length > 1;
  const profileFor = (prefix, lineNo) => {
    if (!multi) return profiles[0];
    const key = squeeze(prefix);
    const hits = key
      ? profiles.filter((p) =>
          [p.model.meta.name, p.model.meta.slug, ...(Array.isArray(p.model.meta.aliases) ? p.model.meta.aliases : [])]
            .filter(Boolean)
            .some((c) => {
              const n = squeeze(String(c));
              return n.length > 1 && (n.includes(key) || key.includes(n));
            }),
        )
      : [];
    if (hits.length !== 1) {
      issues.push(key ? `第 ${lineNo} 行：认不出「${prefix}」是哪位人物（或不止一位对得上）` : `第 ${lineNo} 行：多人报告里的编号要写明是谁的，如 [芒格·Q3]`);
      return null;
    }
    return hits[0];
  };
  const checkQuote = (quoted, rows, lineNo) => {
    if (!rows.length) return;
    if (loose(quoted).length < 6) {
      skipped.push(lineNo);
      return;
    }
    if (rows.some((row) => quoteMatches(quoted, row))) return;
    issues.push(`第 ${lineNo} 行：引号里的话不是画像 ${rows.map((r) => r.id).join("、")} 的译文或原文里连续的一段。要节选就用 … 隔开，每段都要原样出现；要概括就去掉引号`);
  };
  const prefixOf = (cell) => {
    const m = /^([^,]*?)[·:：]\s*(?=[AVMDHXQE]\d)/.exec(cell);
    return m ? [m[1].trim(), cell.slice(m[0].length)] : ["", cell];
  };
  String(reportText)
    .split(/\r?\n/)
    .forEach((line, idx) => {
      const no = idx + 1;
      for (const m of line.matchAll(/\[([^\]\n]{1,60})\]/g)) {
        if (!/\b[AVMDHXQE]\d+\b/.test(m[1])) continue;
        const [prefix, body] = prefixOf(m[1]);
        const profile = profileFor(prefix, no);
        citations.total++;
        const ids = refsIn(body);
        ids.forEach((id) => distinct.add(`${profile ? profile.model.meta.slug : `?${prefix}`}·${id}`));
        if (profile) citations[prefix || profile.model.meta.slug] = (citations[prefix || profile.model.meta.slug] || 0) + 1;
        const rows = ids.map((id) => (profile ? profile.model.byId.get(id) : undefined));
        rows.forEach((row, k) => {
          if (profile && !row) issues.push(`第 ${no} 行：画像里没有 ${ids[k]}`);
          else if (row && ids[k][0] === "Q" && !VERIFIED_STATES.includes(row.col["核对"])) issues.push(`第 ${no} 行：${ids[k]} 还没核对过，不能引用`);
        });
        // 紧跟在引号后面的编号：引号里的话必须出自这些引语
        const quoted = quotedBefore(line.slice(0, m.index));
        if (quoted) checkQuote(quoted, rows.filter((r) => r && r.section === "quotes"), no);
      }
      // 附表：| Q3 | "原话" | …… 或 | 芒格·Q3 | "原话" | ……
      const row = /^\|\s*([^|]*\bQ\d+\b[^|]*?)\s*\|\s*([^|]+?)\s*\|/.exec(line);
      if (row) {
        const [prefix, body] = prefixOf(row[1]);
        const profile = profileFor(prefix, no);
        const quoted = quotedBefore(row[2].trim());
        if (profile && quoted) checkQuote(quoted, refsIn(body).filter((id) => id[0] === "Q").map((id) => profile.model.byId.get(id)).filter(Boolean), no);
      }
    });
  return { issues, citations, distinct: distinct.size, skipped };
}

// ---------- 网页正文提取 ----------

const LATIN1 = "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(" ");
const NAMED = {
  quot: '"', amp: "&", apos: "'", lt: "<", gt: ">", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„",
  dagger: "†", permil: "‰", lsaquo: "‹", rsaquo: "›", euro: "€", trade: "™", hellip: "…", bull: "•", minus: "−", lowast: "∗", infin: "∞",
  ne: "≠", le: "≤", ge: "≥", asymp: "≈", equiv: "≡", larr: "←", rarr: "→", harr: "↔", emsp: " ", ensp: " ", thinsp: " ", zwnj: "", zwj: "", lrm: "", rlm: "",
};
LATIN1.forEach((name, i) => (NAMED[name] = String.fromCharCode(160 + i)));
NAMED.nbsp = " ";

export function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    const value = NAMED[body.toLowerCase()];
    return value !== undefined ? value : whole;
  });
}

/** 去掉标签和样式脚本，保留可见文字。装着数据的 script（application/json 等）保留内容，有些站点把正文放在里面。 */
export function htmlToText(html) {
  const withoutCode = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (whole, attrs, body) =>
    /type\s*=\s*["']?[\w/-]*(?:javascript|ecmascript|module|importmap)/i.test(attrs) || !/type\s*=/i.test(attrs) ? " " : " " + body + " "
  );
  return decodeEntities(
    withoutCode
      .replace(/<style\b[\s\S]*?<\/style\s*>/gi, " ")
      .replace(/<noscript\b[\s\S]*?<\/noscript\s*>/gi, " ")
      .replace(/<template\b[\s\S]*?<\/template\s*>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<!(?:DOCTYPE|doctype)[^>]*>/g, " ")
      .replace(/<(?:br|hr)\b[^>]*>/gi, "\n")
      .replace(/<\/(?:p|div|section|article|aside|header|footer|main|nav|li|ul|ol|tr|table|h[1-6]|blockquote|pre|dd|dt|dl|figcaption|figure|address|details|summary)\s*>/gi, "\n")
      .replace(/<\/?[a-zA-Z][^>]*>/g, " ")
  );
}

/** 把网页响应变成可检索的正文。返回 { ok, text, note }。 */
export function bodyToText(buffer, contentType) {
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString("latin1") === "%PDF") {
    const pdf = pdfToText(buffer);
    if (pdf.text.replace(/\s+/g, "").length < 20) return { ok: false, note: "这是 PDF，脚本没能读出文字（可能是扫描件或加密），用 --save 存下来读" };
    return { ok: true, text: pdf.text, note: `PDF，${pdf.pages} 页` };
  }
  const bom =
    buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe
      ? "utf-16le"
      : buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff
        ? "utf-16be"
        : "";
  const head = buffer.subarray(0, Math.min(buffer.length, 4096));
  let label = /charset=["']?([\w-]+)/i.exec(contentType || "")?.[1];
  if (!label) label = /charset=["']?([\w-]+)/i.exec(head.toString("latin1"))?.[1];
  const declared = Boolean(label) || Boolean(bom);
  if (bom) label = bom;
  if (!label) label = "utf-8";
  // 有的老网页把字符集写成 unicode 或 utf-16，内容其实是普通单字节编码。真的 UTF-16 网页开头一定夹着零字节。
  if (/^(?:unicode|ucs-2|utf-16(?:le|be)?)$/i.test(label) && !bom && !head.includes(0)) label = "utf-8";
  const decode = (withLabel) => {
    try {
      return new TextDecoder(withLabel).decode(buffer);
    } catch {
      return null;
    }
  };
  let decoded = decode(label) ?? buffer.toString("utf8");
  // 没声明字符集、按 UTF-8 解又出了乱码的，多半是中文网页，换 GB 系编码再试一次。
  if (!declared && decoded.includes("\uFFFD")) {
    const alternative = decode("gb18030");
    if (alternative && !alternative.includes("\uFFFD")) decoded = alternative;
  }
  const type = (contentType || "").toLowerCase();
  const html = type.includes("html") || type.includes("xml") || (!type && /^\s*(?:<[a-z][^>]*>|<!doctype)/i.test(decoded));
  return { ok: true, text: html ? htmlToText(decoded) : decoded, note: html ? "HTML" : type || "文本" };
}
