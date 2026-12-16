#!/usr/bin/env node
/**
 * 翻译守卫：翻译前把代码、占位符、标签、链接保护成标记，翻译后核对标记并还原，再与原文逐项比对。
 *
 * 用法：
 *   node translation-guard.mjs protect --in <原文> --out <前缀> [--preset doc|plain|html|subtitles|csv|auto]
 *                                   [--parts N] [--target <目标语>] [--skip a,b] [--extra rails,django,symfony,vars]
 *                                   [--encoding gb18030] [--no-legend]
 *   node translation-guard.mjs restore --manifest <清单.json> --translated <译文骨架> [--translated …] --out <输出>
 *                                   [--target <目标语>] [--glossary <术语表.tsv>] [--force] [--bom]
 *   node translation-guard.mjs verify  --in <原文> --translated <译文> [--target …] [--preset …] [--glossary …]
 *   node translation-guard.mjs extract --in <资源.json> --out <前缀> [--keep k1,k2] [--target …] [--preset doc|html]
 *   node translation-guard.mjs plurals <语言|all> [--type cardinal|ordinal] [--for 1,2,5] [--range 3,5]
 *
 * 通用选项：--report <文件> 把完整报告另存为 UTF-8 文本；--json 输出机器可读的 JSON。
 * 需要 Node.js 18 及以上，没有别的依赖。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compareTexts, parseGlossary } from "./lib/check.mjs";
import { CLOSE, OPEN, PRESETS, buildLegend, protect, presetForFile, restoreTokens, splitSkeleton, stripLegend } from "./lib/detect.mjs";
import { formatStringsFile, jsonShape, parseStringsFile, scanJsonStrings, splice } from "./lib/json-strings.mjs";
import { CLDR_VERSION, allLanguages, categoryOf, languageName, pluralInfo, rangeCategory, resolveLang } from "./lib/plurals.mjs";

const TOOL = "precision-translator guard 0.1.0";
const USAGE = `用法：
  node translation-guard.mjs protect --in <原文> --out <前缀> [--preset doc|plain|html|subtitles|csv|auto] [--parts N] [--target <目标语>] [--skip a,b] [--extra rails,django,symfony,vars] [--encoding gb18030]
  node translation-guard.mjs restore --manifest <清单.json> --translated <译文骨架> [--translated …] --out <输出文件> [--target <目标语>] [--glossary <术语表.tsv>] [--force]
  node translation-guard.mjs verify --in <原文> --translated <译文> [--target <目标语>] [--preset …] [--glossary …]
  node translation-guard.mjs extract --in <资源.json> --out <前缀> [--keep k1,k2] [--target <目标语>]
  node translation-guard.mjs plurals <语言|all> [--type cardinal|ordinal] [--for 1,2,5] [--range 3,5]
通用选项：--report <文件>、--json、--allow-code-changes、--allow-url-changes`;

const RULES = [
  "翻译规则：",
  "1. 只翻译自然语言文字。⟦n⟧ 是受保护的内容（代码、占位符、标签、链接），一个字符都不能改，每个恰好保留一次；位置可以随目标语的语序移动。",
  "2. 空行、标题井号、列表符号、表格竖线、引用符号、脚注冒号这些结构原样保留。原文一段对一段，不要合并或拆分段落。",
  "3. {count, plural, one {…} other {…}} 这类写法：变量名、关键字、select 的分支名不改，只译各分支花括号里的文字；复数分支按目标语的习惯增删（可用 plurals 命令查）。",
  "4. 这段说明可以原样保留，也可以整段删掉，不要改写它。",
];
const JSON_RULES = [
  "翻译规则：",
  "1. 每个条目以「@@[编号] 路径」开头，翻译它下面到下一个条目之间的全部文字。编号、路径行、条目顺序都不要改，不要增删条目。",
  "2. 只翻译自然语言文字。⟦n⟧ 是占位符、标签等受保护内容，一个字符都不能改，每个恰好保留一次；位置可以随目标语的语序移动。",
  "3. {count, plural, one {…} other {…}} 这类写法：变量名、关键字、select 的分支名不改，只译各分支花括号里的文字；复数分支按目标语的习惯增删。",
  "4. 这段说明可以原样保留，也可以整段删掉，不要改写它。",
];

function parseCli() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        in: { type: "string" },
        out: { type: "string" },
        manifest: { type: "string" },
        translated: { type: "string", multiple: true },
        preset: { type: "string" },
        parts: { type: "string" },
        target: { type: "string" },
        skip: { type: "string" },
        extra: { type: "string" },
        encoding: { type: "string" },
        keep: { type: "string" },
        glossary: { type: "string" },
        report: { type: "string" },
        json: { type: "boolean" },
        force: { type: "boolean" },
        type: { type: "string" },
        for: { type: "string" },
        range: { type: "string" },
        "allow-code-changes": { type: "boolean" },
        "allow-url-changes": { type: "boolean" },
        "no-legend": { type: "boolean" },
        bom: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    console.error(error.message.split("\n")[0]);
    console.error(USAGE);
    process.exit(2);
  }
}

const { values, positionals } = parseCli();
const info = [];
const errors = [];
const warnings = [];
const notes = [];
const list = (value) => String(value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const lineCount = (text) => text.split("\n").length;

function finish() {
  const bad = errors.length > 0;
  const lines = [...info, bad ? `[未通过] ${errors.length} 个错误，${warnings.length} 个提醒` : `[通过] 0 个错误，${warnings.length} 个提醒`];
  for (const error of errors) lines.push(`[错误] ${error}`);
  for (const warning of warnings.slice(0, 60)) lines.push(`[提醒] ${warning}`);
  if (warnings.length > 60) lines.push(`[提醒] …另有 ${warnings.length - 60} 条，见 --report 文件`);
  for (const note of notes.slice(0, 40)) lines.push(`[提示] ${note}`);
  if (values.json) {
    process.stdout.write(`${JSON.stringify({ ok: !bad, info, errors, warnings, notes }, null, 1)}\n`);
  } else {
    process.stdout.write(`${lines.join("\n")}\n`);
    if (values.report) process.stdout.write(`报告已写入 ${resolve(values.report)}\n`);
  }
  if (values.report) {
    mkdirSync(dirname(resolve(values.report)), { recursive: true });
    writeFileSync(values.report, values.json ? JSON.stringify({ ok: !bad, info, errors, warnings, notes }, null, 1) : lines.join("\n"), "utf8");
  }
  process.exit(bad ? 1 : 0);
}

function required(name) {
  const value = values[name];
  if (!value) {
    errors.push(`缺少 --${name}`);
    finish();
  }
  return value;
}

/** 读原文。默认按 UTF-8 解码且不容错；不是 UTF-8 时给出指定编码的提示。 */
function readText(file, encoding) {
  let buffer;
  try {
    buffer = readFileSync(file);
  } catch {
    errors.push(`读不到文件：${file}`);
    finish();
  }
  const utf16le = buffer[0] === 0xff && buffer[1] === 0xfe;
  const utf16be = buffer[0] === 0xfe && buffer[1] === 0xff;
  if ((utf16le || utf16be) && !encoding) {
    errors.push(`${file} 是 UTF-16 编码，请加 --encoding ${utf16le ? "utf-16le" : "utf-16be"}`);
    finish();
  }
  const hasBom = !encoding && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  const label = encoding ?? "utf-8";
  let text;
  try {
    text = new TextDecoder(label, { fatal: true }).decode(hasBom ? buffer.subarray(3) : buffer);
  } catch {
    errors.push(`${file} 不是有效的 ${label}。GBK 或 GB18030 编码的文件请加 --encoding gb18030，日文 Shift_JIS 用 --encoding shift_jis`);
    finish();
  }
  const loneLf = /(?<!\r)\n/u.test(text);
  const eol = text.includes("\r\n") ? (loneLf ? "mixed" : "crlf") : "lf";
  return { text: text.replace(/^\uFEFF/u, ""), encoding: label, bom: hasBom, eol };
}

