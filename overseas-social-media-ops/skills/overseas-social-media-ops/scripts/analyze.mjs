// 内容表现分析：读取平台后台导出的表格（CSV / XLSX），算出每条内容的派生指标、分位、分组对比和诊断信号。
// 用法：node analyze.mjs <导出的 csv 或 xlsx> [--platform youtube] [--map views=观看次数] [--out 输出前缀] [--xlsx] [--json]
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fail, fixed, flags, int, pct, table, today, writeText } from "./lib/cli.mjs";
import { readTable } from "./lib/tabular.mjs";
import { Workbook, colName, makeStyles } from "./lib/xlsx.mjs";

const USAGE = "用法：node analyze.mjs <导出的 csv 或 xlsx> [--platform youtube] [--sheet 表名] [--map 字段=列名] [--out 输出前缀] [--xlsx] [--json] [--min-group 3] [--top 30]";

// 字段 → 各平台后台常见列名（英文、中文）。对不上时用 --map 字段=列名 手动指定。
const FIELDS = {
  platform: ["platform", "平台"],
  title: ["title", "video", "video title", "name", "post", "标题", "视频", "视频标题", "帖子"],
  url: ["url", "link", "video url", "permalink", "链接", "视频链接", "网址"],
  published: ["published", "publish time", "video publish time", "post time", "date", "发布时间", "发布日期", "日期"],
  pillar: ["pillar", "topic", "category", "series", "内容支柱", "主题", "分类", "系列", "栏目"],
  format: ["format", "video type", "类型", "形式", "内容形式"],
  duration_s: ["duration", "duration(s)", "duration (s)", "duration (seconds)", "video duration", "时长", "视频时长", "视频长度"],
  avg_view_s: ["avg view duration", "average view duration", "average view time", "avg view time", "average time watched", "平均观看时长", "平均观看时长(秒)"],
  watch_time_h: ["watch time (hours)", "watch time (hrs)", "watch time", "watch hours", "观看时长(小时)", "总观看时长(小时)", "观看时间(小时)"],
  views: ["views", "view count", "total views", "video views", "views (total)", "play count", "plays", "观看次数", "播放量", "播放次数", "总观看次数", "观看量", "视频观看量"],
  likes: ["likes", "like count", "total likes", "点赞", "点赞数", "总点赞数", "点赞量"],
  comments: ["comments", "comment count", "total comments", "评论", "评论数", "总评论数", "评论量"],
  shares: ["shares", "share count", "total shares", "分享", "分享数", "总分享数", "分享量", "转发", "转发量"],
  saves: ["saves", "saved", "favorites", "favourites", "bookmarks", "collects", "收藏", "收藏数", "收藏量"],
  subs_gained: ["subscribers", "subs", "subs gained", "subscribers gained", "new subscribers", "new followers", "follower change", "net follower growth", "订阅", "订阅数", "涨粉", "涨粉数", "新增粉丝", "新增订阅"],
  impressions: ["impressions", "曝光次数", "曝光量", "曝光"],
  ctr: ["impression click-through rate", "impression ctr", "click-through rate", "ctr", "点击率", "曝光点击率"],
  revenue: ["revenue", "your revenue", "estimated revenue", "收益", "收入", "预估收益"],
};

const METRICS = [
  ["views", "观看次数", "int"],
  ["avg_view_s", "平均观看时长（秒）", "sec"],
  ["retention", "留存率 = 平均观看时长 ÷ 视频时长", "pct"],
  ["watch_time_h", "观看时长（小时）", "num1"],
  ["er", "互动率 = (点赞 + 评论 + 分享) ÷ 观看", "pct2"],
  ["share_rate", "分享率 = 分享 ÷ 观看", "pct2"],
  ["comment_rate", "评论率 = 评论 ÷ 观看", "pct2"],
  ["save_rate", "收藏率 = 收藏 ÷ 观看", "pct2"],
  ["subs_gained", "新增订阅（条）", "int"],
  ["sub_conv", "关注转化率 = 新增订阅 ÷ 观看", "pct2"],
  ["impressions", "曝光次数", "int"],
  ["ctr", "曝光点击率", "pct2"],
  ["revenue", "收益", "money"],
  ["rpm", "RPM = 收益 ÷ 观看 × 1000", "money"],
];
const SUMMED = new Set(["views", "watch_time_h", "subs_gained", "impressions", "revenue"]);

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const NOTES = [];
const norm = (h) => String(h).toLowerCase().replace(/（/g, "(").replace(/）/g, ")").replace(/\s+/g, " ").trim();
const squash = (h) => norm(h).replace(/[\s.]+/g, "");
const SYN = new Map();
for (const [field, names] of Object.entries(FIELDS)) {
  for (const name of [field, ...names]) if (!SYN.has(squash(name))) SYN.set(squash(name), field);
}

