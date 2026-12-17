#!/usr/bin/env node
// 国家法律法规数据库（flk.npc.gov.cn）查询与条文核验。零依赖，需要 Node.js 18 及以上。
//
//   node lookup-law.mjs search <关键词> [--type 法律|行政法规|地方法规|司法解释|监察法规|宪法|修改废止决定|全部]
//                                  [--status 有效|已修改|已废止|尚未生效] [--organ 全国人大常委会|国务院|最高人民法院|…]
//                                  [--content] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--size 10] [--json]
//   node lookup-law.mjs recent  [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--type 法律] [--status 有效] [--organ …] [--md] [--size 100]
//   node lookup-law.mjs info    <法律名称|bbbs>
//   node lookup-law.mjs toc     <法律名称|bbbs>
//   node lookup-law.mjs article <法律名称|bbbs> <条号> [条号…] [--version bbbs] [--as-of YYYY-MM-DD] [--json]
//   node lookup-law.mjs grep    <法律名称|bbbs> <关键词> [关键词…] [--and] [--full] [--max 30] [--version bbbs]
//
// 条号可以写阿拉伯数字（47、47-49，191.1 表示第一百九十一条之一），也可以写汉字（第四十七条）。
// 数据库只收录宪法、法律、行政法规、监察法规、地方法规、司法解释；部门规章、规范性文件、指导性案例不在库内。
// 退出码：0 成功；1 用法错误；2 网络或接口故障；3 没有找到。
//
// 访问频率：站点有防护设备，请求过密时会返回网页而不是数据。脚本固定间隔请求，遇到这种情况只会等待后重试，
// 不做任何绕过。同一部法的多个条文请合并成一次调用。

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

const BASE = "https://flk.npc.gov.cn";
const UA = "china-legal-opinion-plugin/0.1.0 (Cursor plugin; low-volume statute lookup)";
const CACHE_DIR = join(tmpdir(), "china-legal-opinion-cache");
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// 两次请求之间的最小间隔。环境变量只能把它调得更慢，不能调得更快。
const MIN_INTERVAL_MS = Math.max(1200, Number(process.env.LEGAL_LOOKUP_MIN_INTERVAL_MS) || 0);
const RETRY_WAITS_MS = [8000, 30000, 90000];
// 打包修改决定（标题只写第一部法的名称）只核对本文本公布后、且落在近三年内的，避免为一部老法下载几百份文件。
const PACKAGE_WINDOW_DAYS = 1095;
const PACKAGE_MAX_DOWNLOADS = 40;
const MAX_ARTICLES_PER_CALL = 60;

const STATUS = { 1: "已废止", 2: "已修改", 3: "有效", 4: "尚未生效" };
const STATUS_BY_NAME = Object.fromEntries(Object.entries(STATUS).map(([k, v]) => [v, Number(k)]));
const TYPE_CODES = {
  宪法: [100],
  法律: [110, 120, 130, 140, 150, 155, 160, 170],
  行政法规: [210],
  监察法规: [220],
  地方法规: [230, 260, 270, 290, 295, 300],
  司法解释: [320, 330, 340],
  修改废止决定: [195, 200, 215, 310, 350],
};
const LAW_CODES = new Set(TYPE_CODES.法律);
const REGULATION_CODES = new Set(TYPE_CODES.行政法规);
const ORGAN_CODES = {
  全国人大: 100,
  全国人大常委会: 110,
  国务院: 120,
  国家监察委员会: 130,
  最高人民法院: 140,
  最高人民检察院: 150,
};
const FALLBACK_HINT =
  "可改用联网检索工具，在 flk.npc.gov.cn、www.gov.cn 或主管部门官网人工核对，并在意见中如实标注该条依据的核验状态。";

const HELP = `国家法律法规数据库查询与条文核验（flk.npc.gov.cn）

用法：
  node lookup-law.mjs search <关键词> [--type 法律|行政法规|地方法规|司法解释|监察法规|宪法|修改废止决定|全部]
                                 [--status 有效|已修改|已废止|尚未生效] [--organ 全国人大常委会|国务院|最高人民法院|…]
                                 [--content] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--size 10] [--json]
  node lookup-law.mjs recent  [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--type 法律] [--status 有效] [--organ …] [--md] [--size 100]
  node lookup-law.mjs info    <法律名称|bbbs>
  node lookup-law.mjs toc     <法律名称|bbbs>
  node lookup-law.mjs article <法律名称|bbbs> <条号> [条号…] [--version bbbs] [--as-of YYYY-MM-DD] [--json]
  node lookup-law.mjs grep    <法律名称|bbbs> <关键词> [关键词…] [--and] [--full] [--max 30] [--version bbbs]

说明：
  search   按标题检索（--content 改为正文检索），列出时效性、公布日期、施行日期。
  recent   列出某段时间内公布的法律法规，默认最近一年公布的法律。
  info     一部法的版本信息：题注、历史沿革、修改与废止决定、相关资料。
  toc      一部法的章节结构与条文范围。
  article  取条文原文。条号可写 47、47-49、191.1（第一百九十一条之一）或 第四十七条。
  grep     在一部法的全文里按关键词找条文，多个关键词默认“或”，--and 为“且”。
  --version 指定版本（bbbs）；--as-of 选取某一天已经施行的版本；--no-cache 不用本地缓存。
  --json   输出 JSON（提示信息走标准错误输出）。

每次取条文都会检查该法有没有尚未生效的新版本、本文本公布后有没有修改决定或修正案涉及它，有就在开头提示。
站点对访问频率有限制：每次请求至少间隔 1.2 秒，取一部新法的全文通常要十几秒。
同一部法的多个条文合并成一次调用，不要成批下载，也不要并行启动多个查询。
数据库只收录宪法、法律、行政法规、监察法规、地方法规、司法解释；部门规章、规范性文件、指导性案例不在库内。`;

