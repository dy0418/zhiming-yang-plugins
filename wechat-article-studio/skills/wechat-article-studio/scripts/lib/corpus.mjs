// 10w+ 样本库：读写 corpus.jsonl、批量导入、按类目出统计。数据驱动的那部分都在这里。
import { existsSync } from "node:fs";
import { extname } from "node:path";
import { appendText, fail, readJson, readText } from "./cli.mjs";
import { matchFeature } from "./features.mjs";
import { cleanTitle, compactTitle, displayLength, median, percent, quantile, round, stripListMarker } from "./text.mjs";

/** 阅读数达到这个数就算爆款（公众号展示为 10w+）。 */
export const VIRAL_READS = 100000;
/** 样本库默认位置在 <工作区>/gzh/corpus.jsonl，见 cli.mjs 的 defaultCorpusPath。 */
const LENGTH_EDGES = [10, 15, 20, 25, 30];
const LENGTH_LABELS = ["不超过10字", "11到15字", "16到20字", "21到25字", "26到30字", "30字以上"];
const TABLE_ROW = /^\s*\|.*\|\s*$/u;
const TABLE_SEP = /^\s*\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?\s*$/u;
const COLUMNS = [
  ["title", /^(?:标题|题目|title)$/iu],
  ["reads", /^(?:阅读|阅读量|阅读数|reads?|views?)$/iu],
  ["account", /^(?:账号|公众号|作者|account|author)$/iu],
  ["url", /^(?:链接|地址|url|link)$/iu],
  ["date", /^(?:日期|时间|发布时间|date)$/iu],
  ["category", /^(?:分类|类目|赛道|领域|category)$/iu],
  ["likes", /^(?:点赞|点赞数|likes?)$/iu],
  ["looks", /^(?:在看|在看数|looks?)$/iu],
  ["shares", /^(?:分享|分享数|shares?)$/iu],
  ["source", /^(?:来源|出处|source)$/iu],
  ["note", /^(?:备注|note)$/iu],
];

export function readCorpus(path) {
  if (!existsSync(path)) return [];
  return readText(path).split(/\r?\n/u).flatMap((line, index) => {
    if (!line.trim()) return [];
    try {
      const record = JSON.parse(line);
      return record && typeof record === "object" ? [record] : [];
    } catch (error) {
      return fail(`样本库第 ${index + 1} 行不是合法 JSON：${error.message}`);
    }
  });
}

/** 把 "10w+"、"1.2万"、"3000" 这类写法解析成数字；认不出来返回 null。 */
export function parseReads(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = value.replace(/[,，\s]/gu, "").toLowerCase();
  const match = /^\+?(\d+(?:\.\d+)?)(w|万|k|千|m)?\+?$/u.exec(text);
  if (!match) return null;
  const factor = { w: 1e4, 万: 1e4, k: 1e3, 千: 1e3, m: 1e6 }[match[2]] || 1;
  return Number(match[1]) * factor;
}

function pickNumber(value) {
  const parsed = parseReads(value);
  return parsed === null ? null : parsed;
}

function cleanText(value) {
  return value === null || value === undefined ? "" : String(value).trim();
}

/** 把一条输入整理成标准记录。出错时返回 { error }，否则返回 { record, warnings }。 */
export function normalizeRecord(input, { index = 0, defaults = {} } = {}) {
  const source = typeof input === "string" ? { title: input } : input && typeof input === "object" ? input : null;
  if (!source) return { error: `第 ${index + 1} 条不是字符串或对象` };
  const title = cleanTitle(source.title ?? source.name ?? "");
  if (!title) return { error: `第 ${index + 1} 条没有标题` };
  const warnings = [];
  const rawReads = source.reads ?? source.read;
  let reads = rawReads === undefined ? parseReads(defaults.reads) : parseReads(rawReads);
  let readsLabel = cleanText(source.readsLabel);
  if (rawReads !== undefined && rawReads !== null && rawReads !== "" && reads === null) {
    warnings.push(`第 ${index + 1} 条的阅读数「${rawReads}」无法识别，按未标注处理`);
  }
  if (defaults.viral && reads === null) {
    reads = VIRAL_READS;
    readsLabel = readsLabel || "10w+";
  }
  const date = cleanText(source.date) || cleanText(defaults.date);
  if (date && !/^\d{4}(?:-\d{1,2}(?:-\d{1,2})?)?$/u.test(date)) warnings.push(`第 ${index + 1} 条的日期「${date}」不是 2026-12-13 这样的写法`);
  const record = {
    id: "",
    title,
    category: cleanText(source.category) || cleanText(defaults.category),
    account: cleanText(source.account) || cleanText(defaults.account),
    url: cleanText(source.url) || cleanText(defaults.url),
    date,
    reads,
    readsLabel,
    likes: pickNumber(source.likes),
    looks: pickNumber(source.looks),
    shares: pickNumber(source.shares),
    mine: Boolean(source.mine ?? defaults.mine),
    source: cleanText(source.source) || cleanText(defaults.source),
    note: cleanText(source.note),
    added: new Date().toISOString().slice(0, 10),
  };
  return { record, warnings };
}

