#!/usr/bin/env node
// 来源复核：按 data/sources.json 重新抓取法规原文与厂商页面，和登记时期望的内容比对。
// 抓不到期望的内容、法规条文变了、国标状态变了、开源版本变了，都会报出来。
// 这是插件里唯一联网的脚本，按需运行。manual 类型只列出来，不去抓。
//
//   node verify.mjs [--only id,id,…] [--gap 1500] [--out 报告.md] [--offline] [--root <工作区>]
//   node verify.mjs --list
//
// 结果写到工作区 uav/verification/<日期>-sources.md。有来源出问题时退出码为 1。
// 法规原文取自国家法律法规数据库（flk.npc.gov.cn）：先检索再下载 Word 原文，请求间隔不低于 1.2 秒，
// 下载结果按 bbbs 缓存 30 天；站点对访问频率有限制，脚本只等待重试，不做任何绕过。
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { fail, flags, readJson, table, today, workspaceRoot, writeText } from "./lib/cli.mjs";
import { checkFlkAnchors, checkOpenstd, checkPage, checkRelease, decodeBody, docxParagraphs, flkStatusNotes, htmlToText, parseStandardRows, segmentArticles } from "./lib/verify-core.mjs";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
const SOURCES = readJson(join(DATA, "sources.json"));
// UA 如实标明身份。注意 UA 里不能出现 verification 这个词：有的站点对含该词的请求一律拒绝。
const UA = "Mozilla/5.0 (compatible; uav-tech-expert/0.1; +Cursor plugin source check)";
const USAGE = [
  "用法：",
  "  node verify.mjs [--only <来源 id,来源 id,…>] [--gap <请求间隔毫秒>] [--out <报告.md>] [--offline] [--root <工作区>]",
  "  node verify.mjs --list          列出全部来源",
].join("\n");
const STATE_LABEL = { ok: "正常", missing: "内容缺失", changed: "内容变化", error: "抓取失败", manual: "需人工核对" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CACHE_DIR = join(tmpdir(), "uav-tech-expert-flk-cache");
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const FLK_BASE = "https://flk.npc.gov.cn";
const FLK_MIN_INTERVAL_MS = 1200;
let nextFlkAt = 0;
const bare = (s) => String(s ?? "").replace(/[《》〈〉\[\]（）()\s]/g, "");

const argv = process.argv.slice(2);
const args = flags(argv, { usage: USAGE, value: ["only", "gap", "out", "root"], bool: ["offline", "list"] });
if (!argv.length || args.help) {
  console.log(USAGE);
  process.exit(argv.length ? 0 : 1);
}
const gapMs = Number(args.value.gap || 1500);
if (!(gapMs >= 200)) fail(["--gap 不能小于 200 毫秒：对方站点经不起高频请求。"]);
const only = args.value.only ? new Set(args.value.only.split(",").map((id) => id.trim()).filter(Boolean)) : null;
if (only) {
  const unknown = [...only].filter((id) => !SOURCES.sources.some((source) => source.id === id));
  if (unknown.length) fail([`来源清单里没有：${unknown.join("、")}。用 --list 查看全部。`]);
}
const sources = only ? SOURCES.sources.filter((source) => only.has(source.id)) : SOURCES.sources;
const urlOf = (source) => source.url ?? (source.repo ? `https://github.com/${source.repo}/releases` : source.arxiv ? `https://arxiv.org/abs/${source.arxiv}` : source.type === "flk-law" ? "https://flk.npc.gov.cn/" : source.type === "openstd" ? `https://openstd.samr.gov.cn/bzgk/gb/std_list?p.p2=${encodeURIComponent(source.keyword ?? "")}` : "");

if (args.bool.list) {
  console.log(table(["id", "类型", "来源", "地址"], sources.map((source) => [source.id, source.type, source.title ?? source.repo ?? source.id, urlOf(source)])));
  console.log(`\n共 ${sources.length} 条来源，快照日期 ${SOURCES.snapshotDate}，其中需人工核对 ${sources.filter((s) => s.type === "manual").length} 条。`);
  process.exit(0);
}

async function fetchText(url, timeoutMs = 25000, accept = "text/html,*/*") {
  const response = await fetch(url, {
    headers: { "user-agent": UA, accept, "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return { body: await response.arrayBuffer(), contentType: response.headers.get("content-type") ?? "" };
}

// ---------- 国家法律法规数据库 ----------

async function flkHttp(pathname, { method = "GET", body, asBuffer = false, timeout = 30000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const wait = nextFlkAt - Date.now();
    if (wait > 0) await sleep(wait);
    nextFlkAt = Date.now() + FLK_MIN_INTERVAL_MS;
    try {
      const res = await fetch(FLK_BASE + pathname, {
        method,
        headers: { "User-Agent": UA, Accept: asBuffer ? "*/*" : "application/json, text/plain, */*", Referer: FLK_BASE + "/", ...(body ? { "Content-Type": "application/json;charset=utf-8" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
      });
      if (res.status === 403 || res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (asBuffer) return Buffer.from(await res.arrayBuffer());
      const text = await res.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new Error("接口返回了网页而不是数据");
      }
    } catch (e) {
      if (attempt >= 2) throw new Error(`数据库限流或暂时不可用（${String(e.cause?.code ?? e.message)}，已重试 ${attempt} 次），过几分钟再跑 verify.mjs`);
      const pause = [8000, 30000][attempt];
      process.stderr.write(`数据库暂时没有正常响应，等 ${Math.round(pause / 1000)} 秒后重试（第 ${attempt + 1} 次）…\n`);
      await sleep(pause);
    }
  }
}

function zipEntryOf(buf, name) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("下载到的文件不是 Word 文档（缺少 zip 目录）");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("下载到的 Word 文档目录损坏");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    if (buf.subarray(p + 46, p + 46 + nlen).toString("utf8") === name) {
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
      const data = buf.subarray(start, start + csize);
      return method === 0 ? data : inflateRawSync(data);
    }
    p += 46 + nlen + elen + clen;
  }
  throw new Error(`Word 文档里没有 ${name}`);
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
    // 缓存写不进去不影响复核
  }
}

/** 检索法规标题并下载 Word 原文，切成条文。缓存 30 天。 */
async function fetchFlkLaw(title) {
  const cleanTitle = (s) => String(s ?? "").replace(/<[^>]+>/g, "").trim();
  const search = await flkHttp("/law-search/search/list", {
    method: "POST",
    body: { searchRange: 1, sxrq: [], gbrq: [], sxx: [], searchType: 1, searchContent: title, orderByParam: { order: "-1", sort: "" }, pageNum: 1, pageSize: 20 },
  });
  if (search.code !== 200) throw new Error(`数据库接口错误 code=${search.code}`);
  const rows = search.rows ?? [];
  const key = bare(title);
  const exact = rows.filter((r) => bare(cleanTitle(r.title)) === key || bare(cleanTitle(r.title)) === `中华人民共和国${key}`);
  if (!exact.length) throw new Error(`数据库里没有标题完全一致的《${title}》（检索返回 ${rows.length} 条）`);
  exact.sort((a, b) => (b.sxx === 3 ? 1 : 0) - (a.sxx === 3 ? 1 : 0) || String(b.gbrq ?? "").localeCompare(String(a.gbrq ?? "")));
  const row = exact[0];
  const cached = readCache(row.bbbs);
  if (cached) return { law: normalizeLaw(cached), fromCache: true };
  const dl = await flkHttp(`/law-search/download/pc?format=docx&bbbs=${row.bbbs}&fileId=`);
  if (dl.code !== 200 || !dl.data?.url) throw new Error("下载接口没有返回文件地址");
  const buf = await flkHttp(dl.data.url, { asBuffer: true, timeout: 60000 });
  if (buf.length < 4 || buf.subarray(0, 2).toString("latin1") !== "PK") throw new Error("下载到的条文原文不是有效的 Word 文档");
  const law = normalizeLaw({
    bbbs: row.bbbs,
    title: cleanTitle(row.title),
    gbrq: row.gbrq ?? "",
    sxrq: row.sxrq ?? "",
    sxx: row.sxx ?? null,
    articles: segmentArticles(docxParagraphs(buf, zipEntryOf)),
    fetchedAt: new Date().toISOString(),
  });
  writeCache(law);
  return { law, fromCache: false };
}

/** 缓存条目兼容：lookup-law 一系的缓存把条文存成 paragraphs 数组，这里统一成 text 字段 */
function normalizeLaw(law) {
  law.articles = (law.articles ?? []).map((a) => ({ ...a, text: a.text ?? (a.paragraphs ?? []).join(" ") }));
  return law;
}

// ---------- 主循环 ----------

const results = [];
for (const source of sources) {
  const title = source.title ?? source.repo ?? source.id;
  if (source.type === "manual") {
    results.push({ source, state: "manual", detail: [] });
    continue;
  }
  if (args.bool.offline) {
    results.push({ source, state: "ok", detail: ["（离线模式，没有联网）"] });
    continue;
  }
  try {
    if (source.type === "page") {
      const { body, contentType } = await fetchText(source.url);
      const { state, detail } = checkPage(decodeBody(body, contentType), source.expect);
      results.push({ source, state, detail });
    } else if (source.type === "openstd") {
      const url = `https://openstd.samr.gov.cn/bzgk/gb/std_list?p.p2=${encodeURIComponent(source.keyword)}`;
      const { body, contentType } = await fetchText(url);
      const { state, detail } = checkOpenstd(decodeBody(body, contentType), source.expect);
      results.push({ source, state, detail });
    } else if (source.type === "release" || source.type === "github-release") {
      const { body } = await fetchText(`https://api.github.com/repos/${source.repo}/releases/latest`, 20000, "application/vnd.github+json");
      const { state, detail } = checkRelease(JSON.parse(Buffer.from(body).toString("utf8")), source.expectTag);
      results.push({ source, state, detail });
    } else if (source.type === "flk-law") {
      const { law, fromCache } = await fetchFlkLaw(source.title);
      const anchorResults = checkFlkAnchors(law, source.anchors);
      const bad = anchorResults.filter((r) => r.state !== "ok");
      const detail = [
        `${law.gbrq || "?"} 公布、${law.sxrq || "?"} 施行、全文 ${law.articles.length} 条${fromCache ? "（本地缓存）" : ""}；${anchorResults.length} 个条号锚点全部核对`,
        ...flkStatusNotes(law),
      ];
      results.push({ source, state: bad.length ? "changed" : "ok", detail: [...detail, ...bad.flatMap((r) => r.detail)] });
    } else {
      results.push({ source, state: "error", detail: [`不认识的来源类型 ${source.type}`] });
    }
  } catch (e) {
    results.push({ source, state: "error", detail: [String(e.cause?.code ?? e.message).slice(0, 160)] });
  }
  await sleep(gapMs);
}

// ---------- 报告 ----------

const reportLines = [
  `# 来源复核报告（${today()}）`,
  "",
  `快照日期 ${SOURCES.snapshotDate}；本次复核 ${results.length} 条来源，其中正常 ${results.filter((r) => r.state === "ok").length}、变化 ${results.filter((r) => r.state === "changed").length}、缺失 ${results.filter((r) => r.state === "missing").length}、失败 ${results.filter((r) => r.state === "error").length}、人工 ${results.filter((r) => r.state === "manual").length}。`,
  "",
  table(["来源", "类型", "状态", "明细"], results.map((r) => [r.source.id, r.source.type, STATE_LABEL[r.state], (r.detail.join("；") || "—").slice(0, 160)])),
  "",
  "变化与缺失的来源：登记表和产品条目里对应的内容暂停引用，先打开原文人工核对，再更新 data/sources.json 与条目。",
  `由 verify.mjs 于 ${today()} 生成。`,
];
const reportText = reportLines.join("\n");
if (args.value.out) {
  if (existsSync(args.value.out)) fail([`输出文件已存在：${args.value.out}`]);
  const target = writeText(args.value.out, reportText);
  console.log(`已写入：${target}`);
} else {
  // 默认报告按天落一份，同一天重跑直接覆盖当天那份；--out 指定的路径则不许覆盖。
  const dir = join(workspaceRoot(args.value.root), "uav", "verification");
  mkdirSync(dir, { recursive: true });
  const target = writeText(join(dir, `${today()}-sources.md`), reportText);
  console.log(`已写入：${target}`);
}
const problems = results.filter((r) => ["changed", "missing", "error"].includes(r.state));
if (problems.length) {
  console.error(`\n有 ${problems.length} 条来源需要处理：`);
  for (const r of problems) console.error(`  - [${STATE_LABEL[r.state]}] ${r.source.id}：${(r.detail.join("；") || "抓取失败").slice(0, 160)}`);
  process.exit(1);
}
console.log("\n全部来源正常。");