// ---------- 基础 ----------

class Fail extends Error {
  constructor(message, code = 2) {
    super(message);
    this.code = code;
  }
}
const fail = (message, code = 2) => {
  throw new Fail(message, code);
};

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      flags[a.slice(2)] = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
    } else pos.push(a);
  }
  return { pos, flags };
}

const out = (s = "") => process.stdout.write(s + "\n");
const err = (s = "") => process.stderr.write(s + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);
const clean = (s) => String(s ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const decodeEntities = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
const isId = (s) => /^[0-9a-f]{32}$/i.test(s);
const bare = (s) => String(s).replace(/[《》〈〉\[\]（）()\s]/g, "");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const addDays = (ymd, n) => new Date(new Date(ymd + "T00:00:00Z").setUTCDate(new Date(ymd + "T00:00:00Z").getUTCDate() + n)).toISOString().slice(0, 10);
const sourceNote = (law) =>
  `出处：https://flk.npc.gov.cn/detail?id=${law.bbbs}（国家法律法规数据库，全国人大常委会办公厅维护；电子文本与标准文本不一致时以标准文本为准）`;

// ---------- 网络 ----------

let nextRequestAt = 0;
let slowdown = 1;
let badResponses = 0;

const describe = (e) => (e.name === "AbortError" ? "请求超时" : (e.cause && e.cause.code) || e.message);

async function http(url, { method = "GET", body, timeout = 25000, asBuffer = false } = {}) {
  for (let attempt = 0; ; attempt++) {
    const wait = nextRequestAt - Date.now();
    if (wait > 0) await sleep(wait);
    nextRequestAt = Date.now() + MIN_INTERVAL_MS * slowdown;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, {
        method,
        headers: {
          "User-Agent": UA,
          Accept: asBuffer ? "*/*" : "application/json, text/plain, */*",
          Referer: BASE + "/",
          ...(body ? { "Content-Type": "application/json;charset=utf-8" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      if (res.status === 403 || res.status === 429 || res.status >= 500) {
        await res.text().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok) fail(`HTTP ${res.status}`);
      if (asBuffer) return Buffer.from(await res.arrayBuffer());
      const text = await res.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new Error("接口返回了网页而不是数据");
      }
    } catch (e) {
      if (e instanceof Fail) throw e;
      badResponses++;
      clearTimeout(timer);
      if (attempt >= RETRY_WAITS_MS.length || badResponses > 5) {
        fail(`数据库限流或暂时不可用（${describe(e)}，已重试 ${attempt} 次）。请过几分钟再用，或改用下面的办法`);
      }
      slowdown = 3;
      const pause = RETRY_WAITS_MS[attempt];
      err(`数据库暂时没有正常响应（${describe(e)}）。站点对访问频率有限制，等 ${Math.round(pause / 1000)} 秒后重试（第 ${attempt + 1} 次）…`);
      await sleep(pause);
    } finally {
      clearTimeout(timer);
    }
  }
}

async function api(pathname, body) {
  let j;
  try {
    j = await http(BASE + pathname, body ? { method: "POST", body } : {});
  } catch (e) {
    if (e instanceof Fail) throw e;
    fail(`无法访问国家法律法规数据库：${e.message}`);
  }
  if (j.code !== 200) fail(`数据库接口返回错误：code=${j.code} ${j.msg || ""}`.trim());
  return j;
}

// ---------- 检索 ----------

const normRow = (r) => ({
  bbbs: r.bbbs,
  title: clean(r.title),
  gbrq: r.gbrq || "",
  sxrq: r.sxrq || "",
  sxx: r.sxx ?? null,
  status: STATUS[r.sxx] || "未标注",
  flxz: r.flxz || "",
  zdjg: r.zdjgName || "",
  flfgCodeId: r.flfgCodeId ?? null,
});

async function search({ q = "", type, status, organs, from, to, page = 1, size = 10, content = false, sort } = {}) {
  const body = {
    searchRange: 1,
    sxrq: [],
    gbrq: from || to ? [from || "1949-10-01", to || today()] : [],
    sxx: status ? status.map((s) => STATUS_BY_NAME[s]) : [],
    searchType: q.length === 1 ? 1 : content ? 2 : 1,
    searchContent: q,
    orderByParam: sort || { order: "-1", sort: "" },
    pageNum: page,
    pageSize: size,
  };
  if (type && type !== "全部") body.flfgCodeId = TYPE_CODES[type];
  if (organs && organs.length) body.zdjgCodeId = organs.map((o) => ORGAN_CODES[o]);
  const j = await api("/law-search/search/list", body);
  return { total: j.total, rows: (j.rows || []).map(normRow) };
}

function parseStatusFlag(v) {
  if (v === undefined || v === true) return undefined;
  return String(v)
    .split(/[+,，、]/)
    .map((s) => {
      if (!STATUS_BY_NAME[s]) fail(`无法识别的时效性「${s}」，可选：${Object.values(STATUS).join("、")}`, 1);
      return s;
    });
}

function parseOrganFlag(v) {
  if (v === undefined || v === true) return undefined;
  return String(v)
    .split(/[+,，、]/)
    .map((s) => {
      if (!ORGAN_CODES[s]) fail(`无法识别的制定机关「${s}」，可选：${Object.keys(ORGAN_CODES).join("、")}`, 1);
      return s;
    });
}

function parseTypeFlag(v, fallback) {
  const type = v || fallback;
  if (type !== "全部" && !TYPE_CODES[type]) {
    fail(`无法识别的类型「${type}」，可选：${Object.keys(TYPE_CODES).join("、")}、全部`, 1);
  }
  return type;
}

// 文本属于哪一类。按 bbbs 取详情时没有分类代码，只能看性质名称。
const isStatute = (law) => LAW_CODES.has(law.flfgCodeId) || law.flxz === "法律";
const isStateCouncilRegulation = (law) => REGULATION_CODES.has(law.flfgCodeId) || law.flxz === "行政法规";

// 按名称选定一个版本。name 或 version 是 32 位 bbbs 时直接取该版本；
// 否则只用标题完全一致的条目；同名里优先“有效”，再按公布日期新的优先。
async function resolve(name, { asOf, version } = {}) {
  const id = version && isId(version) ? version : isId(name) ? name : null;
  if (id) return { chosen: normRow((await api(`/law-search/search/flfgDetails?bbbs=${id}`)).data), same: [], others: [] };
  const key = bare(name);
  const { rows } = await search({ q: name, size: 20 });
  // 检索是模糊匹配，完全不相关的词也能返回几千条“结果”。所以没有标题完全一致的条目时，
  // 只保留标题覆盖了查询里六成以上汉字的结果，否则视为没有找到。
  const chars = [...key.replace(/中华人民共和国/g, "")];
  const overlap = (r) => {
    const t = bare(r.title);
    return chars.filter((c, i) => chars.indexOf(c) === i && t.includes(c)).length / new Set(chars).size;
  };
  const isSame = (r) => {
    const b = bare(r.title);
    return b === key || b === "中华人民共和国" + key || b === "中华人民共和国" + key + "修订";
  };
  const related = rows.filter((r) => overlap(r) >= 0.6);
  if (!related.length) {
    fail(`没有找到与「${name}」相符的法律法规。部门规章、规范性文件不在本库，请到主管部门官网核实。`, 3);
  }
  const exact = related.filter(isSame);
  const same = exact.length ? exact : related;
  const others = exact.length ? [] : related.slice(0, 6);
  const effectiveOn = (r) => r.sxrq || r.gbrq;
  if (asOf) {
    const before = same.filter((r) => effectiveOn(r) && effectiveOn(r) <= asOf).sort((a, b) => effectiveOn(b).localeCompare(effectiveOn(a)));
    if (!before.length) fail(`「${name}」在 ${asOf} 之前没有已施行的版本，无法按该日期选取。`, 3);
    return { chosen: before[0], same: same.filter((r) => r !== before[0]), others, asOf };
  }
  // 标题完全一致的条目之间：优先“有效”，再按公布日期新的优先。
  // 只是名称相近的条目之间：优先与查询字面最贴近的，时效性只作次要因素。
  const statusScore = (r) => (r.sxx === 3 ? 100 : r.sxx === 4 ? 40 : r.sxx === 2 ? 20 : 0);
  const rank = (r) =>
    exact.length
      ? [statusScore(r) + (isStatute(r) || isStateCouncilRegulation(r) ? 10 : 0), r.gbrq || "", -r.title.length]
      : [overlap(r), bare(r.title).includes(key.replace(/中华人民共和国/g, "")) ? 1 : 0, statusScore(r), r.gbrq || "", -r.title.length];
  const sorted = [...same].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] < rb[i] ? 1 : -1;
    return 0;
  });
  return { chosen: sorted[0], same: sorted.slice(1), others };
}

