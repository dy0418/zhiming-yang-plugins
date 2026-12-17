#!/usr/bin/env node
// 条文核验：到国家法律法规数据库（flk.npc.gov.cn）取条文原文，核对本插件引用的条号。零依赖，需要 Node.js 18 及以上。
//
//   node check-law.mjs                              自检：核对 law-anchors.json 里的全部锚点
//   node check-law.mjs <法律名称> <条号> [条号…]      取条文原文
//   node check-law.mjs <法律名称> --grep <关键词>…    在一部法里按关键词找条文（--and 表示关键词都要出现）
//   node check-law.mjs --find <关键词>               按标题找法，看有几个版本、时效性如何
//
// 条号可以写阿拉伯数字（16、14-18，260.1 表示第二百六十条之一），也可以写汉字（第十六条）。
// 选项：--json 输出 JSON；--no-cache 不用本地缓存；--force 自检时不沿用近 7 天的结果；--full 自检时打印每条完整原文。
//
// 退出码：0 查询成功或全部锚点一致；1 用法错误；2 网络或接口故障；3 有锚点对不上，或者没有找到。
//
// 数据库只收录宪法、法律、行政法规、监察法规、地方法规、司法解释；部门规章、规范性文件不在库内，
// 这些要联网到主管部门官网核对。
// 站点有防护设备，请求过密时会返回网页而不是数据。脚本固定间隔请求，遇到这种情况只会等待后重试，不做绕过。

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const BASE = "https://flk.npc.gov.cn";
const UA = "sanbao-career-lifecycle/0.1.0 (Cursor plugin; low-volume statute check)";
const CACHE_DIR = join(tmpdir(), "sanbao-career-cache");
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// 两次请求之间的最小间隔。环境变量只能把它调得更慢，不能调得更快。
const MIN_INTERVAL_MS = Math.max(1200, Number(process.env.SANBAO_CHECK_MIN_INTERVAL_MS) || 0);
const RETRY_WAITS_MS = [8000, 30000, 90000];
// 打包修改决定（标题只写第一部法的名称）只核对本文本公布之后、且落在近三年内的。
const PACKAGE_WINDOW_DAYS = 1095;
const PACKAGE_MAX_DOWNLOADS = 24;
const MAX_ARTICLES_PER_CALL = 60;
const ANCHORS_FILE = join(dirname(fileURLToPath(import.meta.url)), "law-anchors.json");
const SELFCHECK_FILE = join(CACHE_DIR, "selfcheck.json");
const SELFCHECK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const EXCERPT_CHARS = 60;

const STATUS = { 1: "已废止", 2: "已修改", 3: "有效", 4: "尚未生效" };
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
const ORGAN_CODES = { 全国人大: 100, 全国人大常委会: 110, 国务院: 120 };
const FALLBACK_HINT = "可改用联网检索工具，到 flk.npc.gov.cn、www.gov.cn 或主管部门官网人工核对，并在成稿里如实标注这一条的核对状态。";

const HELP = `条文核验（国家法律法规数据库 flk.npc.gov.cn）

用法：
  node check-law.mjs                              自检：核对 law-anchors.json 里的全部锚点
  node check-law.mjs <法律名称> <条号> [条号…]      取条文原文
  node check-law.mjs <法律名称> --grep <关键词>…    在一部法里按关键词找条文
  node check-law.mjs --find <关键词>               按标题找法

说明：
  不带参数      核对插件自己引用的全部条号：每条锚点要能在库里找到，且关键词还在原文里。
                全部一致的结果保留 7 天，期间不再访问数据库；加 --force 立即重新核对。
  取条文        条号可写 16、14-18、260.1（第二百六十条之一）或 第十六条。
  --grep        多个关键词默认“或”，--and 为“且”。日常说法和法律用语常常不同，例如“辞退”对应“解除劳动合同”。
  --find        列出标题相符的各个版本及其时效性。

每次取条文都会检查：选中的是不是“有效”版本，有没有尚未生效的新版本，本文本公布后有没有修改决定涉及它。有就先打印“注意”。
“注意”必须逐条处理，处理不了的条号不要写进成稿。

选项：--json 输出 JSON；--no-cache 不用本地缓存；--force 自检时不沿用近 7 天的结果；--full 自检时打印完整原文。
退出码：0 成功或全部一致；1 用法错误；2 网络或接口故障；3 有锚点对不上，或没有找到。

站点对访问频率有限制：每次请求至少间隔 1.2 秒，取一部新法的全文通常要十几秒。
同一部法的多个条文合并成一次调用，不要成批下载，也不要并行启动多个查询。
数据库只收录宪法、法律、行政法规、监察法规、地方法规、司法解释；部门规章、规范性文件不在本库。`;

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
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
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
const addDays = (date, n) => {
  const d = new Date(date + "T00:00:00");
  d.setDate(d.getDate() + n);
  return ymd(d);
};
const indent = (text, n) =>
  text
    .split("\n")
    .map((l) => " ".repeat(n) + l)
    .join("\n");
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

