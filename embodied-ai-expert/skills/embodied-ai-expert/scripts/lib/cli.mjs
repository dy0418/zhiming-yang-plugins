// 几个脚本共用的小工具：命令行参数、报错、工作区定位、读 JSON、数字格式、Markdown 表格、写文件。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const USAGE_HINT = "用法见技能目录下 references/scripts-guide.md。";

export function fail(messages, lead = "处理失败：") {
  console.error(lead);
  console.error(messages.filter(Boolean).map((m) => `  - ${m}`).join("\n"));
  process.exit(1);
}

/**
 * 解析命令行参数。
 * spec.value：需要取值的参数，如 ["out", "root"]
 * spec.bool：开关，如 ["json", "strict"]
 * spec.repeated：可以重复出现的参数，收成数组
 * `--key value` 和 `--key=value` 都支持；`--` 之后的内容一律当作位置参数。
 */
export function flags(argv, spec = {}) {
  const out = { value: {}, bool: {}, repeated: {}, positionals: [], help: false };
  for (const key of spec.value ?? []) out.value[key] = "";
  for (const key of spec.bool ?? []) out.bool[key] = false;
  for (const key of spec.repeated ?? []) out.repeated[key] = [];
  const known = new Set([...(spec.value ?? []), ...(spec.bool ?? []), ...(spec.repeated ?? [])]);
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
      const key = eq > 0 ? body.slice(0, eq) : body;
      if (!known.has(key)) fail([`不认识的参数 ${a}`, ...usage]);
      const inline = eq > 0 ? body.slice(eq + 1) : undefined;
      if (key in out.bool) out.bool[key] = inline ? !/^(0|false|no)$/i.test(inline) : true;
      else {
        const value = inline ?? argv[++i];
        if (value === undefined) fail([`参数 ${a} 后面缺少取值`, ...usage]);
        if (key in out.repeated) out.repeated[key].push(value);
        else out.value[key] = value;
      }
      continue;
    }
    out.positionals.push(a);
  }
  return out;
}

/**
 * 工作区目录：--root 优先，其次宿主给出的 CLAUDE_PROJECT_DIR，最后是当前目录。
 * 测试时一定传 --root，否则会把产物写进真实工作区。
 */
export function workspaceRoot(explicit) {
  if (explicit) return resolve(explicit);
  const env = process.env.CLAUDE_PROJECT_DIR;
  return env ? resolve(env) : process.cwd();
}

/** 读 JSON 文件；文件不存在或不是合法 JSON 时直接报错退出 */
export function readJson(path, what = "文件") {
  if (!existsSync(path)) fail([`找不到${what}：${path}`], `读取失败：`);
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    fail([`${path} 不是合法的 JSON：${error.message}`], `读取失败：`);
  }
}

/** 读 JSON 文件；不存在时返回 fallback（可选文件用） */
export function readJsonOr(path, fallback) {
  return existsSync(path) ? readJson(path) : fallback;
}

const fixed = (v, digits) => (Number.isFinite(v) ? v.toFixed(digits) : "—");
export { fixed };
export const money = (v, digits = 0) =>
  Number.isFinite(v) ? Number(v.toFixed(digits)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }) : "—";
export const pct = (v, digits = 1) => (Number.isFinite(v) ? `${(v * 100).toFixed(digits)}%` : "—");
export const int = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString("en-US") : "—");

/** 单位换算后的显示值，例如 0.32 m 写成 32 cm */
export const smartLength = (metres, digits = 2) => {
  if (!Number.isFinite(metres)) return "—";
  return Math.abs(metres) < 1 ? `${(metres * 100).toFixed(digits)} cm` : `${metres.toFixed(digits)} m`;
};

export function table(head, rows) {
  const cell = (c) => String(c ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
  return [`| ${head.map(cell).join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}

export function today() {
  return stamp().slice(0, 10);
}

/** 本地时间戳：YYYY-MM-DD HH:mm */
export function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 写文本文件，目录不存在时一并建好；统一用 LF 换行 */
export function writeText(path, text) {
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

/** 日期差：b 减 a 的整天数 */
export function daysBetween(a, b) {
  const ms = new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`);
  return Math.round(ms / 86400000);
}