function readUtf8(file) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file)).replace(/^\uFEFF/u, "");
  } catch (error) {
    errors.push(`读不到 ${file}，或它不是 UTF-8 文本（${error.message}）`);
    return finish();
  }
}

function writeText(file, text, source = null) {
  const eol = source && source.eol === "crlf" ? "\r\n" : "\n";
  const body = text.replace(/\r\n?/gu, "\n").replace(/\n/gu, eol);
  mkdirSync(dirname(resolve(file)), { recursive: true });
  writeFileSync(file, `${source && source.bom ? "\uFEFF" : ""}${body}`, "utf8");
}

const eolLabel = { lf: "LF 换行", crlf: "CRLF 换行", mixed: "换行符混用，输出已统一" };
const kindCount = (items, kinds) => items.filter((item) => kinds.includes(item.kind)).length;

function guardOptions(preset) {
  return { preset, skip: values.skip ?? "", extra: values.extra ?? "" };
}

function checkContext(extra = {}) {
  const target = values.target || undefined;
  if (target && !resolveLang(target)) notes.push(`不认识语言代码 ${target}：复数分支和文字系统的检查已跳过，其余检查照常`);
  let glossary = [];
  if (values.glossary) {
    try {
      glossary = parseGlossary(readUtf8(values.glossary));
      if (!glossary.length) warnings.push(`术语表里没有可用条目：${values.glossary}`);
    } catch {
      errors.push(`读不到术语表：${values.glossary}`);
    }
  }
  return { target, glossary, allowCodeChanges: values["allow-code-changes"], allowUrlChanges: values["allow-url-changes"], ...extra };
}

