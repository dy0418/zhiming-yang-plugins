/**
 * 守卫核心第二步：把译文和原文逐项比对——受保护内容是否原样、结构有没有走样、有没有漏译。
 * 每条结论带一个级别：错误（必须改）、提醒（需要看一眼）、提示。
 *
 * compareTexts 对"最终文本"做比对，所以同一个函数既能校验直接改写出来的译文（verify），
 * 也能校验回填标记之后的结果（restore、JSON 回写）。
 */
import { FAMILY_LABEL, KIND_LABEL, analyze, clip, lineFinder, normalizeOptions } from "./detect.mjs";
import { collectVariables, parseArgs, riskyApostrophes } from "./icu.mjs";
import { PLURAL_KEYWORDS, chineseName, expandSamples, pluralInfo } from "./plurals.mjs";

const lf = (text) => text.replace(/\r\n/gu, "\n");
const MARK = "\u0000";
const hasLetters = (text) => /\p{L}/u.test(text);
const compactLength = (text) => text.replace(/[\s\u0000]/gu, "").length;

/**
 * 把受保护片段换成占位字符后的"纯文字"，用来做段落对齐、长度和漏译检查。
 * 片段里有几个换行就补几个换行，这样纯文字与原文的行号一一对应，提示里报的行号才是准的。
 */
function plainText(text, items) {
  let out = "";
  let cursor = 0;
  for (const item of items) {
    out += `${text.slice(cursor, item.start)}${MARK}${"\n".repeat(count(item.text, /\n/gu))}`;
    cursor = item.end;
  }
  return out + text.slice(cursor);
}

/** 按空行切段，带上每段的起始位置（指向段首第一个非空白字符，用来查行号）。 */
function paragraphs(text) {
  const out = [];
  const push = (body, start) => {
    const trimmed = body.trimStart();
    const content = trimmed.trimEnd();
    if (content) out.push({ text: content, offset: start + (body.length - trimmed.length) });
  };
  let start = 0;
  for (const m of text.matchAll(/\r?\n[ \t]*\r?\n/gu)) {
    push(text.slice(start, m.index), start);
    start = m.index + m[0].length;
  }
  push(text.slice(start), start);
  return out;
}

const count = (text, re) => (text.match(re) ?? []).length;
const unescapedPipes = (line) => count(line.replace(/\\\|/gu, ""), /\|/gu);

