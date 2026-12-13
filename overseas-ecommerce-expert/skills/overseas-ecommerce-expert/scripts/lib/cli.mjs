// 四个计算脚本共用的小工具：命令行参数、读入 JSON、取参数并记录默认值、数字格式、Markdown 表格。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const USAGE = "用法见技能目录下 references/scripts-guide.md，完整示例在 references/examples/。";

export function fail(messages, lead = "计算失败：") {
  console.error(lead);
  console.error(messages.map((m) => `  - ${m}`).join("\n"));
  process.exit(1);
}

export function parseArgs(argv, usage) {
  const out = { input: "", xlsx: "", json: false, inline: "", help: false };
  // 不认识的参数和多余的参数一律报错：悄悄忽略会让调用方以为生效了
  let i = 0;
  const value = (flag) => {
    const next = argv[++i];
    if (next === undefined || next.startsWith("-")) fail([`${flag} 后面要跟一个值`, usage, USAGE]);
    return next;
  };
  for (; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--xlsx" || a === "-o") out.xlsx = value(a);
    else if (a === "--json") out.json = true;
    else if (a === "--inline") out.inline = value(a);
    else if (a === "-h" || a === "--help") out.help = true;
    else if (a.startsWith("-") && a !== "-") fail([`不认识的参数 ${a}`, usage, USAGE]);
    else if (!out.input) out.input = a;
    else fail([`多了一个参数 ${a}：只需要一个输入文件`, usage, USAGE]);
  }
  return out;
}

/** 从 --inline、文件或标准输入（参数写 -）读 JSON */
export function loadInput(args, usage) {
  let raw = "";
  if (args.inline) raw = args.inline;
  else if (args.input === "-") raw = readFileSync(0, "utf8");
  else if (args.input) {
    try {
      raw = readFileSync(resolve(args.input), "utf8").replace(/^\uFEFF/, "");
    } catch (error) {
      fail([`读取 ${args.input} 失败：${error.message}`]);
    }
  } else fail([`缺少输入文件。`, usage, USAGE]);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail([`输入不是合法的 JSON：${error.message}`]);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail(["输入应该是一个 JSON 对象"]);
  return parsed;
}

const fixed = (v, digits) => (Number.isFinite(v) ? v.toFixed(digits) : "—");
export const money = (v, digits = 2) => (Number.isFinite(v) ? Number(v.toFixed(digits)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }) : "—");
// 四舍五入后为零的数不带负号（-0.4% 显示成 0%，不显示成 -0%）
export const pct = (v, digits = 1) => {
  if (!Number.isFinite(v)) return "—";
  const scaled = (v * 100).toFixed(digits);
  return `${Number(scaled) === 0 ? (0).toFixed(digits) : scaled}%`;
};
export const int = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString("en-US") : "—");
export { fixed };
export const str = (v) => (typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v));
export const listOf = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

export function table(head, rows) {
  const cell = (c) => String(c ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
  return [`| ${head.map(cell).join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}

export function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 取参数的帮手：每个脚本建一个，把输入对象里用到的数值取出来。
 * 没提供的参数用默认值顶上，并记进 assumptions；取值有问题记进 warnings。脚本最后把这两份清单打印出来。
 */
export function reader() {
  const assumptions = [];
  const warnings = [];
  const warn = (message) => warnings.push(message);
  const assume = (message) => assumptions.push(message);

  const number = (raw, { name, min = -Infinity, max = Infinity, rate = false }) => {
    let value = typeof raw === "string" ? Number(raw.replace(/[,\s%]/g, "")) : Number(raw);
    if (!Number.isFinite(value)) {
      warn(`「${name}」不是数字（${JSON.stringify(raw)}），已按缺失处理`);
      return undefined;
    }
    // 比例类参数写成 15 时按 15% 理解，避免把 15 倍算进去
    if (rate && Math.abs(value) > 1 && max <= 1) {
      value /= 100;
      assume(`「${name}」填的是 ${JSON.stringify(raw)}，按 ${fixed(value * 100, 1)}% 理解`);
    }
    if (value < min || value > max) {
      warn(`「${name}」为 ${fixed(value, 4)}，超出合理范围 [${min}, ${max}]，已按缺失处理`);
      return undefined;
    }
    return value;
  };

  /** 可选参数：没给就用 def；def 也是 undefined 时不记账。silent 为真时不记默认值说明（例如沿用全局设置） */
  const get = (obj, key, { name = key, def, min = -Infinity, max = Infinity, rate = false, note = "", silent = false } = {}) => {
    const raw = obj?.[key];
    const shown = rate ? `${fixed(def * 100, 1)}%` : fixed(def, 4);
    const message = note || `「${name}」未提供，按 ${def === 0 ? "0 计算（没有计入）" : `${shown} 计算`}`;
    if (raw === undefined || raw === null || raw === "") {
      if (def === undefined) return undefined;
      if (!silent) assume(message);
      return def;
    }
    const value = number(raw, { name, min, max, rate });
    if (value === undefined && def !== undefined) {
      if (!silent) assume(message);
      return def;
    }
    return value;
  };

  /** 必填参数：没给就直接报错 */
  const need = (obj, key, { name = key, min = -Infinity, max = Infinity, rate = false } = {}) => {
    const raw = obj?.[key];
    if (raw === undefined || raw === null || raw === "") fail([`缺少必填参数「${name}」（字段 ${key}）`, USAGE]);
    const value = number(raw, { name, min, max, rate });
    if (value === undefined) fail([`参数「${name}」（字段 ${key}）取值无效`]);
    return value;
  };

  return { get, need, warn, assume, assumptions, warnings };
}

/** 提示信息统一从结尾打印，方便读输出的人逐条处理 */
export function printNotes(notes, title = "提示") {
  for (const note of notes) console.log(`${title}：${note}`);
}

export const runDate = () => new Date();
