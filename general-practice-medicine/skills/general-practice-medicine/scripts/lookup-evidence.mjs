#!/usr/bin/env node
// 医学文献与指南的引文核验：按 DOI、PMID、题名到 PubMed、Europe PMC、Crossref 取规范记录，核对题名、期刊、年份、作者；
// 取摘要原文；在开放获取全文里按关键词找原句。零依赖，需要 Node.js 18 及以上。
//
//   node lookup-evidence.mjs doi <DOI> [DOI…]
//   node lookup-evidence.mjs pmid <PMID> [PMID…]
//   node lookup-evidence.mjs title "<题名>" [--year YYYY] [--rows 5]
//   node lookup-evidence.mjs search "<检索词>" [--from YYYY] [--to YYYY] [--rows 10] [--sort date|relevance] [--source pubmed,epmc,crossref]
//   node lookup-evidence.mjs abstract <PMID|DOI|题名>
//   node lookup-evidence.mjs grep <PMCID|PMID> "<正则>" [--context 240] [--max 12]
//
// 公共参数：--json 输出 JSON；--no-cache 不用本地缓存。
// 退出码：0 成功；1 用法错误；2 网络或接口故障；3 没有找到。
//
// 只发送文献的 DOI、PMID、题名和检索词，不发送任何病情或个人信息。请配合：
//   - 写进答案的每一条指南和文献，都用 doi 或 title 取一次规范记录，不凭印象写引文。
//   - 核对摘要和全文里的数值时才用 abstract、grep，一次只查需要的那几处。
//   - 脚本对同一家接口自动排队并保持间隔；不要并行启动多个脚本去查。
// 需要走代理的网络：设置环境变量 NODE_USE_ENV_PROXY=1 和 HTTPS_PROXY（Node.js 24 及以上支持）。
// 可选环境变量 CROSSREF_MAILTO（联系邮箱，带上后 Crossref 给更稳定的服务）、NCBI_API_KEY。

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Fail, fail, num, oneOf, parseArgs, today } from "./lib/cli.mjs";
import {
  authorsBrief,
  concernNotes,
  formatCitation,
  grepWindows,
  matchLevel,
  mergeRecords,
  normalizeDoi,
  parseCrossrefWork,
  parseEpmc,
  parsePubmedSummary,
  parsePubmedXml,
  similarity,
  titleContains,
  xmlToText,
} from "./lib/evidence-core.mjs";

const UA = "general-practice-medicine-plugin/0.1.0 (Cursor plugin; low-volume citation check)";
const CACHE_DIR = join(tmpdir(), "general-practice-medicine-cache");
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RETRY_WAITS_MS = [3000, 8000, 20000];

const PROVIDERS = {
  pubmed: { base: "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/", pace: 400, label: "PubMed" },
  epmc: { base: "https://www.ebi.ac.uk/europepmc/webservices/rest/", pace: 1000, label: "Europe PMC" },
  crossref: { base: "https://api.crossref.org/", pace: 1500, label: "Crossref" },
};

const HELP = `医学文献与指南的引文核验（PubMed、Europe PMC、Crossref）

用法：
  node lookup-evidence.mjs doi <DOI> [DOI…]
  node lookup-evidence.mjs pmid <PMID> [PMID…]
  node lookup-evidence.mjs title "<题名>" [--year YYYY] [--rows 5]
  node lookup-evidence.mjs search "<检索词>" [--from YYYY] [--to YYYY] [--rows 10] [--sort date|relevance]
                                 [--source pubmed,epmc,crossref]
  node lookup-evidence.mjs abstract <PMID|DOI|题名>
  node lookup-evidence.mjs grep <PMCID|PMID> "<正则>" [--context 240] [--max 12]

说明：
  doi       取一条文献的规范记录：题名、作者、期刊、年份、卷期页。三家接口互相补充；三家都没有，多半是 DOI 记错了。
  pmid      按 PubMed 编号取规范记录。
  title     按题名找文献，按题名相似度排序。用来核对一条引文是否存在、题名和年份写得对不对。
  search    按关键词找文献。--from、--to 限出版年份（找某部指南之后有没有新版本时用）。
  abstract  取摘要原文，可以给 PMID、DOI 或题名（按题名时会先检索，取最相符的一篇）。用来核对研究或指南摘要里的数值。
  grep      在开放获取全文（PMC）里按正则找原句，连同前后文一起返回。给 PMID 时自动换成 PMCID。
  --json    输出 JSON（提示信息不进 JSON）。
  --no-cache 不用本地缓存。

退出码：0 成功；1 用法错误；2 网络或接口故障；3 没有找到。

各家的覆盖面：PubMed、Europe PMC 收录国际期刊，中文期刊基本只在 Crossref 有登记。
中文指南的数值多数不在这些数据库里，要用联网检索打开发布机构的原文核对。

查询失败时的退路：改用联网检索，在发布机构、期刊官网或 PubMed 网页上人工核对，并在答案里如实标注这条引文的核验状态。
每次请求的间隔：PubMed 0.4 秒，Europe PMC 1 秒，Crossref 1.5 秒；遇到限流只会等待后重试，不做任何绕过。`;