const manifestItem = ({ id, kind, family, text, line, endLine, info, attr, ordered, piece, entry }) => ({
  id, kind, family, text, line, endLine, info, attr, ordered, piece, entry,
});

function choosePreset(file) {
  const requested = values.preset ?? "auto";
  return requested === "auto" ? presetForFile(file) : requested;
}

function cmdProtect() {
  const inFile = required("in");
  const source = readText(inFile, values.encoding);
  const preset = choosePreset(inFile);
  const options = guardOptions(preset);
  const prefix = required("out");
  const { skeleton, items } = protect(source.text.replace(/\r\n/gu, "\n"), options);
  const skeletonExt = extname(inFile).toLowerCase() || ".md";
  const blocks = skeleton.split(/\n[ \t]*\n/u).filter((part) => part.trim()).length;
  const wanted = Math.max(1, Math.min(Number(values.parts) || 1, 50));
  const parts = splitSkeleton(skeleton, Math.min(wanted, blocks));
  const files = [];
  parts.forEach((part, k) => {
    const file = parts.length === 1 ? `${prefix}.skeleton${skeletonExt}` : `${prefix}.part${String(k + 1).padStart(2, "0")}.skeleton${skeletonExt}`;
    const legendItems = items.filter((item) => part.includes(`${OPEN}${item.id}${CLOSE}`));
    const header = [
      `源文件：${inFile}（${lineCount(source.text)} 行；预设：${PRESETS[preset].label}）`,
      `目标语：${values.target ?? "未指定"}`,
      parts.length > 1 ? `骨架分成 ${parts.length} 部分，这是第 ${k + 1} 部分；翻译后另存为新文件，再用 restore 按顺序合并` : `骨架共 ${lineCount(part)} 行`,
    ];
    writeText(file, values["no-legend"] ? part : buildLegend([...header, ...RULES], legendItems) + part);
    files.push(resolve(file));
  });
  const manifestFile = `${prefix}.manifest.json`;
  mkdirSync(dirname(resolve(manifestFile)), { recursive: true });
  writeFileSync(
    manifestFile,
    `${JSON.stringify(
      {
        tool: TOOL,
        mode: "text",
        createdAt: new Date().toISOString(),
        source: { path: resolve(inFile), encoding: source.encoding, bom: source.bom, eol: source.eol, lines: lineCount(source.text) },
        options: { preset, skip: list(options.skip), extra: list(options.extra) },
        parts: files,
        items: items.map(manifestItem),
      },
      null,
      1,
    )}\n`,
    "utf8",
  );
  info.push(
    `源文件：${resolve(inFile)}（${source.encoding}，${eolLabel[source.eol]}，${lineCount(source.text)} 行）`,
    `预设：${PRESETS[preset].label}`,
    `受保护 ${items.length} 项：代码块 ${kindCount(items, ["code"])} · 行内代码 ${kindCount(items, ["inline"])} · 占位符 ${kindCount(items, ["ph"])} · 标签 ${kindCount(items, ["tag", "attr"])} · 链接 ${kindCount(items, ["url", "footnote"])} · 其他 ${kindCount(items, ["comment", "verbatim", "frontmatter", "timecode", "index"])}`,
    `骨架：${files.join("；")}`,
    `清单：${resolve(manifestFile)}`,
  );
  if (!items.length) notes.push("没有发现需要保护的内容；可以直接翻译，最后用 verify 核对");
  finish();
}

