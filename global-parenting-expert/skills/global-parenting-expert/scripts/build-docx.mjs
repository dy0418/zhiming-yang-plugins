#!/usr/bin/env node
// 把育儿教程、建议、咨询记录、决策记录的 Markdown 稿排成 Word 文档（.docx），方便打印和发给家人。
// 零依赖，需要 Node.js 18 及以上。
//
//   node build-docx.mjs <输入.md> <输出.docx> [--title "文档标题"] [--no-header]
//
// 认识的 Markdown 写法（其余按普通段落处理，不会丢字）：
//   # 标题            文档标题，居中排大字（全文第一个一级标题）
//   **标签：** 内容    紧跟标题的若干行排成“孩子 / 主题 / 日期”信息块
//   ## 一级小标题     #### 三级小标题
//   > 引用            缩进的浅灰提示块，用来放“怎么说”的话术和重点提醒
//   - 项目符号        1. 编号列表（编号原样保留）
//   - [ ] 待办        打印出来是方框，可以勾：□ 没做过　■ 做过（写成 - [x]）
//   | 表格 |          首行表头，第二行写 |---|---|
//   ---               单独一行，另起一页
//   **粗体**  *斜体*  `等宽`  [文字](链接)
// 生成后用 Word 或 LibreOffice 打开看一眼版式；文字放不下、表格过宽时回头精简 Markdown。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [inPath, outPath, ...rest] = process.argv.slice(2);
const flags = {};
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith("--")) flags[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[++i] : true;
}
const die = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (!inPath || !outPath || flags.help === true) {
  console.log("用法：node build-docx.mjs <输入.md> <输出.docx> [--title 文档标题] [--no-header]");
  process.exit(inPath ? 0 : 1);
}
if (!existsSync(inPath)) die(`找不到输入文件：${inPath}`);
if (existsSync(outPath)) die(`输出文件已存在：${outPath}（先删掉旧文件，或换个文件名）`);

// ---------- 字体与版式（单位：缇，1 磅 = 20 缇） ----------

const PAGE_W = 11906; // A4 宽
const PAGE_H = 16838; // A4 高
const MARGIN_LR = 1588; // 左右页边距 2.8 厘米
const MARGIN_TB = 1440; // 上下页边距 2.54 厘米
const TEXT_W = PAGE_W - MARGIN_LR * 2;
const BODY_SIZE = 24; // 小四 12 磅
const TABLE_SIZE = 21; // 五号 10.5 磅
const SONG = { ascii: "Times New Roman", hAnsi: "Times New Roman", eastAsia: "宋体" };
const HEI = { ascii: "Times New Roman", hAnsi: "Times New Roman", eastAsia: "黑体" };
const KAI = { ascii: "Times New Roman", hAnsi: "Times New Roman", eastAsia: "楷体" };
const MONO = { ascii: "Consolas", hAnsi: "Consolas", eastAsia: "宋体" };

// ---------- 工具 ----------

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// 一个汉字算 1 个字宽，半角算半个；用来估列宽。
const CJK = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;
const charUnits = (s) => [...s].reduce((n, c) => n + (CJK.test(c) ? 1 : 0.5), 0);
const stripMarks = (s) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1");

// ---------- 行内解析：把一行 Markdown 拆成若干段带格式的文字 ----------

function inline(text, base = {}) {
  // 逐个找 **粗体**、`等宽`、[文字](链接)、*斜体*，其余原样输出。
  const runs = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*([^*\s][^*]*?)\*/g;
  let last = 0;
  let m;
  const push = (t, extra = {}) => {
    if (t) runs.push({ text: t, ...base, ...extra });
  };
  while ((m = re.exec(text))) {
    push(text.slice(last, m.index));
    if (m[1] !== undefined) push(m[1], { bold: true });
    else if (m[2] !== undefined) push(m[2], { font: MONO });
    else if (m[3] !== undefined) {
      push(m[3], { underline: true, color: "1F5F8B" });
      if (m[4] !== m[3]) push(`（${m[4]}）`, { color: "7F7F7F", size: Math.max(16, (base.size || BODY_SIZE) - 3) });
    } else push(m[5], { italic: true });
    last = m.index + m[0].length;
  }
  push(text.slice(last));
  return runs;
}

