// 发布前的潜力估分和发布后的数据复盘。都是规则式的估算：用来找出短板和排序，不是播放量预测。
import { MUREKA_LANGUAGES } from "./brief.mjs";
import { CliError } from "./errors.mjs";
import { CHORUS_TYPES } from "./lyrics.mjs";

export const RATING_KEYS = { hook: "钩子好记", title: "歌名抓人", emotion: "情绪共鸣", style: "曲风对路" };
/** 数据表的列。前 11 列必填（数值列可以是「1.2万」这种写法），后面几列可选。 */
export const METRIC_COLUMNS = ["post_id", "platform", "clip_length", "posted_at", "views", "completions", "likes", "comments", "saves", "shares", "follows"];
export const OPTIONAL_COLUMNS = ["take_id", "hook", "note"];
const COUNT_COLUMNS = ["views", "completions", "likes", "comments", "saves", "shares", "follows"];

const round1 = (value) => Math.round(value * 10) / 10;
const COUNTED_ELSEWHERE = new Set([
  "no-hook",
  "no-chorus",
  "chorus-once",
  "hook-long",
  "late-chorus",
  "no-intro",
  "rhyme-unannotated",
  "elevenlabs-section-too-long",
]);

const SUGGESTIONS = {
  钩子: "把副歌第一句写短、写口语，并在副歌里原样重复两遍以上。",
  结构: "至少两遍副歌；主歌讲细节，预副歌往上抬，副歌给情绪。",
  文本: "处理 lyric-check 里的 error 和 warn：占位符、过长的行、长短悬殊的段落。",
  与目标匹配: "对照目标时长增删段落；短视频用途要确认副歌本身够 15 秒。",
  主观评分: "请人试听后在立项文件的 ratings 里填四项评分（1–5）。",
};

/** 发布前估分：确定性部分 75 分，主观评分 25 分。 */
export function potentialScore({ report, brief, ratings = {} }) {
  const items = [];
  const push = (name, score, max, note) => items.push({ name, score: Math.min(max, round1(score)), max, note });

  if (report.instrumental) {
    let fit = brief.style.genre ? 15 : 5;
    fit += brief.duration_seconds ? 15 : 8;
    push("与目标匹配", fit, 30, brief.style.genre ? `曲风 ${brief.style.genre}` : "没写曲风");
  } else {
    const hook = report.hook;
    let score = 0;
    if (hook) {
      score += 10 + (hook.count >= 3 ? 8 : 5) + (hook.units <= 12 ? 6 : 3) + (hook.inChorus ? 6 : 0);
    }
    push("钩子", score, 30, hook ? `「${hook.text}」重复 ${hook.count} 次，${Math.round(hook.units)} 个演唱单位${hook.inChorus ? "，在副歌里" : ""}` : "没有重复的钩子句");

    const types = report.sections.map((section) => section.type);
    const has = (...wanted) => types.some((type) => wanted.includes(type));
    const chorus = report.totals.chorusCount;
    score = (chorus >= 2 ? 7 : chorus === 1 ? 3 : 0) + (has("verse") ? 3 : 0) + (has("pre-chorus", "bridge") ? 2 : 0) + (has("outro") ? 2 : 0) + (has("intro") ? 1 : 0);
    push("结构", score, 15, `副歌 ${chorus} 遍${has("pre-chorus", "bridge") ? "，有预副歌或桥段" : ""}`);

    const own = report.issues.filter((issue) => !COUNTED_ELSEWHERE.has(issue.code) && issue.code !== "rhyme-mixed");
    score = Math.max(0, 12 - 2 * own.filter((issue) => issue.level === "error").length - own.filter((issue) => issue.level === "warn").length);
    const rows = report.rhyme.filter((row) => row.lines >= 3);
    const bonus = rows.length ? (3 * rows.filter((row) => row.looseShare >= 0.8).length) / rows.length : 1.5;
    const good = rows.filter((row) => row.looseShare >= 0.8).length;
    const rhymeNote = rows.length ? `有韵脚注释的 ${rows.length} 段里 ${good} 段韵脚整齐` : "韵脚没有注释，未计入";
    push("文本", score + bonus, 15, `${own.length} 处需要处理；${rhymeNote}`);

    const target = brief.duration_seconds;
    score = target
      ? report.timeline.lowSec <= target * 1.15 && report.timeline.highSec >= target * 0.85
        ? 5
        : 2
      : 3;
    score += report.limits.murekaLyricsChars.ok ? 3 : 0;
    if (brief.use === "short-video") {
      const longest = Math.max(0, ...report.sections.filter((section) => CHORUS_TYPES.has(section.type)).map((section) => report.timeline.rows[section.index].seconds));
      score += longest >= 15 ? 4 : longest >= 8 ? 2 : 0;
    } else score += 4;
    score += MUREKA_LANGUAGES.includes(brief.language) ? 3 : 1;
    push("与目标匹配", score, 15, `${target ? `目标 ${target} 秒，估算 ${report.timeline.centralSec} 秒` : "没定目标时长"}，用途 ${brief.use}`);
  }

  let rated = 0;
  const unrated = [];
  const maxRating = report.instrumental ? 70 : 25;
  const each = maxRating / 4;
  for (const [key, label] of Object.entries(RATING_KEYS)) {
    const value = Number(ratings[key]);
    if (Number.isFinite(value) && value >= 1) rated += (Math.min(5, value) / 5) * each;
    else unrated.push(label);
  }
  push("主观评分", rated, maxRating, unrated.length ? `未评：${unrated.join("、")}（未评的按 0 计）` : "四项都已评");

  const total = round1(items.reduce((sum, item) => sum + item.score, 0));
  const level = total >= 80 ? "A" : total >= 65 ? "B" : total >= 50 ? "C" : "D";
  const weak = items.filter((item) => item.score / item.max < 0.6);
  return {
    total,
    max: 100,
    level,
    complete: unrated.length === 0,
    items,
    suggestions: weak.map((item) => `${item.name}偏弱（${item.score}/${item.max}）：${SUGGESTIONS[item.name]}`),
    caution: "这是按规则算的估分，用来找短板，不是播放量预测；能不能火还取决于演唱质量、发布时机和运气。",
  };
}