function cmdExtract(inFile, preset) {
  const raw = readText(inFile, values.encoding);
  let strings;
  try {
    strings = scanJsonStrings(raw.text);
  } catch (error) {
    errors.push(`${inFile} 不是严格的 JSON：${error.message}`);
    return finish();
  }
  // --keep 写键名或路径；结尾的 * 表示按前缀批量排除，例如 @* 排除 ARB 文件里所有 @ 开头的元数据条目
  const keep = list(values.keep);
  const kept = (keys, path) =>
    keep.some((pattern) => {
      if (pattern.endsWith("*")) return keys.some((key) => key.startsWith(pattern.slice(0, -1)));
      if (pattern.startsWith("*")) return keys.some((key) => key.endsWith(pattern.slice(1)));
      return keys.includes(pattern) || path.replace(/^\$\./u, "") === pattern || path === pattern;
    });
  const prefix = required("out");
  const options = guardOptions(preset);
  const entries = [];
  const items = [];
  for (const s of strings) {
    if (!s.value) continue;
    if (kept(s.keys, s.path)) continue;
    if (/^@@\[\d+\] /mu.test(s.value)) {
      errors.push(`字符串 ${s.path} 的内容本身像清单条目，无法安全处理`);
      return finish();
    }
    const result = protect(s.value, options, items.length + 1);
    const index = entries.length + 1;
    for (const item of result.items) items.push(manifestItem({ ...item, entry: index }));
    entries.push({ index, path: s.path, start: s.start, end: s.end, value: s.value, skeleton: result.skeleton });
  }
  if (!entries.length) {
    errors.push(`${inFile} 里没有需要翻译的字符串值`);
    return finish();
  }
  const stringsFile = `${prefix}.strings.txt`;
  const header = [
    `源文件：${inFile}（共 ${strings.length} 个字符串值，其中 ${entries.length} 条需要翻译）`,
    `目标语：${values.target ?? "未指定"}`,
    keep.length ? `不翻译的键：${keep.join("、")}` : "",
  ].filter(Boolean);
  const usedItems = items.filter((item) => entries.some((entry) => entry.skeleton.includes(`${OPEN}${item.id}${CLOSE}`)));
  writeText(stringsFile, values["no-legend"] ? formatStringsFile(entries) : `${buildLegend([...header, ...JSON_RULES], usedItems)}\n${formatStringsFile(entries)}`);
  const manifestFile = `${prefix}.manifest.json`;
  mkdirSync(dirname(resolve(manifestFile)), { recursive: true });
  writeFileSync(
    manifestFile,
    `${JSON.stringify(
      {
        tool: TOOL,
        mode: "json",
        createdAt: new Date().toISOString(),
        source: { path: resolve(inFile), encoding: raw.encoding, bom: raw.bom, eol: raw.eol },
        options: { preset, skip: list(options.skip), extra: list(options.extra) },
        parts: [resolve(stringsFile)],
        entries,
        items,
      },
      null,
      1,
    )}\n`,
    "utf8",
  );
  info.push(
    `源文件：${resolve(inFile)}（${raw.encoding}，${eolLabel[raw.eol]}）`,
    `需要翻译的字符串：${entries.length} 条；受保护标记 ${items.length} 个`,
    `字符串清单：${resolve(stringsFile)}`,
    `清单文件：${resolve(manifestFile)}`,
  );
  if (strings.length !== entries.length) notes.push(`有 ${strings.length - entries.length} 个字符串值不翻译（空串或 --keep 指定的键）`);
  finish();
}