/** 把表头对应到字段：先用手动指定的 --map，再按常见列名自动识别 */
function mapHeaders(headers, explicit) {
  const mapping = {};
  const used = new Set();
  const claim = (field, header) => {
    if (!(field in FIELDS) || used.has(header)) return;
    if (mapping[field]) {
      NOTES.push(`列「${header}」和「${mapping[field]}」都对应字段 ${field}，用了「${mapping[field]}」`);
      return;
    }
    mapping[field] = header;
    used.add(header);
  };
  for (const pair of explicit) {
    const eq = pair.indexOf("=");
    if (eq < 0) fail([`--map 要写成 字段=列名，收到的是 ${pair}`, USAGE]);
    const field = pair.slice(0, eq).trim();
    const header = pair.slice(eq + 1).trim();
    if (!(field in FIELDS)) fail([`不认识的字段「${field}」。可用字段：${Object.keys(FIELDS).join("、")}`]);
    const actual = headers.find((h) => h === header || norm(h) === norm(header));
    if (!actual) fail([`表里找不到列「${header}」。表头有：${headers.join("、")}`]);
    claim(field, actual);
  }
  for (const pass of [norm, squash]) {
    for (const header of headers) if (!used.has(header)) claim(SYN.get(pass(header)), header);
  }
  return { mapping, unmapped: headers.filter((h) => !used.has(h)) };
}

function toNumber(raw, { rate = false } = {}) {
  if (raw === "" || raw === null || raw === undefined) return undefined;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === "boolean") return raw ? 1 : 0;
  let s = String(raw).trim();
  if (/^(—|--|-|n\/a|na|null|none|\?)$/i.test(s)) return undefined;
  const isPercent = /%\s*$/.test(s);
  let scale = 1;
  const suffix = s.match(/(\d)\s*([kmb])$/i);
  if (suffix) {
    scale = { k: 1e3, m: 1e6, b: 1e9 }[suffix[2].toLowerCase()];
    s = s.slice(0, suffix.index + 1);
  }
  s = s.replace(/[,\s]/g, "").replace(/%$/, "");
  // 欧洲写法 1.234,56
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  let n = Number(s);
  if (!Number.isFinite(n)) return undefined;
  n *= scale;
  if ((isPercent || rate) && Math.abs(n) > 1) n /= 100;
  if ((isPercent || rate) && n > 1) return undefined;
  return n;
}

/** 0:45、12:05、1:02:03 或纯秒数 → 秒 */
function toSeconds(raw) {
  if (raw === "" || raw === null || raw === undefined) return undefined;
  const n = toNumber(raw);
  if (n !== undefined && !/:/.test(String(raw))) return n;
  const m = String(raw).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  return m ? (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] : undefined;
}

function makeDateParser(order) {
  let warned = false;
  return (raw) => {
    if (raw === "" || raw === null || raw === undefined) return null;
    if (typeof raw === "number") {
      // xlsx 里的日期是天数序列号，从 1899-12-30 起算
      return raw > 20000 && raw < 80000 ? new Date(Math.round((raw - 25569) * 86400000)) : null;
    }
    const s = String(raw).trim();
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) {
      const a = +m[1];
      const b = +m[2];
      if (a > 12 && b <= 12) return new Date(Date.UTC(+m[3], b - 1, a));
      if (b > 12 && a <= 12) return new Date(Date.UTC(+m[3], a - 1, b));
      if (a !== b && !warned) {
        warned = true;
        NOTES.push(`「${s}」这类日期日和月分不清，已按${order === "dmy" ? "日/月/年" : "月/日/年"}理解，不对就用 --date-format dmy 或 mdy`);
      }
      return order === "dmy" ? new Date(Date.UTC(+m[3], b - 1, a)) : new Date(Date.UTC(+m[3], a - 1, b));
    }
    const parsed = new Date(s);
    return Number.isNaN(parsed.getTime()) ? null : new Date(Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()));
  };
}
const iso = (d) => (d ? d.toISOString().slice(0, 10) : "—");

