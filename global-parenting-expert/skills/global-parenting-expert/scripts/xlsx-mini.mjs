// 最小的 xlsx 读取（零依赖）：自己解 zip、读共享字符串和第一张工作表。
// 只认“第一行是表头、其余每行是数值”的简单表格，够读 WHO 的 LMS 表。

import { inflateRawSync } from "node:zlib";

const AMP = String.fromCharCode(38);
const Q2 = String.fromCharCode(34);
const Q1 = String.fromCharCode(39);

function readZip(buf) {
  // 从尾部往前找中央目录结束记录。
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是 zip 文件");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(start, start + csize);
    files[name] = method === 0 ? raw : inflateRawSync(raw);
    p += 46 + nlen + elen + clen;
  }
  return files;
}

const ENT_HEX = new RegExp(AMP + "#x([0-9a-f]+);", "gi");
const ENT_DEC = new RegExp(AMP + "#(\\d+);", "g");
function decodeEntities(s) {
  return s
    .split(AMP + "lt;").join(String.fromCharCode(60))
    .split(AMP + "gt;").join(String.fromCharCode(62))
    .split(AMP + "quot;").join(Q2)
    .split(AMP + "apos;").join(Q1)
    .replace(ENT_HEX, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(ENT_DEC, (_, d) => String.fromCodePoint(+d));
}

// 读出工作簿里所有工作表，每张表是一个二维数组（单元格的字符串值，缺的格子是空串）。
export function readSheets(buf) {
  const files = readZip(buf);
  const shared = [];
  if (files["xl/sharedStrings.xml"]) {
    const xml = files["xl/sharedStrings.xml"].toString("utf8");
    for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push(decodeEntities([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
    }
  }
  const names = Object.keys(files)
    .filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f))
    .sort();
  return names.map((name) => {
    const rows = [];
    for (const r of files[name].toString("utf8").matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const col = [...c[1]].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
        const attrs = c[2];
        const inner = c[3] || "";
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        let val = v ? v[1] : "";
        if (/t="s"/.test(attrs)) val = shared[+val] ?? "";
        else if (/t="inlineStr"/.test(attrs)) val = decodeEntities([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(""));
        cells[col] = val;
      }
      rows.push(cells.map((s) => (s === undefined ? "" : String(s).trim())));
    }
    return rows;
  });
}
