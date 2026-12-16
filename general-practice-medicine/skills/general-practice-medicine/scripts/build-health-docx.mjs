#!/usr/bin/env node
// 把全科医学插件的 Markdown 稿（健康答复、体检解读、自我管理计划、患者教育材料、知识笔记）排成 Word 文档（.docx）。
// 零依赖，需要 Node.js 18 及以上。排版引擎与 china-legal-opinion、gongkao-coach 两个插件的成稿脚本同源。
//
//   node build-health-docx.mjs <输入.md> <输出.docx> [--title "文档标题"] [--no-header] [--landscape]
//
// 认识的 Markdown 写法（其余按普通段落处理，不会丢字）：
//   # 标题            文档标题，居中排大字（全文第一个一级标题）
//   **标签：** 内容    紧跟标题的若干行排成信息块（咨询对象、日期、依据的资料这些）
//   ## 一级小标题     #### 三级小标题
//   > 引用            楷体缩进块，用来放指南原句、化验单原文
//   - 项目符号        1. 编号列表（编号原样保留）
//   | 表格 |          首行表头，第二行写 |---|---|
//   ---               单独一行，另起一页
//   **粗体**  *斜体*  `等宽`  [文字](链接)
// --landscape 用 A4 横向（随访计划、筛查时间表这种列多的表用）。
// 生成后用 Word 打开看一眼版式；文字放不下、表格过宽时回头精简 Markdown，或改用横向。

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { basename } from "node:path";

const [inPath, outPath, ...rest] = process.argv.slice(2);
const flags = {};
// 这几个参数只当开关用，后面不取值（位置参数只有输入、输出两个，都在最前面）
const SWITCHES = new Set(["help", "blocks", "landscape", "no-header", "header"]);
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith("--")) {
    const key = rest[i].slice(2);
    flags[key] = !SWITCHES.has(key) && rest[i + 1] !== undefined && !rest[i + 1].startsWith("--") ? rest[++i] : true;
  }
}
const die = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (!inPath || !outPath || flags.help) {
  console.log("用法：node build-health-docx.mjs <输入.md> <输出.docx> [--title 文档标题] [--no-header] [--landscape]");
  process.exit(inPath ? 0 : 1);
}
if (!existsSync(inPath)) die(`找不到输入文件：${inPath}`);
if (existsSync(outPath)) die(`输出文件已存在：${outPath}（先删掉旧文件，或换个文件名）`);

// ---------- 字体与版式（单位：缇，1 磅 = 20 缇） ----------

const LANDSCAPE = flags.landscape === true;
const NO_HEADER = flags["no-header"] === true || flags.header === true; // 不生成页眉
const PAGE_W = LANDSCAPE ? 16838 : 11906; // A4 宽：横向时取长边
const PAGE_H = LANDSCAPE ? 11906 : 16838;
const MARGIN_LR = LANDSCAPE ? 1134 : 1588; // 左右页边距：横向 2 厘米，纵向 2.8 厘米
const MARGIN_TB = LANDSCAPE ? 1134 : 1440; // 上下页边距：横向 2 厘米，纵向 2.54 厘米
const TEXT_W = PAGE_W - MARGIN_LR * 2;
const BODY_SIZE = 24; // 小四 12 磅
const TABLE_SIZE = 21; // 五号 10.5 磅
const SONG = { ascii: "Times New Roman", hAnsi: "Times New Roman", eastAsia: "宋体" };
const HEI = { ascii: "Times New Roman", hAnsi: "Times New Roman", eastAsia: "黑体" };
const KAI = { ascii: "Times New Roman", hAnsi: "Times New Roman", eastAsia: "楷体" };
const MONO = { ascii: "Consolas", hAnsi: "Consolas", eastAsia: "宋体" };