function normalizeFormat(raw, duration) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (/short|reel|短视频/.test(s)) return "short";
  if (/long|长视频|中视频/.test(s)) return "long";
  if (/carousel|album|图文|图集|相册|轮播/.test(s)) return "carousel";
  if (/image|photo|图片|单图/.test(s)) return "image";
  if (/live|直播/.test(s)) return "live";
  if (/stor|故事/.test(s)) return "story";
  if (/text|文字/.test(s)) return "text";
  if (s) return s;
  // 没标注形式时按时长推断：3 分钟以内算短视频
  if (duration !== undefined) return duration <= 180 ? "short" : "long";
  return "";
}
const FORMAT_LABEL = { short: "短视频", long: "长视频", carousel: "图文", image: "图片", live: "直播", story: "故事", text: "文字" };
const formatLabel = (post) => FORMAT_LABEL[post.format] || post.format || "未标注";

const quantile = (sorted, q) => {
  const n = sorted.length;
  if (!n) return NaN;
  if (n === 1) return sorted[0];
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  return sorted[lo] + (sorted[Math.ceil(pos)] - sorted[lo]) * (pos - lo);
};
const statsOf = (values) => {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return { n: sorted.length, median: quantile(sorted, 0.5), p25: quantile(sorted, 0.25), p75: quantile(sorted, 0.75), sum: sorted.reduce((a, b) => a + b, 0) };
};

// ---------- 命令行 ----------
const args = flags(process.argv.slice(2), {
  usage: USAGE,
  value: ["platform", "sheet", "out", "min-group", "min-signals", "ctr-floor", "ret-floor", "conv-floor", "top", "date-format", "currency"],
  bool: ["xlsx", "json"],
  repeated: ["map"],
});
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const [file] = args.positionals;
if (!file) fail(["缺少数据文件。", USAGE]);

const optNum = (key, fallback, { min = 0, max = Infinity } = {}) => {
  const raw = args.value[key];
  if (raw === "" || raw === undefined) return fallback;
  const n = Number(String(raw).replace(/%$/, "")) / (String(raw).includes("%") ? 100 : 1);
  if (!Number.isFinite(n) || n < min || n > max) fail([`参数 --${key} 的取值「${raw}」无效`]);
  return n;
};
// 诊断阈值都是经验参考值，不是平台标准，可以用参数调整。
const LIMITS = {
  minGroup: optNum("min-group", 3, { min: 2 }),
  minSignals: optNum("min-signals", 8, { min: 4 }),
  ctrFloor: optNum("ctr-floor", 0.04, { max: 1 }),
  retFloor: optNum("ret-floor", 0.3, { max: 1 }),
  convFloor: optNum("conv-floor", 0.01, { max: 1 }),
  top: optNum("top", 30, { min: 5 }),
};
const dateOrder = args.value["date-format"] === "dmy" ? "dmy" : "mdy";
const currency = args.value.currency || "";
const money = (v) => (Number.isFinite(v) ? `${currency}${fixed(v, 2)}` : "—");
const show = (v, kind) =>
  !Number.isFinite(v)
    ? "—"
    : kind === "int"
      ? int(v)
      : kind === "pct"
        ? pct(v)
        : kind === "pct2"
          ? pct(v, 2)
          : kind === "sec"
            ? v.toFixed(1)
            : kind === "num1"
              ? fixed(v, 1)
              : kind === "money"
                ? money(v)
                : fixed(v, 2);

