// 读取表格数据：CSV（自动识别逗号、分号、制表符，兼容引号、换行、BOM）和 XLSX（零依赖读取单元格值）。
// 用于各平台后台导出的内容数据。
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const decodeEntities = (text) =>
  String(text).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity) => {
    if (entity[0] !== "#") return ENTITIES[entity.toLowerCase()] ?? whole;
    const code = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** CSV 文本 → 二维数组（去掉全空的行） */
export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, "");
  const counts = new Map([
    [",", 0],
    [";", 0],
    ["\t", 0],
  ]);
  let quoted = false;
  for (const ch of src.slice(0, 20000).split(/\r?\n/)[0] ?? "") {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch) + 1);
  }
  const delimiter = [...counts].sort((a, b) => b[1] - a[1])[0][1] > 0 ? [...counts].sort((a, b) => b[1] - a[1])[0][0] : ",";
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 xlsx 文件（找不到 zip 目录）");
  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n += 1) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const nameLength = buf.readUInt16LE(pos + 28);
    const extraLength = buf.readUInt16LE(pos + 30);
    const commentLength = buf.readUInt16LE(pos + 32);
    const name = buf.slice(pos + 46, pos + 46 + nameLength).toString("utf8");
    entries.set(name, { method: buf.readUInt16LE(pos + 10), size: buf.readUInt32LE(pos + 20), offset: buf.readUInt32LE(pos + 42) });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

const attr = (tag, name) => {
  const found = tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`));
  return found ? decodeEntities(found[1]) : "";
};
const colOf = (ref) => {
  let col = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0);
    if (code < 65 || code > 90) break;
    col = col * 26 + (code - 64);
  }
  return col - 1;
};

/** zip 包里的全部文本部件（xml 和 rels）：{ 名称: 文本 } */
export function readXmlParts(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const parts = new Map();
  for (const [name, entry] of zipEntries(buf)) {
    if (!/\.(xml|rels)$/i.test(name)) continue;
    const start = entry.offset + 30 + buf.readUInt16LE(entry.offset + 26) + buf.readUInt16LE(entry.offset + 28);
    const raw = buf.subarray(start, start + entry.size);
    parts.set(name, (entry.method === 8 ? inflateRawSync(raw) : raw).toString("utf8"));
  }
  return parts;
}

/** xlsx 文件 → { sheets: [{ name, rows: 二维数组 }] }。单元格只取值，不带格式。 */
export function readXlsx(buffer, { maxRows = 200000 } = {}) {
  const parts = readXmlParts(buffer);
  const part = (name) => parts.get(name) ?? "";
  const workbook = part("xl/workbook.xml");
  const rels = part("xl/_rels/workbook.xml.rels");
  const targets = new Map();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) targets.set(attr(m[0], "Id"), attr(m[0], "Target"));
  const shared = [];
  for (const m of part("xl/sharedStrings.xml").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    shared.push([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeEntities(t[1])).join(""));
  }
  const sheets = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const target = targets.get(attr(m[0], "r:id")) ?? "";
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    const xml = part(path);
    const rows = [];
    for (const rowM of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      let col = 0;
      for (const c of rowM[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const type = attr(c[1], "t") || "n";
        const inner = c[2] ?? "";
        let value = "";
        if (type === "inlineStr") value = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeEntities(t[1])).join("");
        else {
          const v = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
          if (v) {
            const raw = decodeEntities(v[1]);
            if (type === "s") value = shared[Number(raw)] ?? "";
            else if (type === "b") value = raw === "1";
            else if (type === "e") value = `#ERROR ${raw}`;
            else if (type === "str") value = raw;
            else {
              const n = Number(raw);
              value = raw.trim() !== "" && Number.isFinite(n) ? n : raw;
            }
          }
        }
        const ref = attr(c[1], "r");
        col = ref ? colOf(ref) : col;
        cells[col] = value;
        col += 1;
      }
      const width = cells.length;
      rows.push(Array.from({ length: width }, (_, i) => (cells[i] === undefined ? "" : cells[i])));
      if (rows.length >= maxRows) break;
    }
    sheets.push({ name: attr(m[0], "name"), rows });
  }
  return { sheets };
}

/**
 * 读入一份表格文件，返回 { headers, rows, sheetName, sheetNames }。
 * 第一行非空内容当表头；rows 里每一行都与 headers 等长，缺的补空串。
 */
export function readTable(file, { sheet } = {}) {
  let buffer;
  try {
    buffer = readFileSync(file);
  } catch (error) {
    throw new Error(`读取 ${file} 失败：${error.message}`);
  }
  let sheetName = "";
  let sheetNames = [];
  let rawRows;
  if (/\.xlsx?$/i.test(file)) {
    const book = readXlsx(buffer);
    if (!book.sheets.length) throw new Error("这个 xlsx 里没有工作表");
    sheetNames = book.sheets.map((s) => s.name);
    const wanted = sheet ? book.sheets.find((s) => s.name.toLowerCase() === String(sheet).toLowerCase()) : null;
    const picked = wanted ?? (sheet ? null : book.sheets[0]);
    if (!picked) throw new Error(`找不到名为「${sheet}」的工作表。可用的表：${sheetNames.join("、")}`);
    sheetName = picked.name;
    rawRows = picked.rows;
  } else rawRows = parseCsv(buffer.toString("utf8"));
  const first = rawRows.findIndex((r) => r.some((c) => String(c).trim() !== ""));
  if (first < 0) throw new Error("表格是空的");
  const headers = rawRows[first].map((h, i) => {
    const text = String(h ?? "").trim();
    return text || `列${i + 1}`;
  });
  const rows = rawRows.slice(first + 1).map((r) => headers.map((_, i) => (r[i] === undefined ? "" : String(r[i]).trim())));
  return { headers, rows, sheetName, sheetNames };
}