const FALLBACK_HINT =
  "可改用联网检索工具，在 PubMed 网页（pubmed.ncbi.nlm.nih.gov）、Europe PMC 网页或期刊官网人工核对，并在答案里如实标注这条引文的核验状态。";

// ---------- 基础 ----------

const out = (s = "") => process.stdout.write(s + "\n");
const err = (s = "") => process.stderr.write(s + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const snippet = (s) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t ? `：${t.slice(0, 200)}` : "";
};

class Transient extends Error {
  constructor(message, retryAfter) {
    super(message);
    this.retryAfter = retryAfter;
  }
}

const describe = (e) => (e.name === "AbortError" ? "请求超时" : (e.cause && e.cause.code) || e.message);

// 同一家接口的请求排队串行发出，并保持间隔；不同接口之间可以并行。
const queues = {};
function queued(provider, fn) {
  const job = (queues[provider] || Promise.resolve())
    .catch(() => {})
    .then(fn);
  queues[provider] = job;
  return job;
}

const nextAt = {};

async function http(provider, path, { timeout = 25000, raw = false, retries } = {}) {
  const p = PROVIDERS[provider];
  const url = p.base + path;
  const limit = retries ?? RETRY_WAITS_MS.length;
  for (let attempt = 0; ; attempt++) {
    const wait = (nextAt[provider] || 0) - Date.now();
    if (wait > 0) await sleep(wait);
    nextAt[provider] = Date.now() + p.pace;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": UA, Accept: raw ? "application/xml, text/xml, */*" : "application/json" },
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (res.status === 429 || res.status === 408 || res.status >= 500) throw new Transient(`HTTP ${res.status}`, res.headers.get("retry-after"));
      if (res.status === 404) fail(`${p.label} 里没有这个记录（HTTP 404）`, 3);
      if (res.status === 400) fail(`${p.label} 认为查询格式有误（HTTP 400）${snippet(text)}`, 1);
      if (!res.ok) fail(`${p.label} 拒绝了请求（HTTP ${res.status}）${snippet(text)}`, 2);
      if (raw) return text;
      try {
        return JSON.parse(text);
      } catch {
        throw new Transient("返回的不是数据");
      }
    } catch (e) {
      if (e instanceof Fail) throw e;
      clearTimeout(timer);
      if (attempt >= limit) fail(`${p.label} 限流或暂时不可用（${describe(e)}，已重试 ${attempt} 次）`, 2);
      const seconds = Number(e.retryAfter);
      const pause = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 60) * 1000 : RETRY_WAITS_MS[attempt];
      err(`${p.label} 暂时没有正常响应（${describe(e)}），${Math.round(pause / 1000)} 秒后重试（第 ${attempt + 1} 次）…`);
      await sleep(pause);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Fail 之类的预期失败转成结果对象，不让一家接口的问题毁掉整次查询。 */
async function softly(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    if (e instanceof Fail) return { ok: false, error: e.message, code: e.code };
    throw e;
  }
}

// ---------- 缓存：引文不会变，取过一次就留在本机 ----------

let useCache = true;

// 缓存键带着版本号：解析逻辑变了就升一位，旧的缓存记录不会再被读出来
const CACHE_VERSION = 3;
function readCache(kind, id) {
  const file = join(CACHE_DIR, `${CACHE_VERSION}-${kind}-${createHash("sha1").update(id).digest("hex").slice(0, 24)}.json`);
  if (!existsSync(file)) return null;
  try {
    if (Date.now() - statSync(file).mtimeMs > CACHE_TTL_MS) return null;
    const hit = JSON.parse(readFileSync(file, "utf8"));
    return hit.kind === kind && hit.id === id ? hit.value : null;
  } catch {
    return null;
  }
}

function writeCache(kind, id, value) {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(join(CACHE_DIR, `${CACHE_VERSION}-${kind}-${createHash("sha1").update(id).digest("hex").slice(0, 24)}.json`), JSON.stringify({ kind, id, value }));
  } catch {
    // 缓存写不进去不影响结果
  }
}

async function cached(kind, id, fn) {
  if (useCache) {
    const hit = readCache(kind, id);
    if (hit !== null) return hit;
  }
  const value = await fn();
  if (useCache) writeCache(kind, id, value);
  return value;
}

// ---------- PubMed ----------

