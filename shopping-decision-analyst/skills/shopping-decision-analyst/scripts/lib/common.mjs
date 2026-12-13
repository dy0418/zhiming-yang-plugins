// 几个脚本共用的小工具：命令行参数、读输入、数字校验、格式化、认不出的字段提示。零依赖。

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { stdin } from "node:process";

// 退出码：0 成功；1 输入有误；2 读写文件失败。
export class Fail extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export function fail(message, code = 1) {
  throw new Fail(message, code);
}

export const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// 只有这些选项带一个值；其余选项都是开关，写 --json <文件> 时文件不会被当成 --json 的值。
const VALUE_FLAGS = new Set(["out"]);

export function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        if (!VALUE_FLAGS.has(key)) flags[key] = true;
        else if (argv[i + 1] === undefined) flags[key] = true;
        else flags[key] = argv[++i];
      }
      continue;
    }
    pos.push(arg);
  }
  return { pos, flags };
}

export async function readInput(path) {
  try {
    if (path === "-") {
      const chunks = [];
      for await (const chunk of stdin) chunks.push(chunk);
      return Buffer.concat(chunks).toString("utf8");
    }
    return await readFile(path, "utf8");
  } catch (error) {
    fail(`读不了输入 ${path === "-" ? "标准输入" : path}：${error.code === "ENOENT" ? "文件不存在" : error.message}`, 2);
  }
}

export function parseJson(text, label) {
  try {
    return JSON.parse(text.replace(/^\uFEFF/u, ""));
  } catch (error) {
    fail(`${label}不是合法的 JSON：${error.message}`);
  }
}

export async function writeText(path, content) {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  } catch (error) {
    fail(`写不了文件 ${path}：${error.message}`, 2);
  }
}

export function show(value) {
  if (value === undefined) return "（没写）";
  if (value === null) return "null";
  if (typeof value === "string") return value.trim() === "" ? "空文字" : `「${value}」`;
  if (Array.isArray(value)) return "数组";
  if (typeof value === "object") return "对象";
  return String(value);
}

export function num(value, name, { min = -Infinity, max = Infinity, optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    fail(`缺少「${name}」，需要写一个数字`);
  }
  if (typeof value !== "number" || !Number.isFinite(value)) fail(`「${name}」需要是数字，收到 ${show(value)}`);
  if (value < min) fail(`「${name}」不能小于 ${min}，收到 ${value}`);
  if (value > max) fail(`「${name}」不能大于 ${max}，收到 ${value}`);
  return value;
}

export function int(value, name, options = {}) {
  const n = num(value, name, options);
  if (n !== undefined && !Number.isInteger(n)) fail(`「${name}」需要是整数，收到 ${n}`);
  return n;
}

// 比例一律写小数：0.15 表示 15%。写成 15 是常见笔误，直接报错，不悄悄当成 1500%。
export function rate(value, name, { optional = false } = {}) {
  const n = num(value, name, { min: 0, optional });
  if (n !== undefined && n > 1) fail(`「${name}」是比例，请写小数：0.15 表示 15%（收到 ${n}）`);
  return n;
}

export function text(value, name, { optional = false, allowEmpty = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    fail(`缺少「${name}」，需要写一段文字`);
  }
  if (typeof value !== "string" || (value.trim() === "" && !allowEmpty)) fail(`「${name}」需要是非空文字，收到 ${show(value)}`);
  return value.trim();
}

export function listOf(value, name, { optional = true } = {}) {
  if (value === undefined || value === null) {
    if (optional) return [];
    fail(`缺少「${name}」，需要写一个数组`);
  }
  if (!Array.isArray(value)) fail(`「${name}」需要是数组，收到 ${show(value)}`);
  return value;
}

export const round = (value, digits = 2) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) + 0 : value;

// 千分位，最多两位小数，去掉末尾的 0；负数只在真的小于 0 时带负号。
export function money(value, digits = 2) {
  if (!Number.isFinite(value)) return String(value);
  const [whole, frac] = Math.abs(value).toFixed(digits).split(".");
  const head = whole.replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const tail = frac ? frac.replace(/0+$/u, "") : "";
  const sign = round(value, digits) < 0 ? "-" : "";
  return sign + head + (tail ? "." + tail : "");
}

export function pct(value, digits = 1) {
  if (!Number.isFinite(value)) return String(value);
  return `${round(value * 100, digits)}%`;
}

const DAY = 24 * 60 * 60 * 1000;

// 日期一律按 UTC 零点存成毫秒，避免时区把某一天挪到前一天。
export function parseDate(value, name, { optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    fail(`缺少「${name}」，日期请写成 YYYY-MM-DD`);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/u.exec(String(value));
  if (!m) fail(`「${name}」的日期请写成 YYYY-MM-DD，收到 ${show(value)}`);
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ms);
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
    fail(`「${name}」不是真实存在的日期：${value}`);
  }
  return ms;
}

export const dayMs = DAY;
export const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

export function localToday() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function levenshtein(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// 认不出的字段：猜一下想写的是哪个已知字段。
export function nearestKey(key, known) {
  const k = key.toLowerCase();
  let best = null;
  let bestDistance = Infinity;
  for (const candidate of known) {
    const c = candidate.toLowerCase();
    const distance = levenshtein(k, c) / Math.max(k.length, c.length, 1);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  if (best === null) return null;
  const b = best.toLowerCase();
  if (bestDistance <= 0.4 || (k.length >= 3 && b.includes(k)) || (b.length >= 3 && k.includes(b))) return best;
  return null;
}

export function checkKeys(obj, known, where, notes) {
  for (const key of Object.keys(obj)) {
    if (known.includes(key)) continue;
    const guess = nearestKey(key, known);
    notes.push(`${where}里有认不出的字段「${key}」${guess ? `，是想写「${guess}」吗` : ""}；已忽略`);
  }
}

export function finish(notes, stream = console.log) {
  if (notes.length === 0) return;
  stream("");
  stream("需要回头检查：");
  for (const note of notes) stream(`- ${note}`);
}

export function runMain(main) {
  main().catch((error) => {
    console.error(`出错：${error.message}`);
    process.exit(error instanceof Fail ? error.code : 2);
  });
}