// ---------- 读数 ----------
let source;
try {
  source = readTable(file, { sheet: args.value.sheet || undefined });
} catch (error) {
  fail([error.message], "读取数据失败：");
}
const { mapping, unmapped } = mapHeaders(source.headers, args.repeated.map);
if (!mapping.views) {
  fail([`找不到「观看次数」这一列。表头有：${source.headers.join("、")}`, "用 --map views=列名 指定，可用字段见 scripts-guide.md"], "缺字段：");
}
const parseDate = makeDateParser(dateOrder);
const posts = [];
let skipped = 0;
source.rows.forEach((row, index) => {
  const pick = (field) => (mapping[field] ? row[source.headers.indexOf(mapping[field])] : "");
  const views = toNumber(pick("views"));
  if (views === undefined) {
    skipped += 1;
    return;
  }
  const duration = toSeconds(pick("duration_s"));
  const avg = toSeconds(pick("avg_view_s"));
  const likes = toNumber(pick("likes"));
  const comments = toNumber(pick("comments"));
  const shares = toNumber(pick("shares"));
  const saves = toNumber(pick("saves"));
  const subs = toNumber(pick("subs_gained"));
  const revenue = toNumber(pick("revenue"));
  const post = {
    n: index + 2,
    platform: String(pick("platform") || args.value.platform || "").trim() || "未指定",
    title: String(pick("title") || "").trim() || `第 ${index + 2} 行`,
    url: String(pick("url") || "").trim(),
    published: parseDate(pick("published")),
    pillar: String(pick("pillar") || "").trim() || "未标注",
    format: normalizeFormat(pick("format"), duration),
    duration_s: duration,
    views,
    avg_view_s: avg,
    likes,
    comments,
    shares,
    saves,
    subs_gained: subs,
    impressions: toNumber(pick("impressions")),
    ctr: toNumber(pick("ctr"), { rate: true }),
    watch_time_h: toNumber(pick("watch_time_h")),
    revenue,
  };
  if (views > 0) {
    if (avg !== undefined && duration) post.retention = Math.min(1.5, avg / duration);
    // 互动率至少要有点赞和评论两列才计算，分享列有就计入
    if (likes !== undefined && comments !== undefined) post.er = (likes + comments + (shares ?? 0)) / views;
    if (shares !== undefined) post.share_rate = shares / views;
    if (comments !== undefined) post.comment_rate = comments / views;
    if (saves !== undefined) post.save_rate = saves / views;
    if (subs !== undefined) post.sub_conv = subs / views;
    if (revenue !== undefined) post.rpm = (revenue / views) * 1000;
  }
  posts.push(post);
});
if (!posts.length) fail(["没有一行能读到观看次数。检查 --map views=列名 是否指对了列。"]);
const n = posts.length;
if (skipped) NOTES.push(`有 ${skipped} 行没有观看次数，已跳过`);
if (!mapping.format && !mapping.duration_s) NOTES.push("数据里没有「形式」和「时长」列：短视频和长视频没有分开对比，留存率也算不了。可以在表格里加一列 format（填 short / long）或 duration（秒）再跑");
const ER_LABEL = `互动率 = (点赞 + 评论${mapping.shares ? " + 分享" : ""}) ÷ 观看`;
if (!mapping.likes || !mapping.comments) NOTES.push("数据里缺点赞或评论列：互动率算不出来");
else if (!mapping.shares) NOTES.push("数据里没有分享列：互动率按 点赞 + 评论 计算，数值会比三列齐全时低一些");
if (n < LIMITS.minSignals) NOTES.push(`样本只有 ${n} 条，分位和分组对比还不稳定`);

// ---------- 统计 ----------
const ranked = [...posts].sort((a, b) => b.views - a.views);
const viewsStats = statsOf(posts.map((p) => p.views));
if (n >= 4) {
  // 「高」「低」是相对这批内容自身的 P75 和 P25
  for (const post of posts) {
    post.flag = post.views >= viewsStats.p75 && post.views > viewsStats.median ? "高" : post.views <= viewsStats.p25 && post.views < viewsStats.median ? "低" : "";
  }
}
const summary = METRICS.map(([key, label, kind]) => ({ key, label: key === "er" ? ER_LABEL : label, kind, ...statsOf(posts.map((p) => p[key])) })).filter((m) => m.n > 0);
const med = (key) => summary.find((m) => m.key === key)?.median;
const count = (key) => summary.find((m) => m.key === key)?.n ?? 0;
const totalViews = posts.reduce((a, p) => a + p.views, 0);
const dated = posts.filter((p) => p.published);

// 分组对比：条数太少的分组不参与，避免一两条内容带偏结论
const groups = [];
const groupOf = (list) => ({
  n: list.length,
  views: statsOf(list.map((p) => p.views)).median,
  er: statsOf(list.map((p) => p.er)).median,
  subConv: statsOf(list.map((p) => p.sub_conv)).median,
  retention: statsOf(list.map((p) => p.retention)).median,
  share: totalViews > 0 ? list.reduce((a, p) => a + p.views, 0) / totalViews : NaN,
});
const compare = (key, label, nameOf, { pool = posts, weekday = false } = {}) => {
  const buckets = new Map();
  for (const post of pool) {
    const name = nameOf(post);
    if (!buckets.has(name)) buckets.set(name, []);
    buckets.get(name).push(post);
  }
  const rows = [...buckets].map(([name, list]) => ({ name, ...groupOf(list) })).filter((g) => g.n >= LIMITS.minGroup);
  if (rows.length < 2) return;
  const mondayFirst = (name) => (WEEKDAYS.indexOf(name) + 6) % 7;
  rows.sort(weekday ? (a, b) => mondayFirst(a.name) - mondayFirst(b.name) : (a, b) => b.views - a.views);
  groups.push({ key, label, rows, dropped: buckets.size - rows.length });
};
compare("platform", "按平台", (p) => p.platform);
compare("format", "按形式", formatLabel);
compare("pillar", "按内容支柱", (p) => p.pillar);
compare("weekday", "按发布日（星期）", (p) => WEEKDAYS[p.published.getUTCDay()], { pool: dated, weekday: true });