async function pubmedSearch(term, { rows = 10, from, to, sort = "relevance" } = {}) {
  const q = new URLSearchParams({ db: "pubmed", term, retmode: "json", retmax: String(rows), sort: sort === "date" ? "pub_date" : "relevance" });
  if (from || to) {
    q.set("datetype", "pdat");
    q.set("mindate", from || "1800");
    q.set("maxdate", to || String(new Date().getFullYear() + 1));
  }
  const j = await queued("pubmed", () => http("pubmed", `esearch.fcgi?${q}`));
  const r = j.esearchresult || {};
  // PubMed 会改写检索式（querytranslation），找不到引号短语时直接返回空并给出警告。这两样都要带回去，
  // 否则“0 条”分不清是真没有，还是检索式写得让它没法匹配。
  const notes = [...Object.values(r.errorlist || {}), ...Object.values(r.warnings || {})].flat().map(String);
  return { count: Number(r.count) || 0, ids: (r.idlist || []).map(String), translation: typeof r.querytranslation === "string" ? r.querytranslation : "", notes };
}

async function pubmedSummary(ids) {
  if (!ids.length) return [];
  const j = await queued("pubmed", () => http("pubmed", `esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(",")}`));
  return (j.result?.uids || []).map((id) => parsePubmedSummary(j.result[id])).filter((r) => r && r.title);
}

async function pubmedByDoi(doi) {
  const { ids } = await pubmedSearch(`${doi}[doi]`, { rows: 1 });
  return (await pubmedSummary(ids))[0] || null;
}

async function pubmedXml(ids) {
  return cached("pubmed-article", ids.join(","), async () =>
    parsePubmedXml(await queued("pubmed", () => http("pubmed", `efetch.fcgi?db=pubmed&retmode=xml&id=${ids.join(",")}`, { raw: true }))),
  );
}

// ---------- Europe PMC ----------

async function epmcSearch(query, { rows = 10, sort = "relevance", core = false } = {}) {
  const q = new URLSearchParams({ query, format: "json", resultType: core ? "core" : "lite", pageSize: String(rows) });
  if (sort === "date") q.set("sort", "P_PDATE_D desc");
  const j = await queued("epmc", () => http("epmc", `search?${q}`, { timeout: 15000, retries: 1 }));
  return { count: Number(j.hitCount) || 0, records: (j.resultList?.result || []).map(parseEpmc).filter(Boolean) };
}

async function epmcByDoi(doi) {
  const { records } = await epmcSearch(`DOI:"${doi}"`, { rows: 1 });
  return records[0] || null;
}

// 这两个全文接口对“没有可机读全文”的文献会直接报错，多等也不会变，所以只重试一次。
async function epmcFullText(pmcid) {
  return queued("epmc", () => http("epmc", `${pmcid}/fullTextXML`, { raw: true, timeout: 20000, retries: 1 }));
}

/** NCBI 的 PMC 全文。没有可取的全文时接口照样返回 200，只是返回的内容里没有 <article>。 */
async function pmcFullText(pmcid) {
  const xml = await queued("pubmed", () => http("pubmed", `efetch.fcgi?db=pmc&retmode=xml&id=${pmcid.replace(/^PMC/i, "")}`, { raw: true, timeout: 40000 }));
  const error = /<error[^>]*>([\s\S]*?)<\/error>/.exec(xml)?.[1];
  if (!/<article[\s>]/.test(xml)) fail(`NCBI PMC 没有给出全文${error ? `（${error.replace(/\s+/g, " ").trim()}）` : ""}`, 3);
  return xml;
}

/** 有没有正文。出版社没有开放全文时，接口照样返回带 <article> 的内容，但里面只有题录和摘要。 */
const hasBody = (xml) => /<body>[\s\S]{200,}<\/body>|<floats-group>/.test(xml);

/**
 * 依次试两家开放全文来源；拿不到时报出各自的原因。
 * 两家都只给摘要时，返回摘要并标上 abstractOnly，让调用方如实说明“只在摘要里找”。
 */
async function fullText(pmcid) {
  const reasons = [];
  let abstractOnly = null;
  for (const [provider, fn] of [
    ["pubmed", () => pmcFullText(pmcid)],
    ["epmc", () => epmcFullText(pmcid)],
  ]) {
    const res = await softly(() => cached(`${provider}-fulltext`, pmcid, fn));
    if (res.ok) {
      if (hasBody(res.value)) return { xml: res.value, provider: PROVIDERS[provider].label };
      if (!abstractOnly) abstractOnly = { xml: res.value, provider: PROVIDERS[provider].label };
      reasons.push(`${PROVIDERS[provider].label}：只开放了摘要，没有正文`);
    } else reasons.push(`${PROVIDERS[provider].label}：${res.error}`);
  }
  if (abstractOnly) return { ...abstractOnly, abstractOnly: true };
  fail(`取不到可机读的开放全文。${reasons.join("；")}。改用 abstract 取摘要，或打开期刊页面核对。`, 3);
}

// ---------- Crossref ----------

const crossrefQuery = (params) => {
  const q = new URLSearchParams(params);
  if (process.env.CROSSREF_MAILTO) q.set("mailto", process.env.CROSSREF_MAILTO);
  return q.toString();
};

