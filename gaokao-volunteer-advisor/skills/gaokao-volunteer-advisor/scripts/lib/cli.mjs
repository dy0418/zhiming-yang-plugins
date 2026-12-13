// 各脚本共用的小工具：命令行参数、JSON / CSV 读写、数字解析、报错与提示。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

/** 解析命令行：--key value、--key=value、-o value；booleans 里的开关不带值；其余按位置收集到 `_`。 */
export function parseArgs(argv, { booleans = [], aliases = {} } = {}) {
  const out = { _: [] };
  const norm = (raw) => {
    let name = raw.replace(/^-+/, "");
    if (aliases[name]) name = aliases[name];
    return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (/^-{1,2}[A-Za-z]/.test(a)) {
      const eq = a.indexOf("=");
      let name;
      let value;
      if (eq > 0) {
        name = norm(a.slice(0, eq));
        value = a.slice(eq + 1);
      } else {
        name = norm(a);
        if (booleans.includes(name)) value = "true";
        else {
          const next = argv[i + 1];
          value = next !== undefined && !/^--?$/.test(next) && !/^-{1,2}[A-Za-z]/.test(next) ? argv[++i] : "true";
        }
      }
      out[name] = booleans.includes(name) ? value !== "false" : value;
    } else out._.push(a);
  }
  return out;
}

const warnings = [];
export function warn(message) {
  if (!warnings.includes(message)) warnings.push(message);
}
export const listWarnings = () => [...warnings];
export function flushWarnings(prefix = "提示：") {
  for (const message of warnings) console.log(`${prefix}${message}`);
  warnings.length = 0;
}
export function fail(messages, usage = "") {
  console.error("失败：");
  for (const message of messages) console.error(`  - ${message}`);
  if (usage) console.error(`\n用法：${usage}`);
  process.exit(1);
}

/** 读文本：优先按 UTF-8，解码失败时按 GBK（中文版 Excel 导出的「CSV」通常是 GBK）。 */
export function readText(file) {
  const buf = readFileSync(file);
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return new TextDecoder("utf-16le").decode(buf);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("gbk").decode(buf);
  }
}

/** CSV 解析：支持引号内的逗号与换行、双引号转义；分隔符按首行自动判断（逗号、制表符或分号）。 */
export function parseCsv(text) {
  const s = text.replace(/^\uFEFF/, "");
  const firstLine = s.slice(0, s.indexOf("\n") < 0 ? s.length : s.indexOf("\n"));
  const counts = [[",", (firstLine.match(/,/g) || []).length], ["\t", (firstLine.match(/\t/g) || []).length], [";", (firstLine.match(/;/g) || []).length]];
  const sep = counts.sort((a, b) => b[1] - a[1])[0][1] > 0 ? counts[0][0] : ",";
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const pushRow = () => {
    row.push(field);
    field = "";
    if (row.length > 1 || row[0].trim() !== "") rows.push(row);
    row = [];
  };
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i += 1;
      pushRow();
    } else field += ch;
  }
  if (field !== "" || row.length) pushRow();
  return rows;
}

export const csvRecords = (rows) => {
  const header = (rows[0] || []).map((h) => h.replace(/^\uFEFF/, "").trim());
  return rows.slice(1).map((cells) => {
    const record = {};
    header.forEach((name, i) => {
      if (name) record[name] = (cells[i] ?? "").trim();
    });
    return record;
  });
};

export const readJsonFile = (file) => {
  try {
    return JSON.parse(readText(file));
  } catch (error) {
    return fail([`读取或解析 ${file} 失败：${error.message}`]);
  }
};

/** 读一张「分数—累计人数」表：JSON（数组的数组、对象数组）或 CSV 都返回 [{ score, cum, extra }]。 */
const pick = (record, names) => {
  for (const name of names) {
    for (const key of Object.keys(record)) {
      if (key.trim().toLowerCase() === name) return record[key];
    }
  }
  return undefined;
};
export function readRankTable(source) {
  const data = typeof source === "string" ? (/\.(csv|txt)$/i.test(source) ? csvRecords(parseCsv(readText(source))) : readJsonFile(source)) : source;
  if (!Array.isArray(data)) fail(["一分一段表必须是数组或 CSV"]);
  const rows = [];
  for (const item of data) {
    let score;
    let cum;
    if (Array.isArray(item)) [score, cum] = item;
    else {
      score = pick(item, ["score", "分数", "高考分数", "成绩", "总分"]);
      cum = pick(item, ["cum", "累计人数", "累计", "累计人数（人）", "位次", "本段累计", "同分累计", "累计数"]);
    }
    if (score === undefined || cum === undefined || score === "" || cum === "") continue;
    const s = Number(score);
    const c = Number(cum);
    if (!Number.isFinite(s) || !Number.isFinite(c)) fail([`一分一段表里有无法识别的行：${JSON.stringify(item)}`]);
    rows.push({ score: s, cum: c });
  }
  if (!rows.length) {
    const seen = [...new Set(data.slice(0, 3).flatMap((item) => (item && typeof item === "object" ? Object.keys(item) : [])))].join("、");
    fail([data.length ? `一分一段表有 ${data.length} 行，但没有识别到「分数」和「累计人数」两列。识别到的列名：${seen || "无"}。可用列名：分数 / score；累计人数 / cum / 位次` : "一分一段表为空"]);
  }
  return rows;
}

export function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

export const resolveRef = (baseFile, ref) => (isAbsolute(ref) ? ref : resolve(dirname(baseFile), ref));

/** 默认输出位置：与输入文件同目录，扩展名换成 suffix。 */
export const siblingOutput = (inputPath, suffix) => inputPath.replace(/\.[^./\\]+$/, "") + suffix;

/** 解析数字：去掉千分位逗号与空白；空值或无法识别时返回 NaN。 */
export const num = (value) => {
  if (value === undefined || value === null) return NaN;
  if (typeof value === "number") return value;
  const text = String(value).replace(/[,，\s]/g, "");
  if (!text) return NaN;
  return Number(text);
};

/** 解析「是 / 否、1 / 0、true / false、有 / 无」；空值返回 undefined。 */
export function bool(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim().toLowerCase();
  if (!text) return undefined;
  if (["是", "1", "true", "y", "yes", "有", "服从"].includes(text)) return true;
  if (["否", "0", "false", "n", "no", "无", "不服从"].includes(text)) return false;
  return undefined;
}

export const pct = (value, digits = 1) => (Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : "—");
export const int = (value) => (Number.isFinite(value) ? Math.round(value).toLocaleString("en-US") : "—");

/** 表格打印：每列按显示宽度右对齐或左对齐（中文占两格）。 */
export function printTable(headers, rows, { left = [] } = {}) {
  const width = (text) => {
    let w = 0;
    for (const ch of String(text)) w += ch.codePointAt(0) >= 0x2E80 ? 2 : 1;
    return w;
  };
  const pad = (text, size, isLeft) => {
    const fill = " ".repeat(Math.max(0, size - width(text)));
    return isLeft ? `${text}${fill}` : `${fill}${text}`;
  };
  const sizes = headers.map((h, j) => Math.max(width(h), ...rows.map((row) => width(String(row[j] ?? "")))));
  const line = (cells) => cells.map((cell, j) => pad(String(cell ?? ""), sizes[j], left.includes(j))).join("  ");
  console.log(line(headers));
  console.log(sizes.map((size) => "─".repeat(size)).join("──"));
  for (const row of rows) console.log(line(row));
}
