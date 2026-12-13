// 书稿导入：把 txt / md / html / epub / docx / pdf 的正文抽成纯文本，按章节切块，供逐块精读和做笔记。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { CliError } from "./errors.mjs";
import { countChars, countHan, decodeBuffer, htmlToText, normalizeText } from "./text.mjs";
import { readZip } from "./zip.mjs";

export const DEFAULT_CHUNK_CHARS = 6000;

const CN_NUMBER = "[0-9０-９零〇一二三四五六七八九十百千万两]+";
const NUMBERED = new RegExp(`^第${CN_NUMBER}[章回讲节集篇卷部]`);
const NAMED = /^(序章|序言|自序|前言|引言|绪论|导论|导言|楔子|引子|后记|尾声|结语|结论|总结|附录|致谢|参考文献|译后记|推荐序|代序|再版序|跋|术语表|注释|结束语|写在前面)(?=\s*$|[\s:：·、（(【\[—-])/;
const ENGLISH = /^(chapter|part|book|section|prologue|epilogue|introduction|preface|foreword|afterword|appendix|conclusion)\s+([0-9０-９一二三四五六七八九十百]+|[IVXLC]+|[A-Za-z].{0,40})$/i;

function isHeading(line) {
  const text = line.trim();
  if (!text || text.length > 40) return false;
  return NUMBERED.test(text) || NAMED.test(text) || ENGLISH.test(text);
}

function cnToInt(text) {
  if (/^[0-9０-９]+$/.test(text)) return parseInt([...text].map((ch) => String.fromCharCode(ch.charCodeAt(0) - (ch.charCodeAt(0) >= 0xff10 ? 0xfee0 : 0))).join(""), 10);
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  let total = 0;
  let current = 0;
  for (const ch of text) {
    if (ch in digits) current = digits[ch];
    else if (ch in units) {
      total += (current || 1) * units[ch];
      current = 0;
    }
  }
  return total + current;
}

/** 同一种编号单位里编号应当递增。中途回退的多半是正文里碰巧以「第…」开头的句子，不算标题。 */
function dropBrokenNumbering(marks) {
  const latest = new Map();
  return marks.filter((mark) => {
    const match = new RegExp(`^第(${CN_NUMBER})([章回讲节集篇卷部])`).exec(mark.title);
    if (!match) return true;
    const value = cnToInt(match[1]);
    const previous = latest.get(match[2]);
    if (previous !== undefined && value < previous) return false;
    latest.set(match[2], value);
    return true;
  });
}

/** Markdown 标题里最浅的一层，至少两个；只有「# 书名」一个时也认它。 */
function markdownLevel(text) {
  const counts = new Array(7).fill(0);
  for (const line of text.split("\n")) {
    const match = /^(#{1,6})\s+\S/.exec(line);
    if (match) counts[match[1].length] += 1;
  }
  for (let level = 1; level <= 6; level += 1) if (counts[level] >= 2) return level;
  const only = counts.findIndex(Boolean);
  return only > 0 ? only : undefined;
}

/** 按章节切开。认不出章节结构时整本当成一章，后面按固定长度切块。 */
export function splitChapters(text) {
  const lines = text.split("\n");
  let marks = [];
  const level = markdownLevel(text);
  if (level) {
    const pattern = new RegExp(`^#{${level}}\\s+(.+?)\\s*$`);
    lines.forEach((line, index) => {
      const match = pattern.exec(line);
      if (match) marks.push({ index, title: match[1] });
    });
  }
  if (marks.length < 2) {
    marks = [];
    lines.forEach((line, index) => {
      if (!isHeading(line)) return;
      const previous = index > 0 ? lines[index - 1].trim() : "";
      if (index === 0 || !previous || previous.length <= 12) marks.push({ index, title: line.trim() });
    });
    marks = dropBrokenNumbering(marks);
  }
  if (marks.length < 2) return [{ title: "", text }];

  const boundaries = [{ index: 0, title: "" }, ...marks];
  const chapters = [];
  for (let n = 0; n < boundaries.length; n += 1) {
    const body = lines.slice(boundaries[n].index, boundaries[n + 1]?.index ?? lines.length).join("\n").trim();
    if (body) chapters.push({ title: boundaries[n].title || "开篇", text: body });
  }
  return chapters;
}

function splitParagraphs(text) {
  const blocks = text.split(/\n{2,}/);
  return blocks.length > 1 ? blocks : text.split(/\n/).filter((line) => line.trim());
}

function splitLong(piece, maxChars) {
  if (piece.length <= maxChars) return [piece];
  const out = [];
  let buffer = "";
  for (const sentence of piece.split(/(?<=[。！？；!?;])/)) {
    for (let start = 0; start < sentence.length; start += maxChars) {
      const part = sentence.slice(start, start + maxChars);
      if (buffer && buffer.length + part.length > maxChars) {
        out.push(buffer);
        buffer = "";
      }
      buffer += part;
    }
  }
  if (buffer) out.push(buffer);
  return out;
}

/** 一块只属于一章；在段落边界切，单个段落过长时在句号处切。 */
export function makeChunks(chapters, maxChars = DEFAULT_CHUNK_CHARS) {
  const chunks = [];
  for (const [index, chapter] of chapters.entries()) {
    let buffer = [];
    const flush = () => {
      if (buffer.length) chunks.push({ chapter: index, text: buffer.join("\n\n") });
      buffer = [];
    };
    for (const paragraph of splitParagraphs(chapter.text)) {
      for (const piece of splitLong(paragraph.trim(), maxChars)) {
        if (buffer.length && buffer.join("\n\n").length + piece.length + 2 > maxChars) flush();
        buffer.push(piece);
      }
    }
    flush();
  }
  const partsOf = new Map();
  chunks.forEach((chunk) => partsOf.set(chunk.chapter, (partsOf.get(chunk.chapter) ?? 0) + 1));
  const seen = new Map();
  return chunks.map((chunk, n) => {
    const part = (seen.get(chunk.chapter) ?? 0) + 1;
    seen.set(chunk.chapter, part);
    return { id: `c${String(n + 1).padStart(3, "0")}`, chapter: chunk.chapter, title: chapters[chunk.chapter].title, part, parts: partsOf.get(chunk.chapter), text: chunk.text };
  });
}

/** pdftotext 的输出：去掉页内换行和中文字之间被排版间隙插进来的空格，接回被分页截断的句子，保留段落。 */
export function reflowPdf(raw) {
  const cjk = "\\u3000-\\u303f\\u4e00-\\u9fff\\uff00-\\uffef\\u201c\\u201d\\u2018\\u2019\\u2014\\u2026\\u00b7,.;:!?()";
  const terminal = /[\u3002\uff01\uff1f!?\u2026\uff1a:;\uff1b;\u201d\u300f\u300d\uff09)]$/;
  let text = String(raw ?? "").replace(/\f/g, "\n\n").replace(/\r\n?/g, "\n");
  // 中文字符之间的单个空格是排版间隙带出来的（思 考），不是真正的空格；
  // 章号和章名之间的空格是有意义的（第一章 快与慢），先护起来
  const headingGap = /(第[0-9０-９零〇一二三四五六七八九十百千万两]+[章回讲节集篇卷部]) (?=[^\s])/g;
  text = text.replace(headingGap, "$1\u0001").replace(new RegExp(`(?<=[${cjk}]) (?=[${cjk}])`, "g"), "").replace(/\u0001/g, " ");
  const out = [];
  for (const line of text.split("\n")) {
    const current = line.trim();
    const previous = out.at(-1) ?? "";
    const indented = /^(\s{2,}|\u3000)/.test(line);
    // 上一行够长、没停在句末、这一行不是缩进的新段落也不是标题：多半是同一段被硬换行截断，接回去
    const joins = previous.length >= 28 && current && !indented && !isHeading(current) && !terminal.test(previous);
    if (joins) out[out.length - 1] = previous + current;
    else out.push(current);
  }
  // 分页处会多出空行和页码：空行前一句没说完、空行后直接是正文时，把句子接回去
  const furniture = /^[\d\sA-Za-z.\u2013\u2014\u00b7]+$/;
  const merged = [];
  for (const line of out) {
    const body = line.trim();
    if (body === "") {
      merged.push("");
      continue;
    }
    let at = merged.length - 1;
    while (at >= 0 && (merged[at] === "" || furniture.test(merged[at]))) at -= 1;
    const before = at >= 0 ? merged[at] : null;
    const crossedPage = before !== null && merged.slice(at + 1).includes("");
    const continues = crossedPage && before.length >= 20 && !terminal.test(before) && body.length >= 12 && !isHeading(body) && !furniture.test(body);
    if (continues) {
      merged.splice(at + 1);
      merged[merged.length - 1] = `${before}${body}`;
    } else merged.push(body);
  }
  return normalizeText(merged.join("\n"));
}

function findPdftotext(explicit) {
  const candidates = [
    explicit,
    process.env.PDFTOTEXT,
    "pdftotext",
    join(homedir(), ".zcode", "preinstalled-tools", "production", "bin", process.platform === "win32" ? "pdftotext.exe" : "pdftotext"),
  ].filter(Boolean);
  for (const bin of candidates) {
    const probe = spawnSync(bin, ["-v"], { windowsHide: true });
    if (!probe.error && probe.status === 0) return bin;
  }
  return undefined;
}

function attr(source, name) {
  return new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`).exec(source)?.[1];
}

function resolveHref(base, href) {
  const clean = decodeURIComponent(href.split("#")[0].split("?")[0]);
  const parts = [];
  for (const segment of `${base}${clean}`.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

function fromContainer(bytes, packagePath) {
  const zip = readZip(bytes);
  const container = zip.read("META-INF/container.xml")?.toString("utf8") ?? "";
  const opfPath = packagePath ?? /full-path\s*=\s*["']([^"']+)["']/.exec(container)?.[1];
  if (!opfPath) throw new CliError("EPUB 里找不到容器声明（META-INF/container.xml），文件可能已损坏");
  const opf = zip.read(opfPath)?.toString("utf8");
  if (!opf) throw new CliError(`EPUB 里找不到包文档 ${opfPath}，文件可能已损坏`);
  const base = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";

  const labels = new Map();
  for (const match of opf.matchAll(/<item\b[^>]*>/g)) {
    const href = attr(match[0], "href");
    const nav = /properties\s*=\s*["'][^"']*nav[^"']*["']/.test(match[0]) || /application\/x-dtbncx\+xml/.test(match[0]);
    if (!href || !nav) continue;
    const toc = zip.read(resolveHref(base, href))?.toString("utf8") ?? "";
    for (const link of toc.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const label = link[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      if (label) labels.set(resolveHref(base, link[1]), label);
    }
    for (const point of toc.matchAll(/<navLabel>\s*<text>([\s\S]*?)<\/text>[\s\S]*?<content\s+src\s*=\s*["']([^"']+)["']/gi)) {
      const label = point[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      if (label) labels.set(resolveHref(base, point[2]), label);
    }
  }

  const items = new Map();
  for (const match of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = attr(match[0], "id");
    const href = attr(match[0], "href");
    const type = attr(match[0], "media-type") ?? "";
    if (id && href) items.set(id, { path: resolveHref(base, href), type });
  }

  const parts = [];
  for (const reference of opf.matchAll(/<itemref\b[^>]*>/g)) {
    const item = items.get(attr(reference[0], "idref"));
    const raw = item && /x?html/.test(item.type) ? zip.read(item.path) : undefined;
    if (!raw) continue;
    // 每个文件里第一个标题升为一级（章名），其余标题降为二级；没有标题就用目录里的名字
    let doc = htmlToText(decodeBuffer(raw).text);
    if (/^#{1,3}\s/m.test(doc)) {
      let first = true;
      doc = doc.replace(/^(#{1,3})\s+/gm, () => {
        const marker = first ? "# " : "## ";
        first = false;
        return marker;
      });
    } else if (labels.get(item.path)) {
      doc = `# ${labels.get(item.path)}\n\n${doc}`;
    }
    parts.push(doc);
  }
  if (!parts.length) throw new CliError("EPUB 的阅读顺序（spine）里没有正文文档");
  return { text: normalizeText(parts.join("\n\n")), encoding: "epub" };
}