async function crossrefWork(doi) {
  const j = await queued("crossref", () => http("crossref", `works/${encodeURIComponent(doi)}`));
  return parseCrossrefWork(j.message);
}

async function crossrefSearch(text, { rows = 5, from } = {}) {
  const params = { "query.bibliographic": text, rows: String(rows) };
  if (from) params.filter = `from-pub-date:${from}-01-01`;
  const j = await queued("crossref", () => http("crossref", `works?${crossrefQuery(params)}`));
  return { count: Number(j.message?.["total-results"]) || 0, records: (j.message?.items || []).map(parseCrossrefWork).filter(Boolean) };
}

// ---------- 输出 ----------

function printRecord(r, notes = []) {
  out(`  DOI    ${r.doi || "—"}　　PMID ${r.pmid || "—"}　　PMCID ${r.pmcid || "—"}`);
  out(`  题名   ${r.title || "（数据库没有返回题名）"}`);
  if (r.authors?.length) out(`  作者   ${authorsBrief(r.authors)}${r.authors.length > 3 ? `（共 ${r.authors.length} 位）` : ""}`);
  // 期刊论文写成“年;卷(期):页”，没有卷期时退回出版日期；图书和文档写出版方、出版地和年份
  const locator = r.volume ? `${r.year};${r.volume}${r.issue ? `(${r.issue})` : ""}${r.pages ? `:${r.pages}` : ""}` : r.date || r.year;
  const where = r.kind === "book" ? [r.publisher, r.location].filter(Boolean).join("，") + (r.year ? `　${r.year}` : "") : [r.journal, locator].filter(Boolean).join("　");
  if (where) out(`  出处   ${where}`);
  if (r.types?.length) out(`  类型   ${r.types.join("; ")}`);
  if (r.citation) out(`  原始   ${r.citation}`);
  out(`  引用   ${formatCitation(r)}`);
  const sources = r.providers?.length ? r.providers : [r.provider];
  out(`  来源   ${sources.join("；")}${r.pmid && sources.includes("PubMed") ? "（PubMed 已收录）" : ""}`);
  if (r.url) out(`  链接   ${r.url}`);
  for (const n of [...concernNotes(r.types, r.comments, r.corrections), ...notes]) out(`  注意   ${n}`);
}

const KIND = [
  [/retract/i, "撤稿"],
  [/guideline/i, "指南"],
  [/meta-analysis|systematic review/i, "系统综述"],
  [/randomized controlled trial/i, "随机对照试验"],
  [/review/i, "综述"],
];
const kindTag = (r) => KIND.filter(([re]) => r.types?.some((t) => re.test(t))).map(([, label]) => label).join("、") || "";

function printList(records) {
  records.forEach((r, i) => {
    const tag = kindTag(r);
    out(`  ${String(i + 1).padStart(2)}. ${r.year || "----"}  ${r.journal || "—"}  ${r.title || "（无题名）"}${tag ? `　〔${tag}〕` : ""}`);
    out(`       DOI ${r.doi || "—"}　　PMID ${r.pmid || "—"}${r.pmcid ? `　　PMCID ${r.pmcid}` : ""}`);
  });
}

const yearFlag = (v, label) => {
  if (v === undefined || v === true) return "";
  if (!/^\d{4}$/.test(String(v).trim())) fail(`${label} 要写成四位年份，收到的是：${v}`);
  return String(v).trim();
};
const rowsFlag = (v, fallback, max = 50) => Math.round(num(v, "--rows", { min: 1, max, fallback }));
const sourcesFlag = (v) => {
  const list = String(v ?? "pubmed,epmc")
    .split(/[+,，、]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const s of list) if (!PROVIDERS[s]) fail(`--source 不认识「${s}」，可选：pubmed、epmc、crossref`);
  return [...new Set(list)];
};

// ---------- 命令 ----------

