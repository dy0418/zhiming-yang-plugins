// 最小 CSV 读写：支持引号字段、逗号/分号/制表符分隔（读）、CRLF。零依赖。
import { readFileSync, writeFileSync } from "node:fs";

// 解析 CSV 文本为二维数组。del 缺省时按第一行的逗号/分号/制表符判断。
export function parseCsv(text, del) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let started = false;
  text = text.replace(/^\uFEFF/, "");
  if (!del) {
    const firstLine = text.split(/\r?\n/, 1)[0] || "";
    del = firstLine.includes("\t") ? "\t" : firstLine.includes(";") ? ";" : ",";
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && field === "" && !started) {
      inQuotes = true;
      started = true;
    } else if (ch === del) {
      row.push(field);
      field = "";
      started = false;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      started = false;
    } else {
      field += ch;
      started = true;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

// 读 CSV 文件为对象数组（首行为表头）。跳过以 # 开头的注释行。
export function readCsv(path) {
  const text = readFileSync(path, "utf8");
  const filtered = text.split(/\r?\n/).filter((l) => !l.startsWith("#")).join("\n");
  const rows = parseCsv(filtered);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => {
    const obj = {};
    head.forEach((h, i) => (obj[h] = (r[i] ?? "").trim()));
    return obj;
  });
}

// 对象数组写 CSV。字段取所有对象的键的并集，值里的逗号引号换行按 RFC 4180 转义。
export function writeCsv(path, objs, headers) {
  const cols = headers || [...new Set(objs.flatMap((o) => Object.keys(o)))];
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [cols.map(esc).join(",")];
  for (const o of objs) lines.push(cols.map((c) => esc(o[c])).join(","));
  writeFileSync(path, "\uFEFF" + lines.join("\r\n") + "\r\n", "utf8");
  return path;
}