/** 表格行与 CSV 行：逐行比对分隔符个数。 */
function delimiterProblems(a, b, opt, lineA, lineB, tag) {
  const warnings = [];
  const la = lf(a).split("\n");
  const lb = lf(b).split("\n");
  if (opt.delimited) {
    const sample = la.slice(0, 20).join("\n");
    const delimiter = count(sample, /\t/gu) >= count(sample, /,/gu) ? "\t" : ",";
    if (la.length !== lb.length) {
      if (count(a, delimiter === "\t" ? /\t/gu : /,/gu) !== count(b, delimiter === "\t" ? /\t/gu : /,/gu)) {
        warnings.push(`${tag}分隔符个数变了：请逐行核对列数是否一致（表头、每一行的${delimiter === "\t" ? "制表符" : "逗号"}个数应与原文相同）`);
      }
      return warnings;
    }
    let shown = 0;
    for (let k = 0; k < la.length && shown < 8; k += 1) {
      const x = count(la[k].replace(/"[^"\n]*"/gu, ""), delimiter === "\t" ? /\t/gu : /,/gu);
      const y = count(lb[k].replace(/"[^"\n]*"/gu, ""), delimiter === "\t" ? /\t/gu : /,/gu);
      if (x !== y) {
        shown += 1;
        warnings.push(`${tag}第 ${k + 1} 行的列数变了：原文 ${x + 1} 列，译文 ${y + 1} 列`);
      }
    }
    return warnings;
  }
  const rows = (lines) => lines.filter((line) => unescapedPipes(line) >= 2);
  const na = rows(la).length;
  const nb = rows(lb).length;
  if (na !== nb) {
    warnings.push(`${tag}表格行数变了：原文 ${na} 行，译文 ${nb} 行`);
    return warnings;
  }
  if (la.length !== lb.length) return warnings;
  let shown = 0;
  for (let k = 0; k < la.length && shown < 8; k += 1) {
    if (unescapedPipes(la[k]) < 2 || unescapedPipes(la[k]) === unescapedPipes(lb[k])) continue;
    shown += 1;
    warnings.push(`${tag}第 ${k + 1} 行的表格列数变了：原文 ${unescapedPipes(la[k]) - 1} 列，译文 ${unescapedPipes(lb[k]) - 1} 列`);
  }
  return warnings;
}

/** 行内标签是否配对（原文配对而译文不配对才算错）。 */
const PAIRED_TAGS = new Set("a b i em strong u s span small sub sup code kbd mark abbr q cite del ins font big tt label button time bdi bdo nobr var samp output".split(" "));
function tagProblems(text, line) {
  const stack = [];
  const problems = [];
  for (const m of text.matchAll(/<(\/?)([A-Za-z][A-Za-z0-9:-]*)\b[^>]*>/gu)) {
    const name = m[2].toLowerCase();
    if (!PAIRED_TAGS.has(name)) continue;
    if (m[1]) {
      const top = stack.pop();
      if (top === undefined) problems.push(`第 ${line(m.index)} 行的 </${name}> 没有对应的起始标签`);
      else if (top !== name) problems.push(`第 ${line(m.index)} 行的 </${name}> 闭合的是 <${top}>，标签嵌套错位`);
    } else if (!/\/\s*>$/u.test(m[0])) stack.push(name);
  }
  for (const name of stack) problems.push(`<${name}> 没有闭合`);
  return problems;
}

const SCRIPTS = [
  ["汉字", /\p{Script=Han}/u, ["zh", "yue", "ja", "ko"]],
  ["日文假名", /[\p{Script=Hiragana}\p{Script=Katakana}]/u, ["ja"]],
  ["韩文谚文", /\p{Script=Hangul}/u, ["ko"]],
  ["西里尔字母", /\p{Script=Cyrillic}/u, ["ru", "uk", "be", "bg", "mk", "sr", "kk", "ky", "mn", "tg", "ba", "cv", "ce", "sah", "os", "uz", "tt"]],
  ["阿拉伯字母", /\p{Script=Arabic}/u, ["ar", "fa", "ur", "ps", "ckb", "sd", "ug", "ks", "kk", "ky", "uz", "ms", "pa"]],
  ["希伯来字母", /\p{Script=Hebrew}/u, ["he", "yi"]],
  ["天城文", /\p{Script=Devanagari}/u, ["hi", "mr", "ne", "sa", "mai", "bh", "bho", "raj", "doi"]],
  ["孟加拉文", /\p{Script=Bengali}/u, ["bn", "as", "kok"]],
  ["泰米尔文", /\p{Script=Tamil}/u, ["ta"]],
  ["泰文", /\p{Script=Thai}/u, ["th"]],
];
/** 原文用了、目标语不用的文字系统，在译文里还出现 → 多半是漏译。 */
function leftoverScripts(sourcePlain, targetPlain, target, line, tag) {
  const warnings = [];
  if (!target) return warnings;
  const base = target.toLowerCase().split("-")[0];
  for (const [name, re, allowed] of SCRIPTS) {
    if (!re.test(sourcePlain) || allowed.includes(base)) continue;
    // 连续的同一种文字算一处
    const runs = [...targetPlain.matchAll(new RegExp(`(?:${re.source})+`, "gu"))];
    if (!runs.length) continue;
    const total = runs.reduce((sum, m) => sum + m[0].length, 0);
    const snippets = runs.slice(0, 5).map((m) => `第 ${line(m.index)} 行「${m[0].slice(0, 20)}」`);
    warnings.push(`${tag}译文里还有 ${total} 处${name}（${chineseName(target)}不用这种文字），疑似漏译：${snippets.join("；")}${runs.length > 5 ? " 等" : ""}`);
  }
  return warnings;
}

/** ICU 分支参数（plural / select / selectordinal）的结构检查。 */
function icuProblems(source, target, ctx, lineA, lineB, tag) {
  const errors = [];
  const warnings = [];
  const A = parseArgs(source).filter((node) => node.kind === "choice");
  const B = parseArgs(target).filter((node) => node.kind === "choice");
  const label = (node) => `{${node.name}, ${node.type}, …}`;
  const used = new Set();
  for (const nb of B) {
    const index = A.findIndex((na, k) => !used.has(k) && na.name === nb.name && na.type === nb.type);
    if (index < 0) {
      errors.push(`${tag}译文第 ${lineB(nb.start)} 行的 ${label(nb)} 在原文里找不到对应的参数：变量名或关键字被改动了？`);
      continue;
    }
    used.add(index);
    const na = A[index];
    const head = `${tag}${label(nb)}（原文第 ${lineA(na.start)} 行）`;
    const keysA = na.cases.map((c) => c.key);
    const keysB = nb.cases.map((c) => c.key);
    const dup = [...new Set(keysB.filter((k, i) => keysB.indexOf(k) !== i))];
    if (dup.length) errors.push(`${head} 有重复的分支：${dup.join("、")}`);
    if (!keysB.includes("other")) {
      (nb.type === "select" ? warnings : errors).push(`${head} 缺少 other 分支。所有分支都不命中时会用它，必须保留`);
    }
    if (nb.type === "select") {
      const missing = keysA.filter((k) => !keysB.includes(k));
      if (missing.length) {
        errors.push(`${head} 少了分支 ${missing.join("、")}。select 的分支名是程序传入的取值（性别常用 male / female / other），不能删，也不能翻译`);
      }
      const extra = [...new Set(keysB.filter((k) => !keysA.includes(k) && k !== "other"))];
      if (extra.length) warnings.push(`${head} 多出分支 ${extra.join("、")}。程序不会传入这些取值，这些分支用不上，请确认是否有必要`);
    } else {
      const bad = keysB.filter((k) => !PLURAL_KEYWORDS.includes(k) && !/^=\d+$/u.test(k));
      if (bad.length) errors.push(`${head} 有不合法的分支名 ${bad.join("、")}。只能用 zero / one / two / few / many / other，或 =数字`);
      const info = ctx.target ? pluralInfo(ctx.target, nb.type === "plural" ? "cardinal" : "ordinal") : null;
      if (info) {
        const kind = nb.type === "plural" ? "复数" : "序数词";
        const name = chineseName(ctx.target);
        const dead = keysB.filter((k) => PLURAL_KEYWORDS.includes(k) && !info.categories.includes(k));
        if (dead.length) warnings.push(`${head} 用了 ${dead.join("、")} 分支，但${name}的${kind}没有这些类别，它们永远不会被选中`);
        const absent = info.categories.filter((category) => category !== "other" && !keysB.includes(category));
        if (absent.length) {
          const samples = absent.map((category) => `${category}（如 ${expandSamples(info.samples[category]?.integer ?? "", 3).slice(0, 3).join("、")}）`).join("");
          warnings.push(
            `${head} ${name}的${kind}分 ${info.categories.join(" / ")}，译文只写了 ${keysB.join(" / ")}：${samples}这些数字会落到 other。请确认 other 的写法对它们也成立，或补上这些分支`,
          );
        }
      }
    }
    if (nb.type !== "select") {
      const hash = (node, text) => new Set(node.cases.filter((c) => text.slice(c.contentStart, c.contentEnd).includes("#")).map((c) => c.key));
      const hashA = hash(na, source);
      const hashB = hash(nb, target);
      if (hashA.size && !hashB.size) warnings.push(`${head} 原文用 # 显示数字，译文里没有 #，界面上将看不到数量`);
      else {
        const lost = [...hashA].filter((k) => keysB.includes(k) && !hashB.has(k));
        if (lost.length) warnings.push(`${head} 的 ${lost.join("、")} 分支原文有 #，译文里没有`);
      }
    }
    const varsA = collectVariables(na, source);
    const varsB = collectVariables(nb, target);
    if (varsA.join("|") !== varsB.join("|")) errors.push(`${head} 里用到的变量与原文不一致：原文 ${varsA.join("、")}，译文 ${varsB.join("、")}`);
  }
  A.forEach((na, k) => {
    if (!used.has(k)) {
      errors.push(`${tag}原文第 ${lineA(na.start)} 行的 ${label(na)} 在译文里没有对应的参数：整段丢失，或者花括号、关键字、变量名被改动后无法解析`);
    }
  });
  // 撇号问题可能让整个参数解析失败，上面就对不上号了，所以另外按整篇再查一遍
  const riskyAllA = riskyApostrophes(source).length;
  const riskyAllB = riskyApostrophes(target).length;
  if (riskyAllB > riskyAllA) {
    errors.push(
      `${tag}译文里有 ${riskyAllB - riskyAllA} 处撇号紧挨着 { 或 }（常见于法语 l'{nom} 这类省音）。标准 ICU 会把它当成引号的开头，轻则占位符失效，重则整个参数无法解析。请写成两个撇号（l''{nom}），或换一种不带省音的说法`,
    );
  }
  return { errors, warnings };
}

/** 术语表：制表符分隔，列依次是 原文术语、译法、语言（可省，* 或空表示不限）、备注（可省）。 */
export function parseGlossary(text) {
  const rows = [];
  String(text ?? "")
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u)
    .forEach((raw, index) => {
      const line = raw.trimEnd();
      if (!line.trim() || line.trim().startsWith("#")) return;
      const cells = line.includes("\t") ? line.split("\t") : line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/u).map((cell) => cell.trim().replace(/^"|"$/gu, ""));
      if (index === 0 && /^(source|term|原文|源词|术语)$/iu.test(cells[0].trim())) return;
      const [source, target, lang = "*", note = ""] = cells.map((cell) => cell.trim());
      if (!source || !target) return;
      rows.push({ source, target, lang: lang || "*", note });
    });
  return rows;
}