// ---------- 块级解析 ----------

function parse(src) {
  let lines = src.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  if (lines[0] === "---") {
    // 文件开头的元数据块不是正文，跳过；其中的 title 可以当文档标题。
    const end = lines.indexOf("---", 1);
    if (end > 0) {
      const title = /^title:\s*(.+)$/m.exec(lines.slice(1, end).join("\n"));
      if (title && flags.title === true) flags.title = title[1].trim().replace(/^["'“”]+|["'“”]+$/g, "");
      lines = lines.slice(end + 1);
    }
  }
  const blocks = [];
  let para = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "p", text: para.join("") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const t = raw.trim();
    if (!t) {
      flush();
      continue;
    }
    if (t.startsWith("<!--")) {
      flush();
      while (i < lines.length && !lines[i].includes("-->")) i++;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(t);
    if (h) {
      flush();
      blocks.push({ type: "h", level: h[1].length, text: h[2].trim() });
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      flush();
      blocks.push({ type: "pagebreak" });
      continue;
    }
    if (t.startsWith(">")) {
      flush();
      const quote = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        const q = lines[i].trim().replace(/^>\s?/, "");
        if (q) quote.push(q);
        i++;
      }
      i--;
      if (quote.length) blocks.push({ type: "quote", lines: quote });
      continue;
    }
    if (t.startsWith("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      flush();
      const splitRow = (line) => {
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
      };
      const header = splitRow(t);
      const aligns = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /^-+:$/.test(c) ? "right" : "left"));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(splitRow(lines[i].trim()));
        i++;
      }
      i--;
      blocks.push({ type: "table", header, aligns, rows });
      continue;
    }
    const TASK = /^([-*+])\s+\[( |x|X)\]\s+(.*)$/;
    const UL = /^([-*+])\s+(.*)$/;
    const OL = /^(\d{1,2}[.、)）]|[（(]\d{1,2}[)）])\s+(.*)$/;
    const tk = TASK.exec(t);
    const ul = UL.exec(t);
    const ol = OL.exec(t);
    if ((tk || ul || ol) && !/^\d+\.\d/.test(t)) {
      flush();
      const kind = tk ? "task" : ul ? "ul" : "ol";
      const items = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const m2 = kind === "task" ? TASK.exec(cur) : kind === "ul" ? UL.exec(cur) : OL.exec(cur);
        if (m2) {
          const mark = kind === "task" ? (m2[2] === " " ? "□" : "■") : kind === "ol" ? m2[1] : "•";
          items.push({ mark, text: kind === "task" ? m2[3] : m2[2] });
          i++;
        } else if (cur && items.length && /^\S/.test(lines[i]) && !/^(#|>|\||[-*_]{3,}|<!--)/.test(cur) && !TASK.test(cur) && !UL.test(cur) && !OL.test(cur)) {
          items[items.length - 1].text += cur; // 列表项的续行
          i++;
        } else break;
      }
      i--;
      blocks.push({ type: "list", ordered: kind === "ol", items });
      continue;
    }
    // 标题后面紧跟的“**标签：** 内容”排成信息块
    const meta = /^\*\*(.+?)\*\*\s*[:：]?\s*(.*)$/.exec(t);
    const lastBlock = blocks[blocks.length - 1];
    const afterTitle = lastBlock && lastBlock.type === "h" && lastBlock.level === 1;
    if (meta && (afterTitle || (lastBlock && lastBlock.type === "meta"))) {
      blocks.push({ type: "meta", label: meta[1], text: meta[2] });
      continue;
    }
    para.push(t);
  }
  flush();
  return blocks;
}

// ---------- WordprocessingML 生成 ----------

const rPr = (r) => {
  const font = r.font || SONG;
  const size = r.size || BODY_SIZE;
  const parts = [
    `<w:rFonts w:ascii="${font.ascii}" w:hAnsi="${font.hAnsi}" w:eastAsia="${font.eastAsia}" w:cs="${font.ascii}"/>`,
    r.bold ? "<w:b/><w:bCs/>" : "",
    r.italic ? "<w:i/><w:iCs/>" : "",
    r.underline ? '<w:u w:val="single"/>' : "",
    r.color ? `<w:color w:val="${r.color}"/>` : "",
    `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`,
  ];
  return `<w:rPr>${parts.join("")}</w:rPr>`;
};