function readManifest() {
  const file = required("manifest");
  let manifest;
  try {
    manifest = JSON.parse(readUtf8(file));
  } catch (error) {
    errors.push(`清单读不出来：${file}（${error.message}）`);
    return finish();
  }
  if (!manifest || !manifest.source || !Array.isArray(manifest.items)) {
    errors.push(`清单格式不对：${file}`);
    return finish();
  }
  return manifest;
}

function cmdRestoreText(manifest) {
  const files = values.translated ?? [];
  if (!files.length) {
    errors.push("请用 --translated 指定译文骨架文件；骨架分了几部分，就按顺序写几个 --translated");
    return finish();
  }
  let skeleton = "";
  files.forEach((file, k) => {
    const stripped = stripLegend(readUtf8(file));
    for (const problem of stripped.problems) errors.push(`${file}：${problem}`);
    const body = stripped.text;
    // 每一部分结尾的空行要留着，它是与下一部分之间的段落间隔；只在没有换行时补一个
    if (k < files.length - 1 && !/\n$/u.test(body)) {
      warnings.push(`${file} 的结尾没有换行，合并时已自动补上`);
      skeleton += `${body}\n`;
    } else skeleton += body;
  });
  const restored = restoreTokens(skeleton, manifest.items);
  errors.push(...restored.errors);
  warnings.push(...restored.warnings);
  let sourceText = null;
  try {
    sourceText = readText(manifest.source.path, manifest.source.encoding).text;
  } catch {
    warnings.push(`读不到原文 ${manifest.source.path}，跳过了与原文的结构比对`);
  }
  if (sourceText !== null) {
    const result = compareTexts(sourceText, restored.text, manifest.options, checkContext());
    // 标记本身丢了或多了的时候，比对会就同一件事再报一遍"缺少／多出"，这里去掉重复的
    const redundant = restored.errors.length > 0;
    errors.push(...result.errors.filter((problem) => !(redundant && /^(缺少|多出)/u.test(problem))));
    warnings.push(...result.warnings);
    notes.push(...result.notes);
  }
  if (errors.length && !values.force) {
    errors.push("有错误，没有写出输出文件。改好译文骨架后重新运行；确要带错误写出请加 --force");
    return finish();
  }
  const out = required("out");
  // 原文带 BOM 时输出也带；--bom 可以强制带上（中文 Windows 上的 Excel 只认带 BOM 的 UTF-8）
  const bom = Boolean(manifest.source.bom || values.bom);
  writeText(out, restored.text, { ...manifest.source, bom });
  info.push(`输出：${resolve(out)}（UTF-8${bom ? " 带 BOM" : ""}，${eolLabel[manifest.source.eol]}，${lineCount(restored.text)} 行）`);
  notes.push("脚本只能核对结构和受保护内容，译文的准确与流畅要靠人工通读（见 qa-checklist.md）");
  finish();
}