async function cmdDoi(args) {
  const list = [...new Set(args._.map(normalizeDoi).filter(Boolean))];
  if (!list.length) fail("用法：lookup-evidence.mjs doi <DOI> [DOI…]", 1);
  const checkedAt = today();
  const results = [];
  let code = 0;
  for (const doi of list) {
    if (!/^10\.\d{4,9}\//.test(doi)) {
      results.push({ doi, found: false, error: `「${doi}」不像 DOI（应以 10. 开头，注册机构编号后有一条斜杠）` });
      code = code || 1;
      continue;
    }
    // PubMed 排第一：它收录时作者名是“姓加首字母”的紧凑写法，期刊用标准缩写，更适合直接引用。
    // 后两家的记录只用来补缺和交叉印证。
    const attempts = [
      ["pubmed", () => pubmedByDoi(doi)],
      ["epmc", () => epmcByDoi(doi)],
      ["crossref", () => crossrefWork(doi)],
    ];
    const got = await Promise.all(attempts.map(([provider, fn]) => softly(() => cached(`${provider}-doi`, doi, fn))));
    const records = got.filter((g) => g.ok && g.value).map((g) => g.value);
    const errors = got.filter((g) => !g.ok);
    const notes = [];
    if (!records.length) {
      const unavailable = errors.filter((g) => g.code === 2);
      results.push({
        doi,
        found: false,
        code: unavailable.length ? 2 : 3,
        error: unavailable.length
          ? `没能完成核对：${unavailable.map((g) => g.error).join("；")}`
          : `三家数据库都没有收录这个 DOI，多半是 DOI 记错了。按题名再找一次：lookup-evidence.mjs title "<题名>"`,
      });
      code = code || (unavailable.length ? 2 : 3);
      continue;
    }
    const [rec] = mergeRecords(records);
    const years = [...new Set(records.map((r) => r.year).filter(Boolean))];
    if (years.length > 1) notes.push(`几家数据库给出的出版年份不同（${years.join("、")}）：在线发表年和印刷出版年常常不一样，引用时写明用的是哪一个。`);
    if (errors.length) notes.push(`有一家接口这次不可用（${errors.map((g) => g.error).join("；")}），记录由其余接口提供。`);
    results.push({ doi, found: true, record: rec, notes });
  }
  if (args.json === true) return out(JSON.stringify({ command: "doi", checkedAt, results }, null, 2)), code;
  for (const r of results) {
    if (r.found) {
      out(`DOI ${r.doi}　　核对于 ${checkedAt}`);
      printRecord(r.record, r.notes);
    } else {
      out(`DOI ${r.doi}　　核对于 ${checkedAt}`);
      out(`  没有找到。${r.error}`);
    }
    out();
  }
  if (code === 2) out(FALLBACK_HINT);
  return code;
}

async function cmdPmid(args) {
  const list = [...new Set(args._.map((s) => String(s).trim()).filter(Boolean))];
  if (!list.length) fail("用法：lookup-evidence.mjs pmid <PMID> [PMID…]", 1);
  const bad = list.filter((s) => !/^\d{1,9}$/.test(s));
  if (bad.length) fail(`PMID 应该全是数字，收到的是：${bad.join("、")}`, 1);
  const checkedAt = today();
  let records = await cached("pubmed-summary", list.join(","), () => pubmedSummary(list));
  let missing = list.filter((id) => !records.some((r) => r.pmid === id));
  let note = "";
  // 图书和文档（机构的指南多是这一类）在题录接口里取不到，改从全文接口取
  if (missing.length) {
    const extra = await softly(() => pubmedXml(missing));
    if (extra.ok) {
      records = mergeRecords([...records, ...extra.value]);
      missing = list.filter((id) => !records.some((r) => r.pmid === id));
    } else note = extra.error;
  }
  if (args.json === true) {
    return out(JSON.stringify({ command: "pmid", checkedAt, records, missing }, null, 2)), missing.length && !records.length ? 3 : 0;
  }
  for (const r of records) {
    out(`PMID ${r.pmid}　　核对于 ${checkedAt}`);
    printRecord(r);
    out();
  }
  for (const id of missing) out(`PMID ${id}　　核对于 ${checkedAt}\n  没有找到。PubMed 里没有这个编号，或者编号记错了。${note ? `（另：${note}）` : ""}`);
  return missing.length && !records.length ? (note ? 2 : 3) : 0;
}

// 题名里只要有一个词记错，精确检索就会落空。放宽检索时拿最长、最有辨识度的几个词限定在题名里找：
// 记错的往往只是一个短词（mean 记成 average 这类），其余的长词仍然对得上。
const STOP_WORDS = new Set("the a an of in into for and or to with on by from at as is are was were be been not using use".split(" "));
function relaxedTerms(query) {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words.filter((w) => !STOP_WORDS.has(w)))].sort((a, b) => b.length - a.length).slice(0, 5);
}