// 趋势：按发布时间排序后，比较前后两半
let trend = null;
if (dated.length >= LIMITS.minSignals) {
  const sorted = [...dated].sort((a, b) => a.published - b.published);
  const half = Math.floor(sorted.length / 2);
  const before = statsOf(sorted.slice(0, half).map((p) => p.views)).median;
  const after = statsOf(sorted.slice(half).map((p) => p.views)).median;
  const change = before > 0 ? (after - before) / before : NaN;
  trend = {
    before,
    after,
    change,
    direction: !Number.isFinite(change) ? "unknown" : change <= -0.3 ? "down" : change >= 0.3 ? "up" : "flat",
    gapDays: statsOf(sorted.slice(1).map((p, i) => Math.round((p.published - sorted[i].published) / 86400000))).median,
    first: iso(sorted[0].published),
    last: iso(sorted[sorted.length - 1].published),
    count: sorted.length,
  };
}

// ---------- 诊断信号 ----------
const signals = [];
const add = (level, name, evidence, next) => signals.push({ level, name, evidence, next });
const topK = Math.max(1, Math.ceil(n * 0.2));
const topShare = totalViews > 0 ? ranked.slice(0, topK).reduce((a, p) => a + p.views, 0) / totalViews : NaN;
const longPosts = posts.filter((p) => (mapping.format || mapping.duration_s ? p.format !== "short" : true) && Number.isFinite(p.retention));
const longRetention = statsOf(longPosts.map((p) => p.retention));
const formatGroups = groups.find((g) => g.key === "format")?.rows ?? [];
const shortGroup = formatGroups.find((g) => g.name === "短视频");
const longGroup = formatGroups.find((g) => g.name === "长视频");

if (n < LIMITS.minSignals) add("参考", "样本还少", `只有 ${n} 条内容，分位和分组对比不稳定`, "先照常更新，攒到 15 条以上再下结论；眼下只看哪几条明显高于其余");
if (longRetention.n >= 4 && longRetention.median < LIMITS.retFloor)
  add("关注", "留存偏低", `长视频留存率中位 ${pct(longRetention.median)}（${longRetention.n} 条），低于经验参考值 ${pct(LIMITS.retFloor)}`, "先改开头 5–15 秒和节奏，再谈流量；按 08-review.md 的诊断树做留存实验");
if (count("ctr") >= 4 && med("ctr") < LIMITS.ctrFloor && (count("impressions") === 0 || med("impressions") >= 1000))
  add("关注", "点击率偏低", `曝光点击率中位 ${pct(med("ctr"), 2)}（${count("ctr")} 条），低于经验参考值 ${pct(LIMITS.ctrFloor)}`, "问题在标题和封面：同一选题做两三版包装对照，缩略图只留一个信息");
if (count("sub_conv") >= LIMITS.minSignals && med("sub_conv") < LIMITS.convFloor)
  add("参考", "关注转化偏低", `关注转化率中位 ${pct(med("sub_conv"), 2)}，低于经验参考值 ${pct(LIMITS.convFloor)}`, "加固定片尾、把内容做成系列、主页简介和内容对齐，见 06-distribution.md");
const okParts = [
  longRetention.n && longRetention.median >= LIMITS.retFloor ? `留存 ${pct(longRetention.median)}` : "",
  count("sub_conv") && med("sub_conv") >= LIMITS.convFloor ? `关注转化 ${pct(med("sub_conv"), 2)}` : "",
].filter(Boolean);
if (n >= LIMITS.minSignals && okParts.length)
  add("参考", "内容指标在线", `${okParts.join("、")} 达到经验参考值，观看中位 ${int(med("views"))}`, "先别急着改内容，把精力放到选题需求和包装上，见 04-content-plan.md");