function glossaryProblems(pairs, rows, target, lineB, tag) {
  const warnings = [];
  const notes = [];
  const base = target?.toLowerCase().split("-")[0];
  const matchesLang = (lang) => lang === "*" || !target || [target.toLowerCase(), base].includes(lang.toLowerCase());
  const has = (text, term) => (/^[\x20-\x7E]+$/u.test(term) ? text.toLowerCase().includes(term.toLowerCase()) : text.includes(term));
  const said = new Set();
  for (const row of rows) {
    if (!matchesLang(row.lang)) continue;
    let missing = 0;
    let first = 0;
    let reversed = 0;
    for (const pair of pairs) {
      if (!has(pair.source, row.source)) continue;
      if (!has(pair.target, row.target)) {
        missing += 1;
        first ||= pair.offset;
      } else if (row.source !== row.target && /^[\x20-\x7E]+$/u.test(row.source) && row.source.length >= 3 && /^[A-Za-z][A-Za-z -]+$/.test(row.source) && has(pair.target, row.source)) {
        reversed += 1;
      }
    }
    const key = `${row.source}→${row.target}`;
    if (missing && !said.has(key)) {
      said.add(key);
      warnings.push(`${tag}术语「${row.source}」在原文出现，但术语表定的译法「${row.target}」没有出现在对应译文里（第 ${lineB(first)} 行起，共 ${missing} 段）${row.note ? `。备注：${row.note}` : ""}`);
    }
    if (reversed) notes.push(`${tag}原文术语「${row.source}」原样出现在 ${reversed} 段译文里，请确认是有意保留（如专有名词）`);
  }
  return { warnings, notes };
}