function fromDocx(bytes) {
  const zip = readZip(bytes);
  const raw = zip.read("word/document.xml");
  if (!raw) throw new CliError("DOCX 里找不到 word/document.xml，文件可能已损坏");
  const xml = raw.toString("utf8").replace(/<w:tab\/>/g, " ").replace(/<w:br\/>/g, "\n").replace(/<\/w:p>/g, "\n\n");
  return { text: htmlToText(xml), encoding: "docx" };
}

function fromPdf(bytes, { file, pdftotext }) {
  const bin = findPdftotext(pdftotext);
  if (!bin) {
    throw new CliError(
      "读取 PDF 需要 pdftotext（poppler）。装了 ZCode 自带工具时它通常在 ~/.zcode/preinstalled-tools 里；也可以用 --pdftotext 指定路径，或先另存为 txt 再导入。",
    );
  }
  const run = spawnSync(bin, ["-enc", "UTF-8", file, "-"], { maxBuffer: 1 << 28, windowsHide: true });
  if (run.error || run.status !== 0) throw new CliError(`pdftotext 抽取失败：${run.stderr?.toString().trim() || run.error?.message}`);
  return { text: reflowPdf(decodeBuffer(run.stdout).text), encoding: "pdf", tool: bin };
}

export const EXTRACTORS = {
  ".txt": (bytes) => {
    const decoded = decodeBuffer(bytes);
    return { text: normalizeText(decoded.text), encoding: decoded.encoding };
  },
  ".md": (bytes) => ({ text: normalizeText(decodeBuffer(bytes).text), encoding: "markdown" }),
  ".markdown": (bytes) => ({ text: normalizeText(decodeBuffer(bytes).text), encoding: "markdown" }),
  ".html": (bytes) => ({ text: htmlToText(decodeBuffer(bytes).text), encoding: "html" }),
  ".htm": (bytes) => ({ text: htmlToText(decodeBuffer(bytes).text), encoding: "html" }),
  ".epub": (bytes) => fromContainer(bytes),
  ".docx": (bytes) => fromDocx(bytes),
  ".pdf": (bytes, context) => fromPdf(bytes, context),
};