function nextId(records) {
  const max = records.reduce((top, record) => Math.max(top, Number(/^c(\d+)$/u.exec(String(record.id || ""))?.[1] || 0)), 0);
  return (offset) => `c${String(max + offset).padStart(4, "0")}`;
}

/** 追加记录并补上连续编号。 */
export function appendRecords(path, records) {
  const allocate = nextId(readCorpus(path));
  records.forEach((record, index) => {
    record.id = allocate(index + 1);
  });
  appendText(path, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
  return records;
}

/** 按标题指纹去重：返回没见过的记录，以及被跳过的条数。 */
export function dropDuplicates(records, known) {
  const seen = new Set(known.map((record) => compactTitle(record.title)));
  const fresh = [];
  let skipped = 0;
  for (const record of records) {
    const key = compactTitle(record.title);
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    fresh.push(record);
  }
  return { fresh, skipped };
}

function parseTextFile(text) {
  const inputs = [];
  const warnings = [];
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  let category = "";
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/u.exec(line);
    if (heading) {
      category = heading[1].trim();
      continue;
    }
    if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const header = splitRow(line).map((cell) => COLUMNS.find(([, pattern]) => pattern.test(cell))?.[0] || null);
      if (!header.includes("title")) {
        warnings.push(`表格没有“标题”这一列，已跳过（第 ${i + 1} 行）`);
      }
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i])) {
        const cells = splitRow(lines[i]);
        const item = {};
        header.forEach((key, column) => {
          if (key && cells[column] !== undefined && cells[column] !== "") item[key] = cells[column];
        });
        // 表格自己没有“分类”列时，沿用上面 Markdown 标题给出的类目
        if (item.title) inputs.push(header.includes("category") || !category ? item : { ...item, category });
        i += 1;
      }
      i -= 1;
      continue;
    }
    if (/^[-=*_·•\s]+$/u.test(line) || TABLE_SEP.test(line)) continue;
    inputs.push({ title: stripListMarker(line), ...(category && !/^(?:标题|title)$/iu.test(category) ? { category } : {}) });
  }
  return { inputs, warnings };
}

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split("|")
    .map((cell) => cell.trim());
}

/**
 * 从文件批量读取样本。支持 .json（数组，或 samples / items / titles / records 字段下的数组）、
 * .jsonl、.md / .txt（一行一条；Markdown 标题当作其后各条的类目；也认带“标题”列表格）。
 */
export function importFile(path, defaults = {}) {
  if (!existsSync(path)) return fail(`找不到文件：${path}`);
  const extension = extname(path).toLowerCase();
  const warnings = [];
  let inputs = [];
  if (extension === ".json") {
    const data = readJson(path, path);
    inputs = Array.isArray(data) ? data : data.samples || data.items || data.titles || data.records;
    if (!Array.isArray(inputs)) {
      return fail(`${path} 里没有样本数组：最外层应是数组，或把数组放在 samples、items、titles、records 字段下`);
    }
  } else if (extension === ".jsonl") {
    inputs = readCorpus(path);
  } else if (extension === ".md" || extension === ".txt") {
    const parsed = parseTextFile(readText(path));
    inputs = parsed.inputs;
    warnings.push(...parsed.warnings);
  } else {
    return fail(`不认识的文件类型「${extension}」，只支持 .json、.jsonl、.md、.txt`);
  }
  const records = [];
  const errors = [];
  inputs.forEach((input, index) => {
    const result = normalizeRecord(input, { index, defaults });
    if (result.error) errors.push(result.error);
    else {
      records.push(result.record);
      warnings.push(...result.warnings);
    }
  });
  return { records, errors, warnings };
}