/** 按题名找文献：先精确检索，没有相符的再放宽一次。返回按相似度排好的记录、各接口的报错、是否放宽过。 */
async function resolveTitle(query, rows) {
  const tries = await Promise.all([
    softly(async () => {
      let { ids } = await pubmedSearch(`"${query}"[Title]`, { rows });
      if (!ids.length) ids = (await pubmedSearch(`${query}[Title]`, { rows })).ids;
      return pubmedSummary(ids);
    }),
    softly(async () => {
      let { records } = await epmcSearch(`TITLE:"${query}"`, { rows });
      if (!records.length) records = (await epmcSearch(`TITLE:(${query})`, { rows })).records;
      return records;
    }),
    softly(() => crossrefSearch(query, { rows })),
  ]);
  let records = mergeRecords(tries.filter((t) => t.ok).flatMap((t) => t.value));
  let errors = tries.filter((t) => !t.ok).map((t) => t.error);
  const score = () => {
    for (const r of records) r.similarity = similarity(query, r.title);
    records.sort((a, b) => b.similarity - a.similarity || (b.year || "").localeCompare(a.year || ""));
  };
  score();
  // 精确检索找不到相符的题名时放宽一次：多半是题名里有个词记错了，放宽后能把真正的那篇找出来。
  let relaxed = false;
  if (!records.some((r) => r.similarity >= 0.75)) {
    const terms = relaxedTerms(query);
    if (terms.length) {
      relaxed = true;
      const loose = await Promise.all([
        softly(async () => {
          const { ids } = await pubmedSearch(terms.map((t) => `${t}[Title]`).join(" AND "), { rows: 20 });
          return pubmedSummary(ids);
        }),
        softly(async () => (await epmcSearch(terms.map((t) => `TITLE:${t}`).join(" AND "), { rows: 20 })).records),
      ]);
      records = mergeRecords([...records, ...loose.filter((t) => t.ok).flatMap((t) => t.value)]);
      errors = [...errors, ...loose.filter((t) => !t.ok).map((t) => t.error)];
      score();
    }
  }
  // Europe PMC 和 Crossref 找到的文献，题录常常缺作者、期刊、卷期页。只要它有 PMID，就从 PubMed 补全。
  // 用全文接口而不是题录接口：机构的指南按“图书和文档”收录，题录接口取不到。
  const thin = records.filter((r) => r.pmid && !(r.providers || []).includes("PubMed") && (!r.journal || !r.volume));
  if (thin.length) {
    const fill = await softly(() => pubmedXml(thin.map((r) => r.pmid)));
    if (fill.ok) records = mergeRecords([...records, ...fill.value]);
    else errors.push(`PubMed 的题录没有补全（${fill.error}）`);
    score();
  }
  return { records, errors, relaxed };
}

async function cmdTitle(args) {
  const query = String(args._[0] ?? "").replace(/\s+/g, " ").trim();
  if (!query) fail('用法：lookup-evidence.mjs title "<题名>" [--year YYYY] [--rows 5]', 1);
  const year = yearFlag(args.year, "--year");
  const rows = rowsFlag(args.rows, 5, 20);
  const checkedAt = today();
  const { records, errors, relaxed } = await resolveTitle(query, rows);
  const shown = records.slice(0, rows);
  const best = shown[0];
  const notes = [];
  if (!best) {
    notes.push(
      errors.length
        ? "这次没能完成检索，不能据此判断这条引文不存在。"
        : "精确检索和放宽检索都没有找到题名相近的文献。这条引文很可能是记错或拼凑出来的：不要引用，改用 search 找一篇真实存在的文献。",
    );
  } else if (best.similarity < 0.75) {
    notes.push(`没有找到相符的文献：放宽关键词后最接近的一条相似度只有 ${best.similarity}。这条引文很可能是记错或拼凑出来的，不要引用。`);
  } else if (relaxed) {
    notes.push(`按输入的题名没有检索到，放宽关键词后找到上面这条（相似度 ${best.similarity}）。逐字比对差别：多半是题名里有词记错了，引用时照抄数据库里的题名。`);
  } else if (titleContains(best.title, query)) {
    notes.push("数据库里的题名包含了输入的题名，后面还挂着内容（多半是副标题或协作组署名）。引用时照抄数据库里的题名，或者只写到副标题之前。");
  } else if (best.similarity < 0.98) {
    notes.push(`没有一条题名与输入完全一致。引用时以数据库里的题名为准，逐字照抄。`);
  }
  if (year && shown.some((r) => r.similarity >= 0.9 && r.year && r.year !== year)) {
    notes.push(`输入的年份是 ${year}，数据库里相符文献的出版年份是 ${[...new Set(shown.filter((r) => r.similarity >= 0.9 && r.year).map((r) => r.year))].join("、")}。`);
  }
  if (errors.length) notes.push(`有接口这次不可用（${errors.join("；")}），结果可能不全。`);
  const code = !best ? (errors.length ? 2 : 3) : best.similarity < 0.75 ? 3 : 0;
  if (args.json === true) return out(JSON.stringify({ command: "title", checkedAt, query, year, records: shown, notes }, null, 2)), code;
  out(`按题名检索「${query}」${year ? `　要求年份 ${year}` : ""}　核对于 ${checkedAt}`);
  if (best) {
    shown.forEach((r, i) => {
      const tag = kindTag(r);
      out(
        `  ${String(i + 1).padStart(2)}. ${matchLevel(r.similarity).padEnd(4, "　")} ${r.similarity.toFixed(2)}  ${r.year || "----"}  ${r.journal || "—"}  ${r.title}${tag ? `　〔${tag}〕` : ""}`,
      );
      out(`       DOI ${r.doi || "—"}　　PMID ${r.pmid || "—"}${r.pmcid ? `　　PMCID ${r.pmcid}` : ""}　　来源 ${(r.providers || []).join("、")}`);
    });
    out();
    out("最接近的一条的规范记录：");
    printRecord(best, notes);
  } else {
    for (const n of notes) out(`  注意   ${n}`);
  }
  if (code === 2) out(FALLBACK_HINT);
  return code;
}