if (n >= 4 && topShare >= 0.7)
  add("参考", "流量集中", `观看量的 ${pct(topShare)} 来自表现最好的 ${topK} 条`, `把这 ${topK} 条的共同点（选题、开头、形式）写出来，照着再做 5 条，而不是平均用力`);
if (shortGroup && longGroup)
  add("参考", "短视频与长视频分工不同", `短视频观看中位 ${int(shortGroup.views)}、关注转化 ${pct(shortGroup.subConv, 2)}；长视频观看中位 ${int(longGroup.views)}、关注转化 ${pct(longGroup.subConv, 2)}`, "短视频负责触达，长视频负责转化和搜索长尾，两类内容的考核指标要分开定");
if (trend) {
  const word = { down: "下滑", up: "上升", flat: "平稳", unknown: "无法比较" }[trend.direction];
  const change = Number.isFinite(trend.change) ? `${trend.change >= 0 ? "+" : ""}${pct(trend.change)}` : "—";
  add(
    trend.direction === "down" ? "关注" : "参考",
    `趋势${word}`,
    `${trend.first} 至 ${trend.last} 共 ${trend.count} 条：前一半观看中位 ${int(trend.before)}，后一半 ${int(trend.after)}，变化 ${change}`,
    trend.direction === "down" ? "先排查是选题、包装还是更新频率变了，一次只改一个变量" : "记下这段做对了什么，保持节奏",
  );
  if (Number.isFinite(trend.gapDays) && trend.gapDays > 7)
    add("参考", "更新间隔偏长", `相邻两次发布的中位间隔 ${trend.gapDays} 天`, "冷启动期和增长期通常需要更高频率，先看产能再定频率，见 04-content-plan.md");
}
if (!signals.some((s) => s.level === "关注")) add("正常", "没有触发关注项", "各项指标都在经验参考值之上", "继续当前节奏，下一步看分组对比找放大机会");

