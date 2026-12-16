#!/usr/bin/env node
// 把技能/攻略类的 Markdown 稿转成 Word 文档（.docx）。零依赖，需要 Node.js 18 及以上。
//
//   node build-guide-docx.mjs <输入.md> <输出.docx> [--title 文档标题]
//
// 支持的 Markdown 元素（与 templates.md 的模板对应）：
//   # / ## / ### 标题，普通段落，**加粗**行内文本，
//   - 无序列表，1. 有序列表，> 引用（用于结论/提示），| 表格 |，
//   单独一行 --- 输出分隔线，空行分段。
// 不支持图片和嵌套列表；表格单元格内不换行。生成后会在结尾打印需要人工检查的提示。
//
// 退出码：0 成功；1 用法错误；2 生成失败。

import { readFileSync, writeFileSync } from "node:fs";
import { crc32 } from "node:zlib";

const HELP = `用法：node build-guide-docx.mjs <输入.md> <输出.docx> [--title 文档标题]
把 Markdown 稿（templates.md 里的模板）转成 Word 文档。`;

// ---------- 基础 ----------

class Fail extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}
const fail = (m, c = 1) => {
  throw new Fail(m, c);
};
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------- Markdown 解析 ----------

function inline(md) {
  // 加粗与行内代码的最小支持；其余字符按普通文本转义
  const parts = [];
  let rest = md;
  const re = /(\*\*([^*]+)\*\*|`([^`]+)`)/;
  while (rest) {
    const m = rest.match(re);
    if (!m) {
      parts.push({ t: "text", s: rest });
      break;
    }
    if (m.index > 0) parts.push({ t: "text", s: rest.slice(0, m.index) });
    if (m[2] !== undefined) parts.push({ t: "bold", s: m[2] });
    else parts.push({ t: "code", s: m[3] });
    rest = rest.slice(m.index + m[0].length);
  }
  return parts.map((p) => {
    const s = esc(p.s);
    if (p.t === "bold") return `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${s}</w:t></w:r>`;
    if (p.t === "code") return `<w:r><w:rPr><w:rFonts w:eastAsia="等线"/><w:color w:val="C00000"/></w:rPr><w:t xml:space="preserve">${s}</w:t></w:r>`;
    return `<w:r><w:t xml:space="preserve">${s}</w:t></w:r>`;
  }).join("");
}

function mdToBlocks(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let para = [];
  let list = [];
  const flushPara = () => {
    if (para.length) {
      blocks.push({ type: "para", text: para.join(" ") });
      para = [];
    }
  };
  const flushList = () => {
    if (list.length) {
      blocks.push({ type: "list", ordered: list[0].ordered, items: list.map((x) => x.text) });
      list = [];
    }
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line)) {
      flushPara();
      flushList();
      blocks.push({ type: "rule" });
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      flushPara();
      flushList();
      blocks.push({ type: "heading", level: h[1].length, text: h[2] });
      continue;
    }
    const q = line.match(/^>\s?(.*)$/);
    if (q) {
      flushPara();
      flushList();
      blocks.push({ type: "quote", text: q[1] });
      continue;
    }
    const ul = line.match(/^[-*]\s+(.*)$/);
    const ol = line.match(/^(\d+)[.、]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      list.push({ ordered: Boolean(ol), text: ol ? ol[2] : ul[1] });
      continue;
    }
    if (line.startsWith("|")) {
      flushPara();
      flushList();
      const cells = line.split("|").slice(1, -1).map((c) => c.trim());
      const isSep = cells.length && cells.every((c) => /^:?-{2,}:?$/.test(c));
      if (isSep) continue;
      blocks.push({ type: "table", cells });
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return blocks;
}

// ---------- OOXML 生成 ----------

const FONT = "等线";
function run(text, { bold = false } = {}) {
  const rpr = bold ? "<w:rPr><w:b/></w:rPr>" : "";
  return `<w:r>${rpr}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
}

function paraXml(runsXml, opts = {}) {
  const { style, spacing = 276, justify = false } = opts;
  const ppr =
    "<w:pPr>" +
    (style ? `<w:pStyle w:val="${style}"/>` : "") +
    `<w:spacing w:line="${spacing}" w:lineRule="auto" w:after="120"/>` +
    (justify ? "<w:jc w:val=" + '"both"' + "/>" : "") +
    "</w:pPr>";
  return `<w:p>${ppr}${runsXml}</w:p>`;
}

function blocksToXml(blocks) {
  const xml = [];
  // 表格按相邻的 table 块合并（表头 + 数据行）
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i];
    if (b.type === "table") {
      let j = i;
      const rows = [];
      while (j < blocks.length && blocks[j].type === "table") {
        rows.push(blocks[j].cells);
        j++;
      }
      xml.push(tableXml(rows));
      i = j;
      continue;
    }
    if (b.type === "heading") {
      const style = { 1: "Heading1", 2: "Heading2", 3: "Heading3", 4: "Heading4" }[Math.min(4, b.level)];
      xml.push(paraXml(run(b.text), { style }));
    } else if (b.type === "para") {
      xml.push(paraXml(inline(b.text), { justify: true }));
    } else if (b.type === "quote") {
      xml.push(
        paraXml(
          `<w:r><w:rPr><w:color w:val="1F6FC5"/></w:rPr><w:t xml:space="preserve">${esc(b.text)}</w:t></w:r>`,
          { spacing: 276 }
        )
      );
    } else if (b.type === "rule") {
      xml.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="AAAAAA"/></w:pBdr><w:spacing w:after="120"/></w:pPr></w:p>');
    } else if (b.type === "list") {
      for (const [k, item] of b.items.entries()) {
        const marker = b.ordered ? `${k + 1}. ` : "· ";
        xml.push(paraXml(run(marker) + inline(item), { spacing: 276 }));
      }
    }
    i++;
  }
  return xml.join("");
}