// ---------- 工具 ----------

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// 一个汉字算 1 个字宽，半角算半个；用来估列宽和悬挂缩进。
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
      push(m[3], { underline: true, color: "1F4E79" });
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
      if (title && flags.title === true) flags.title = title[1].trim().replace(/^["']|["']$/g, "");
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
    const li = /^([-*+])\s+(.*)$/.exec(t) || /^(\d{1,2}[.、)）]|[（(]\d{1,2}[)）])\s+(.*)$/.exec(t);
    if (li && !/^\d+\.\d/.test(t)) {
      flush();
      const ordered = li[1] !== "-" && li[1] !== "*" && li[1] !== "+";
      const items = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const mm = ordered
          ? /^(\d{1,2}[.、)）]|[（(]\d{1,2}[)）])\s+(.*)$/.exec(cur)
          : /^([-*+])\s+(.*)$/.exec(cur);
        if (mm) {
          items.push({ mark: ordered ? mm[1] : "•", text: mm[2] });
          i++;
        } else if (cur && items.length && /^\S/.test(lines[i]) && !/^(#|>|\||-{3,})/.test(cur) && !/^\*\*[^*]+\*\*[：:]?$/.test(cur)) {
          // 列表项的续行（整行只是一个加粗小标签的不算续行，那是下一节的小标题）
          items[items.length - 1].text += cur;
          i++;
        } else break;
      }
      i--;
      blocks.push({ type: "list", ordered, items });
      continue;
    }
    // 标题后面紧跟的“**标签：** 内容”排成信息块
    const meta = /^\*\*(.+?)\*\*\s*[:：]?\s*(.*)$/.exec(t);
    const afterTitle = blocks.length >= 1 && blocks[blocks.length - 1].type === "h" && blocks[blocks.length - 1].level === 1;
    const inMeta = blocks.length >= 1 && blocks[blocks.length - 1].type === "meta";
    if (meta && (afterTitle || inMeta)) {
      blocks.push({ type: "meta", label: meta[1], text: meta[2] });
      continue;
    }
    // 标题下面一行带括号的短句当副标题（例如“（法律分析意见·供参考）”）
    const last = blocks[blocks.length - 1];
    if ((afterTitle || (last && last.type === "meta")) && para.length === 0 && /^[（(].{2,40}[)）]$/.test(t) && i + 1 < lines.length && !lines[i + 1].trim()) {
      blocks.push({ type: "subtitle", text: t });
      continue;
    }
    para.push(t);
  }
  flush();
  return blocks;
}

// ---------- WordprocessingML 生成 ----------

const rPr = (r) => {
  const f = r.font || SONG;
  const size = r.size || BODY_SIZE;
  const parts = [
    `<w:rFonts w:ascii="${f.ascii}" w:hAnsi="${f.hAnsi}" w:eastAsia="${f.eastAsia}" w:cs="${f.ascii}"/>`,
    r.bold ? "<w:b/><w:bCs/>" : "",
    r.italic ? "<w:i/><w:iCs/>" : "",
    r.underline ? '<w:u w:val="single"/>' : "",
    r.color ? `<w:color w:val="${r.color}"/>` : "",
    `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`,
  ];
  return `<w:rPr>${parts.join("")}</w:rPr>`;
};

const runXml = (r) => {
  const pieces = String(r.text).split("\n").map((seg) => `<w:t xml:space="preserve">${esc(seg)}</w:t>`).join("<w:br/>");
  return `<w:r>${rPr(r)}${pieces}</w:r>`;
};

const paraXml = (runs, ppr = "") => `<w:p><w:pPr>${ppr}</w:pPr>${runs.map(runXml).join("")}</w:p>`;

const JUST = '<w:jc w:val="both"/>';
const LINE = (n = 360) => `<w:spacing w:before="0" w:after="0" w:line="${n}" w:lineRule="auto"/>`;
const INDENT2 = '<w:ind w:firstLineChars="200" w:firstLine="480"/>';

// 列表项一律左对齐：里面常有放不下一行的长网址，两端对齐会把前面的字拉得很开。
function listParagraph(item) {
  const units = charUnits(item.mark);
  const hang = Math.round(units * BODY_SIZE * 20) + 60;
  const ppr = `${LINE()}<w:ind w:left="${480 + hang}" w:hanging="${hang}"/><w:jc w:val="left"/>`;
  return paraXml([{ text: item.mark + " ", font: HEI }, ...inline(item.text)], ppr);
}

const COL_PAD = 170; // 单元格左右边距合计（缇）
const RIGID_UNITS = 14; // 内容不超过 14 个字宽的列算“短内容列”，按内容给足宽度、不折行