// ---------- Markdown ----------
const LEVEL_NOTE = { 关注: "需要处理", 参考: "供判断参考", 正常: "" };
const lines = [];
lines.push("# 内容表现分析（脚本生成）", "");
lines.push(`- 数据来源：${file}${source.sheetName ? `（工作表「${source.sheetName}」）` : ""}`);
lines.push(`- 内容条数：${n}${skipped ? `（另有 ${skipped} 行没有观看次数，已跳过）` : ""}；平台：${[...new Set(posts.map((p) => p.platform))].join("、")}`);
lines.push(`- 生成日期：${today()}`);
lines.push("- 口径：统计用中位数，播放分布右偏，平均数会被少数爆款拉高；阈值是经验参考值，不是平台标准。", "");
lines.push("## 一、指标汇总", "");
lines.push(
  table(
    ["指标", "有数据的条数", "中位数", "P25", "P75", "合计"],
    summary.map((m) => [m.label, m.n, show(m.median, m.kind), show(m.p25, m.kind), show(m.p75, m.kind), SUMMED.has(m.key) ? show(m.sum, m.kind) : "—"]),
  ),
  "",
);
const describe = (p) => `${p.title}（${formatLabel(p)}，${p.pillar}）— ${int(p.views)} 次观看${Number.isFinite(p.sub_conv) ? `，关注转化 ${pct(p.sub_conv, 2)}` : ""}`;
lines.push(`## 二、表现最好和最差的各 ${Math.min(5, n)} 条`, "", "表现最好：", "");
ranked.slice(0, 5).forEach((p, i) => lines.push(`${i + 1}. ${describe(p)}`));
lines.push("", "表现最差：", "");
[...ranked].reverse().slice(0, 5).forEach((p, i) => lines.push(`${i + 1}. ${describe(p)}`));
lines.push("", `## 三、内容明细（按观看次数排序${n > LIMITS.top ? `，只列前 ${LIMITS.top} 条，全部见 xlsx 或 JSON` : ""}）`, "");
lines.push(
  table(
    ["#", "平台", "形式", "支柱", "标题", "发布", "观看", "留存", "互动率", "关注转化", "标记"],
    ranked.slice(0, LIMITS.top).map((p, i) => [
      i + 1,
      p.platform,
      formatLabel(p),
      p.pillar,
      p.title.length > 42 ? `${p.title.slice(0, 42)}…` : p.title,
      iso(p.published),
      int(p.views),
      show(p.retention, "pct"),
      show(p.er, "pct2"),
      show(p.sub_conv, "pct2"),
      p.flag || "",
    ]),
  ),
  "",
);
lines.push("## 四、分组对比", "");
if (!groups.length) lines.push("没有够大的分组可以做对比：给表格加上「内容支柱」或「形式」列，或者条数再多一些。", "");
for (const g of groups) {
  lines.push(`### ${g.label}`, "");
  lines.push(
    table(
      ["分组", "条数", "观看中位数", "互动率中位数", "关注转化中位数", "留存率中位数", "观看占比"],
      g.rows.map((r) => [r.name, r.n, int(r.views), show(r.er, "pct2"), show(r.subConv, "pct2"), show(r.retention, "pct"), pct(r.share)]),
    ),
    "",
  );
  if (g.dropped > 0) lines.push(`另有 ${g.dropped} 个分组因为不足 ${LIMITS.minGroup} 条没有列出。`, "");
}
lines.push("## 五、趋势", "");
if (trend) {
  const word = { down: "下滑", up: "上升", flat: "平稳", unknown: "无法比较" }[trend.direction];
  lines.push(
    `${trend.first} 至 ${trend.last} 共 ${trend.count} 条带日期的内容。前一半观看中位 ${int(trend.before)}，后一半 ${int(trend.after)}，趋势${word}${
      Number.isFinite(trend.change) ? `（${trend.change >= 0 ? "+" : ""}${pct(trend.change)}）` : ""
    }。相邻两次发布的中位间隔 ${Number.isFinite(trend.gapDays) ? `${trend.gapDays} 天` : "—"}。`,
    "",
  );
} else lines.push(`带发布日期的内容不足 ${LIMITS.minSignals} 条，不做趋势比较。`, "");
lines.push("## 六、诊断信号", "");
lines.push(
  table(
    ["级别", "信号", "证据", "下一步"],
    signals.map((s) => [s.level, s.name, s.evidence, s.next]),
  ),
  "",
);
lines.push("「关注」表示有指标低于经验参考值，需要处理；「参考」只提供方向，要结合账号所处阶段判断。", "");
lines.push("## 七、口径与数据说明", "", "字段与列的对应：", "");
for (const [field, header] of Object.entries(mapping)) lines.push(`- ${field} ← ${header}`);
if (unmapped.length) lines.push("", `没有用到的列：${unmapped.join("、")}`);
lines.push("", `分组至少 ${LIMITS.minGroup} 条才参与对比；经验参考值：曝光点击率 ${pct(LIMITS.ctrFloor)}、长视频留存 ${pct(LIMITS.retFloor)}、关注转化 ${pct(LIMITS.convFloor, 1)}。`);
if (NOTES.length) lines.push("", ...NOTES.map((note) => `- ${note}`));

const outPrefix = args.value.out || `${file.replace(/\.[^./\\:]+$/, "")}-analysis`;
const written = [writeText(`${outPrefix}.md`, `${lines.join("\n")}\n`)];

const result = {
  generated: today(),
  source: { file, sheet: source.sheetName },
  count: n,
  mapping,
  unmapped,
  limits: LIMITS,
  posts: ranked.map((p) => ({ ...p, published: iso(p.published) })),
  summary,
  groups: groups.map((g) => ({ ...g, rows: g.rows.map(({ list, ...rest }) => rest) })),
  trend,
  signals,
  notes: NOTES,
};
if (args.bool.json) written.push(writeText(`${outPrefix}.json`, `${JSON.stringify(result, null, 2)}\n`));

