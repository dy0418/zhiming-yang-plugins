// 几个脚本共用的小工具：命令行参数、读 JSON、取参数并记录默认值、数字格式、Markdown 表格、写文件。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const USAGE_HINT = "用法见技能目录下 references/scripts-guide.md，完整示例在 references/examples/。";

export function fail(messages, lead = "处理失败：") {
  console.error(lead);
  console.error(messages.filter(Boolean).map((m) => `  - ${m}`).join("\n"));
  process.exit(1);
}

/**
 * 解析命令行参数。
 * spec.value：需要取值的参数，如 ["out", "platform"]
 * spec.bool：开关，如 ["json", "force"]
 * spec.alias：别名表
 * `--key value` 和 `--key=value` 都支持；`--` 之后的内容一律当作位置参数。
 */
export function flags(argv, spec = {}) {
  const out = { value: {}, bool: {}, positionals: [], help: false };
  for (const key of spec.value ?? []) out.value[key] = "";
  for (const key of spec.bool ?? []) out.bool[key] = false;
  const known = new Set([...(spec.value ?? []), ...(spec.bool ?? [])]);
  const usage = [spec.usage ?? "", USAGE_HINT].filter(Boolean);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") {
      out.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a === "-h" || a === "--help") {
      out.help = true;
      continue;
    }
    if (a.startsWith("-") && a !== "-") {
      const body = a.startsWith("--") ? a.slice(2) : a.slice(1);
      const eq = body.indexOf("=");
      const key = spec.alias?.[eq > 0 ? body.slice(0, eq) : body] ?? (eq > 0 ? body.slice(0, eq) : body);
      if (!known.has(key)) fail([`不认识的参数 ${a}`, ...usage]);
      const inline = eq > 0 ? body.slice(eq + 1) : undefined;
      if (key in out.bool) out.bool[key] = inline ? !/^(0|false|no)$/i.test(inline) : true;
      else {
        const value = inline ?? argv[++i];
        if (value === undefined) fail([`参数 ${a} 后面缺少取值`, ...usage]);
        out.value[key] = value;
      }
      continue;
    }
    out.positionals.push(a);
  }
  return out;
}

/** 读入 JSON 文件；路径写 - 时读标准输入 */
export function loadJson(path) {
  let raw;
  try {
    raw = path === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(path), "utf8");
  } catch (error) {
    fail([`读取 ${path} 失败：${error.message}`]);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch (error) {
    fail([`${path} 不是合法的 JSON：${error.message}`]);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail(["输入应该是一个 JSON 对象"]);
  return parsed;
}

/** 取参数的帮手：数值缺省时用默认值顶上并记进 assumptions，取值有问题记进 warnings，脚本最后把这两份清单打印出来。 */
export function reader() {
  const assumptions = [];
  const warnings = [];
  const warn = (message) => warnings.push(message);
  const assume = (message) => assumptions.push(message);

  const number = (raw, { name, min = -Infinity, max = Infinity, rate = false }) => {
    let value = typeof raw === "string" ? Number(raw.replace(/[,\s%¥￥]/g, "")) : Number(raw);
    if (raw === "" || raw === null || typeof raw === "boolean" || !Number.isFinite(value)) {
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

  /** 可选参数：没给就用 def；def 也是 undefined 时表示「未计入」 */
  const get = (obj, key, { name = key, def, min = -Infinity, max = Infinity, rate = false, note = "" } = {}) => {
    const raw = obj?.[key];
    const shown = rate ? `${fixed(def * 100, 1)}%` : fixed(def, 4);
    if (raw === undefined || raw === null || raw === "") {
      if (def === undefined) return undefined;
      assume(note || `「${name}」未提供，按 ${def === 0 ? "0 计算（没有计入）" : `${shown} 计算`}`);
      return def;
    }
    const value = number(raw, { name, min, max, rate });
    if (value === undefined && def !== undefined) {
      assume(note || `「${name}」无效，按 ${def === 0 ? "0 计算（没有计入）" : `${shown} 计算`}`);
      return def;
    }
    return value;
  };

  /** 必填参数：没给就直接报错 */
  const need = (obj, key, { name = key, min = -Infinity, max = Infinity, rate = false } = {}) => {
    const raw = obj?.[key];
    if (raw === undefined || raw === null || raw === "") fail([`缺少必填参数「${name}」（字段 ${key}）`]);
    const value = number(raw, { name, min, max, rate });
    if (value === undefined) fail([`参数「${name}」（字段 ${key}）取值无效`]);
    return value;
  };

  return { get, need, warn, assume, assumptions, warnings };
}

const fixed = (v, digits) => (Number.isFinite(v) ? v.toFixed(digits) : "—");
export { fixed };
export const money = (v, digits = 2) => (Number.isFinite(v) ? Number(v.toFixed(digits)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }) : "—");
export const pct = (v, digits = 1) => (Number.isFinite(v) ? `${(v * 100).toFixed(digits)}%` : "—");
export const int = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString("en-US") : "—");
/** 万为单位的中文读法：1_234_567 → 123.5 万 */
export const wan = (v, digits = 1) => (Number.isFinite(v) ? `${fixed(v / 10000, digits)} 万` : "—");

export function table(head, rows) {
  const cell = (c) => String(c ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
  return [`| ${head.map(cell).join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}

export function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 写文本文件，目录不存在时一并建好；统一用 LF 换行。already 存在时返回 false 且不覆盖。 */
export function writeText(path, text, { overwrite = true } = {}) {
  const target = resolve(path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text.replace(/\r?\n/g, "\n"), "utf8");
  return target;
}

/** 文件名用的 ASCII 短名：保留字母数字，其余压成连字符 */
export function slugify(text) {
  return String(text)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/** 项目目录名：小写字母、数字和连字符 */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** 带缩进的有序列表 */
export const bullets = (items, mark = "- ") => items.map((item) => `${mark}${item}`);