function cmdMerge(manifest) {
  const files = values.translated ?? [];
  if (files.length !== 1) {
    errors.push("JSON 模式只接受一个 --translated，指向翻好的字符串清单");
    return finish();
  }
  const stripped = stripLegend(readUtf8(files[0]));
  const parsed = parseStringsFile(stripped.text);
  errors.push(...[...stripped.problems, ...parsed.problems].map((problem) => `${files[0]}：${problem}`));
  const raw = readText(manifest.source.path, manifest.source.encoding);
  const context = checkContext();
  const edits = [];
  let unchanged = 0;
  for (const entry of manifest.entries ?? []) {
    const value = parsed.entries.get(entry.index);
    if (value === undefined) {
      errors.push(`缺少条目 ${entry.index}：${entry.path}`);
      continue;
    }
    if (!value.trim()) {
      errors.push(`条目 ${entry.index} 的译文是空的：${entry.path}`);
      continue;
    }
    const items = manifest.items.filter((item) => item.entry === entry.index);
    const restored = restoreTokens(value, items);
    errors.push(...restored.errors.map((problem) => `${entry.path}：${problem}`));
    warnings.push(...restored.warnings.map((problem) => `${entry.path}：${problem}`));
    if (restored.text === entry.value) unchanged += 1;
    const result = compareTexts(entry.value, restored.text, manifest.options, { ...context, label: entry.path, structure: false });
    errors.push(...result.errors);
    warnings.push(...result.warnings);
    notes.push(...result.notes);
    edits.push({ start: entry.start, end: entry.end, text: JSON.stringify(restored.text) });
  }
  for (const index of parsed.entries.keys()) {
    if (!(manifest.entries ?? []).some((entry) => entry.index === index)) errors.push(`多出条目 ${index}：清单里没有这个编号`);
  }
  if (unchanged) warnings.push(`有 ${unchanged} 条字符串的译文与原文一字未改，请确认不是漏译`);
  if (errors.length && !values.force) {
    errors.push("有错误，没有写出输出文件。改好字符串清单后重新运行；确要带错误写出请加 --force");
    return finish();
  }
  // 回写后自检：结构（键、顺序、空白、非字符串值）必须与原文完全一致
  const out = splice(raw.text, edits);
  try {
    if (jsonShape(raw.text, scanJsonStrings(raw.text)) !== jsonShape(out, scanJsonStrings(out))) {
      errors.push("回写自检未通过：输出文件的结构与原文不一致，没有写出");
      return finish();
    }
  } catch (error) {
    errors.push(`回写自检未通过：输出不是合法 JSON（${error.message}），没有写出`);
    return finish();
  }
  const target = required("out");
  const bom = Boolean(raw.bom || values.bom);
  writeText(target, out, { ...raw, bom });
  info.push(`输出：${resolve(target)}（UTF-8${bom ? " 带 BOM" : ""}，${eolLabel[raw.eol]}，已回写 ${edits.length} 条字符串）`);
  notes.push("脚本只能核对结构和受保护内容，译文的准确与流畅要靠人工通读（见 qa-checklist.md）");
  finish();
}

function cmdVerify() {
  const inFile = required("in");
  const files = values.translated ?? [];
  if (files.length !== 1) {
    errors.push("verify 只接受一个 --translated，指向最终译文");
    return finish();
  }
  const source = readText(inFile, values.encoding);
  const translated = readUtf8(files[0]);
  if (translated.includes(OPEN) || translated.includes(CLOSE)) {
    errors.push(`译文里还有未还原的标记 ${OPEN}n${CLOSE}：带标记的译文骨架要用 restore 回填，verify 只核对最终译文`);
  }
  const preset = choosePreset(inFile);
  const result = compareTexts(source.text, translated, guardOptions(preset), checkContext());
  errors.push(...result.errors);
  warnings.push(...result.warnings);
  notes.push(...result.notes);
  const s = result.stats;
  info.push(
    `原文：${resolve(inFile)}（${lineCount(source.text)} 行）`,
    `译文：${resolve(files[0])}（${lineCount(translated)} 行）`,
    `目标语：${values.target ?? "未指定"}；预设：${PRESETS[preset].label}`,
    `原文里的受保护内容：代码块 ${s.codeBlocks} · 行内代码 ${s.inlineCode} · 占位符 ${s.placeholders} · 标签 ${s.tags} · 链接 ${s.links}`,
  );
  finish();
}