async function cmdSearch(args) {
  const query = String(args._[0] ?? "").replace(/\s+/g, " ").trim();
  if (!query) fail('用法：lookup-evidence.mjs search "<检索词>" [--from YYYY] [--to YYYY] [--rows 10] [--sort date|relevance]', 1);
  const from = yearFlag(args.from, "--from");
  const to = yearFlag(args.to, "--to");
  const rows = rowsFlag(args.rows, 10);
  const sort = oneOf(args.sort, "--sort", ["date", "relevance"], "relevance");
  const sources = sourcesFlag(args.source);
  const checkedAt = today();
  const jobs = {
    pubmed: async () => {
      const { count, ids, translation, notes } = await pubmedSearch(query, { rows, from, to, sort });
      return { count, records: await pubmedSummary(ids), translation, notes };
    },
    epmc: async () => {
      const dates = from || to ? ` AND PUB_YEAR:[${from || "1800"} TO ${to || "3000"}]` : "";
      return epmcSearch(`(${query})${dates}`, { rows, sort });
    },
    crossref: async () => crossrefSearch(query, { rows, from }),
  };
  const tries = await Promise.all(sources.map((s) => softly(jobs[s])));
  const hits = tries.filter((t) => t.ok).map((t) => t.value);
  const errors = tries.filter((t) => !t.ok).map((t) => t.error);
  let records = mergeRecords(hits.flatMap((h) => h.records));
  if (sort === "date") records = [...records].sort((a, b) => (b.date || b.year || "").localeCompare(a.date || a.year || ""));
  const shown = records.slice(0, rows);
  const counts = hits.map((h) => h.count);
  const notes = [];
  if (!shown.length) notes.push(errors.length ? "这次没能完成检索。" : "没有命中。换用更短的英文关键词，或去掉年份限制再试。");
  if (errors.length) notes.push(`有接口这次不可用（${errors.join("；")}），结果可能不全。`);
  // PubMed 对检索式的处理结果：它实际执行的是什么，以及它给的警告（引号短语找不到、字段名不认识这些）
  const translations = hits.map((h) => h.translation).filter(Boolean);
  for (const h of hits) for (const n of h.notes || []) notes.push(`PubMed：${n}`);
  for (const r of shown) {
    for (const n of concernNotes(r.types, r.comments, r.corrections)) notes.push(`第 ${shown.indexOf(r) + 1} 条：${n}`);
  }
  const code = !shown.length && errors.length ? 2 : !shown.length ? 3 : 0;
  if (args.json === true) {
    return out(JSON.stringify({ command: "search", checkedAt, query, from, to, sort, counts, records: shown, notes }, null, 2)), code;
  }
  out(
    `检索「${query}」${from || to ? `　${from || "…"} 至 ${to || "…"} 年` : ""}　核对于 ${checkedAt}　命中 ${counts.length ? `共 ${counts.reduce((a, b) => a + b, 0)} 条` : "失败"}，合并后显示前 ${shown.length} 条`,
  );
  printList(shown);
  for (const t of translations) out(`  检索式　PubMed 实际执行的是：${t}`);
  for (const n of notes) out(`  注意   ${n}`);
  if (code === 2) out(FALLBACK_HINT);
  return code;
}

async function cmdAbstract(args) {
  const key = String(args._[0] ?? "").replace(/\s+/g, " ").trim();
  if (!key) fail('用法：lookup-evidence.mjs abstract <PMID|DOI|题名>', 1);
  const checkedAt = today();
  // 三种入口（PMID、DOI、题名）先统一成 PMID 或 DOI，再按同一条路取摘要。
  let pmid = /^\d{1,9}$/.test(key) ? key : "";
  let doi = "";
  if (!pmid) {
    doi = normalizeDoi(key);
    if (!/^10\.\d{4,9}\//.test(doi)) {
      const { records } = await resolveTitle(key, 3);
      const best = records[0];
      if (!best || best.similarity < 0.75) fail("没有找到题名相符的文献，取不到摘要。先用 title 命令核对这条题名。", 3);
      ({ pmid = "", doi = "" } = best);
    }
  }
  // --raw：按 PMID 取时直接打印 PubMed 返回的原始 XML，排查解析问题时用
  if (args.raw === true) {
    if (!pmid) fail("--raw 只支持按 PMID 取。", 1);
    return out(await queued("pubmed", () => http("pubmed", `efetch.fcgi?db=pubmed&retmode=xml&id=${pmid}`, { raw: true }))), 0;
  }
  let records = pmid ? await pubmedXml([pmid]) : [];
  if (!records.some((r) => r.abstract?.length) && doi) {
    // PubMed 里没有或没有摘要时，试 Europe PMC
    const ep = await softly(() => epmcSearch(`DOI:"${doi}"`, { rows: 1, core: true }));
    if (ep.ok) records = [...records, ...ep.value.records];
    else if (!records.length) fail(ep.error, ep.code);
  }
  const [rec] = records.filter((r) => r.abstract?.length);
  if (!rec) {
    out(`没有取到摘要（${key}）。PubMed 只在作者提供摘要时才有；没有开放摘要的文献，需要打开期刊页面核对。`);
    return 3;
  }
  if (args.json === true) return out(JSON.stringify({ command: "abstract", checkedAt, record: rec, notes: concernNotes(rec.types, rec.comments, rec.corrections) }, null, 2)), 0;
  out(`摘要　核对于 ${checkedAt}`);
  printRecord(rec);
  out("  摘要");
  for (const p of rec.abstract) out(p.label ? `    〔${p.label}〕${p.text}` : `    ${p.text}`);
  return 0;
}

