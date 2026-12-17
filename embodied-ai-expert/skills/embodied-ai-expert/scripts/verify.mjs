#!/usr/bin/env node
// 来源复核：按 data/sources.json 和 data/standards.json 重新抓取官方来源，和登记时期望的内容比对。
// 抓不到期望的内容、版本变了、标准状态变了，都会报出来。这是插件里唯一联网的脚本，按需运行。
//
//   node verify.mjs [--only id,id,…] [--gap 1500] [--out 报告.md] [--offline] [--refresh-baseline] [--root <工作区>]
//   node verify.mjs --list
//
// 结果写到工作区 embodied-ai/verification/<日期>-sources.md。有来源出问题时退出码为 1。
// iso.org 这类抓不到的来源在清单里标成人工核对项，这里只列出来，不去抓。
// 国标检索有一份基线（检索时一直都有、但不重点跟踪的其他标准）。--refresh-baseline 把当前检索结果
// 刷新成工作区里的基线，之后不再把它们报成「新出现」。
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, flags, readJson, readJsonOr, table, today, workspaceRoot, writeText } from "./lib/cli.mjs";
import { checkArxiv, checkOpenstd, checkPage, checkRelease, decodeBody, htmlToText, openstdSourcesOf, parseStandardRows } from "./lib/verify-core.mjs";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
const SOURCES = readJson(join(DATA, "sources.json"));
const STANDARDS = readJson(join(DATA, "standards.json"));
const BUILT_IN_BASELINE = readJsonOr(join(DATA, "standards-known.json"), { groups: {} });
// 请求头如实标明身份。注意 UA 里不能出现 verification 这个词：优必选官网对含该词的请求一律返回 404（2026-12-13 用对照实验确认），
// 换成 source check 就正常。改这串字符前先确认各厂商站点仍能访问。
const UA = "Mozilla/5.0 (compatible; embodied-ai-expert/0.1; +Cursor plugin source check)";
const USAGE = [
  "用法：",
  "  node verify.mjs [--only <来源 id,来源 id,…>] [--gap <请求间隔毫秒>] [--out <报告.md>] [--offline] [--refresh-baseline] [--root <工作区>]",
  "  node verify.mjs --list          列出全部来源",
].join("\n");
const STATE_LABEL = { ok: "正常", missing: "内容缺失", changed: "内容变化", error: "抓取失败", manual: "需人工核对" };
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

const argv = process.argv.slice(2);
const args = flags(argv, { usage: USAGE, value: ["only", "gap", "out", "root"], bool: ["offline", "list", "refresh-baseline"] });
if (!argv.length || args.help) {
  console.log(USAGE);
  process.exit(argv.length ? 0 : 1);
}

const workRoot = workspaceRoot(args.value.root);
const baselinePath = join(workRoot, "embodied-ai", "verification", "standards-baseline.json");
// 工作区里刷新过的基线优先，没有就用插件内置的
const baseline = readJsonOr(baselinePath, null)?.groups ?? BUILT_IN_BASELINE.groups ?? {};
const openstdSources = openstdSourcesOf(STANDARDS.groups, baseline);
const allSources = [...SOURCES.sources, ...openstdSources];
const titleOf = (source) => source.title ?? (source.repo ? `${source.repo} 最新 release` : source.arxiv ?? source.id);
const urlOf = (source) => source.url ?? (source.arxiv ? `https://arxiv.org/abs/${source.arxiv}` : source.repo ? `https://github.com/${source.repo}/releases` : "");

if (args.bool.list) {
  console.log(table(["id", "类型", "来源", "地址"], allSources.map((source) => [source.id, source.type, titleOf(source), urlOf(source)])));
  console.log(`\n共 ${allSources.length} 条来源，快照日期 ${SOURCES.snapshotDate}。`);
  process.exit(0);
}
const gapMs = Number(args.value.gap || 1500);
if (!(gapMs >= 200)) fail(["--gap 不能小于 200 毫秒：对方站点经不起高频请求。"]);
const only = args.value.only ? new Set(args.value.only.split(",").map((id) => id.trim()).filter(Boolean)) : null;
if (only) {
  const unknown = [...only].filter((id) => !allSources.some((source) => source.id === id));
  if (unknown.length) fail([`来源清单里没有：${unknown.join("、")}。用 --list 查看全部。`]);
}
const refreshBaseline = args.bool["refresh-baseline"];
if (refreshBaseline && args.bool.offline) fail(["--refresh-baseline 需要联网，不能和 --offline 一起用。"]);
// 只刷新基线时不必复核全部来源：没指定 --only 就只跑国标检索那部分
const sources = only ? allSources.filter((source) => only.has(source.id)) : refreshBaseline ? openstdSources : allSources;
const baselineOnly = refreshBaseline && !only;

if (args.bool.offline) {
  for (const source of sources) console.log(`${source.id.padEnd(28)} ${STATE_LABEL[source.type === "manual" ? "manual" : "ok"].padEnd(6)} ${titleOf(source)}  ${urlOf(source)}`);
  console.log(`\n（离线模式，没有联网。共 ${sources.length} 条，其中需人工核对 ${sources.filter((source) => source.type === "manual").length} 条。）`);
  process.exit(0);
}