// 选版之后必须让人看见的提示：有尚未生效的新版本，或选中的不是“有效”版本。
function versionNotes({ chosen, same, asOf }) {
  const notes = [];
  if (asOf) {
    notes.push(`按施行日期选取了 ${asOf} 时已经施行的版本（${chosen.gbrq} 公布，${chosen.sxrq || "施行日期未标注"} 施行，现在标注为「${chosen.status}」）。它说明的是那一天的法律状态，不等于现行规定。`);
    return notes;
  }
  for (const r of same) {
    if (r.sxx === 4 && (r.gbrq || "") > (chosen.gbrq || "")) {
      notes.push(`注意：该法已有尚未生效的新版本（${r.gbrq} 公布，${r.sxrq} 施行，bbbs=${r.bbbs}）。意见里要同时说明现行规定和即将生效的变化。`);
    }
  }
  if (chosen.sxx === 2) notes.push("注意：选中的文本标注为「已修改」。请用 info 查看修改决定，确认被引用的条文是否已被改动。");
  if (chosen.sxx === 1) notes.push("注意：选中的文本已废止，只能用于说明行为发生时的法律状态，不能作为现行依据。");
  if (chosen.sxx === 4) notes.push(`注意：选中的文本尚未生效（${chosen.sxrq || "施行日期未标注"} 施行），只能用于说明即将发生的变化。`);
  if (chosen.sxx == null) notes.push("注意：数据库未标注该文本的时效性，请用 info 查看是否有后续修改或废止。");
  return notes;
}

