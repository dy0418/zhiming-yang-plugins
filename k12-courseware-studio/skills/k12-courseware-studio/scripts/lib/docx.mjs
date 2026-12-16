// 零依赖的 Word 生成器，只覆盖教案、导学案、作业卷用得到的元素：标题、段落、表格、答题横线、分页、页码。
// 文字写法与课件一致：**粗体**、==强调==、^{上标}、_{下标}、$公式$。
import { writeFileSync } from "node:fs";
import { zip } from "./deps.mjs";
import { parseInline } from "./text.mjs";

const SONG = { ascii: "Times New Roman", eastAsia: "宋体" };
const HEI = { ascii: "黑体", eastAsia: "黑体" };
const KAI = { ascii: "Times New Roman", eastAsia: "楷体" };
const PAGE_W = 11906, PAGE_H = 16838; // A4，单位缇（1 磅 = 20 缇）
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
// XML 里不允许出现控制字符
const esc = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const listOf = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);

// 段落属性。line 是行距（240 为单倍），exact 为真时 line 是固定高度（缇）。没给的值一律按 0 处理，免得写出 "undefined"
function ppr(o = {}) {
  const { align, line = 240, exact, keepNext, rule } = o;
  const num = (v) => Math.max(0, Math.round(Number(v) || 0));
  const left = num(o.left), hanging = num(o.hanging), first = num(o.first), before = num(o.before), after = num(o.after);
  const out = [];
  if (keepNext) out.push("<w:keepNext/>");
  if (rule) out.push('<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="808080"/></w:pBdr>');
  out.push(`<w:spacing w:before="${before}" w:after="${after}" w:line="${num(line)}" w:lineRule="${exact ? "exact" : "auto"}"/>`);
  out.push(`<w:ind w:left="${left}"${hanging ? ` w:hanging="${hanging}"` : ""} w:firstLineChars="0" w:firstLine="${first}"/>`);
  if (align && align !== "both") out.push(`<w:jc w:val="${align}"/>`);
  return `<w:pPr>${out.join("")}</w:pPr>`;
}
function rpr(o) {
  const f = o.font || SONG;
  return `<w:rPr><w:rFonts w:ascii="${f.ascii}" w:hAnsi="${f.ascii}" w:eastAsia="${f.eastAsia}" w:cs="${f.ascii}"/>${o.bold ? "<w:b/><w:bCs/>" : ""}${o.italic ? "<w:i/>" : ""}${o.color ? `<w:color w:val="${o.color}"/>` : ""}<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>${o.underline ? '<w:u w:val="single"/>' : ""}${o.sup ? '<w:vertAlign w:val="superscript"/>' : o.sub ? '<w:vertAlign w:val="subscript"/>' : ""}</w:rPr>`;
}
// 把各列宽度压进版心：比平均份额窄的列保持原宽，剩余宽度在其余列之间再分配。这样窄列（序号、课时）不会被挤到放不下两个字。
function fitWidths(widths, total) {
  const cols = widths.map((w) => Math.max(1, Math.round(Number(w) || 0)));
  const sum = cols.reduce((a, b) => a + b, 0);
  if (sum <= total) return cols;
  const out = new Array(cols.length).fill(0);
  let active = cols.map((w, i) => ({ w, i }));
  let remaining = total;
  while (active.length) {
    const share = remaining / active.length;
    const small = active.filter((c) => c.w <= share);
    if (!small.length) {
      active.forEach((c, k) => { out[c.i] = Math.floor(share) + (k < remaining - Math.floor(share) * active.length ? 1 : 0); });
      break;
    }
    small.forEach((c) => { out[c.i] = c.w; remaining -= c.w; });
    active = active.filter((c) => c.w > share);
  }
  return out;
}

// 页码域：开始、指令、分隔、预置值、结束
const field = (code) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;