async function fetchText(url, timeoutMs = 25000) {
  const response = await fetch(url, {
    headers: { "user-agent": UA, accept: "text/html,application/json;q=0.9,*/*;q=0.8", "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return decodeBody(Buffer.from(await response.arrayBuffer()), response.headers.get("content-type"));
}

/** 抓一个来源并比对一次，返回 { state, detail, rows }；抓取异常时状态为 error */
async function attemptSource(source) {
  try {
    if (source.type === "page") return checkPage(await fetchText(source.url), source.expect);
    if (source.type === "arxiv") return checkArxiv(await fetchText(`https://arxiv.org/abs/${source.arxiv}`), source.expect);
    if (source.type === "github-release") {
      let body;
      try {
        body = await fetchText(`https://api.github.com/repos/${source.repo}/releases/latest`);
      } catch (error) {
        if (error.status === 404) return { state: "ok", detail: ["这个仓库没有 GitHub release"] };
        throw error;
      }
      return checkRelease(JSON.parse(body), source.expectTag);
    }
    if (source.type === "openstd") {
      const html = await fetchText(`https://openstd.samr.gov.cn/bzgk/gb/std_list?p.p1=0&p.p90=circulation_date&p.p91=desc&p.p2=${encodeURIComponent(source.keyword)}`);
      const rows = parseStandardRows(htmlToText(html));
      return { ...checkOpenstd(html, source.expect, source.known), rows };
    }
    return { state: "error", detail: [`不认识的来源类型「${source.type}」`] };
  } catch (error) {
    return { state: "error", detail: [error?.cause?.code ? `${error.cause.code}：${error.message}` : String(error?.message ?? error)] };
  }
}

/** 抓一个来源并比对。抓取失败先重试一次：有的站点会间歇性地返回 404 或 5xx，页面本身并没有变 */
async function checkSource(source) {
  if (source.type === "manual") return { state: "manual", detail: [] };
  const first = await attemptSource(source);
  if (first.state !== "error") return first;
  await sleep(3000);
  const second = await attemptSource(source);
  if (second.state === "error") second.detail.push("已重试一次仍然失败");
  return second;
}

const results = [];
const captured = {};
for (const source of sources) {
  const checked = await checkSource(source);
  // 基线按检索组的 id 存，不带 std- 前缀
  if (checked.rows) captured[source.group] = Object.fromEntries(checked.rows.map((row) => [row.no, row.status]));
  const result = { id: source.id, title: titleOf(source), url: urlOf(source), facts: source.facts ?? "", state: checked.state, detail: checked.detail ?? [] };
  results.push(result);
  const trouble = ["missing", "changed", "error"].includes(result.state);
  console.log(`${result.id.padEnd(28)} ${STATE_LABEL[result.state].padEnd(6)} ${result.title}${trouble ? `  ← ${result.detail.join("；")}` : ""}`);
  if (source.type !== "manual") await sleep(gapMs);
}

if (refreshBaseline) {
  const merged = { ...baseline, ...captured };
  writeText(baselinePath, `${JSON.stringify({ snapshotDate: today(), note: "国标检索的基线，由 verify.mjs --refresh-baseline 写入。记录各组关键字检索时看到的全部标准及其状态。", groups: merged }, null, 2)}\n`);
  console.log(`\n基线已刷新：${baselinePath}（${Object.keys(merged).length} 组）`);
}

const issues = results.filter((result) => ["missing", "changed", "error"].includes(result.state));
const ok = results.filter((result) => result.state === "ok");
const manual = results.filter((result) => result.state === "manual");
const lines = [
  `# 来源复核报告（${today()}）`,
  "",
  `复核 ${results.length} 条来源：正常 ${ok.length} 条，出问题 ${issues.length} 条，需人工核对 ${manual.length} 条。登记时的快照日期是 ${SOURCES.snapshotDate}。`,
  "",
];
if (issues.length) {
  lines.push("## 要处理", "", table(["来源", "结果", "说明", "地址"], issues.map((result) => [`${result.id} ${result.title}`, STATE_LABEL[result.state], result.detail.join("；"), result.url])), "");
  lines.push(
    "处理办法：打开来源重新读一遍，核对自己的文件里引用了这些事实的段落。插件内置清单的修改由插件维护者做；国标里新出现的标准确认无误后，用 `node verify.mjs --refresh-baseline` 把它收进基线。",
    ""
  );
}
lines.push("## 正常", "", table(["来源", "说明"], ok.map((result) => [`${result.id} ${result.title}`, result.detail.join("；") || "期望的内容都在"])), "");
if (manual.length) {
  lines.push("## 需人工核对", "", "这些来源对自动抓取设了拦截，只能人工打开：", "");
  for (const result of manual) lines.push(`- **${result.id} ${result.title}**：${result.url}`, `  ${result.facts}`);
  lines.push("");
}
lines.push("说明：正常只表示登记时期望的字符串还在页面上，不表示页面其他内容没变；参数和价格做采购依据前仍要通读官方页。");
// 只刷新基线的那次另起文件名，免得和当天的全量报告重名
const out = args.value.out ? resolve(args.value.out) : join(workRoot, "embodied-ai", "verification", `${today()}${baselineOnly ? "-standards-baseline" : "-sources"}.md`);
if (existsSync(out)) fail([`报告文件已存在：${out}（用 --out 换个文件名，或先删掉旧文件）`], "没有写入报告：");
writeText(out, `${lines.join("\n")}\n`);
console.log(`\n报告：${out}`);
process.exit(issues.length ? 1 : 0);