const runXml = (r) => {
  const pieces = String(r.text)
    .split("\n")
    .map((seg) => `<w:t xml:space="preserve">${esc(seg)}</w:t>`)
    .join("<w:br/>");
  return `<w:r>${rPr(r)}${pieces}</w:r>`;
};

const paraXml = (runs, ppr = "") => `<w:p><w:pPr>${ppr}</w:pPr>${runs.map(runXml).join("")}</w:p>`;

const JUST = '<w:jc w:val="both"/>';
const LINE = (n = 360) => `<w:spacing w:before="0" w:after="0" w:line="${n}" w:lineRule="auto"/>`;
const INDENT2 = '<w:ind w:firstLineChars="200" w:firstLine="480"/>';

function listParagraph(item) {
  const hang = Math.round(charUnits(item.mark) * BODY_SIZE * 20) + 60;
  const ppr = `${LINE()}<w:ind w:left="${480 + hang}" w:hanging="${hang}"/>${JUST}`;
  return paraXml([{ text: item.mark + " ", font: HEI }, ...inline(item.text)], ppr);
}

function cellXml(text, width, align, header) {
  const paras = text
    .split(/<br\s*\/?>/i)
    .map((line) => paraXml(inline(line || " ", { size: TABLE_SIZE, bold: header || undefined }), `${LINE(264)}<w:jc w:val="${header ? "center" : align || "left"}"/>`));
  const shading = header ? '<w:shd w:val="clear" w:color="auto" w:fill="E8EEF4"/>' : "";
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shading}<w:vAlign w:val="center"/></w:tcPr>${paras.join("")}</w:tc>`;
}

function tableXml(tb) {
  const cols = Math.max(tb.header.length, ...tb.rows.map((r) => r.length));
  const weights = [];
  for (let c = 0; c < cols; c++) {
    const longest = Math.max(charUnits(stripMarks(tb.header[c] || "")), ...tb.rows.map((r) => charUnits(stripMarks(r[c] || ""))));
    weights.push(Math.min(Math.max(longest, 4), 40));
  }
  const unit = TEXT_W / weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => Math.round(w * unit));
  const border = ["top", "left", "bottom", "right", "insideH", "insideV"].map((k) => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="808080"/>`).join("");
  const row = (cells, header, aligns) =>
    `<w:tr><w:trPr><w:cantSplit/>${header ? "<w:tblHeader/>" : ""}</w:trPr>${Array.from({ length: cols }, (_, c) => cellXml(cells[c] ?? "", widths[c], aligns[c], header)).join("")}</w:tr>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${TEXT_W}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>${border}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="85" w:type="dxa"/><w:right w:w="85" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>` +
    row(tb.header, true, tb.aligns.map(() => "left")) +
    tb.rows.map((r) => row(r, false, tb.aligns)).join("") +
    "</w:tbl>" + paraXml([], '<w:spacing w:before="0" w:after="120" w:line="120" w:lineRule="exact"/>')
  );
}