// ---------- xlsx ----------
if (args.bool.xlsx) {
  const wb = new Workbook({ title: "内容表现分析", creator: "overseas-social-media-ops" });
  const st = makeStyles(wb);
  st.pct2 = wb.style({ fmt: "0.00%", border: true, align: "right", valign: "center" });
  const head = (names) => names.map((h) => ({ v: h, s: st.head }));
  const text = (v, style = st.text) => (v === "" || v === undefined || v === null ? "" : { v: String(v), s: style });
  const num = (v, style) => (Number.isFinite(v) ? { v, s: style } : "");
  const intStyle = (kind) => (kind === "int" ? st.num0 : kind === "pct" ? st.pct : kind === "pct2" ? st.pct2 : st.num);
  // 明细表的列：最后一项为 false 的列，整列都没有数据时就不输出
  const COLUMNS = [
    ["n", "序号", 6, "raw", true],
    ["platform", "平台", 12, "center", true],
    ["format", "形式", 9, "center", true],
    ["pillar", "内容支柱", 14, "center", true],
    ["title", "标题", 48, "text", true],
    ["published", "发布日期", 12, "date", true],
    ["url", "链接", 30, "text", false],
    ["views", "观看次数", 11, "num0", true],
    ["duration_s", "时长（秒）", 10, "num", false],
    ["avg_view_s", "平均观看（秒）", 12, "num", false],
    ["retention", "留存率", 9, "pct", false],
    ["likes", "点赞", 8, "num0", false],
    ["comments", "评论", 8, "num0", false],
    ["shares", "分享", 8, "num0", false],
    ["saves", "收藏", 8, "num0", false],
    ["er", "互动率", 9, "pct2", false],
    ["subs_gained", "新增订阅", 10, "num0", false],
    ["impressions", "曝光次数", 11, "num0", false],
    ["ctr", "曝光点击率", 11, "pct", false],
    ["sub_conv", "关注转化率", 11, "pct2", false],
    ["watch_time_h", "观看时长（小时）", 13, "num", false],
    ["revenue", "收益", 10, "num", false],
    ["flag", "标记", 7, "center", true],
  ];
  const columns = COLUMNS.filter(([key, , , , always]) => always || ranked.some((p) => p[key] !== undefined && p[key] !== ""));
  const cellOf = (post, key, kind) => {
    const v = post[key];
    if (kind === "raw") return v;
    if (kind === "text") return text(v);
    if (kind === "date") return text(iso(v), st.center);
    if (kind === "center") return text(FORMAT_LABEL[v] ?? v, st.center);
    return num(v, st[kind]);
  };
  wb.addSheet("内容明细", {
    cols: columns.map(([, , width]) => ({ width })),
    freeze: { rows: 1, cols: 5 },
    autofilter: `A1:${colName(columns.length - 1)}${n + 1}`,
    rows: [
      head(columns.map(([, label]) => label)),
      ...ranked.map((p) => columns.map(([key, , , kind]) => cellOf(p, key, kind))),
    ],
  });
  wb.addSheet("指标汇总", {
    cols: [{ width: 36 }, { width: 12 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }].map((c) => c),
    freeze: { rows: 1 },
    rows: [
      head(["指标", "有数据的条数", "中位数", "P25", "P75", "合计"]),
      ...summary.map((m) => [text(m.label), num(m.n, st.num0), num(m.median, intStyle(m.kind)), num(m.p25, intStyle(m.kind)), num(m.p75, intStyle(m.kind)), SUMMED.has(m.key) ? num(m.sum, intStyle(m.kind)) : ""]),
    ],
  });
  wb.addSheet("分组对比", {
    cols: [{ width: 16 }, { width: 16 }, { width: 8 }, { width: 13 }, { width: 13 }, { width: 15 }, { width: 13 }, { width: 11 }].map((c) => c),
    freeze: { rows: 1 },
    rows: [
      head(["维度", "分组", "条数", "观看中位数", "互动率中位数", "关注转化中位数", "留存率中位数", "观看占比"]),
      ...groups.flatMap((g) => g.rows.map((r) => [text(g.label), text(r.name), num(r.n, st.num0), num(r.views, st.num0), num(r.er, st.pct2), num(r.subConv, st.pct2), num(r.retention, st.pct), num(r.share, st.pct)])),
    ],
  });
  wb.addSheet("诊断信号", {
    cols: [{ width: 8 }, { width: 22 }, { width: 70 }, { width: 52 }].map((c) => c),
    freeze: { rows: 1 },
    rows: [head(["级别", "信号", "证据", "下一步"]), ...signals.map((s) => [text(s.level, st.center), text(s.name, st.boldText), text(s.evidence), text(s.next)])],
  });
  const xlsxPath = `${outPrefix}.xlsx`;
  mkdirSync(dirname(xlsxPath), { recursive: true });
  writeFileSync(xlsxPath, wb.toBuffer());
  written.push(xlsxPath);
}

// ---------- 控制台 ----------
console.log(`分析完成：${n} 条内容`);
console.log(`观看中位 ${int(med("views"))}；曝光点击率中位 ${pct(med("ctr"), 2)}；关注转化中位 ${pct(med("sub_conv"), 2)}`);
for (const s of signals) console.log(`[${s.level}] ${s.name}：${s.evidence}`);
for (const note of NOTES) console.log(`提示：${note}`);
console.log(`已写入：${written.join("、")}`);