/**
 * 表格的字号和列宽。
 * 每一列先按最长的内容算自然宽度（一个全角字宽 = 字号磅数 × 20 缇）。
 * 字号：默认五号；短内容列放不下（列数多）时逐级缩到 9 磅。
 * 列宽：都放得下时把富余分给长内容列；放不下时短内容列保持自然宽度，由长内容列分剩下的宽度（它们本来就要折行）；
 * 缩到 9 磅仍然放不下的，只能整体等比压缩。
 */
function tableLayout(tb, cols) {
  const natural = [];
  for (let c = 0; c < cols; c++) {
    const longest = Math.max(charUnits(stripMarks(tb.header[c] || "")), ...tb.rows.map((r) => charUnits(stripMarks(r[c] || "").replace(/<br\s*\/?>/gi, ""))));
    natural.push(Math.min(Math.max(longest, 3), 90));
  }
  const isLong = natural.map((n) => n > RIGID_UNITS);
  const longCount = isLong.filter(Boolean).length;
  const fixedAt = (size) => natural.reduce((a, n, c) => a + (isLong[c] ? 0 : Math.round(n * size * 10 * 1.06) + COL_PAD), 0);
  let size = 18;
  for (const s of [TABLE_SIZE, 20, 19, 18]) {
    if (fixedAt(s) + longCount * (5 * s * 10 + COL_PAD) <= TEXT_W) {
      size = s;
      break;
    }
  }
  const unit = size * 10;
  // 每列留 6% 余量：刚好贴边的单元格（四个字的表头放在四字宽的列里）会折成两行
  const need = natural.map((n) => Math.round(n * unit * 1.06) + COL_PAD);
  const total = need.reduce((a, b) => a + b, 0);
  const squeeze = () => need.map((w) => Math.round((w * TEXT_W) / total));
  if (total <= TEXT_W) {
    // 富余优先给长内容列；没有长内容列就按比例分给所有列
    const weights = longCount ? natural.map((n, c) => (isLong[c] ? n : 0)) : need;
    const wSum = weights.reduce((a, b) => a + b, 0) || 1;
    return { size, widths: need.map((w, c) => Math.round(w + ((TEXT_W - total) * weights[c]) / wSum)) };
  }
  const fixedSum = fixedAt(size);
  const minFlex = 5 * unit + COL_PAD;
  if (!longCount || fixedSum + longCount * minFlex > TEXT_W) return { size, widths: squeeze() };
  const flexSpace = TEXT_W - fixedSum;
  const flexNatural = natural.reduce((a, n, c) => a + (isLong[c] ? n : 0), 0);
  return {
    size,
    widths: need.map((w, c) => (isLong[c] ? Math.round(minFlex + ((flexSpace - longCount * minFlex) * natural[c]) / flexNatural) : w)),
  };
}

function cellXml(text, width, align, header, size) {
  const paras = text.split(/<br\s*\/?>/i).map((line) =>
    paraXml(inline(line || " ", { size, bold: header || undefined }), `${LINE(264)}<w:jc w:val="${header ? "center" : align || "left"}"/>`)
  );
  const shading = header ? '<w:shd w:val="clear" w:color="auto" w:fill="EDEDED"/>' : "";
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shading}<w:vAlign w:val="center"/></w:tcPr>${paras.join("")}</w:tc>`;
}

function tableXml(tb) {
  const cols = Math.max(tb.header.length, ...tb.rows.map((r) => r.length));
  const { size, widths } = tableLayout(tb, cols);
  const border = ["top", "left", "bottom", "right", "insideH", "insideV"].map((k) => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="808080"/>`).join("");
  const row = (cells, header, aligns) =>
    `<w:tr>${header ? "<w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>" : "<w:trPr><w:cantSplit/></w:trPr>"}${Array.from({ length: cols }, (_, c) => cellXml(cells[c] ?? "", widths[c], aligns[c], header, size)).join("")}</w:tr>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${TEXT_W}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>${border}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="85" w:type="dxa"/><w:right w:w="85" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>` +
    row(tb.header, true, tb.aligns.map(() => "left")) +
    tb.rows.map((r) => row(r, false, tb.aligns)).join("") +
    "</w:tbl>" + paraXml([], '<w:spacing w:before="0" w:after="120" w:line="120" w:lineRule="exact"/>')
  );
}