export class Docx {
  // margins：[上, 右, 下, 左]，单位缇；body 是正文字号（半磅，24 = 小四 12 磅）
  constructor({ title = "", creator = "K12 课件工坊", margins = [1440, 1418, 1440, 1418], body = 24, warn = () => {} } = {}) {
    Object.assign(this, { title, creator, margins, body, warn, parts: [] });
  }
  get width() {
    return PAGE_W - this.margins[1] - this.margins[3];
  }
  // 把带标记的字符串（或片段数组）展开成 run。数组里全是字符串时每个元素是一段；否则整个数组合成一段。
  expand(text, base = {}) {
    const out = [];
    const push = (item) => {
      if (Array.isArray(item)) { item.forEach(push); return; }
      if (item && typeof item === "object" && !("text" in item)) { if (item.br) out.push({ br: true, size: base.size }); return; }
      const own = typeof item === "object" && item !== null ? item : {};
      for (const r of parseInline(String(typeof item === "object" ? item.text : item), this.warn)) {
        out.push(r.br ? { br: true, size: base.size } : { ...base, ...own, ...r, bold: base.bold || own.bold || r.bold || r.mark });
      }
    };
    push(text);
    return out;
  }
  runXml(r) {
    if (r.br) return "<w:r><w:br/></w:r>";
    const pieces = String(r.text).split("\n").map((seg) => `<w:t xml:space="preserve">${esc(seg)}</w:t>`).join("<w:br/>");
    return `<w:r>${rpr({ size: this.body, ...r })}${pieces}</w:r>`;
  }
  paragraph(text, o = {}) {
    const base = { size: o.size ?? this.body, bold: o.bold, color: o.color, font: o.font, italic: o.italic };
    const runs = text == null || text === "" ? [] : this.expand(text, base);
    const props = ppr({ align: o.align, left: o.left, hanging: o.hanging, first: o.first, before: o.before, after: o.after, line: o.line, exact: o.exact, keepNext: o.keepNext, rule: o.rule });
    return `<w:p>${props}${runs.map((r) => this.runXml(r)).join("")}</w:p>`;
  }
  // 段落。text 是带标记的字符串，或片段数组：全是字符串时每个元素各成一段；否则合为一段
  // （{ text, bold, size, color, font, sup, sub }、{ br: true }）
  p(text, o = {}) {
    const opts = { after: 60, line: 300, ...o };
    if (Array.isArray(text) && text.length && text.every((x) => typeof x === "string")) {
      for (const para of text) this.parts.push(this.paragraph(para, opts));
      return;
    }
    this.parts.push(this.paragraph(text, opts));
  }
  h1(text) { this.p(text, { font: HEI, size: 44, bold: true, align: "center", after: 200, line: 360 }); }
  h2(text) { this.p(text, { font: HEI, size: 32, bold: true, before: 240, after: 120, keepNext: true, line: 360 }); }
  h3(text) { this.p(text, { font: HEI, size: 28, bold: true, before: 160, after: 80, keepNext: true, line: 340 }); }
  h4(text) { this.p(text, { size: 28, bold: true, before: 140, after: 60, keepNext: true }); }
  // 带序号或项目符号的条目，折行后与首行文字对齐。文字里的换行、字符串数组里的后续各段，都另起一段并保持缩进
  item(marker, text, o = {}) {
    const { left = 440, hanging = 440, after = 40, ...rest } = o;
    const source = Array.isArray(text) && text.length && text.every((x) => typeof x === "string") ? text : [text];
    const paras = source.flatMap((x) => (typeof x === "string" ? x.split("\n") : [x]));
    this.p([{ text: `${marker}　` }, ...(Array.isArray(paras[0]) ? paras[0] : [paras[0]])], { ...rest, after, left, hanging });
    paras.slice(1).forEach((para) => this.p(para, { ...rest, after, left, hanging: 0 }));
  }
  // 答题横线：n 条，每条高 0.78 厘米。用只有下边框的表格行来画，相邻段落的边框会被合并成一个框，画不出一条条线
  ruled(n) {
    if (!(n > 0)) return;
    const cell = '<w:tc><w:tcPr><w:tcW w:w="' + this.width + '" w:type="dxa"/><w:tcBorders><w:bottom w:val="single" w:sz="6" w:space="0" w:color="808080"/></w:tcBorders><w:vAlign w:val="top"/></w:tcPr>' + this.paragraph("", { size: 12, after: 0, line: 240, left: 0 }) + "</w:tc>";
    const row = '<w:tr><w:trPr><w:trHeight w:val="440" w:hRule="exact"/><w:cantSplit/></w:trPr>' + cell + "</w:tr>";
    const none = ["top", "left", "bottom", "right", "insideH", "insideV"].map((k) => `<w:${k} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`).join("");
    this.parts.push(
      `<w:tbl><w:tblPr><w:tblW w:w="${this.width}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>${none}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
        `<w:tblGrid><w:gridCol w:w="${this.width}"/></w:tblGrid>${row.repeat(Math.min(30, Math.round(n)))}</w:tbl>` +
        this.paragraph("", { size: 12, after: 80, line: 120, exact: true, left: 0 }),
    );
  }
  blank(n = 1, height = 240) {
    for (let i = 0; i < n; i += 1) this.parts.push(this.paragraph("", { after: 0, line: height, exact: true, left: 0 }));
  }
  pageBreak() { this.parts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'); }

  // 表格。widths 是各列宽度（缇）。单元格写字符串（换行分段）、字符串数组（多段）或片段数组（合为一段）；
  // 单元格对象可带 paras（多段，每段可指定 align、bold、size、font）、span（跨列）、bold、fill、align。
  // noSplit 为真时一行不被分页截断，整行挪到下一页。
  table({ widths, header = [], rows = [], size = 21, firstColBold = false, headerFill = "E6EBF2", aligns = [], valign = "center", noSplit = false }) {
    const cols = fitWidths(widths, this.width);
    const border = ["top", "left", "bottom", "right", "insideH", "insideV"].map((k) => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="7F7F7F"/>`).join("");
    const cell = (content, col, span, o) => {
      const list = o.paras ? listOf(o.paras) : typeof content === "string" ? [content] : Array.isArray(content) && content.length && content.every((x) => typeof x === "string") ? content : [content];
      const w = cols.slice(col, col + span).reduce((a, b) => a + b, 0);
      const fill = o.fill ?? (o.head ? headerFill : "");
      const paras = list.map((para) => {
        const one = para && typeof para === "object" && !Array.isArray(para) && "text" in para ? para : { text: para };
        return this.paragraph(one.text, { size: one.size ?? size, bold: o.bold || one.bold, align: one.align ?? o.align, color: one.color, font: one.font, line: one.line ?? 300, after: o.paras ? 40 : 0, left: 0 });
      });
      return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ""}${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ""}<w:vAlign w:val="${valign}"/></w:tcPr>${paras.join("")}</w:tc>`;
    };
    const row = (cells, head) => {
      let col = 0;
      const xml = cells.map((c) => {
        const o = c && typeof c === "object" && !Array.isArray(c) ? c : { text: c };
        const span = Math.max(1, Math.min(Number(o.span) || 1, cols.length - col));
        const out = cell(o.text ?? "", col, span, { head, fill: o.fill, bold: head || o.bold || (firstColBold && col === 0), align: o.align ?? (head ? "center" : aligns[col]), paras: o.paras });
        col += span;
        return out;
      }).join("");
      return `<w:tr>${head || noSplit ? `<w:trPr>${head ? "<w:tblHeader/>" : ""}${noSplit ? "<w:cantSplit/>" : ""}</w:trPr>` : ""}${xml}</w:tr>`;
    };
    const total = cols.reduce((a, b) => a + b, 0);
    this.parts.push(
      `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>${border}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
        `<w:tblGrid>${cols.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>` +
        (header.length ? row(header, true) : "") +
        rows.map((r) => row(listOf(r), false)).join("") +
        "</w:tbl>" + this.paragraph("", { size: 12, after: 120, line: 120, exact: true, left: 0 }),
    );
  }

  save(path) {
    const [top, right, bottom, left] = this.margins;
    const created = new Date().toISOString();
    const document =
      XML_HEAD + `<w:document ${NS}><w:body>` + this.parts.join("") +
      `<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="${PAGE_W}" w:h="${PAGE_H}"/><w:pgMar w:top="${top}" w:right="${right}" w:bottom="${bottom}" w:left="${left}" w:header="720" w:footer="567" w:gutter="0"/><w:cols w:space="425"/><w:docGrid w:linePitch="312"/></w:sectPr></w:body></w:document>`;
    const small = { size: 18, color: "595959" };
    const footer = XML_HEAD + `<w:ftr ${NS}><w:p>${ppr({ align: "center", left: 0, before: 0, after: 0, line: 240 })}${this.runXml({ text: "第 ", ...small })}${field("PAGE")}${this.runXml({ text: " 页　共 ", ...small })}${field("NUMPAGES")}${this.runXml({ text: " 页", ...small })}</w:p></w:ftr>`;
    const styles =
      XML_HEAD + `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${SONG.ascii}" w:hAnsi="${SONG.ascii}" w:eastAsia="${SONG.eastAsia}" w:cs="${SONG.ascii}"/><w:sz w:val="${this.body}"/><w:szCs w:val="${this.body}"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>';
    const files = [
      { name: "[Content_Types].xml", data: XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>' },
      { name: "_rels/.rels", data: XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>' },
      { name: "docProps/core.xml", data: XML_HEAD + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(this.title)}</dc:title><dc:creator>${esc(this.creator)}</dc:creator><cp:lastModifiedBy>${esc(this.creator)}</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${created}</dcterms:modified></cp:coreProperties>` },
      { name: "word/document.xml", data: document },
      { name: "word/_rels/document.xml.rels", data: XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>' },
      { name: "word/styles.xml", data: styles },
      { name: "word/footer1.xml", data: footer },
    ];
    writeFileSync(path, zip(files));
  }
}