// ---------- 全文 ----------

function zipEntry(buf, name) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) fail("下载到的文件不是 Word 文档（缺少 zip 目录）");
  const count = buf.readUInt16LE(eocd + 10);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (cdOff === 0xffffffff) fail("下载到的 Word 文档使用了不支持的 ZIP64 格式");
  let p = cdOff;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) fail("下载到的 Word 文档目录损坏");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    if (buf.subarray(p + 46, p + 46 + nlen).toString("utf8") === name) {
      if (buf.readUInt32LE(lho) !== 0x04034b50) fail("下载到的 Word 文档本地文件头损坏");
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
      const data = buf.subarray(start, start + csize);
      return method === 0 ? data : inflateRawSync(data);
    }
    p += 46 + nlen + elen + clen;
  }
  return fail(`Word 文档里没有 ${name}`);
}

function docxParagraphs(buf) {
  const xml = zipEntry(buf, "word/document.xml").toString("utf8");
  const paras = [];
  for (const m of xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>|<w:p\/>/g)) {
    let s = "";
    for (const t of m[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)) {
      s += t[0].startsWith("<w:t") ? t[1] : " ";
    }
    s = decodeEntities(s).replace(/\s+/g, " ").trim();
    if (s) paras.push(s);
  }
  return paras;
}

const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function cnNum(s) {
  let total = 0;
  let d = 0;
  for (const ch of s) {
    if (ch in CN_DIGITS) d = CN_DIGITS[ch];
    else if (ch === "十") {
      total += (d || 1) * 10;
      d = 0;
    } else if (ch === "百" || ch === "千") {
      total += d * (ch === "百" ? 100 : 1000);
      d = 0;
    }
  }
  return total + d;
}

const RE_HEADING = /^(?:第[一二三四五六七八九十]+([编章节])\s*\S.*|[附总]\s*则)$/;
const RE_ARTICLE = /^第([一二三四五六七八九十百千零〇]+)条(?:之([一二三四五六七八九十]+))?/;

// 把段落切成“条”。只在条号递增时才认定为新的一条，避免把“第五条规定的……”这样的行首误判为条文。
// 目录里的章节标题不记入结构，结构从正文第一条之前最近的标题算起。
function segment(paragraphs) {
  const articles = [];
  const heads = [];
  const preamble = [];
  let path = { 编: "", 章: "", 节: "" };
  let last = 0;
  let cur = null;
  const recordHeads = () => {
    for (const k of ["编", "章", "节"]) {
      if (path[k] && heads[heads.length - 1] !== path[k]) heads.push(path[k]);
    }
  };
  for (const text of paragraphs) {
    const h = text.length <= 60 ? RE_HEADING.exec(text) : null;
    if (h) {
      const kind = h[1] || "章";
      if (kind === "编") path = { 编: text, 章: "", 节: "" };
      else if (kind === "章") path = { ...path, 章: text, 节: "" };
      else path = { ...path, 节: text };
      if (articles.length) recordHeads();
      cur = null;
      continue;
    }
    const m = RE_ARTICLE.exec(text);
    if (m) {
      const n = cnNum(m[1]) + (m[2] ? cnNum(m[2]) / 10 : 0);
      if (n > last && n < Math.floor(last + 1e-6) + 3) {
        cur = { n, label: `第${m[1]}条${m[2] ? "之" + m[2] : ""}`, path: { ...path }, paragraphs: [text.slice(m[0].length).trim()] };
        if (!articles.length) recordHeads();
        articles.push(cur);
        last = n;
        continue;
      }
    }
    if (cur) cur.paragraphs.push(text);
    else preamble.push(text);
  }
  return { articles, heads, preamble };
}