// ---------- 检索与选版 ----------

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

async function search({ q = "", type, organs, from, to, page = 1, size = 10, sort } = {}) {
  const body = {
    searchRange: 1,
    sxrq: [],
    gbrq: from || to ? [from || "1949-10-01", to || today()] : [],
    sxx: [],
    searchType: 1,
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

// 文本属于哪一类。按 bbbs 取详情时没有分类代码，只能看性质名称。
const isStatute = (law) => LAW_CODES.has(law.flfgCodeId) || law.flxz === "法律";
const isStateCouncilRegulation = (law) => REGULATION_CODES.has(law.flfgCodeId) || law.flxz === "行政法规";

// 按名称选定一个版本。name 是 32 位 bbbs 时直接取该版本；
// 否则只用标题完全一致（或只多一个“中华人民共和国”前缀）的条目；同名里优先“有效”，再按公布日期新的优先。
async function resolve(name) {
  if (isId(name)) return { chosen: normRow((await api(`/law-search/search/flfgDetails?bbbs=${name}`)).data), same: [], others: [] };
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
function versionNotes({ chosen, same }) {
  const notes = [];
  for (const r of same) {
    if (r.sxx === 4 && (r.gbrq || "") > (chosen.gbrq || "")) {
      notes.push(`该法已有尚未生效的新版本（${r.gbrq} 公布，${r.sxrq || "施行日期未标注"} 施行）。成稿里要同时说明现行规定和即将生效的变化。`);
    }
  }
  if (chosen.sxx === 2) notes.push("选中的文本标注为「已修改」：被引用的条文可能已被改动，先确认现行文本。");
  if (chosen.sxx === 1) notes.push("选中的文本已废止，只能用于说明行为发生时的法律状态，不能作为现行依据。");
  if (chosen.sxx === 4) notes.push(`选中的文本尚未生效（${chosen.sxrq || "施行日期未标注"} 施行），只能用于说明即将发生的变化。`);
  if (chosen.sxx == null) notes.push("数据库未标注该文本的时效性，请确认有没有后续修改或废止。");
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
  if (eocd < 0) fail("下载到的文件不是 Word 文档（缺少 zip 目录）", 2);
  const count = buf.readUInt16LE(eocd + 10);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (cdOff === 0xffffffff) fail("下载到的 Word 文档使用了不支持的 ZIP64 格式", 2);
  let p = cdOff;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) fail("下载到的 Word 文档目录损坏", 2);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    if (buf.subarray(p + 46, p + 46 + nlen).toString("utf8") === name) {
      if (buf.readUInt32LE(lho) !== 0x04034b50) fail("下载到的 Word 文档本地文件头损坏", 2);
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
      const data = buf.subarray(start, start + csize);
      return method === 0 ? data : inflateRawSync(data);
    }
    p += 46 + nlen + elen + clen;
  }
  return fail(`Word 文档里没有 ${name}`, 2);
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
function segment(paragraphs) {
  const articles = [];
  const preamble = [];
  let path = { 编: "", 章: "", 节: "" };
  let last = 0;
  let cur = null;
  for (const text of paragraphs) {
    const h = text.length <= 60 ? RE_HEADING.exec(text) : null;
    if (h) {
      const kind = h[1] || "章";
      if (kind === "编") path = { 编: text, 章: "", 节: "" };
      else if (kind === "章") path = { ...path, 章: text, 节: "" };
      else path = { ...path, 节: text };
      cur = null;
      continue;
    }
    const m = RE_ARTICLE.exec(text);
    if (m) {
      const n = cnNum(m[1]) + (m[2] ? cnNum(m[2]) / 10 : 0);
      if (n > last && n < Math.floor(last + 1e-6) + 3) {
        cur = { n, label: `第${m[1]}条${m[2] ? "之" + m[2] : ""}`, path: { ...path }, paragraphs: [text.slice(m[0].length).trim()] };
        articles.push(cur);
        last = n;
        continue;
      }
    }
    if (cur) cur.paragraphs.push(text);
    else preamble.push(text);
  }
  return { articles, preamble };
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

// 取一部法的全文并切成条文。row 是检索结果里的那一条；给了 row 就不必再查详情，省一次请求。
async function getLaw(bbbs, { noCache = false, row = null } = {}) {
  if (!noCache) {
    const hit = readCache(bbbs);
    if (hit) return hit;
  }
  const dl = (await api(`/law-search/download/pc?format=docx&bbbs=${bbbs}&fileId=`)).data;
  let buf;
  try {
    buf = await http(dl.url, { asBuffer: true, timeout: 60000 });
  } catch (e) {
    if (e instanceof Fail) throw e;
    fail(`条文原文下载失败：${e.message}`);
  }
  if (buf.length < 4 || buf.subarray(0, 2).toString("latin1") !== "PK") fail("下载到的条文原文不是有效的 Word 文档");
  const { articles, preamble } = segment(docxParagraphs(buf));
  const r = row || {};
  const law = {
    bbbs,
    title: r.title || bbbs,
    gbrq: r.gbrq || "",
    sxrq: r.sxrq || "",
    sxx: r.sxx ?? null,
    status: STATUS[r.sxx] || "未标注",
    flxz: r.flxz || "",
    flfgCodeId: r.flfgCodeId ?? null,
    zdjg: r.zdjg || "",
    preamble,
    articles,
    fetchedAt: new Date().toISOString(),
  };
  writeCache(law);
  return law;
}

const lawHeader = (law) => `《${law.title}》（${law.zdjg || law.flxz || "性质未标注"}；${law.gbrq || "公布日期未标注"} 公布，${law.sxrq || "施行日期未标注"} 施行；时效性：${law.status}）`;
const pathText = (p) => [p.编, p.章, p.节].filter(Boolean).join(" › ");
const brief = (law) => ({ ...law, preamble: undefined });
const flatText = (a) => a.paragraphs.join("\n");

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
    fail(`无法识别条号「${s}」，请写 16、14-18、260.1 或 第十六条`, 1);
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
      err(`本文本公布后有 ${r.total} 份打包修改决定，其中 ${todo.length} 份需要下载，超过单次上限 ${PACKAGE_MAX_DOWNLOADS}，只核对最新的 ${PACKAGE_MAX_DOWNLOADS} 份。`);
      todo.length = PACKAGE_MAX_DOWNLOADS;
    }
    if (todo.length) err(`正在核对 ${from} 之后的修改决定是否涉及本法（需下载 ${todo.length} 份，之后走缓存）…`);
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

// 选版并取全文。notes 是必须让人看见的选版与修改提示；explain 用来给已经核对过的提示附上说明。
async function pickLaw(name, flags, { explain } = {}) {
  const { chosen, same, others } = await resolve(name);
  let law = await getLaw(chosen.bbbs, { noCache: flags["no-cache"] === true, row: chosen });
  const notes = versionNotes({ chosen: law, same });
  const otherTitles = others.filter((r) => r.bbbs !== law.bbbs).map((r) => r.title);
  if (otherTitles.length) {
    notes.unshift(`提示：没有标题完全等于「${name}」的条目，按最接近的「${law.title}」处理。其他候选：${otherTitles.join("；")}`);
  }
  const newer = (await findAmendments(law)).filter((x) => (x.gbrq || "") > (law.gbrq || ""));
  // explain 里按 bbbs 记着已经核对过的修改文件：这些不再逐份报警，只合并成一句“已核对”。
  const known = explain || {};
  const checked = newer.filter((x) => known[x.bbbs]);
  const fresh = newer.filter((x) => !known[x.bbbs]);
  for (const x of fresh.filter((y) => y.kind !== "打包修改决定")) {
    notes.push(
      `本文本公布后，该法又有${x.kind}：《${x.title}》（${x.gbrq} 公布，${x.sxrq || "施行日期未标注"} 施行）。` +
        "数据库里的文本可能没有并入这些改动，引用的条文如有疑问，用 --grep 在该决定里查本法名称。"
    );
  }
  for (const x of fresh.filter((y) => y.kind === "打包修改决定")) {
    notes.push(
      `本文本公布后，《${x.title}》（${x.gbrq} 公布，${x.sxrq || "施行日期未标注"} 施行）的正文提到了本法。` +
        "数据库里的合并文本可能还没并入这类打包修改，引用的条文如有疑问，用 --grep 在该决定里查本法名称。"
    );
  }
  if (fresh.length) notes.push(`需要留意的文件：${fresh.map((x) => `${x.title}（bbbs=${x.bbbs}）`).join("；")}`);
  if (checked.length) {
    notes.push(
      `已核对：本文本公布后有 ${checked.length} 份修改文件涉及本法，都不涉及这里引用的条文——${[...new Set(checked.map((x) => known[x.bbbs]))].join("；")}`
    );
  }
  return {
    law,
    notes: notes.map((n) => {
      const hit = Object.entries(known).find(([k]) => k && n.includes(k));
      return hit ? `${n}　→ ${hit[1]}` : n;
    }),
  };
}

let anchorsGroups;
function loadGroups() {
  if (!anchorsGroups) {
    try {
      anchorsGroups = JSON.parse(readFileSync(ANCHORS_FILE, "utf8"));
    } catch {
      anchorsGroups = [];
    }
  }
  return anchorsGroups;
}
// 单独取条文时，如果这部法在锚点清单里，也用上清单里记下的核对说明。
const explainFor = (name) => {
  const g = loadGroups().find((x) => x.law === name);
  return g ? g.explain : undefined;
};

const hasKeywords = (a, patterns, and) => {
  const text = flatText(a);
  return and ? patterns.every((re) => re.test(text)) : patterns.some((re) => re.test(text));
};

// ---------- 命令 ----------

async function cmdFind(flags, pos) {
  const q = [flags.find, ...pos].filter((x) => typeof x === "string").join(" ").trim();
  if (!q) fail("用法：check-law.mjs --find <关键词>", 1);
  const { total, rows } = await search({ q, size: 15 });
  if (flags.json === true) return out(JSON.stringify({ total, rows }, null, 2)), 0;
  out(`按标题检索「${q}」　共 ${total} 条，显示 ${rows.length} 条`);
  out("时效性 | 公布日期 | 施行日期 | 性质 | 标题 | bbbs");
  for (const r of rows) out([r.status, r.gbrq || "—", r.sxrq || "—", r.flxz || "—", r.title, r.bbbs].join(" | "));
  if (!rows.length) out("（没有结果。部门规章、规范性文件不在本库，请到主管部门官网核实。）");
  return 0;
}

async function cmdArticle(flags, pos) {
  const nums = parseArticleSpecs(pos.slice(1));
  const json = flags.json === true;
  const { law, notes } = await pickLaw(pos[0], flags, { explain: explainFor(pos[0]) });
  const found = [];
  const missing = [];
  for (const n of nums) {
    const a = law.articles.find((x) => Math.abs(x.n - n) < 1e-6);
    if (a) found.push(a);
    else missing.push(n);
  }
  const code = missing.length && !found.length ? 3 : 0;
  if (json) return out(JSON.stringify({ law: brief(law), notes, articles: found, missing }, null, 2)), code;
  for (const n of notes) out(n);
  out(lawHeader(law));
  out();
  if (!law.articles.length) {
    out("本文本无法按“第X条”切分（修改决定、批复、通知类文件通常如此）。改用 --grep 按关键词查找原文。");
    out("\n" + sourceNote(law));
    return 3;
  }
  for (const a of found) printArticle(a);
  if (missing.length) out(`没有找到：${missing.join("、")}（本文本共 ${law.articles.length} 条）`);
  out(sourceNote(law));
  return code;
}

async function cmdGrep(flags, pos) {
  const keywords = [flags.grep, ...pos.slice(1)].filter((x) => typeof x === "string" && x);
  if (!pos[0] || !keywords.length) fail("用法：check-law.mjs <法律名称> --grep <关键词> [关键词…]", 1);
  const patterns = keywords.map((k) => new RegExp(escapeRe(k), "i"));
  const max = Math.min(Number(flags.max) || 30, 200);
  const and = flags.and === true;
  const json = flags.json === true;
  const { law, notes } = await pickLaw(pos[0], flags, { explain: explainFor(pos[0]) });
  const pool = law.articles.length ? law.articles : law.preamble.map((p) => ({ n: 0, label: "", path: {}, paragraphs: [p] }));
  const hits = pool.filter((a) => hasKeywords(a, patterns, and));
  if (json) return out(JSON.stringify({ law: brief(law), notes, total: hits.length, hits: hits.slice(0, max) }, null, 2)), 0;
  for (const n of notes) out(n);
  out(lawHeader(law));
  out(`关键词：${keywords.join(and ? " 且 " : " 或 ")}　命中 ${hits.length} 条${hits.length > max ? `，显示前 ${max} 条` : ""}`);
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
  if (!hits.length) out("（没有命中。换个说法试试，日常说法和法律用语常常不同。）");
  if (hits.length > max) out("（已截断。用更具体的关键词缩小范围，或加 --max。）");
  out(sourceNote(law));
  return 0;
}

// ---------- 自检 ----------

function readMemo() {
  try {
    return JSON.parse(readFileSync(SELFCHECK_FILE, "utf8"));
  } catch {
    return null;
  }
}

function writeMemo(memo) {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(SELFCHECK_FILE, JSON.stringify(memo));
  } catch {
    // 记不下来只是下次多核对一遍
  }
}

async function cmdSelfCheck(flags) {
  const json = flags.json === true;
  let groups;
  try {
    groups = JSON.parse(readFileSync(ANCHORS_FILE, "utf8"));
  } catch (e) {
    fail(`读不到锚点清单 law-anchors.json：${e.message}`, 1);
  }
  if (!json) {
    const memo = readMemo();
    const age = memo ? Date.now() - Date.parse(memo.checkedAt) : Infinity;
    // 锚点清单改过（指纹不同）就不沿用旧结果。
    if (memo && memo.ok && memo.print === JSON.stringify(groups) && flags.force !== true && age < SELFCHECK_TTL_MS) {
      out(`这是 ${memo.checkedOn} 的自检结果（${Math.floor(age / 86400000)} 天前核对，7 天内沿用；加 --force 重新核对${flags.full === true ? "" : "，加 --full 看每条详情"}）。`);
      out(flags.full === true ? memo.report : memo.brief);
      return 0;
    }
  }

  // report 含每条锚点的详情；brief 每部法一行，供沿用旧结果时打印。
  const report = [];
  const brief = [];
  const say = (s = "") => {
    report.push(s);
    brief.push(s);
  };
  const detail = (s = "") => report.push(s);
  const summary = { laws: 0, anchors: 0, ok: 0, changed: 0, missing: 0, unverified: 0 };
  const checkedOn = today();
  const result = { checkedOn, laws: [] };
  const full = flags.full === true;
  let networkFailed = false;
  say(`条文锚点自检　核对于 ${checkedOn}`);

  for (const g of groups) {
    const entry = { law: g.law, anchors: [] };
    result.laws.push(entry);
    summary.laws++;
    summary.anchors += g.anchors.length;
    say();
    let picked;
    try {
      picked = await pickLaw(g.law, flags, { explain: g.explain });
    } catch (e) {
      networkFailed = true;
      entry.error = e.message;
      summary.unverified += g.anchors.length;
      say(`✗ ${g.law}：没能核对——${e.message}`);
      for (const an of g.anchors) entry.anchors.push({ article: an.article, status: "unverified" });
      continue;
    }
    const { law, notes } = picked;
    Object.assign(entry, { title: law.title, status: law.status, gbrq: law.gbrq, sxrq: law.sxrq, articles: law.articles.length, notes });
    const anchorLines = [];
    for (const an of g.anchors) {
      const a = law.articles.find((x) => Math.abs(x.n - an.article) < 1e-6);
      const label = a ? a.label : `第 ${an.article} 条`;
      if (!a) {
        summary.missing++;
        entry.anchors.push({ article: an.article, status: "missing" });
        anchorLines.push(`  ✗ ${label}　本库里没有这一条（全文共 ${law.articles.length} 条）`);
        continue;
      }
      const text = flatText(a);
      const keywords = String(an.expect ?? "").split(/\s+/).filter(Boolean);
      const hit = keywords.every((k) => text.includes(k));
      const flat = text.replace(/\s+/g, " ");
      entry.anchors.push({ article: an.article, label, expect: an.expect, status: hit ? "ok" : "changed", text, holds: an.holds });
      if (hit) {
        summary.ok++;
        anchorLines.push(`  ✓ ${label}　「${keywords.join(" ")}」`);
        anchorLines.push(indent(full || !keywords.length ? flat : flat.length > EXCERPT_CHARS ? flat.slice(0, EXCERPT_CHARS) + "…" : flat, 6));
      } else {
        summary.changed++;
        anchorLines.push(`  ✗ ${label}　关键词「${keywords.join(" ") || "未填"}」没有全部出现在原文里。条文可能改过，或者条号记错了：`);
        anchorLines.push(indent(flat, 6));
      }
    }
    const okHere = entry.anchors.filter((x) => x.status === "ok").length;
    const short = law.title.replace(/^中华人民共和国/, "");
    say(
      `${okHere === g.anchors.length ? "✓" : "✗"} ${short}（${law.sxrq || law.gbrq || "日期未标注"} ${law.sxrq ? "施行" : "公布"}，${law.status}）　${okHere}/${g.anchors.length} 条一致`
    );
    for (const n of notes) {
      if (n.startsWith("已核对：")) detail(`  ${n}`);
      else say(`  注意：${n}`);
    }
    detail(`${lawHeader(law)}　${g.anchors.length} 条锚点`);
    if (g.note) detail(`  说明：${g.note}`);
    report.push(...anchorLines);
  }

  say();
  say(
    `自检结果：${summary.laws} 部法，${summary.anchors} 条锚点；${summary.ok} 条关键词命中，${summary.changed} 条对不上，${summary.missing} 条找不到，${summary.unverified} 条没能核对。`
  );
  say("「命中」只说明关键词还在这一条里，不代表条文一个字没改；成稿里要写明条文的具体内容时，仍要读原文。对不上的条目在重新核对前不要引用。");
  const allOk = summary.changed + summary.missing + summary.unverified === 0;
  if (json) {
    out(JSON.stringify({ ...result, summary }, null, 2));
  } else {
    for (const l of report) out(l);
    if (allOk) {
      writeMemo({
        checkedAt: new Date().toISOString(),
        checkedOn,
        ok: true,
        print: JSON.stringify(groups),
        report: report.join("\n"),
        brief: brief.join("\n"),
      });
    }
  }
  if (allOk) return 0;
  return networkFailed && !summary.ok ? 2 : 3;
}

// ---------- 入口 ----------

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    out(HELP);
    return 0;
  }
  if (typeof fetch !== "function") fail("当前 Node.js 版本过低（需要 18 及以上），没有内置 fetch。");
  const { pos, flags } = parseArgs(argv);
  try {
    if (flags.find !== undefined) return await cmdFind(flags, pos);
    if (!pos.length) return await cmdSelfCheck(flags);
    if (flags.grep !== undefined) return await cmdGrep(flags, pos);
    if (pos.length < 2) fail(`没有给条号。用法：check-law.mjs ${pos[0]} <条号> [条号…]，或者加 --grep <关键词> 按关键词找。`, 1);
    return await cmdArticle(flags, pos);
  } catch (e) {
    out(`查询失败：${e.message}`);
    if (!(e instanceof Fail)) out(e.stack || "");
    if (!e.code || e.code === 2) out(FALLBACK_HINT);
    return e instanceof Fail ? e.code : 2;
  }
}

process.exitCode = await main();