// 简单的 Markdown 子集 → Word：标题（# 到 ####）、段落、以"- "或"1. "开头的条目、表格（首行表头、次行 |---|）、单独一行的 --- 表示分页。用于单元规划这类以文字为主的文档。
export function markdownToDocx(markdown, { title, outPath, warn = () => {} }) {
  const doc = new Docx({ title, warn });
  const lines = String(markdown).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const splitRow = (line) => {
    const cells = [];
    let cur = "";
    for (let j = 0; j < line.length; j += 1) {
      if (line[j] === "\\" && line[j + 1] === "|") { cur += "|"; j += 1; }
      else if (line[j] === "|") { cells.push(cur.trim()); cur = ""; }
      else cur += line[j];
    }
    cells.push(cur.trim());
    if (cells.length && cells[0] === "") cells.shift();
    if (cells.length && cells[cells.length - 1] === "") cells.pop();
    return cells;
  };
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (!t) continue;
    const h = /^(#{1,4})\s+(.*)$/.exec(t);
    if (h) { doc[`h${h[1].length}`](h[2]); continue; }
    if (/^(-{3,}|\*{3,})$/.test(t)) { doc.pageBreak(); continue; }
    if (t.startsWith("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = splitRow(t);
      const aligns = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /^-+:$/.test(c) ? "right" : "left"));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) { rows.push(splitRow(lines[i].trim()).map((c, ci) => ({ text: c, align: aligns[ci] }))); i += 1; }
      i -= 1;
      const n = Math.max(head.length, ...rows.map((r) => r.length));
      // 列宽按该列最长的一个单元格估：每个字约 220 缇，再加单元格边距
      const longest = (c) => Math.max(...[head, ...rows].map((r) => plainLength(typeof r[c] === "string" ? r[c] : r[c]?.text) || 0), 3);
      const widths = Array.from({ length: n }, (_, c) => longest(c) * 220 + 260);
      doc.table({ widths, header: head, rows, size: 20, firstColBold: true, aligns });
      continue;
    }
    const li = /^([-*+])\s+(.*)$/.exec(t) || /^(\d{1,2}[.．])\s+(.*)$/.exec(t) || /^(\d{1,2}[、)）]|[（(]\d{1,2}[)）])\s*(.*)$/.exec(t); // 小数点后必须有空格才算序号，免得把"3.14"当成列表
    if (li) { doc.item(/[-*+]/.test(li[1]) ? "•" : li[1], li[2]); continue; }
    doc.p(t, { first: 480 });
  }
  doc.save(outPath);
  return outPath;
}
// 列宽估算用：去掉标记后的字数，汉字算 1、其他算半个
const plainLength = (text) => [...text.replace(/\*\*|==|\^\{[^}]*\}|_\{[^}]*\}|\$[^$]*\$/g, (m) => (m[0] === "$" ? "公式" : m[0] === "^" || m[0] === "_" ? "x" : ""))].reduce((n, c) => n + (/[\u2e80-\u9fff\uff00-\uff60]/.test(c) ? 1 : 0.5), 0);