function readCache(bbbs) {
  const file = join(CACHE_DIR, `${bbbs}.json`);
  if (!existsSync(file)) return null;
  try {
    if (Date.now() - statSync(file).mtimeMs > CACHE_TTL_MS) return null;
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeCache(law) {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(join(CACHE_DIR, `${law.bbbs}.json`), JSON.stringify(law));
  } catch {
    // 缓存写不进去不影响结果
  }
}

// 取一部法的全文并切成条文。row 是检索结果里的那一条；给了 row 就不必再查详情，省一次请求（没有历史沿革，记为 lite）。
async function getLaw(bbbs, { noCache = false, row = null } = {}) {
  if (!noCache) {
    const hit = readCache(bbbs);
    if (hit) return hit;
  }
  const d = row ? null : (await api(`/law-search/search/flfgDetails?bbbs=${bbbs}`)).data;
  const dl = (await api(`/law-search/download/pc?format=docx&bbbs=${bbbs}&fileId=`)).data;
  let buf;
  try {
    buf = await http(dl.url, { asBuffer: true, timeout: 60000 });
  } catch (e) {
    if (e instanceof Fail) throw e;
    fail(`条文原文下载失败：${e.message}`);
  }
  if (buf.length < 4 || buf.subarray(0, 2).toString("latin1") !== "PK") fail("下载到的条文原文不是有效的 Word 文档");
  const { articles, heads, preamble } = segment(docxParagraphs(buf));
  // 详情接口有的字段以详情为准；没有详情（lite）或详情缺字段时，用检索结果里的那一条补。
  const r = row || {};
  const sxx = d ? (d.sxx ?? null) : (r.sxx ?? null);
  const law = {
    bbbs,
    title: (d && clean(d.title)) || r.title || bbbs,
    gbrq: (d && d.gbrq) || r.gbrq || "",
    sxrq: (d && d.sxrq) || r.sxrq || "",
    sxx,
    status: STATUS[sxx] || "未标注",
    flxz: (d && d.flxz) || r.flxz || "",
    flfgCodeId: (d && d.flfgCodeId) ?? r.flfgCodeId ?? null,
    zdjg: d ? d.zdjgName || "" : r.zdjg,
    lite: !d,
    preamble,
    heads,
    articles,
    history: d ? (d.lsyg || []).map((x) => ({ bbbs: x.bbbs, title: clean(x.title), gbrq: x.gbrq })) : [],
    materials: d ? (d.xgzl || []).filter((x) => x.fileType === "docx").map((x) => x.title) : [],
    fetchedAt: new Date().toISOString(),
  };
  writeCache(law);
  return law;
}

const lawHeader = (law) =>
  `《${law.title}》（${law.zdjg || law.flxz}；${law.gbrq || "公布日期未标注"} 公布，${law.sxrq || "施行日期未标注"} 施行；时效性：${law.status}）`;
const pathText = (p) => [p.编, p.章, p.节].filter(Boolean).join(" › ");
const brief = (law) => ({ ...law, articles: undefined, preamble: undefined });

function printArticle(a) {
  const where = pathText(a.path);
  if (where) out(`［${where}］`);
  a.paragraphs.forEach((p, i) => out(i === 0 ? `${a.label}　${p}` : `　　${p}`));
  out();
}

function parseArticleNo(s) {
  s = String(s).trim().replace(/^第/, "").replace(/条$/, "");
  if (/^\d+(?:\.\d)?$/.test(s)) return Number(s);
  const m = /^(.+?)(?:之([一二三四五六七八九十]+))?$/.exec(s);
  if (!m || !/^[一二三四五六七八九十百千零〇]+$/.test(m[1])) {
    fail(`无法识别条号「${s}」，请写 47、47-49、191.1 或 第四十七条`, 1);
  }
  return cnNum(m[1]) + (m[2] ? cnNum(m[2]) / 10 : 0);
}

function parseArticleSpecs(items) {
  const nums = [];
  for (const item of items) {
    for (const part of item.split(/[,，、]/)) {
      const range = /^\s*(.+?)\s*[-~—至]\s*(.+?)\s*$/.exec(part);
      if (!range) {
        nums.push(parseArticleNo(part));
        continue;
      }
      const a = parseArticleNo(range[1]);
      const b = parseArticleNo(range[2]);
      if (a > b) fail(`条号范围写反了：${part}`, 1);
      if (a % 1) nums.push(a);
      for (let n = Math.ceil(a); n <= Math.floor(b); n++) nums.push(n);
      if (b % 1) nums.push(b);
    }
  }
  if (nums.length > MAX_ARTICLES_PER_CALL) fail(`一次最多取 ${MAX_ARTICLES_PER_CALL} 条，请分批。`, 1);
  return nums;
}

// ---------- 修改文件核对 ----------

const AMEND_TTL_MS = 24 * 60 * 60 * 1000;
const AMEND_VERB = /修改|修订|废止|修正|补充/;
const mentions = (doc, needle) => doc.preamble.some((p) => p.includes(needle)) || doc.articles.some((a) => a.paragraphs.some((p) => p.includes(needle)));

// 找出可能改动过本文本的文件：标题里点了本法名字的修改、废止决定和修正案，以及正文里提到本法的打包修改决定。
// 打包修改决定的标题只写第一部法（如“关于修改《突发事件应对法》等十五部法律的决定”），按标题查不到，
// 只能把近三年内本级制定机关的修改决定逐份取来看正文。决定文本不会变，取过一次就留在缓存里。
async function findAmendments(law) {
  const cached = law.amendments;
  // 旧版脚本缓存的核对结果字段不同，也不够准，不用。
  if (cached && cached.every((x) => x.kind) && Date.now() - Date.parse(law.amendmentsCheckedAt) < AMEND_TTL_MS) return cached;
  const found = [];
  const seen = new Set();
  const needle = `《${law.title}》`;
  const named = await search({ q: law.title, type: "修改废止决定", size: 30 });
  for (const x of named.rows) {
    if (x.bbbs === law.bbbs || seen.has(x.bbbs)) continue;
    const titled = x.title.includes(needle) || (AMEND_VERB.test(x.title) && x.title.startsWith(law.title));
    if (titled) {
      found.push({ kind: x.flxz === "修正案" ? "修正案" : "修改废止决定", ...x });
      seen.add(x.bbbs);
    }
  }

  let organ = null;
  if (isStatute(law)) organ = ["全国人大", "全国人大常委会"];
  else if (isStateCouncilRegulation(law)) organ = ["国务院"];
  if (organ && law.gbrq) {
    const from = addDays(law.gbrq > addDays(today(), -PACKAGE_WINDOW_DAYS) ? law.gbrq : addDays(today(), -PACKAGE_WINDOW_DAYS), 1);
    const r = await search({ q: "", type: "修改废止决定", organs: organ, from, size: 100, sort: { order: "gbrq", sort: "DESC" } });
    const todo = r.rows.filter((x) => x.bbbs !== law.bbbs && !seen.has(x.bbbs) && !existsSync(join(CACHE_DIR, `${x.bbbs}.json`)));
    if (todo.length > PACKAGE_MAX_DOWNLOADS) {
      err(`近三年的修改决定有 ${r.total} 份，其中 ${todo.length} 份需要下载，超过单次上限 ${PACKAGE_MAX_DOWNLOADS}，只核对最新的 ${PACKAGE_MAX_DOWNLOADS} 份。`);
      todo.length = PACKAGE_MAX_DOWNLOADS;
    }
    if (todo.length) err(`正在核对 ${from} 之后的 ${r.total} 份修改决定是否涉及本法（需下载 ${todo.length} 份，之后走缓存）…`);
    for (const x of r.rows) {
      if (x.bbbs === law.bbbs || seen.has(x.bbbs)) continue;
      if (!existsSync(join(CACHE_DIR, `${x.bbbs}.json`)) && !todo.some((t) => t.bbbs === x.bbbs)) continue;
      const doc = await getLaw(x.bbbs, { row: x });
      if (mentions(doc, needle)) {
        found.push({ kind: "打包修改决定", ...x });
        seen.add(x.bbbs);
      }
    }
  }
  law.amendments = found;
  law.amendmentsCheckedAt = new Date().toISOString();
  writeCache(law);
  return found;
}

// 选版并取全文；notes 是必须让人看见的选版提示。文本模式打到标准输出，JSON 模式打到标准错误，避免污染 JSON。
async function pickLaw(name, flags, { json = false, full = false } = {}) {
  const { chosen, same, others, asOf } = await resolve(name, { asOf: flags["as-of"], version: flags.version });
  let law = await getLaw(chosen.bbbs, { noCache: flags["no-cache"] === true, row: chosen });
  if (full && law.lite) law = await getLaw(chosen.bbbs, { noCache: true, row: chosen });
  const notes = versionNotes({ chosen: law, same, asOf });
  const otherTitles = others.filter((r) => r.bbbs !== law.bbbs).map((r) => r.title);
  if (otherTitles.length) {
    notes.unshift(`提示：没有标题完全等于「${name}」的条目，按最接近的「${law.title}」处理。其他候选：${otherTitles.join("；")}`);
  }
  const newer = (await findAmendments(law)).filter((x) => (x.gbrq || "") > (law.gbrq || ""));
  if (asOf && newer.length) {
    notes.push(`本文本之后有 ${newer.length} 份修改文件涉及本法，以下条文反映的是 ${law.gbrq} 这一版的面貌。`);
  } else {
    for (const x of newer.filter((y) => y.kind !== "打包修改决定")) {
      notes.push(
        `注意：本文本公布后，该法又有${x.kind}：《${x.title}》（${x.gbrq} 公布，${x.sxrq || "施行日期未标注"} 施行）。` +
          "本文本可能没有并入这些改动，引用前用 article 或 grep 取该文件的原文核对。"
      );
    }
    for (const x of newer.filter((y) => y.kind === "打包修改决定")) {
      notes.push(
        `注意：本文本公布后，《${x.title}》（${x.gbrq} 公布，${x.sxrq || "施行日期未标注"} 施行）的正文提到了本法。` +
          "数据库里的合并文本可能还没并入这类打包修改，引用前用 grep 在该决定里查本法名称，确认被引用的条文有没有被改动。"
      );
    }
    if (newer.length) notes.push(`需要核对的文件 bbbs：${newer.map((x) => `${x.title}=${x.bbbs}`).join("；")}`);
  }
  for (const n of notes) (json ? err : out)(n);
  return { law, notes };
}

// ---------- 命令 ----------

async function cmdSearch(flags, pos) {
  const q = pos.join(" ");
  const status = parseStatusFlag(flags.status);
  const organs = parseOrganFlag(flags.organ);
  const type = parseTypeFlag(flags.type, "全部");
  const { total, rows } = await search({
    q,
    type,
    status,
    organs,
    from: flags.from,
    to: flags.to,
    size: Math.min(Number(flags.size) || 10, 100),
    content: flags.content === true,
  });
  if (flags.json === true) return out(JSON.stringify({ total, rows }, null, 2)), 0;
  const scope = [
    flags.content === true ? "范围：正文" : "范围：标题",
    type === "全部" ? "" : `类型：${type}`,
    status ? `时效性：${status.join("、")}` : "",
    organs ? `制定机关：${organs.join("、")}` : "",
    flags.from || flags.to ? `公布日期：${flags.from || "不限"} 至 ${flags.to || "不限"}` : "",
  ].filter(Boolean);
  out(`检索「${q || "全部"}」（${scope.join("，")}）　共 ${total} 条，显示 ${rows.length} 条`);
  out("时效性 | 公布日期 | 施行日期 | 性质 | 标题 | bbbs");
  for (const r of rows) out([r.status, r.gbrq || "—", r.sxrq || "—", r.flxz || "—", r.title, r.bbbs].join(" | "));
  if (!rows.length) out("（没有结果。部门规章、规范性文件、指导性案例不在本库，请到主管部门官网核实。）");
  return 0;
}

async function cmdRecent(flags) {
  const type = parseTypeFlag(flags.type, "法律");
  const status = parseStatusFlag(flags.status);
  const organs = parseOrganFlag(flags.organ);
  const to = flags.to || today();
  const from = flags.from || `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`;
  const limit = Math.min(Number(flags.size) || 100, 500);
  const rows = [];
  let total = 0;
  for (let page = 1; rows.length < limit; page++) {
    const batch = await search({ type, status, organs, from, to, page, size: 100, sort: { order: "gbrq", sort: "DESC" } });
    total = batch.total;
    rows.push(...batch.rows);
    if (batch.rows.length < 100 || rows.length >= total) break;
  }
  const shown = rows.slice(0, limit);
  if (flags.json === true) return out(JSON.stringify({ from, to, type, total, rows: shown }, null, 2)), 0;
  if (flags.md === true) {
    out(`| 名称 | 公布日期 | 施行日期 | 时效性 | 性质 |`);
    out("|---|---|---|---|---|");
    for (const r of shown) out(`| ${r.title} | ${r.gbrq} | ${r.sxrq || "—"} | ${r.status} | ${r.flxz || "—"} |`);
    return 0;
  }
  out(`${from} 至 ${to} 公布的${type === "全部" ? "法律法规" : type}（按公布日期倒序）　共 ${total} 条${total > shown.length ? `，显示前 ${shown.length} 条` : ""}　核对于 ${today()}`);
  out("公布日期 | 施行日期 | 时效性 | 性质 | 标题 | bbbs");
  for (const r of shown) out([r.gbrq || "—", r.sxrq || "—", r.status, r.flxz || "—", r.title, r.bbbs].join(" | "));
  return 0;
}

async function cmdInfo(flags, pos) {
  if (!pos[0]) fail("用法：lookup-law.mjs info <法律名称|bbbs>", 1);
  const { law } = await pickLaw(pos[0], flags, { json: flags.json === true, full: true });
  const decisions = await findAmendments(law);
  if (flags.json === true) return out(JSON.stringify({ ...brief(law), decisions }, null, 2)), 0;
  out(lawHeader(law));
  for (const p of law.preamble.slice(0, 3)) out(p);
  out(`制定机关：${law.zdjg || "未标注"}　性质：${law.flxz || "未标注"}　正文：${law.articles.length} 条`);
  out("\n【历史沿革】数据库收录的同名版本");
  if (!law.history.length) out("  （未收录）");
  for (const h of law.history) out(`${h.bbbs === law.bbbs ? "▶ " : "  "}${h.gbrq}　${h.title}　bbbs=${h.bbbs}`);
  out("\n【修改、废止决定与修正案】用于判断被引用的条文有没有被改动");
  if (!decisions.length) out("  （未检索到）");
  for (const x of decisions) out(`  ${x.kind}　${x.gbrq} 公布　${x.sxrq || "施行日期未标注"} 施行　${x.status}　${x.title}　bbbs=${x.bbbs}`);
  out("\n【相关资料】" + (law.materials.length ? law.materials.join("；") : "（无）"));
  out("\n" + sourceNote(law));
  return 0;
}

async function cmdToc(flags, pos) {
  if (!pos[0]) fail("用法：lookup-law.mjs toc <法律名称|bbbs>", 1);
  const { law } = await pickLaw(pos[0], flags, { json: flags.json === true });
  const groups = new Map();
  for (const a of law.articles) {
    const k = pathText(a.path);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a);
  }
  if (flags.json === true) {
    const outline = [...groups].map(([path, arts]) => ({ path, from: arts[0].label, to: arts[arts.length - 1].label, count: arts.length }));
    return out(JSON.stringify({ ...brief(law), outline }, null, 2)), 0;
  }
  out(lawHeader(law));
  out(`共 ${law.articles.length} 条`);
  for (const [path, arts] of groups) {
    out(`${path ? "［" + path + "］" : "［无章节标题］"}　${arts[0].label}—${arts[arts.length - 1].label}，共 ${arts.length} 条`);
  }
  out("\n" + sourceNote(law));
  return 0;
}