function cmdPlurals() {
  const requested = positionals[1];
  const type = values.type === "ordinal" ? "ordinal" : "cardinal";
  const kind = type === "ordinal" ? "序数词" : "复数";
  if (values.json) {
    const payload = requested && requested !== "all"
      ? (() => {
          const info = pluralInfo(requested, type);
          return info ? { lang: info.id, name: languageName(requested), categories: info.categories, rules: info.rules, samples: info.samples, ranges: info.ranges } : null;
        })()
      : allLanguages("cardinal").map((row) => ({ ...row, name: languageName(row.id), ordinal: pluralInfo(row.id, "ordinal").categories }));
    process.stdout.write(`${JSON.stringify({ cldr: CLDR_VERSION, results: payload, checks: list(values.for).map((n) => ({ value: n, category: categoryOf(requested ?? "", n, type) })) }, null, 1)}\n`);
    return;
  }
  if (!requested || requested === "all") {
    info.push(`CLDR ${CLDR_VERSION}：${allLanguages(type).length} 种语言有${kind}规则。格式：代码  ${kind}分支  （序数词分支）  名称`, ...allLanguages(type).map((row) => `${row.id.padEnd(8)} ${row.categories.join(" / ").padEnd(24)} （${pluralInfo(row.id, "ordinal").categories.join(" / ")}）  ${languageName(row.id).split(" (")[0]}`));    notes.push("查看某一种语言的规则与样例：node translation-guard.mjs plurals ru");
    return finish();
  }
  const table = pluralInfo(requested, type);
  if (!table) {
    errors.push(`不认识的语言代码：${requested}。用 plurals all 查看全部代码`);
    return finish();
  }
  const out = [`语言：${languageName(requested)}（数据 ${table.id}，CLDR ${CLDR_VERSION}）`, `${kind}分支：${table.categories.join(" / ")}`];
  for (const category of table.categories) {
    out.push(`  ${category.padEnd(6)} ${table.rules[category] || "（其余全部）"}`);
    const sample = table.samples[category] ?? {};
    if (sample.integer) out.push(`         整数样例 ${sample.integer.slice(0, 64)}`);
    if (sample.decimal) out.push(`         小数样例 ${sample.decimal.slice(0, 64)}`);
  }
  if (type === "cardinal") {
    out.push(table.ranges ? '"3–5 天"这类区间：名词形式由起点和终点的分支共同决定，用 --range 3,5 查' : '"3–5 天"这类区间：本语言只有一种形式');
  }
  for (const value of list(values.for)) out.push(`  ${value} → ${categoryOf(requested, value, type) ?? "无法判定"}`);
  const range = list(values.range);
  if (range.length === 2 && type === "cardinal") {
    out.push(`  区间 ${range[0]}–${range[1]} → 名词用 ${rangeCategory(requested, range[0], range[1]) ?? "无法判定"} 分支的形式`);
  }
  info.push(...out);
  if (table.generic) notes.push(`${languageName(requested)}在 CLDR 里没有专门的${kind}规则，只有 other 一种形式`);
  if (!list(values.for).length) notes.push("判定具体数字：加 --for 1,2,5,21");
  finish();
}

const command = positionals[0];
if (values.help || !command) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(values.help ? 0 : 2);
}
try {
  if (command === "protect") {
    const inFile = values.in;
    if (inFile && [".json", ".arb"].includes(extname(inFile).toLowerCase()) && (!values.preset || values.preset === "auto")) {
      notes.push(`输入是 ${extname(inFile)}，按多语言资源文件处理：只抽取字符串值（即 extract）。要整篇保护请加 --preset plain`);
      cmdExtract(inFile, "plain");
    } else cmdProtect();
  } else if (command === "extract") cmdExtract(required("in"), values.preset && values.preset !== "auto" ? values.preset : "plain");
  else if (command === "restore") {
    const manifest = readManifest();
    if (manifest) {
      if (manifest.mode === "json") cmdMerge(manifest);
      else cmdRestoreText(manifest);
    }
  } else if (command === "verify") cmdVerify();
  else if (command === "plurals") cmdPlurals();
  else {
    errors.push(`不认识的命令：${command}`);
    info.push(USAGE);
    finish();
  }
} catch (error) {
  errors.push(`脚本出错：${error.message}`);
  finish();
}
