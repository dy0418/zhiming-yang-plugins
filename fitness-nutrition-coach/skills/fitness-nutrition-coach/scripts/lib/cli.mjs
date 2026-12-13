// 几个脚本共用的小工具：命令行参数、读写文件、日期、输出。零依赖，需要 Node.js 18 及以上。

import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve, join } from "node:path";

// 只当开关用、不取值的参数。开关后面跟的内容一律当成位置参数，不能被开关“吃掉”。
const SWITCHES = new Set(["json", "help", "travel", "landscape", "no-header", "header", "save", "force", "quiet"]);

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

/** 往 JSONL 文件追加一行；目录不存在就建。 */
export function appendJsonl(path, obj) {
  const p = resolve(path);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify(obj) + "\n");
  return p;
}

/** 逐行读 JSONL，跳过空行；坏行收集到返回值的 bad 里，不让一行坏数据毁掉整次统计。 */
export function readJsonl(path) {
  if (!existsSync(path)) return { rows: [], bad: [] };
  const rows = [];
  const bad = [];
  readText(path).split("\n").forEach((line, i) => {
    const t = line.trim();
    if (!t) return;
    try {
      rows.push(JSON.parse(t));
    } catch {
      bad.push(i + 1);
    }
  });
  return { rows, bad };
}

/**
 * 按 keyField 去重写入 JSONL：已有同一键值的行就替换，没有就追加；最后按键值排序。
 * 日期相同但内容不同的两条记录，后写的覆盖先写的（重新打卡就是改当天数据）。
 */
export function upsertJsonl(path, obj, keyField = "date") {
  const { rows } = readJsonl(path);
  const others = rows.filter((r) => r[keyField] !== obj[keyField]);
  const all = [...others, obj].sort((a, b) => String(a[keyField]).localeCompare(String(b[keyField])));
  const p = resolve(path);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, all.map((r) => JSON.stringify(r)).join("\n") + "\n");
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

/** 所在周的周一（一天按周一算）。 */
export function startOfWeek(d) {
  const w = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const off = (w.getDay() + 6) % 7;
  return addDays(w, -off);
}

export const WEEKDAY_CN = ["日", "一", "二", "三", "四", "五", "六"];

// ---------- 数字与输出 ----------

export const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;
export const r0 = (x) => Math.round(x);
export const r1 = (x) => Math.round(x * 10) / 10;
export const r2 = (x) => Math.round(x * 100) / 100;
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

const cell = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");

/** 生成 Markdown 表格；没有数据行时给一句提示，避免只输出一个表头。竖线一律用字符串拼接。
 *  单元格不够的行用空格补齐，让每行的格数和表头一样多（Word 里格数不齐的行看起来像合并了单元格）。 */
export function mdTable(headers, rows, empty = "（无数据）") {
  if (!rows.length) return empty;
  const pad = (r) => {
    const c = [...r];
    while (c.length < headers.length) c.push("");
    return c;
  };
  const head = "| " + headers.map(cell).join(" | ") + " |";
  const rule = "|" + headers.map(() => " --- ").join("|") + "|";
  return [head, rule, ...rows.map((r) => "| " + pad(r).map(cell).join(" | ") + " |")].join("\n");
}

/** 把命令行里的数字取成有限数；不是数字或越界就报错。 */
export function num(value, label, { min = -Infinity, max = Infinity, fallback } = {}) {
  if (value === undefined || value === true) {
    if (fallback !== undefined) return fallback;
    die(`缺少 ${label}`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) die(`${label} 要在 ${min} 到 ${max} 之间，收到的是：${value}`);
  return n;
}

/** 性别参数：男 / male / m / 1 归一成 male；女 / female / f / 2 归一成 female。 */
export function normSex(value) {
  const s = String(value ?? "").trim().toLowerCase();
  if (["男", "男性", "male", "m", "man", "1"].includes(s)) return "male";
  if (["女", "女性", "female", "f", "woman", "2"].includes(s)) return "female";
  return die(`性别要填 male（男）或 female（女），收到的是：${value}`);
}

export const SEX_CN = { male: "男", female: "女" };

// ---------- 工作区 ----------

export const workspaceDir = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();

/** 教练档案目录：默认是工作区下的 fitness-coach/，可以用 --dir 改。 */
export const coachDir = (args) => resolve(args.dir ? String(args.dir) : join(workspaceDir(), "fitness-coach"));

/** 当前方案文件 <档案目录>/targets.json：个人信息、营养目标、训练安排和历次调整。没有就给一个空壳。 */
export function readTargets(dir) {
  const p = join(dir, "targets.json");
  return existsSync(p) ? readJson(p) : { version: 1, history: [] };
}

/** 写回 targets.json：自动盖更新日期；history 里记一条改了什么。 */
export function saveTargets(dir, data, entry) {
  data.version = data.version || 1;
  data.updated = today();
  if (!Array.isArray(data.history)) data.history = [];
  if (entry) data.history.push({ date: entry.date || today(), ...entry });
  return writeText(join(dir, "targets.json"), JSON.stringify(data, null, 2) + "\n");
}

/** 最小二乘法求斜率（y 随 x 的变化率）；点数不足两个或 x 没有变化时返回 null。 */
export function slope(points) {
  const n = points.length;
  if (n < 2) return null;
  const mx = mean(points.map((p) => p[0]));
  const my = mean(points.map((p) => p[1]));
  let sxy = 0;
  let sxx = 0;
  for (const [x, y] of points) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) * (x - mx);
  }
  return sxx === 0 ? null : sxy / sxx;
}