async function cmdArticle(flags, pos) {
  if (pos.length < 2) fail("用法：lookup-law.mjs article <法律名称|bbbs> <条号> [条号…]", 1);
  const nums = parseArticleSpecs(pos.slice(1));
  const { law } = await pickLaw(pos[0], flags, { json: flags.json === true });
  const found = [];
  const missing = [];
  for (const n of nums) {
    const a = law.articles.find((x) => Math.abs(x.n - n) < 1e-6);
    if (a) found.push(a);
    else missing.push(n);
  }
  if (flags.json === true) return out(JSON.stringify({ law: brief(law), articles: found, missing }, null, 2)), missing.length && !found.length ? 3 : 0;
  out(lawHeader(law));
  out();
  if (!law.articles.length) {
    out("本文本无法按“第X条”切分（修改决定、批复、通知类文件通常如此）。改用 grep 按关键词查找原文。");
    out("\n" + sourceNote(law));
    return 3;
  }
  for (const a of found) printArticle(a);
  if (missing.length) out(`没有找到：${missing.join("、")}（本文本共 ${law.articles.length} 条，可用 toc 查看章节与条文范围）`);
  out(sourceNote(law));
  return missing.length && !found.length ? 3 : 0;
}

async function cmdGrep(flags, pos) {
  if (pos.length < 2) fail("用法：lookup-law.mjs grep <法律名称|bbbs> <关键词> [关键词…]", 1);
  const keywords = pos.slice(1);
  const patterns = keywords.map((k) => new RegExp(escapeRe(k), "i"));
  const max = Math.min(Number(flags.max) || 30, 200);
  const { law } = await pickLaw(pos[0], flags, { json: flags.json === true });
  const pool = law.articles.length ? law.articles : law.preamble.map((p) => ({ label: "", path: {}, paragraphs: [p] }));
  const hits = pool.filter((a) => {
    const text = a.paragraphs.join("\n");
    return flags.and === true ? patterns.every((re) => re.test(text)) : patterns.some((re) => re.test(text));
  });
  if (flags.json === true) return out(JSON.stringify({ law: brief(law), total: hits.length, hits: hits.slice(0, max) }, null, 2)), 0;
  out(lawHeader(law));
  out(`关键词：${keywords.join(flags.and === true ? " 且 " : " 或 ")}　命中 ${hits.length} 条${hits.length > max ? `，显示前 ${max} 条` : ""}`);
  out();
  for (const a of hits.slice(0, max)) {
    if (flags.full === true || !a.label) {
      printArticle(a);
      continue;
    }
    const where = pathText(a.path);
    if (where) out(`［${where}］`);
    out(`${a.label}　${a.paragraphs[0]}`);
    a.paragraphs.slice(1).forEach((p) => {
      if (patterns.some((re) => re.test(p))) out(`　　${p}`);
    });
    out();
  }
  if (!hits.length) out("（没有命中。换个说法试试，法律用语和日常用语常常不同，例如“辞退”对应“解除劳动合同”。）");
  if (hits.length > max) out("（已截断。用更具体的关键词缩小范围，或加 --max。）");
  out(sourceNote(law));
  return 0;
}

// ---------- 入口 ----------

const COMMANDS = { search: cmdSearch, recent: cmdRecent, info: cmdInfo, toc: cmdToc, article: cmdArticle, grep: cmdGrep };

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    out(HELP);
    return cmd ? 0 : 1;
  }
  const run = COMMANDS[cmd];
  if (!run) {
    out(`不认识的命令「${cmd}」。\n\n${HELP}`);
    return 1;
  }
  if (typeof fetch !== "function") fail("当前 Node.js 版本过低（需要 18 及以上），没有内置 fetch。");
  const { pos, flags } = parseArgs(rest);
  try {
    return await run(flags, pos);
  } catch (e) {
    if (e instanceof Fail) {
      out(`查询失败：${e.message}`);
      if (e.code === 2) out(FALLBACK_HINT);
      return e.code;
    }
    out(`查询失败：${e.message}`);
    out(FALLBACK_HINT);
    return 2;
  }
}

process.exitCode = await main();