function tableXml(rows) {
  const cols = Math.max(...rows.map((r) => r.length));
  const w = Math.floor(9350 / cols);
  const grid = Array.from({ length: cols }, () => `<w:gridCol w:w="${w}"/>`).join("");
  const trs = rows
    .map((r, ri) => {
      const tcs = Array.from({ length: cols }, (_, ci) => {
        const text = r[ci] ?? "";
        const bold = ri === 0;
        return (
          `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>` +
          (ri === 0 ? '<w:shd w:val="clear" w:fill="EDEDED"/>' : "") +
          `</w:tcPr>` +
          paraXml(run(text, { bold }), { spacing: 240 }) +
          `</w:tc>`
        );
      }).join("");
      return `<w:tr>${tcs}</w:tr>`;
    })
    .join("");
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${[
    "top",
    "left",
    "bottom",
    "right",
    "insideH",
    "insideV",
  ]
    .map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`)
    .join("")}</w:tblBorders></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${trs}</w:tbl>`;
}

function documentXml(bodyXml, title) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`;
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="160"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/><w:szCs w:val="36"/><w:color w:val="1F1F1F"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="120"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/><w:szCs w:val="30"/><w:color w:val="2456A5"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="100"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="heading 4"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="120" w:after="80"/><w:outlineLvl w:val="3"/></w:pPr><w:rPr><w:b/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:style>
</w:styles>`;

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`;

const RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

const DOC_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

// ---------- zip（存储型，无需压缩） ----------

function zipStore(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const dosTime = 0x6000;
  const dosDate = (() => {
    const d = new Date();
    return ((d.getFullYear() - 1980) << 9) | (d.getMonth() + 1) << 5 | d.getDate();
  })();
  for (const [name, content] of files) {
    const data = Buffer.from(content, "utf8");
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(dosTime, 12);
    c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([c, nameBuf]));
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cd, eocd]);
}

// ---------- 主流程 ----------

function main() {
  const argv = process.argv.slice(2);
  const pos = [];
  let title = "";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--title") title = argv[++i] ?? "";
    else pos.push(argv[i]);
  }
  if (pos.length !== 2 || !pos[0] || !pos[1]) {
    console.error(HELP);
    process.exit(pos.length ? 1 : 1);
  }
  const [src, dst] = pos;
  let md;
  try {
    md = readFileSync(src, "utf8");
  } catch (e) {
    fail(`读不了 ${src}：${e.message}`, 2);
  }
  const blocks = mdToBlocks(md);
  if (!blocks.length) fail("稿子是空的。", 1);
  const titleLine = title || (blocks.find((b) => b.type === "heading" && b.level === 1) || {}).text || "王者荣耀分析报告";
  const bodyXml = blocksToXml(blocks);
  const files = [
    ["[Content_Types].xml", CONTENT_TYPES_XML],
    ["_rels/.rels", RELS_XML],
    ["word/document.xml", documentXml(bodyXml, titleLine)],
    ["word/styles.xml", STYLES_XML],
    ["word/_rels/document.xml.rels", DOC_RELS_XML],
    ["docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(titleLine)}</dc:title></cp:coreProperties>`],
  ];
  for (const [name, xml] of files) {
    if (name.endsWith("document.xml")) {
      // 粗查：核心标签必须成对，防止生成打不开的文档
      for (const tag of ["w:p", "w:tbl", "w:tr", "w:tc", "w:r"]) {
        const open = (xml.match(new RegExp("<" + tag + "(?=[\\s>/])", "g")) || []).length;
        const close = xml.split("</" + tag + ">").length - 1;
        if (open !== close) fail(`内部 XML 异常：${tag} 标签不成对（${open}/${close}）`, 2);
      }
    }
  }
  try {
    writeFileSync(dst, zipStore(files));
  } catch (e) {
    fail(`写不了 ${dst}：${e.message}`, 2);
  }
  const warnings = [];
  if (!/核验|来源|日期/.test(md)) warnings.push("稿子里没有出现「来源 / 日期 / 核验」字样——数据类结论建议注明取数日期与来源。");
  const tableRows = blocks.filter((b) => b.type === "table").length;
  console.log(`已生成 ${dst}（${blocks.length} 个块，表格 ${tableRows} 行）。`);
  for (const w of warnings) console.log(`提示：${w}`);
}

try {
  main();
} catch (e) {
  console.error(e instanceof Fail ? `错误：${e.message}` : `意外错误：${e && e.stack ? e.stack : e}`);
  process.exit(e instanceof Fail ? e.code : 2);
}
