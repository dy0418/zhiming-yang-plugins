// 几个脚本共用的小工具：命令行参数、读写文件、日期、输出、数据文件定位。零依赖，需要 Node.js 18 及以上。
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

// 只当开关用、不取值的参数。开关后面跟的内容一律当成位置参数，不能被开关“吃掉”。
const SWITCHES = new Set(["json", "help"]);

/**
 * 解析命令行参数。
 *   --key value   --key=value   开关 --flag（值是 true）
 *   开关（SWITCHES 里的那些）后面不取值；其余 --key 会把紧跟的一个非 -- 开头的内容当成值。
 *   同一个 --key 给多次会收成数组；子命令和位置参数按顺序放进 `_`。
 */
export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  const push = (k, v) => {
    if (k in out) out[k] = [].concat(out[k], v);
    else out[k] = v;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) push(a.slice(2, eq), a.slice(eq + 1));
      else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (!SWITCHES.has(key) && next !== undefined && !next.startsWith("--")) {
          push(key, next);
          i += 1;
        } else out[key] = true;
      }
    } else if (a === "-h") out.help = true;
    else out._.push(a);
  }
  return out;
}

export function die(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

export function readText(path) {
  if (!existsSync(path)) die(`找不到文件：${path}`);
  return readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

export function readJson(path) {
  try {
    return JSON.parse(readText(path));
  } catch (e) {
    return die(`文件不是合法的 JSON：${path}（${e.message}）`);
  }
}

export const pad = (n) => String(n).padStart(2, "0");

export function fmtDate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const today = () => fmtDate(new Date());

export const r1 = (x) => Math.round(x * 10) / 10;
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;

const cell = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");

/** 生成 Markdown 表格；没有数据行时给一句提示，避免只输出一个表头。 */
export function mdTable(headers, rows, empty = "（无数据）") {
  if (!rows.length) return empty;
  const line = (cells) => "| " + cells.map(cell).join(" | ") + " |";
  const rule = "|" + headers.map(() => " --- ").join("|") + "|";
  return [line(headers), rule, ...rows.map(line)].join("\n");
}

/** 把命令行里带引号的数字取成有限数；不是数字就报错。 */
export function num(value, label, { min = -Infinity, max = Infinity, fallback } = {}) {
  if (value === undefined || value === true) {
    if (fallback !== undefined) return fallback;
    die(`缺少 ${label}`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) die(`${label} 要在 ${min} 到 ${max} 之间，收到的是：${value}`);
  return n;
}

// ---------- 数据文件 ----------

/** 本技能目录：scripts/lib 的上两级。 */
export const skillDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const dataFile = (name) => join(skillDir, "data", name);

const cache = new Map();
/** 读技能自带的数据文件并缓存。 */
export function loadData(name) {
  if (!cache.has(name)) cache.set(name, readJson(dataFile(name)));
  return cache.get(name);
}

/** 文件名用的 ASCII 短名：只保留字母数字，其余压成一个连字符；全空时用 fallback。 */
export function slug(text, fallback = "report") {
  const s = String(text ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || fallback;
}

export const workspaceDir = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();

/** 报告目录：默认是工作区下的 kaoyan-baokao/，可以用 --dir 改。 */
export const reportDir = (args) => resolve(args.dir ? String(args.dir) : join(workspaceDir(), "kaoyan-baokao"));