async function cmdGrep(args) {
  const key = String(args._[0] ?? "").trim();
  const pattern = String(args._[1] ?? "").trim();
  if (!key || !pattern) fail('用法：lookup-evidence.mjs grep <PMCID|PMID> "<正则>" [--context 240] [--max 12]', 1);
  let re;
  try {
    re = new RegExp(pattern, "i");
  } catch (e) {
    fail(`正则写得不对（${e.message}）：${pattern}`, 1);
  }
  const context = Math.round(num(args.context, "--context", { min: 40, max: 1500, fallback: 240 }));
  const max = Math.round(num(args.max, "--max", { min: 1, max: 100, fallback: 12 }));
  const checkedAt = today();
  let title = "";
  let pmcid = key.toUpperCase();
  if (/^\d{1,9}$/.test(key)) {
    const rec = (await pubmedSummary([key]))[0];
    if (!rec) fail(`PubMed 里没有 PMID ${key}`, 3);
    title = rec.title;
    pmcid = rec.pmcid;
    if (!pmcid) fail(`PMID ${key}（${rec.title}）没有开放获取的 PMC 全文，无法在全文里查找。改用 abstract 取摘要，或打开期刊页面核对。`, 3);
  } else if (!/^PMC\d+$/.test(pmcid)) {
    fail(`既不是 PMID（纯数字）也不是 PMCID（PMC 加数字）：${key}`, 1);
  }
  const { xml, provider, abstractOnly } = await fullText(pmcid);
  const lines = xmlToText(xml);
  const head = /<article-title>([\s\S]*?)<\/article-title>/.exec(xml);
  if (!title && head) title = head[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  const { windows, total } = grepWindows(lines, pattern, { context, max });
  if (!total) {
    out(
      `${pmcid}${title ? `（${title}）` : ""} 的${abstractOnly ? "摘要" : "全文"}里没有命中「${pattern}」。${
        abstractOnly ? "这篇没有开放全文的正文，只在摘要里找过；要核对正文里的数值，请打开出版社的页面。" : "换个写法再试：单位、缩写、全称常常和记忆里的不一样。"
      }`,
    );
    return 3;
  }
  if (args.json === true) return out(JSON.stringify({ command: "grep", checkedAt, pmcid, title, source: provider, abstractOnly: !!abstractOnly, pattern, total, windows }, null, 2)), 0;
  out(`${pmcid}${title ? `（${title}）` : ""}　开放获取${abstractOnly ? "的只有摘要" : `全文（${provider}）`}　命中 ${total} 处，显示前 ${windows.length} 处　核对于 ${checkedAt}`);
  if (abstractOnly) out("注意：这篇没有开放全文的正文，下面只在摘要里找过。要核对正文里的数值，请打开出版社的页面。");
  out("只截取命中处前后各 " + context + " 个字符，〔…〕表示这句还没完。核对数值时要连同限定条件一起看（人群、单位、年份）。");
  for (const w of windows) {
    out();
    out(`  ${w.clipped ? "〔…〕" : ""}${w.before}【${w.match}】${w.after}${w.clipped ? "〔…〕" : ""}`);
  }
  return 0;
}

// ---------- 入口 ----------

const COMMANDS = { doi: cmdDoi, pmid: cmdPmid, title: cmdTitle, search: cmdSearch, abstract: cmdAbstract, grep: cmdGrep };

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
  const args = parseArgs(rest);
  useCache = args["no-cache"] !== true;
  if (args.help === true) return out(HELP), 0;
  try {
    return await run(args);
  } catch (e) {
    out(`查询失败：${e.message}`);
    if (e.code === 2) out(FALLBACK_HINT);
    return e instanceof Fail ? e.code : 2;
  }
}

process.exitCode = await main();