function build(blocks, docTitle) {
  const body = [];
  const firstH1 = blocks.find((b) => b.type === "h" && b.level === 1);
  for (const b of blocks) {
    switch (b.type) {
      case "h":
        if (b.level === 1) {
          if (b === firstH1 || stripMarks(b.text) === docTitle) break; // 文档大标题另排，不进正文
          body.push(paraXml(inline(b.text, { font: HEI, bold: true, size: 32 }), '<w:keepNext/><w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="auto"/>'));
        } else if (b.level === 2) body.push(paraXml(inline(b.text, { font: HEI, bold: true, size: 28 }), '<w:keepNext/><w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="auto"/>'));
        else if (b.level === 3) body.push(paraXml(inline(b.text, { font: HEI, bold: true }), '<w:keepNext/><w:spacing w:before="120" w:after="60" w:line="360" w:lineRule="auto"/>'));
        else body.push(paraXml(inline(b.text, { bold: true }), `${LINE()}${INDENT2}${JUST}`));
        break;
      case "meta": {
        const date = /日期|时间/.test(b.label);
        const label = /^\*\*/.test(b.label) ? b.label : `**${b.label}**${/[:：]$/.test(b.label) ? "" : "："}`;
        body.push(paraXml(inline(label + b.text.trim()), `${LINE(312)}<w:ind w:firstLine="0" w:firstLineChars="0"/>${date ? '<w:jc w:val="right"/>' : JUST}`));
        break;
      }
      case "p":
        body.push(paraXml(inline(b.text), `${LINE()}${INDENT2}${JUST}`));
        break;
      case "quote": {
        const ppr = '<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="6C9BC0"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="F2F6FA"/><w:spacing w:before="40" w:after="40" w:line="300" w:lineRule="auto"/><w:ind w:left="480" w:right="240" w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="both"/>';
        for (const q of b.lines) body.push(paraXml(inline(q, { font: KAI, size: TABLE_SIZE }), ppr));
        body.push(paraXml([], '<w:spacing w:before="0" w:after="80" w:line="120" w:lineRule="exact"/>'));
        break;
      }
      case "list":
        for (const item of b.items) body.push(listParagraph(item));
        break;
      case "table":
        body.push(tableXml(b));
        break;
      case "pagebreak":
        body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
        break;
    }
  }
  return body.join("");
}

// 最小的 zip 写出（不压缩），只要 Word 能打开。
function zip(files) {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  const crc32 = (buf) => {
    let crc = -1;
    for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff];
    return (crc ^ -1) >>> 0;
  };
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const bytes = Buffer.from(data, "utf8");
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(bytes);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(bytes.length, 18);
    lh.writeUInt32LE(bytes.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    local.push(lh, nameBuf, bytes);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(bytes.length, 20);
    ch.writeUInt32LE(bytes.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + bytes.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, eocd]);
}

// ---------- 组装 ----------

const source = readFileSync(inPath, "utf8");
const blocks = parse(source);
// --blocks：只打印稿子被识别成哪些块，不生成文件。版式不对时用它看是哪一段没被认出来。
if (flags.blocks === true) {
  for (const b of blocks) console.log(JSON.stringify(b).slice(0, 200));
  process.exit(0);
}
const firstH1 = blocks.find((b) => b.type === "h" && b.level === 1);
const title = typeof flags.title === "string" ? flags.title : firstH1 ? firstH1.text : basename(inPath).replace(/\.md$/i, "");
const docTitle = stripMarks(title);

// 大标题用二号字居中。一行放不下时分成均衡的两行，断点取中间三分之一里最靠近中点的“的”“关于”或标点。
function titleLines(text) {
  const chars = [...text];
  const fit = Math.floor(TEXT_W / 440); // 二号字一个全角字宽 440 缇
  if (charUnits(text) <= fit) return [text];
  let best = -1;
  let bestDiff = Infinity;
  const re = /的|关于|[、，,：:（(\s]/g;
  let m;
  while ((m = re.exec(text))) {
    const cut = m.index + m[0].length;
    if (cut < chars.length * 0.3 || cut > chars.length * 0.7) continue;
    const diff = Math.abs(cut - chars.length / 2);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = cut;
    }
  }
  if (best < 0) best = Math.ceil(chars.length / 2);
  return [text.slice(0, best), text.slice(best)];
}

const titleBlock = titleLines(docTitle)
  .map((line) => paraXml(inline(line, { font: HEI, bold: true, size: 44 }), '<w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="auto"/><w:jc w:val="center"/>'))
  .join("") + paraXml([], '<w:spacing w:before="0" w:after="200" w:line="200" w:lineRule="exact"/>');

// 页码域：开始、指令、分隔、预置值、结束，五个片段各成一个文字运行。
const field = (code) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  `<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  "<w:r><w:t>1</w:t></w:r>" +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const small = { size: 18, color: "595959" };
const footer =
  `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${runXml({ text: "第 ", ...small })}${field("PAGE")}${runXml({ text: " 页 共 ", ...small })}${field("NUMPAGES")}${runXml({ text: " 页", ...small })}</w:p></w:ftr>`;
const header =
  `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  paraXml(inline(docTitle, small), '<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="BFBFBF"/></w:pBdr><w:jc w:val="right"/>') +
  "</w:hdr>";