function groupOf(record, minReads) {
  if (record.reads === null || record.reads === undefined) return "unknown";
  return record.reads >= minReads ? "viral" : "sub";
}

/** 按类目筛选：先找完全同名的，找不到再用“包含”匹配。 */
export function filterRecords(records, { category, mine } = {}) {
  const wanted = cleanText(category).toLowerCase();
  let matched = records.filter((record) => !mine || record.mine);
  let how = "all";
  if (wanted) {
    const exact = matched.filter((record) => record.category.toLowerCase() === wanted);
    if (exact.length) {
      matched = exact;
      how = "exact";
    } else {
      const loose = matched.filter((record) => record.category.toLowerCase().includes(wanted));
      matched = loose;
      how = loose.length ? "contains" : "none";
    }
  }
  return { matched, how };
}

/** 同类爆款画像：标题长度分布和各爆款要素的出现率。 */
export function viralProfile(records, boosts) {
  const lengths = records.map((record) => displayLength(record.title));
  const counts = LENGTH_LABELS.map(() => 0);
  lengths.forEach((length) => {
    const index = LENGTH_EDGES.findIndex((edge) => length <= edge);
    counts[index === -1 ? counts.length - 1 : index] += 1;
  });
  const features = boosts
    .map((feature) => {
      const n = records.filter((record) => matchFeature(feature, record.title) !== null).length;
      return { id: feature.id, label: feature.label, n, rate: percent(n, records.length) };
    })
    .sort((a, b) => b.n - a.n);
  return {
    n: records.length,
    length: {
      min: Math.min(...lengths),
      q1: quantile(lengths, 0.25),
      median: median(lengths),
      q3: quantile(lengths, 0.75),
      max: Math.max(...lengths),
      buckets: LENGTH_LABELS.map((label, index) => ({ label, n: counts[index] })),
    },
    features,
    top: features.filter((feature) => feature.n > 0).slice(0, 5),
  };
}

/** 爆款与非爆款的要素对照。率做了拉普拉斯平滑，lift 大于 1 表示爆款里更常见。 */
export function contrastTable(viral, sub, boosts) {
  const smoothed = (hits, total) => (hits + 1) / (total + 2);
  return boosts.map((feature) => {
    const nViral = viral.filter((record) => matchFeature(feature, record.title) !== null).length;
    const nSub = sub.filter((record) => matchFeature(feature, record.title) !== null).length;
    const rateViral = smoothed(nViral, viral.length);
    const rateSub = smoothed(nSub, sub.length);
    return {
      id: feature.id,
      label: feature.label,
      nViral,
      nSub,
      rateViral: percent(nViral, viral.length),
      rateSub: percent(nSub, sub.length),
      lift: round(rateViral / rateSub, 2),
    };
  });
}

/** 样本库总览：规模、类目、同类爆款画像、爆款与非爆款对照。 */
export function summarize(records, { category, mine, boosts, minReads = VIRAL_READS } = {}) {
  const { matched, how } = filterRecords(records, { category, mine });
  const viral = matched.filter((record) => groupOf(record, minReads) === "viral");
  const sub = matched.filter((record) => groupOf(record, minReads) === "sub");
  const unknown = matched.filter((record) => groupOf(record, minReads) === "unknown");
  const byCategory = new Map();
  records.forEach((record) => {
    const key = record.category || "未分类";
    const entry = byCategory.get(key) || { category: key, n: 0, viral: 0 };
    entry.n += 1;
    if (groupOf(record, minReads) === "viral") entry.viral += 1;
    byCategory.set(key, entry);
  });
  return {
    total: records.length,
    filter: { category: cleanText(category), how, mine: Boolean(mine) },
    counts: { matched: matched.length, viral: viral.length, sub: sub.length, unknown: unknown.length },
    categories: [...byCategory.values()].sort((a, b) => b.n - a.n),
    profile: viral.length ? viralProfile(viral, boosts) : null,
    contrast: sub.length ? contrastTable(viral, sub, boosts) : null,
    notes: [
      viral.length < 5 ? "爆款样本不到 5 条，画像只能参考，不足以定方向" : "",
      !sub.length ? "没有阅读数低于 10w 的样本，做不了爆款与非爆款的对照" : "",
      unknown.length ? `有 ${unknown.length} 条没标阅读数，不参与爆款统计` : "",
    ].filter(Boolean),
  };
}
