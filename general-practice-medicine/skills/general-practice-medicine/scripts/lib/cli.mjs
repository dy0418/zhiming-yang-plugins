// 几个脚本共用的小工具：命令行参数、报错与退出码、数值校验、日期、工作区目录。零依赖，需要 Node.js 18 及以上。
import { join, resolve } from "node:path";

// 只当开关用、不取值的参数。开关后面跟的内容一律当成位置参数，不能被开关“吃掉”——
// 否则 `--json 1 2 0` 会把第一个答案当成 --json 的值，那道题就被当成没答。
const SWITCHES = new Set(["json", "help", "no-cache", "blocks", "landscape", "no-header", "header", "md", "force", "pregnant", "list", "raw"]);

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
  for (let i = 0; i < argv.length; i++) {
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
          i++;
        } else out[key] = true;
      }
    } else if (a === "-h") out.help = true;
    else out._.push(a);
  }
  return out;
}

// 退出码：0 成功；1 用法或输入错误；2 网络故障；3 没有找到。
export class Fail extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export const fail = (message, code = 1) => {
  throw new Fail(message, code);
};

/** 把命令行里的数字取成有限数；不是数字或超出范围就报错。 */
export function num(value, label, { min = -Infinity, max = Infinity, fallback, integer = false } = {}) {
  if (value === undefined || value === true) {
    if (fallback !== undefined) return fallback;
    fail(`缺少 ${label}`);
  }
  const text = String(value).trim();
  const n = Number(text);
  if (text === "" || !Number.isFinite(n) || n < min || n > max) {
    fail(`${label} 要在 ${min} 到 ${max} 之间，收到的是：${text === "" ? "（空）" : text}`);
  }
  if (integer && !Number.isInteger(n)) fail(`${label} 要是整数，收到的是：${text}`);
  return n;
}

/** 取枚举参数的值；不认识就报错并列出可选值。 */
export function oneOf(value, label, allowed, fallback) {
  const given = value === undefined || value === true ? fallback : String(value).trim().toLowerCase();
  if (given === undefined) fail(`缺少 ${label}，可选：${allowed.join("、")}`);
  if (!allowed.includes(given)) fail(`无法识别的${label}「${value}」，可选：${allowed.join("、")}`);
  return given;
}

/** 性别统一成 m、f。不是必填项而没给时返回 null。 */
export function parseSex(value, label = "性别", { required = true } = {}) {
  const v = String(value ?? "").trim().toLowerCase();
  if (["m", "male", "man", "男", "男性"].includes(v)) return "m";
  if (["f", "female", "woman", "女", "女性"].includes(v)) return "f";
  if (!required && ["", "u", "unknown", "不详"].includes(v)) return null;
  fail(required ? `缺少 ${label}，请用 --sex m 或 --sex f（男 m，女 f）` : `无法识别的${label}「${value}」，请用 m 或 f`);
}

// ---------- 事实的核对状态 ----------
// 脚本里每个阈值、公式和分档都带一个状态，输出时原样带出来，写进成稿时不能去掉：
//   〔核〕 编写时（2026-12-13）用 lookup-evidence.mjs 在原始文献的摘要或全文里读到过；
//   〔转〕 只来自通行的指南或二手来源，编写时没有读到原文，使用前要核对。
export const TAG = { verified: "〔核〕", relayed: "〔转〕" };

// ---------- 日期（都按本地时间，不经过 UTC，避免跨时区差一天） ----------

const pad = (n) => String(n).padStart(2, "0");

export function fmtDate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const today = () => fmtDate(new Date());

/** 只认 YYYY-MM-DD（月、日可以不补零）；非法日期返回 null。 */
export function parseDate(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(s ?? "").trim());
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
}

export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

export const diffDays = (a, b) =>
  Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);

// ---------- 输出 ----------

export const r1 = (x) => Math.round(x * 10) / 10;
export const r2 = (x) => Math.round(x * 100) / 100;
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

const cell = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");

/** 生成 Markdown 表格；没有数据行时给一句提示，避免只输出一个表头。 */
export function mdTable(headers, rows, empty = "（无数据）") {
  if (!rows.length) return empty;
  return [`| ${headers.map(cell).join(" | ")} |`, `|${headers.map(() => " --- ").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}

// ---------- 工作区 ----------

/** 工作区目录：取 CLAUDE_PROJECT_DIR，没有才用当前目录。 */
export const workspaceDir = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();

/** 成稿目录：默认是工作区下的 gp-medicine/，可以用 --dir 改。 */
export const healthDir = (args) => resolve(args.dir ? String(args.dir) : join(workspaceDir(), "gp-medicine"));