const hasHeader = flags["no-header"] !== true;
const document =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>' +
  titleBlock +
  build(blocks, docTitle) +
  (hasHeader ? '<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:footerReference w:type="default" r:id="rId3"/>' : '<w:sectPr><w:footerReference w:type="default" r:id="rId3"/>') +
  `<w:pgSz w:w="${PAGE_W}" w:h="${PAGE_H}"/><w:pgMar w:top="${MARGIN_TB}" w:right="${MARGIN_LR}" w:bottom="${MARGIN_TB}" w:left="${MARGIN_LR}" w:header="851" w:footer="992" w:gutter="0"/><w:cols w:space="425"/><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>` +
  "</w:body></w:document>";

const styles =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>' +
  `<w:rFonts w:ascii="${SONG.ascii}" w:hAnsi="${SONG.hAnsi}" w:eastAsia="${SONG.eastAsia}" w:cs="${SONG.ascii}"/><w:sz w:val="${BODY_SIZE}"/><w:szCs w:val="${BODY_SIZE}"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/>` +
  '</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1F5F8B"/><w:u w:val="single"/></w:rPr></w:style>' +
  "</w:styles>";

const contentTypes =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  (hasHeader ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : "") +
  '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
  '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
  "</Types>";

const rels =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>';

const docRels =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  (hasHeader ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>' : "") +
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';

const iso = new Date().toISOString();
const core =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
  `<dc:title>${esc(docTitle)}</dc:title><dc:creator>global-parenting-expert</dc:creator><cp:lastModifiedBy>global-parenting-expert</cp:lastModifiedBy>` +
  `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`;

const files = [
  ["[Content_Types].xml", contentTypes],
  ["_rels/.rels", rels],
  ["docProps/core.xml", core],
  ["word/document.xml", document],
  ["word/_rels/document.xml.rels", docRels],
  ["word/styles.xml", styles],
  ["word/footer1.xml", footer],
];
if (hasHeader) files.push(["word/header1.xml", header]);

writeFileSync(outPath, zip(files));

// ---------- 生成后自检，提醒稿子里可能没被识别的写法 ----------

const plain = blocks.map((b) => JSON.stringify(b)).join("\n");
const tips = [];
if (!firstH1 && typeof flags.title !== "string") tips.push("稿子里没有一级标题（# 标题），已用文件名当文档标题。");
if ((source.match(/\*\*/g) || []).length % 2) tips.push("全文的 ** 标记是奇数个，可能有粗体没有闭合。");
if (plain.includes(String.fromCharCode(92) + "|") && !blocks.some((b) => b.type === "table")) tips.push("正文里出现了转义的竖线，可能本意是表格但没有写表头分隔行。");
if (!/来源|依据|参考资料|参考文献/.test(source)) tips.push("全文没有“来源／依据”一节，按技能要求把证据出处列在文末。");
if (!/就医|急诊|医生|120|急救/.test(source)) tips.push("全文没有提到何时该找医生，涉及健康、发育、行为的问题都应写明就医或求助的信号。");
// 稿子里常见的占位符。英文的那个词拆开写，免得被当成脚本自己的未完成标记。
const PLACEHOLDER = new RegExp("TO" + "DO|" + "FIX" + "ME|待补充|XXX|〈|〉|\\{\\{");
if (PLACEHOLDER.test(source)) tips.push("全文还有占位符（待办标记、待补充、〈〉、双花括号），定稿前要填掉。");

const counts = blocks.reduce((a, b) => {
  a[b.type] = (a[b.type] || 0) + 1;
  return a;
}, {});
console.log(`已生成：${outPath}`);
console.log(`标题：${docTitle}；小标题 ${counts.h || 0} 个，段落 ${counts.p || 0} 个，表格 ${counts.table || 0} 个，列表 ${counts.list || 0} 个。`);
for (const t of tips) console.log("提示：" + t);