/** 「1.2万」「3k」「12000」→ 数字。认不出返回 NaN。 */
export function parseCount(value) {
  if (typeof value === "number") return value;
  const text = String(value ?? "").replace(/[,，\s]/g, "");
  const match = /^(\d+(?:\.\d+)?)\s*(万|w|W|k|K|M|亿)?$/.exec(text);
  if (!match) return NaN;
  const scale = { 万: 1e4, w: 1e4, W: 1e4, k: 1e3, K: 1e3, M: 1e6, 亿: 1e8 }[match[2] ?? ""] ?? 1;
  return Number(match[1]) * scale;
}

function parseCsvLine(line, separator) {
  // 只处理双引号包住的字段（里面可以有分隔符），够用且不会误伤
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = !quoted;
    } else if (char === separator && !quoted) {
      cells.push(cell);
      cell = "";
    } else cell += char;
  }
  cells.push(cell);
  return cells.map((item) => item.trim());
}

/** 读数据表：CSV（表头 + 行）或 JSON 数组。返回 { rows, errors }。 */
export function parseMetrics(text) {
  const source = String(text ?? "").trim();
  if (!source) return { rows: [], errors: ["数据文件是空的。"] };
  let records;
  let errors = [];
  if (/^\s*[[{]/.test(source)) {
    try {
      records = JSON.parse(source);
    } catch (error) {
      return { rows: [], errors: [`JSON 解析失败：${error.message}`] };
    }
    if (!Array.isArray(records)) return { rows: [], errors: ["JSON 应该是数组。"] };
  } else {
    const lines = source.split(/\r?\n/).filter((line) => line.trim());
    const separator = lines[0].includes("\t") ? "\t" : lines[0].includes(",") ? "," : /\S\s{2,}\S/.test(lines[0]) ? /\s{2,}/ : ",";
    const split = (line) => (typeof separator === "string" ? parseCsvLine(line, separator) : line.trim().split(separator));
    const header = split(lines[0]).map((name) => name.replace(/^\uFEFF/, "").trim().toLowerCase());
    const missing = METRIC_COLUMNS.filter((name) => !header.includes(name));
    if (missing.length) return { rows: [], errors: [`表头缺这些列：${missing.join("、")}`] };
    records = lines.slice(1).map((line, index) => {
      const cells = split(line);
      if (cells.length < METRIC_COLUMNS.length) errors.push(`第 ${index + 2} 行只有 ${cells.length} 列，少于表头的 ${header.length} 列。`);
      return Object.fromEntries(header.map((name, at) => [name, cells[at] ?? ""]));
    });
  }
  const rows = [];
  records.forEach((record, index) => {
    const label = record?.post_id || `第 ${index + 1} 条`;
    if (!record || typeof record !== "object") {
      errors.push(`${label}不是对象。`);
      return;
    }
    const row = {};
    for (const column of [...METRIC_COLUMNS, ...OPTIONAL_COLUMNS]) row[column] = String(record[column] ?? "").trim();
    for (const column of COUNT_COLUMNS) {
      row[column] = parseCount(record[column] === "" || record[column] === undefined ? 0 : record[column]);
      if (!Number.isFinite(row[column])) errors.push(`${label}的 ${column} 不是数字：${record[column]}`);
    }
    row.clip_length = parseCount(record.clip_length);
    if (row.views <= 0) errors.push(`${label}的播放量是 0 或没填：算不出比率。`);
    rows.push(row);
  });
  errors = errors.slice(0, 20);
  return { rows, errors };
}

function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function withRates(row) {
  if (!(row.views > 0)) return null;
  return {
    ...row,
    completion: row.completions / row.views,
    engagement: (row.likes + row.comments + row.saves + row.shares) / row.views,
    save_rate: row.saves / row.views,
    share_rate: row.shares / row.views,
    follow_rate: row.follows / row.views,
  };
}

const percent = (value) => `${(value * 100).toFixed(1)}%`;

/** 发布后复盘：算每条的比率，和自己以往的基线比，按切片长度分组，给规则式的判断。 */
export function analyzeMetrics(input, { minBaseline = 3 } = {}) {
  if (!Array.isArray(input) || !input.length) throw new CliError("没有可分析的数据行。");
  const rows = input.map(withRates);
  const valid = rows.filter(Boolean);
  if (!valid.length) throw new CliError("所有行的播放量都是 0，算不出任何比率。");
  const rate = (name) => (row) => row[name];
  const baseline =
    valid.length >= minBaseline
      ? Object.fromEntries(["completion", "engagement", "save_rate", "share_rate", "follow_rate"].map((name) => [name, median(valid.map(rate(name)))]))
      : null;
  for (const row of valid) {
    row.lift = baseline
      ? Object.fromEntries(
          ["completion", "engagement", "save_rate", "share_rate", "follow_rate"].map((name) => [name, baseline[name] > 0 ? (row[name] - baseline[name]) / baseline[name] : null]),
        )
      : null;
  }
  const rank = (name) => [...valid].sort((a, b) => b[name] - a[name]);
  const byEngagement = rank("engagement");
  const byCompletion = rank("completion");
  const lengths = [...new Set(valid.map((row) => row.clip_length).filter((value) => Number.isFinite(value)))].sort((a, b) => a - b);
  const byLength = lengths.map((length) => {
    const group = valid.filter((row) => row.clip_length === length);
    return { length, posts: group.length, completion: median(group.map((row) => row.completion)), engagement: median(group.map((row) => row.engagement)) };
  });
  const bestLength = byLength.filter((item) => item.engagement !== null).sort((a, b) => b.engagement - a.engagement)[0] ?? null;

  const insights = [];
  const suggestions = [];
  insights.push(`共 ${valid.length} 条，合计播放 ${valid.reduce((sum, row) => sum + row.views, 0)}。`);
  if (baseline) {
    insights.push(`自己的基线（中位数）：完播 ${percent(baseline.completion)}，互动 ${percent(baseline.engagement)}，收藏 ${percent(baseline.save_rate)}，转发 ${percent(baseline.share_rate)}。`);
    for (const row of valid) {
      if (row.completions > 0 && row.lift.completion < -0.2) {
        insights.push(`${row.post_id}：完播率比基线低 ${percent(-row.lift.completion)}。`);
        suggestions.push(`${row.post_id} 没留住人：换切入点（直接从副歌第一句开始）或换封面标题。`);
      } else if (row.lift.engagement < -0.2 && row.lift.completion >= -0.1) {
        insights.push(`${row.post_id}：完播率和基线差不多，互动率低 ${percent(-row.lift.engagement)}。`);
        suggestions.push(`${row.post_id} 看完不互动：加强情绪共鸣的那句钩子，或在文案里加一句能接话的提问。`);
      }
      if (row.lift.share_rate > 0.3) {
        insights.push(`${row.post_id}：转发率比基线高 ${percent(row.lift.share_rate)}。`);
        suggestions.push(`${row.post_id} 转发突出：这句有「替人说话」的社交属性，围绕它做同题材续作。`);
      }
      if (row.lift.save_rate > 0.3) suggestions.push(`${row.post_id} 收藏突出：适合做歌单合集，并在评论置顶完整版入口。`);
    }
  } else {
    insights.push(`只有 ${valid.length} 条有效数据，样本太少：只能排序，和「自己基线比」的结论要攒够 ${minBaseline} 条再看。`);
  }
  if (bestLength && byLength.length > 1) {
    insights.push(`${bestLength.length} 秒切片的互动率中位数最高（${percent(bestLength.engagement)}）。`);
    suggestions.push(`下一条优先用 ${bestLength.length} 秒切片，换不同的开头三秒做 A/B。`);
  } else if (byLength.length === 1) {
    suggestions.push(`目前只发过 ${lengths[0]} 秒这一种切片：下一条换一个长度对照，才知道哪种更留人。`);
  }
  insights.push("以上是按规则做的判断：播放量还受发布时间、初始推荐和运气影响，样本小时不要下定论。");
  return {
    rows: valid,
    count: valid.length,
    baseline,
    byEngagement: byEngagement.map((row) => row.post_id),
    byCompletion: byCompletion.map((row) => row.post_id),
    byLength,
    bestLength: bestLength?.length ?? null,
    insights,
    suggestions,
  };
}

export function formatScore(result) {
  const out = [`估分 ${result.total}/100（${result.level}）${result.complete ? "" : "　主观评分未填全，分数偏低"}`, ""];
  for (const item of result.items) out.push(`${item.name}　${item.score} / ${item.max}　${item.note}`);
  out.push("");
  if (!result.suggestions.length) out.push("没有明显短板。");
  for (const line of result.suggestions) out.push(`- ${line}`);
  out.push("");
  out.push(result.caution);
  return out.join("\n") + "\n";
}

export function formatMetrics(result) {
  const BAR = String.fromCharCode(124);
  const out = [[ "帖子", "平台", "切片", "播放", "完播率", "互动率", "收藏率", "转发率", "吸粉率" ].join(` ${BAR} `)];
  for (const row of result.rows) {
    out.push([row.post_id, row.platform, row.clip_length ? `${row.clip_length}s` : "-", row.views, percent(row.completion), percent(row.engagement), percent(row.save_rate), percent(row.share_rate), percent(row.follow_rate)].join(` ${BAR} `));
  }
  out.push("");
  out.push(`互动率最高：${result.byEngagement.slice(0, 3).join("、") || "无"}；完播率最高：${result.byCompletion.slice(0, 3).join("、") || "无"}`);
  for (const line of result.insights) out.push(`· ${line}`);
  out.push("");
  for (const line of result.suggestions) out.push(`- ${line}`);
  return out.join("\n") + "\n";
}
