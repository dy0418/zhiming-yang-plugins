// 三个脚本共用的小工具：命令行参数、读写文件、日期、输出。零依赖，需要 Node.js 18 及以上。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve, join } from "node:path";

// 只当开关用、不取值的参数。开关后面跟的内容一律当成位置参数，不能被开关“吃掉”——
// 否则 `--json "数学:88/120"` 会把分数当成 --json 的值，那一科就丢了。
const SWITCHES = new Set(["json", "help", "replace", "md"]);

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

export function writeText(path, text) {
  const p = resolve(path);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  return p;
}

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

export const WEEKDAY_CN = ["日", "一", "二", "三", "四", "五", "六"];
export const DAY_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

/** 周一到周六：n；周日（getDay() 为 0）：7。返回 1–7。 */
export const mondayIndex = (d) => (d.getDay() === 0 ? 7 : d.getDay());

// ---------- 输出 ----------

export const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;
export const r1 = (x) => Math.round(x * 10) / 10;
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

const cell = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");

/** 生成 Markdown 表格；没有数据行时给一句提示，避免只输出一个表头。 */
export function mdTable(headers, rows, empty = "（无数据）") {
  if (!rows.length) return empty;
  const head = "| " + headers.map(cell).join(" | ") + " |";
  const sep = "| " + headers.map(() => "---").join(" | ") + " |";
  return [head, sep, ...rows.map((r) => "| " + r.map(cell).join(" | ") + " |")].join("\n");
}

/** 压掉多余空白并截断到 n 个字，超出的用省略号结尾。 */
export function trunc(s, n) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

/** HH:MM → 当天第几分钟；格式不对返回 null。 */
export function parseHm(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? "").trim());
  if (!m) return null;
  const h = +m[1];
  const min = +m[2];
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

// ---------- 工作区 ----------

export const workspaceDir = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();

/** 学业档案目录：默认是工作区下的 study-tutor/，可以用 --dir 改。 */
export const tutorDir = (args) => resolve(args.dir ? String(args.dir) : join(workspaceDir(), "study-tutor"));

/** 学生代号：只用 ASCII 字母、数字、-、_，既是目录名，也避免把真实姓名写进文件。不给时用 default。 */
export function studentSlug(args) {
  const slug = String(args.student || "default").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(slug)) {
    die("--student 请用 ASCII 字母、数字、-、_ 组成的代号（不超过 32 个字符），例如 xiaoming；不要用真实姓名。");
  }
  return slug;
}

export const studentDir = (args) => join(tutorDir(args), studentSlug(args));