/**
 * 比对原文与译文。
 * ctx: { label: 位置前缀, target: 目标语标签, glossary: 术语表行, structure: 是否做整篇结构检查（默认是）,
 *        allowCodeChanges: 代码块改动降为提示, allowUrlChanges: 链接改动降为提示 }
 */
export function compareTexts(source, target, options = {}, ctx = {}) {
  const errors = [];
  const warnings = [];
  const notes = [];
  const opt = normalizeOptions(options);
  const tag = ctx.label ? `${ctx.label}：` : "";
  const a = analyze(source, opt);
  const b = analyze(target, opt);
  const lineA = lineFinder(source);
  const lineB = lineFinder(target);

  // A. 整块原样的内容：数量、顺序、内容都要一致
  const BLOCKS = ["code", "frontmatter", "comment", "verbatim"];
  const blocksA = a.filter((x) => BLOCKS.includes(x.kind));
  const blocksB = b.filter((x) => BLOCKS.includes(x.kind));
  const blockIssues = [];
  if (blocksA.length !== blocksB.length) {
    blockIssues.push(`整块保留的内容（代码块／文件头／注释）数量变了：原文 ${blocksA.length} 处，译文 ${blocksB.length} 处`);
  }
  for (let k = 0; k < Math.min(blocksA.length, blocksB.length); k += 1) {
    const x = blocksA[k];
    const y = blocksB[k];
    if (lf(x.text) === lf(y.text)) continue;
    const la = lf(x.text).split("\n");
    const lb = lf(y.text).split("\n");
    let d = 0;
    while (d < la.length && d < lb.length && la[d] === lb[d]) d += 1;
    // 序号按同类内容数：有文件头的文档里，第一个代码块仍然是"代码块第 1 块"
    const ordinal = blocksA.slice(0, k).filter((z) => z.kind === x.kind).length + 1;
    const head = `${KIND_LABEL[x.kind]}第 ${ordinal} 块（原文第 ${x.line}-${x.endLine} 行`;
    const same = (p, q, n) => {
      for (let t = 0; t < n; t += 1) if (la[p + t] !== lb[q + t]) return false;
      return true;
    };
    const cut = la.length - lb.length;
    // 代码行的差异不要折叠空白，否则"只差一个空格"的两行在提示里长得一模一样
    const showLine = (line) => String(line).replace(/\t/gu, "⇥").replace(/\r$/u, "").slice(0, 60);
    const spacesOnly = (p, q) => p.replace(/\s/gu, "") === q.replace(/\s/gu, "") && p !== q;
    let detail;
    if (cut > 0 && same(d + cut, d, lb.length - d)) detail = `在译文里少了 ${cut} 行，从「${clip(la[d], 60)}」起`;
    else if (cut < 0 && same(d, d - cut, la.length - d)) detail = `在译文里多了 ${-cut} 行，从「${clip(lb[d], 60)}」起`;
    else if (d >= la.length) detail = `在译文里多了 ${lb.length - la.length} 行`;
    else if (d >= lb.length) detail = `在译文里少了 ${la.length - lb.length} 行`;
    else detail = `第 ${d + 1} 行被改动：原文「${showLine(la[d])}」→ 译文「${showLine(lb[d])}」${spacesOnly(la[d], lb[d]) ? "（只差空白字符）" : ""}`;
    blockIssues.push(`${head}）${detail}`);
  }
  for (const issue of blockIssues) {
    const allowed = ctx.allowCodeChanges && /代码块/u.test(issue);
    (allowed ? notes : errors).push(`${tag}${allowed ? "代码块有改动（已允许）：${issue}" : issue}`);
  }

  // B. 多重集：行内代码、标签、链接、各类占位符，逐类比对个数
  const GROUPS = [
    ["inline", null], ["tag", null], ["attr", null], ["url", null], ["footnote", null], ["timecode", null], ["index", null],
    ["ph", "mustache"], ["ph", "template"], ["ph", "dollar"], ["ph", "brace"], ["ph", "printf"], ["ph", "pctbrace"],
    ["ph", "rails"], ["ph", "django"], ["ph", "symfony"], ["ph", "vars"], ["ph", "assa"],
  ];
  for (const [kind, family] of GROUPS) {
    const pick = (list) => list.filter((x) => x.kind === kind && (family === null || x.family === family));
    const listA = pick(a);
    const listB = pick(b);
    if (!listA.length && !listB.length) continue;
    const label = family ? FAMILY_LABEL[family] : KIND_LABEL[kind];
    const keyOf = (x) => (kind === "attr" ? x.attr : lf(x.text));
    const byKey = (list) => {
      const map = new Map();
      for (const item of list) map.set(keyOf(item), [...(map.get(keyOf(item)) ?? []), item]);
      return map;
    };
    const ca = byKey(listA);
    const cb = byKey(listB);
    const sink = kind === "url" && ctx.allowUrlChanges ? notes : errors;
    for (const [key, items] of ca) {
      const got = cb.get(key) ?? [];
      if (got.length < items.length) {
        sink.push(`${tag}缺少${label}「${clip(key, 50)}」：原文 ${items.length} 处，译文 ${got.length} 处（原文第 ${items[got.length].line} 行）`);
      }
    }
    for (const [key, items] of cb) {
      const had = ca.get(key) ?? [];
      if (items.length > had.length) sink.push(`${tag}多出${label}「${clip(key, 50)}」：译文第 ${items[had.length].line} 行，原文只有 ${had.length} 处`);
    }
  }

  // C. 不带序号的 printf 占位符靠先后顺序对应实参，顺序不能变
  const ordered = (list) => list.filter((x) => x.kind === "ph" && x.family === "printf" && x.ordered).map((x) => x.text);
  if (ordered(a).join("\u0001") !== ordered(b).join("\u0001")) {
    errors.push(`${tag}不带序号的占位符（%s、%d 这类）前后顺序与原文不同，运行时实参会错位。请恢复原文顺序；确需调序时请开发方改用带序号的写法（%1$s）`);
  }

  // D. ICU 分支参数
  const icu = icuProblems(source, target, ctx, lineA, lineB, tag);
  errors.push(...icu.errors);
  warnings.push(...icu.warnings);

  // E. 行内标签配对
  if (tagProblems(source, lineA).length === 0) errors.push(...tagProblems(target, lineB).map((problem) => `${tag}${problem}`));

  const plainA = plainText(source, a);
  const plainB = plainText(target, b);
  // 段落位置是纯文字里的偏移，行号要按纯文字查（片段被折叠成占位字符后，偏移与原文对不上）
  const linePlainB = lineFinder(plainB);
  const stats = {
    codeBlocks: blocksA.filter((x) => x.kind === "code").length,
    inlineCode: a.filter((x) => x.kind === "inline").length,
    placeholders: a.filter((x) => x.kind === "ph").length,
    tags: a.filter((x) => x.kind === "tag").length + a.filter((x) => x.kind === "attr").length,
    links: a.filter((x) => x.kind === "url").length,
    protectedTotal: a.length,
  };

  // F. 整篇结构
  if (ctx.structure !== false) {
    const pa = paragraphs(plainA);
    const pb = paragraphs(plainB);
    if (pa.length !== pb.length) warnings.push(`${tag}段落数变了：原文 ${pa.length} 段，译文 ${pb.length} 段。请确认没有漏段或多段（有意合并或拆分段落可忽略）`);
    if (opt.markdown) {
      const heads = (text) => count(text, /^ {0,3}#{1,6}[ \t]+\S/gmu);
      if (heads(plainA) !== heads(plainB)) warnings.push(`${tag}标题数量变了：原文 ${heads(plainA)} 个，译文 ${heads(plainB)} 个`);
    }
    if (opt.markdown || opt.preset === "plain") {
      const items = (text) => count(text, /^[\t ]*(?:[-*+]|\d{1,3}[.)])[ \t]+\S/gmu);
      if (items(plainA) !== items(plainB)) warnings.push(`${tag}列表项数量变了：原文 ${items(plainA)} 项，译文 ${items(plainB)} 项`);
    }
    warnings.push(...delimiterProblems(plainA, plainB, opt, lineA, lineB, tag));
    const linesA = lf(source).split("\n").length;
    const linesB = lf(target).split("\n").length;
    if (linesA !== linesB) notes.push(`${tag}行数：原文 ${linesA} 行，译文 ${linesB} 行`);
    if (hasLetters(plainA) && !hasLetters(plainB)) errors.push(`${tag}译文里没有任何文字`);

    // 逐段对齐后的检查：原样未改、长度异常、术语
    if (pa.length === pb.length && pa.length > 0) {
      const pairs = pa.map((x, k) => ({ source: x.text, target: pb[k].text, sourceOffset: x.offset, offset: pb[k].offset, line: linePlainB(pb[k].offset) }));
      // 提示信息里要把占位字符换回它代表的内容，否则读报告的人看到的是乱码
      const marksBelow = (positions, offset) => {
        let lo = 0;
        let hi = positions.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (positions[mid] < offset) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
      const marksA = [...plainA.matchAll(/\u0000/gu)].map((m) => m.index);
      const expand = (segment, items, from) => {
        const pieces = segment.split(MARK);
        let out = pieces[0];
        for (let i = 1; i < pieces.length; i += 1) out += `${clip(items[from + i - 1]?.text ?? "", 40)}${pieces[i]}`;
        return out;
      };
      const shown = (pair) => clip(expand(pair.source, a, marksBelow(marksA, pair.sourceOffset)), 30);
      const unchanged = pairs.filter((pair) => pair.source === pair.target && hasLetters(pair.source) && pair.source.replace(MARK, "").trim().length >= 2);
      if (unchanged.length) {
        const list = unchanged.slice(0, 12).map((pair) => `第 ${pair.line} 行「${shown(pair)}」`);
        warnings.push(`${tag}有 ${unchanged.length} 段译文与原文一字未改，请确认不是漏译：${list.join("；")}`);
      }
      for (const pair of pairs) {
        const from = compactLength(pair.source);
        const to = compactLength(pair.target);
        if (from < 25 || !hasLetters(pair.source)) continue;
        if (to < from * 0.3) warnings.push(`${tag}第 ${pair.line} 行这一段译文只有原文 ${Math.round((to / from) * 100)}% 的长度，疑似漏译`);
        else if (to > from * 3.2) warnings.push(`${tag}第 ${pair.line} 行这一段译文是原文长度的 ${(to / from).toFixed(1)} 倍，疑似重复或自行加了内容`);
      }
      if (ctx.glossary?.length) {
        const glossary = glossaryProblems(pairs, ctx.glossary, ctx.target, linePlainB, tag);
        warnings.push(...glossary.warnings);
        notes.push(...glossary.notes);
      }
    }
    warnings.push(...leftoverScripts(plainA, plainB, ctx.target, linePlainB, tag));
    if (opt.html === "full" && ctx.target) {
      const html = /<html\b[^>]*\slang\s*=\s*["']([A-Za-z-]+)/iu.exec(target);
      const want = ctx.target.toLowerCase().split("-")[0];
      if (html && html[1].toLowerCase().split("-")[0] !== want) {
        notes.push(`${tag}<html lang="${html[1]}"> 与目标语不一致，发布前改成 lang="${ctx.target.toLowerCase()}"`);
      }
    }
  }
  return { errors, warnings, notes, stats };
}