function build(blocks, title) {
  const body = [];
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
      case "subtitle":
        body.push(paraXml(inline(b.text, { size: 24, color: "595959" }), '<w:spacing w:before="0" w:after="360" w:line="360" w:lineRule="auto"/><w:jc w:val="center"/>'));
        break;
      case "meta": {
        // 短的日期行靠右；一行里带好几个标签的长信息行仍然两端对齐，靠右会显得偏
        const date = /日期/.test(b.label) && charUnits(`${b.label}${b.text}`) <= 26;
        body.push(paraXml([...inline(`**${b.label}**${/[:：]$/.test(b.label) ? "" : "："}`), ...inline(b.text.trim())], `${LINE(312)}<w:ind w:firstLine="0" w:firstLineChars="0"/>${date ? '<w:jc w:val="right"/>' : JUST}`));
        break;
      }
      case "p":
        // 带网址的段落同样左对齐，理由同列表项。
        body.push(paraXml(inline(b.text), `${LINE()}${INDENT2}${/https?:\/\/|www\./.test(b.text) ? '<w:jc w:val="left"/>' : JUST}`));
        break;
      case "quote": {
        const ppr = '<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="A6A6A6"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="F4F4F4"/><w:spacing w:before="40" w:after="40" w:line="300" w:lineRule="auto"/><w:ind w:left="480" w:right="240" w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="both"/>';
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
    local.push(Buffer.alloc(30));
    const lh = local[local.length - 1];
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(bytes.length, 18);
    lh.writeUInt32LE(bytes.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    local.push(nameBuf, bytes);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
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

// 大标题居中。先按二号字排成一行；排不下就逐级缩到小一（36）、三号（32）、四号（28）；
// 每一档还放不下时，试着在靠近中间的标点处断成均衡的两行（不断在间隔号后面，免得行尾挂一个“·”）。
function titleLayout(text) {
  const units = charUnits(text);
  const fits = (size, u) => u * size * 10 <= TEXT_W; // 字号是半磅，一个字宽 = 字号 × 10 缇
  for (const size of [44, 36, 32, 28]) {
    if (fits(size, units)) return { size, lines: [text] };
    const re = /的|关于|[、，,：:（(\s—]/g;
    let m;
    let best = null;
    while ((m = re.exec(text))) {
      // 左括号留在下一行的行首，其余标点留在上一行的行尾
      const cut = /[（(]/.test(m[0]) ? m.index : m.index + m[0].length;
      const a = charUnits(text.slice(0, cut));
      const b = charUnits(text.slice(cut));
      if (a < units * 0.15 || b < units * 0.15 || !fits(size, Math.max(a, b))) continue;
      if (!best || Math.abs(a - b) < best.diff) best = { cut, diff: Math.abs(a - b) };
    }
    if (best) return { size, lines: [text.slice(0, best.cut), text.slice(best.cut)] };
  }
  return { size: 26, lines: [text] };
}

const layout = titleLayout(docTitle);
const titleBlock = layout.lines
  .map((line) => paraXml(inline(line, { font: HEI, bold: true, size: layout.size }), '<w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="auto"/><w:jc w:val="center"/>'))
  .join("") + paraXml([], '<w:spacing w:before="0" w:after="200" w:line="200" w:lineRule="exact"/>');

// 页码域：开始、指令、分隔、预置值、结束，五个片段各成一个文字运行。
const field = (code) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  `<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  '<w:r><w:t>1</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const small = { size: 18, color: "595959" };
const footer =
  `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${runXml({ text: "第 ", ...small })}${field("PAGE")}${runXml({ text: " 页 共 ", ...small })}${field("NUMPAGES")}${runXml({ text: " 页", ...small })}</w:p></w:ftr>`;
const header =
  `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  paraXml(inline(docTitle, small), '<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="BFBFBF"/></w:pBdr><w:jc w:val="right"/>') +
  "</w:hdr>";

const document =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>' +
  titleBlock +
  build(blocks, title) +
  `<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="${PAGE_W}" w:h="${PAGE_H}"${LANDSCAPE ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${MARGIN_TB}" w:right="${MARGIN_LR}" w:bottom="${MARGIN_TB}" w:left="${MARGIN_LR}" w:header="680" w:footer="794" w:gutter="0"/><w:cols w:space="425"/><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>` +
  "</w:body></w:document>";

const styles =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>' +
  `<w:rFonts w:ascii="${SONG.ascii}" w:hAnsi="${SONG.hAnsi}" w:eastAsia="${SONG.eastAsia}" w:cs="${SONG.ascii}"/><w:sz w:val="${BODY_SIZE}"/><w:szCs w:val="${BODY_SIZE}"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/>` +
  '</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1F4E79"/><w:u w:val="single"/></w:rPr></w:style>' +
  "</w:styles>";

const contentTypes =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  (NO_HEADER ? "" : '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>') +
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
  (NO_HEADER ? "" : '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>') +
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';

const iso = new Date().toISOString();
const core =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
  `<dc:title>${esc(docTitle)}</dc:title><dc:creator>general-practice-medicine</dc:creator><cp:lastModifiedBy>general-practice-medicine</cp:lastModifiedBy>` +
  `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`;

const files = [
  ["[Content_Types].xml", contentTypes],
  ["_rels/.rels", rels],
  ["docProps/core.xml", core],
  ["word/document.xml", NO_HEADER ? document.replace('<w:headerReference w:type="default" r:id="rId2"/>', "") : document],
  ["word/_rels/document.xml.rels", docRels],
  ["word/styles.xml", styles],
  ["word/footer1.xml", footer],
];
if (!NO_HEADER) files.push(["word/header1.xml", header]);

writeFileSync(outPath, zip(files));

// ---------- 生成后自检，提醒稿子里可能没被识别的写法 ----------

const plain = blocks.map((b) => JSON.stringify(b)).join("\n");
const tips = [];
if (!firstH1 && typeof flags.title !== "string") tips.push("稿子里没有一级标题（# 标题），已用文件名当文档标题。");
if ((source.match(/\*\*/g) || []).length % 2) tips.push("全文的 ** 标记是奇数个，可能有粗体没有闭合。");
if (/\\|\|/.test(plain) && !blocks.some((b) => b.type === "table")) tips.push("正文里出现了竖线，可能本意是表格但没有写表头分隔行。");
const widest = Math.max(0, ...blocks.filter((b) => b.type === "table").map((b) => b.header.length));
if (!LANDSCAPE && widest > 8) tips.push(`最宽的表格有 ${widest} 列，纵向版式会很挤：加 --landscape 重新生成。`);
// 下面几条是这个领域特有的：医学稿子漏掉声明、漏掉来源，或者出现不该由本插件给出的剂量，都比版式问题要紧。
const text = stripMarks(source);
if (!/不能替代|不替代|不是诊断|不构成.{0,10}诊断|供参考/.test(text)) tips.push("全文没看到“不能替代医生面诊”一类的声明，按技能要求补在文末。");
if (!/核验|核对状态|〔核〕|〔转〕/.test(source)) tips.push("全文没有出现核验字样：来源表里应写明每条指南、每个数值的出处和核对状态。");
const dose = /每次\s*\d+(?:\.\d+)?\s*(?:mg|毫克|µg|微克|g|克|ml|毫升|IU|片|粒|袋|支)/.exec(text);
if (dose) tips.push(`稿子里出现了具体剂量（${dose[0]}）。处方药的剂量不能由本插件给出：确认它有说明书或医嘱依据并写明来源，否则删掉，改为“按医生处方或说明书”。`);
if (/血糖|葡萄糖/.test(text) && /mg\/dL/i.test(text) && /mmol\/L/i.test(text)) tips.push("血糖同时出现了 mg/dL 和 mmol/L：确认每个数值后面的单位没有弄混。");

const counts = blocks.reduce((a, b) => {
  a[b.type] = (a[b.type] || 0) + 1;
  return a;
}, {});
console.log(`已生成：${outPath}`);
console.log(`标题：${docTitle}；小标题 ${counts.h || 0} 个，段落 ${counts.p || 0} 个，表格 ${counts.table || 0} 个，列表 ${counts.list || 0} 个。`);
for (const t of tips) console.log("提示：" + t);