const NOTE_TEMPLATE = `<!-- 每读一块，把本模板复制成 notes/<块号>.md，例如 notes/c012.md。引用必须逐字取自本块原文，并标上块号。 -->

# 笔记 <块号>

- 章节：
- 本块主旨（一句话）：

## 论点
- <作者在这一块里主张什么>

## 论据与案例
- <用了什么研究、故事、数据，书里说它们来自哪里>

## 金句（逐字引用）
- {{q|<块号>|原文文字}}

## 可执行的做法
- <读者能照着做什么>

## 概念
- <术语>：<书里是怎么定义的>

## 疑点与批判
- <论证薄弱的地方、可能过时的数据、作者的立场>
`;

/** 导入一本书的原文：写 source/book.txt、source/import.json、source/chapters.json 和 chunks/cNNN.md。 */
export async function importBook(bookDir, { file, chunkChars = DEFAULT_CHUNK_CHARS, pdftotext, force = false }) {
  if (!file) throw new CliError("要用 --file 指定原文文件");
  if (!existsSync(file)) throw new CliError(`找不到原文文件：${file}`);
  const format = extname(file).slice(1).toLowerCase();
  const extractor = EXTRACTORS[`.${format}`];
  if (!extractor) throw new CliError(`不支持的文件类型「.${format || "无扩展名"}」：支持 txt、md、html、epub、docx、pdf`);

  const target = join(bookDir, "source", "book.txt");
  if (!force && existsSync(target)) {
    throw new CliError(
      "这本书已经导入过原文（source/book.txt）。要换一个版本重新导入请加 --force。重新导入后分块编号可能变化，已有的笔记需要重新核对。",
    );
  }
  if (!(chunkChars >= 200 && chunkChars <= 40000)) throw new CliError(`--chunk-chars 要在 200 到 40000 之间：${chunkChars}`);

  const bytes = await readFile(file);
  const { text, encoding, tool } = await extractor(bytes, { file, pdftotext });
  const han = countHan(text);
  if (han < 500) {
    throw new CliError(
      `抽出来的正文太少（汉字 ${han} 个）。可能是扫描版 PDF、图片型文件，或排版特殊的电子书。请先做文字识别，或换一个文本版再导入。`,
    );
  }
  const chapters = splitChapters(text);
  const chunks = makeChunks(chapters, chunkChars);

  const sourceDir = join(bookDir, "source");
  const chunkDir = join(bookDir, "chunks");
  const notesDir = join(bookDir, "notes");
  await mkdir(sourceDir, { recursive: true });
  await mkdir(chunkDir, { recursive: true });
  await mkdir(notesDir, { recursive: true });
  for (const old of await readdir(chunkDir)) if (old.endsWith(".md")) await rm(join(chunkDir, old));

  await writeFile(target, text, "utf8");
  for (const chunk of chunks) {
    const heading = `<!-- ${chunk.id} ｜ 第 ${chunks.indexOf(chunk) + 1}/${chunks.length} 块 ｜ ${chunk.title ? `章节：${chunk.title}（第 ${chunk.part}/${chunk.parts} 段）` : "未识别出章节"} ｜ ${chunk.text.length} 字 -->`;
    await writeFile(join(chunkDir, `${chunk.id}.md`), `${heading}\n\n${chunk.text}\n`, "utf8");
  }
  const template = join(notesDir, "NOTE-TEMPLATE.md");
  if (!existsSync(template)) await writeFile(template, NOTE_TEMPLATE, "utf8");

  const report = {
    format,
    encoding,
    source_file: file,
    source_bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    imported_at: new Date().toISOString(),
    chars: countChars(text),
    han,
    chapters: chapters.length,
    chunks: chunks.length,
    chunk_chars: chunkChars,
    ...(tool ? { pdftotext: tool } : {}),
  };
  await writeFile(join(sourceDir, "import.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  const chapterTable = chapters.map((chapter, n) => ({
    n: n + 1,
    title: chapter.title,
    chars: countChars(chapter.text),
    chunks: chunks.filter((chunk) => chunk.chapter === n).map((chunk) => chunk.id),
  }));
  await writeFile(join(sourceDir, "chapters.json"), `${JSON.stringify(chapterTable, null, 2)}\n`, "utf8");
  return { ...report, chapterTable };
}
