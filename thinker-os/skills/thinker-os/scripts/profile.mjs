#!/usr/bin/env node
// 人物画像的检索、检查、引语核对，以及读网页原文。零依赖，需要 Node.js 18 及以上。
//
//   node profile.mjs find   <人名或别名>            找画像：先找内置画像，再找工作区 thinker-os/profiles/
//   node profile.mjs list                           列出内置画像
//   node profile.mjs check  <画像.md> [--write]     检查格式和引用关系，给出可信度等级；--write 把等级写回画像
//   node profile.mjs verify <画像.md> [--write] [--refresh] [--only Q3,Q7]
//                                                   把「原话摘录」逐句拿到出处网页上核对；--write 把结果写回「核对」列
//   node profile.mjs quote  <链接> (--text "原话" | --file 引语.txt)
//                                                   临时核对几句话，不需要画像文件；--file 一行一句
//   node profile.mjs page   <链接> [--find 词1,词2] [--around 200] [--from 0 --len 3000] [--save 文件] [--refresh]
//                                                   取网页正文；按关键词看上下文，用来读第一手材料
//
// 核对分四级：逐字找到、只差排版（引号、空格、大小写）、只差标点、近似（相似度 0.90 以上）。
// 前三种记「已核对原文」，第四种记「近似匹配」，其余「未匹配」。页面取不到时记「取不到页面」，不猜。
// 带省略号的原话按「…」拆成几段，每段都要找到。
//
// 访问很克制：同一次运行里同一个链接只取一次，两次请求之间至少隔 1 秒，不带绕过手段。
// 取到的正文缓存在系统临时目录的 thinker-os-cache 下，三十天有效，删掉不影响任何东西。

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { SECTIONS, VERIFIED_STATES, buildModel, bodyToText, checkCitations, checkProfile, matchQuote, norm, parseProfile, prepText } from "./lib/profile-core.mjs";

const NETWORK_COMMANDS = new Set(["quote", "verify", "page"]);

// 环境里配了代理时，让 Node 24 及以上走代理。这个开关只在进程启动时读取，所以带上它重新启动一次自己。
// 本机地址不走代理，补进 NO_PROXY 里。
const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
if (process.argv[2] && NETWORK_COMMANDS.has(process.argv[2]) && !process.env.THINKER_OS_PROXY_CHILD && !process.env.NODE_USE_ENV_PROXY && PROXY_KEYS.some((k) => process.env[k])) {
  const noProxy = ["localhost", "127.0.0.1", "::1", ...(process.env.NO_PROXY || process.env.no_proxy || "").split(/[,\s]+/).filter(Boolean)];
  const child = spawnSync(process.execPath, process.argv.slice(1), {
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_USE_ENV_PROXY: "1",
      THINKER_OS_PROXY_CHILD: "1",
      NO_PROXY: [...new Set(noProxy)].join(","),
      no_proxy: [...new Set(noProxy)].join(","),
    },
  });
  process.exit(child.status ?? 1);
}

// UA 里如实写明来意。美国证监会的档案站要求写明联系人，需要查它时设环境变量 THINKER_OS_UA="姓名 (邮箱)"。
const UA = process.env.THINKER_OS_UA || "thinker-os/0.1 (Cursor plugin; checks quotes against its public source)";
const BUILTIN_DIR = fileURLToPath(new URL("../references/builtin-profiles/", import.meta.url));
const CACHE_DIR = process.env.THINKER_OS_CACHE_DIR || join(tmpdir(), "thinker-os-cache");
const CACHE_TTL = 30 * 86400000;
const MAX_TEXT = 3000000;
const USAGE = `用法：
  node profile.mjs find <人名或别名>
  node profile.mjs list
  node profile.mjs check <画像.md> [--write]
  node profile.mjs verify <画像.md> [--write] [--refresh] [--only Q3,Q7] [--quiet]
  node profile.mjs quote <链接> (--text "原话" | --file 引语.txt) [--refresh] [--quiet]
  node profile.mjs page <链接> [--find 词1,词2] [--around 200] [--from 0 --len 3000] [--save 文件] [--refresh]
  node profile.mjs cite <报告.md> <画像.md> [更多画像.md…]
  --quiet：对上的原话只列编号，没对上的才展开
  cite：核对报告里的引用编号都存在、引语都核对过、引号里的话与画像对得上；多人报告的编号要写成 [芒格·Q3]`;

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const die = (msg, code = 1) => {
  console.error(msg);
  process.exit(code);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    if (eq > 0) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (a.startsWith("--")) {
      const next = argv[i + 1];
      flags[a.slice(2)] = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
    } else pos.push(a);
  }
  return { pos, flags };
}

const workspaceDir = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();

// ---------- 取网页 ----------

let lastFetchAt = 0;

async function getPage(url, { refresh = false, save } = {}) {
  const key = createHash("sha256").update(url).digest("hex").slice(0, 24);
  const textPath = join(CACHE_DIR, `${key}.txt`);
  const metaPath = join(CACHE_DIR, `${key}.json`);
  if (!refresh && !save && existsSync(textPath) && existsSync(metaPath)) {
    try {
      const meta = JSON.parse(readFileSync(metaPath, "utf8"));
      if (Date.now() - Date.parse(meta.time) < CACHE_TTL) return { ok: true, ...meta, fromCache: true, text: readFileSync(textPath, "utf8") };
    } catch {
      // 缓存坏了就重新取
    }
  }
  const wait = 1000 - (Date.now() - lastFetchAt);
  if (wait > 0) await sleep(wait);
  lastFetchAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  let res;
  try {
    res = await fetch(url, {
      headers: {
        "user-agent": UA,
        accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
      redirect: "follow",
      signal: controller.signal,
    });
  } catch (error) {
    return { ok: false, url, note: `取不到（${error?.name === "AbortError" ? "25 秒内没有响应" : error?.cause?.code || error?.message || "网络错误"}）` };
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) return { ok: false, url, finalUrl: res.url, note: `取不到（HTTP ${res.status}）` };
  const buffer = Buffer.from(await res.arrayBuffer());
  if (save) {
    mkdirSync(join(save, ".."), { recursive: true });
    writeFileSync(save, buffer);
  }
  const out = bodyToText(buffer, res.headers.get("content-type") || "");
  if (!out.ok) return { ok: false, url, finalUrl: res.url, note: out.note };
  const text = out.text.length > MAX_TEXT ? out.text.slice(0, MAX_TEXT) : out.text;
  const meta = { url, finalUrl: res.url, time: new Date().toISOString(), type: out.note, chars: text.length };
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(textPath, text, "utf8");
    writeFileSync(metaPath, JSON.stringify(meta));
  } catch {
    // 缓存写不进去不影响结果
  }
  return { ok: true, ...meta, fromCache: false, text };
}

const LEVEL_LABEL = { 1: "逐字", 2: "只差大小写", 3: "只差标点", 4: "近似" };

function printMatch(index, raw, result) {
  const label =
    result.status === "已核对原文"
      ? `已核对原文（${LEVEL_LABEL[result.level]}）`
      : result.status === "近似匹配"
        ? `近似匹配（相似度 ${result.score.toFixed(2)}）`
        : result.status === "未匹配"
          ? `未匹配（最像的一段相似度 ${result.score.toFixed(2)}）`
          : result.status;
  console.log(`#${index} ${label}`);
  console.log(`   原话：${String(raw).replace(/\s+/g, " ").slice(0, 200)}${String(raw).length > 200 ? "…" : ""}`);
  for (const m of (result.missing || []).slice(0, 3)) console.log(`   这一段在页面上没找到：${m.replace(/\s+/g, " ").slice(0, 200)}`);
  // 相似度很低的「最像一段」只是噪声，不展示。
  if (result.snippet && (result.status !== "未匹配" || result.score >= 0.4)) console.log(`   页面里：${result.snippet.replace(/\s+/g, " ").slice(0, 260)}`);
}

// --quiet：对上的只列编号，没对上的才展开。
function printCompact(list) {
  const ids = (status) => list.filter((r) => r.status === status).map((r) => r.quote.id).join(" ");
  const exact = list.filter((r) => r.status === "已核对原文").length;
  if (exact) console.log(`   已核对原文 ${exact} 句：${ids("已核对原文")}`);
  const gone = list.filter((r) => r.status === "取不到页面").length;
  if (gone) console.log(`   取不到页面，${gone} 句没核对：${ids("取不到页面")}`);
  for (const r of list) if (r.status === "近似匹配" || r.status === "未匹配") printMatch(r.quote.id, r.quote.col["原文"], r);
}

function readQuoteLines(file) {
  return readFileSync(file, "utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("# "));
}

// ---------- 各个命令 ----------

function profileDirs() {
  const dirs = [["内置画像", BUILTIN_DIR], ["工作区画像", join(workspaceDir(), "thinker-os", "profiles")]];
  return dirs.filter(([, dir]) => existsSync(dir));
}

function loadProfiles(dir) {
  return readdirSync(dir)
    .filter((n) => n.endsWith(".md") && !/template/.test(n))
    .sort()
    .map((n) => {
      const file = join(dir, n);
      const meta = parseProfile(readFileSync(file, "utf8")).meta;
      const aliases = Array.isArray(meta.aliases) ? meta.aliases : meta.aliases ? [meta.aliases] : [];
      return { file, meta, aliases };
    });
}

function describe(entry) {
  const { meta } = entry;
  const aliases = entry.aliases.join("、");
  return `  ${meta.name || "（未命名）"}（${meta.slug || "无 slug"}）  等级 ${meta.grade || "未评"}  深度 ${meta.depth || "-"}  引语核对 ${meta.verified || "未做"}${aliases ? `  别名：${aliases}` : ""}\n  ${entry.file}`;
}

function find(keyword) {
  const dirs = profileDirs();
  if (!dirs.length) die("没有找到画像目录。");
  const key = (keyword || "").trim().toLowerCase();
  let hits = 0;
  for (const [label, dir] of dirs) {
    const found = loadProfiles(dir).filter((e) => {
      if (!key) return true;
      return [e.meta.name, e.meta.slug, ...e.aliases].filter(Boolean).some((v) => String(v).toLowerCase().includes(key));
    });
    if (!found.length) continue;
    hits += found.length;
    console.log(`${label}：`);
    for (const e of found) console.log(describe(e));
  }
  if (!hits) {
    console.log(`没有「${keyword}」的画像。用 list 看内置了谁；确实没有的，按 research-guide.md 联网建档。`);
    process.exitCode = 3;
  }
}

function setMeta(lines, end, key, value) {
  const re = new RegExp(`^${key}\\s*:.*$`);
  const idx = lines.slice(0, end).findIndex((l) => re.test(l));
  if (idx >= 0) lines[idx] = `${key}: ${value}`;
  else lines.splice(end, 0, `${key}: ${value}`);
  return idx >= 0 ? end : end + 1;
}

const rebuildRow = (row, replace) => {
  const cells = row.cells.slice();
  while (cells.length < row.header.length) cells.push("");
  for (const [col, value] of Object.entries(replace)) cells[row.header.indexOf(col)] = value;
  return `| ${cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`;
};

function printCheck(report) {
  const { stats } = report;
  const meta = report.model.meta;
  const c = stats.counts;
  console.log(`画像：${meta.name || "-"}（${meta.slug || "-"}）  深度 ${meta.depth || "-"}  来源 ${meta.origin || "-"}  等级 ${report.grade}`);
  console.log(`结构：内核 ${c.axioms} · 价值 ${c.values} · 模型 ${c.models} · 决策步骤 ${c.steps} · 关键问题 ${c.questions} · 反面清单 ${c.anti} · 机制 ${c.ops}`);
  console.log(`依据：第 1–7 节 ${stats.backed.total} 条，其中 ${stats.backed.verified} 条（${Math.round(stats.backed.share * 100)}%）挂在核对过的原话上`);
  const t = stats.evidence.tiers;
  const yrs = stats.evidence.years;
  const yearLabel = (y) => (y < 0 ? `前${-y}` : String(y));
  const span = yrs.length ? `${yearLabel(Math.min(...yrs))}–${yearLabel(Math.max(...yrs))}` : "未知年份";
  console.log(`证据：${stats.evidence.total} 条（一手 ${t["一手"] || 0}、记录 ${t["记录"] || 0}、二手 ${t["二手"] || 0}、三手 ${t["三手"] || 0}），${stats.evidence.types} 类，覆盖 ${span}`);
  const b = stats.quotes.byStatus;
  const parts = Object.entries(b).map(([k, v]) => `${k} ${v}`);
  console.log(`原话：${stats.quotes.total} 句，可引用 ${stats.quotes.usable}，不可引用 ${stats.quotes.total - stats.quotes.usable}（${parts.join("、") || "无"}）`);
  console.log(`错误 ${report.errors.length} 条，提醒 ${report.warnings.length} 条`);
  for (const e of report.errors) console.log(`错误：${e}`);
  for (const w of report.warnings) console.log(`提醒：${w}`);
}

// 核对一份报告里的引用编号。
function cite(args) {
  const [report, ...profileFiles] = args;
  if (!report || !profileFiles.length) die(USAGE);
  if (!existsSync(report)) die(`找不到报告：${report}`);
  const profiles = profileFiles.map((file) => {
    if (!existsSync(file)) die(`找不到画像：${file}`);
    return { file, model: buildModel(readFileSync(file, "utf8")) };
  });
  const result = checkCitations(readFileSync(report, "utf8"), profiles);
  for (const [name, count] of Object.entries(result.citations)) if (name !== "total") console.log(`${name}：${count} 处引用`);
  for (const issue of result.issues) console.log(`问题：${issue}`);
  if (result.skipped.length) console.log(`提醒：第 ${result.skipped.join("、")} 行引号里不足 6 个字，只核对了编号，没有核对内容，请自己看一眼。`);
  console.log(`引用 ${result.citations.total} 处，涉及 ${result.distinct} 个编号，问题 ${result.issues.length} 条${result.issues.length ? "" : "，都对得上"}`);
  if (!result.issues.length) process.exitCode = 0;
  else process.exitCode = 1;
}

function check(file, flags) {
  if (!file) die(USAGE);
  if (!existsSync(file)) die(`找不到画像文件：${file}`);
  const text = readFileSync(file, "utf8");
  const report = checkProfile(text);
  if (flags.write) {
    if (report.errors.length) {
      printCheck(report);
      die("有错误时不写回，先按上面的错误改。");
    }
    const lines = report.model.doc.lines.slice();
    setMeta(lines, report.model.doc.metaEnd, "grade", report.grade);
    writeFileSync(file, lines.join("\n"), "utf8");
    console.log(`已把等级 ${report.grade} 写回：${file}`);
  }
  printCheck(report);
  if (report.errors.length) process.exitCode = 1;
}

async function verify(file, flags) {
  if (!file) die(USAGE);
  if (!existsSync(file)) die(`找不到画像文件：${file}`);
  const text = readFileSync(file, "utf8");
  const pre = checkProfile(text);
  for (const e of pre.errors) console.log(`先改正：${e}`);
  if (pre.errors.length && flags.write) die("画像格式还有错，带 --write 写回前先跑 check 修正。不带 --write 仍会核对能核对的部分。");
  const model = pre.model;
  const only = flags.only ? String(flags.only).split(/[,，\s]+/).filter(Boolean) : null;
  const quotes = model.quotes.filter((q) => q.id && (!only || only.includes(q.id)));
  if (!quotes.length) die("没有要核对的原话。");
  const groups = new Map();
  for (const q of quotes) {
    const url = model.byId.get(q.col["出处"])?.col["链接"];
    if (!url) {
      console.log(`跳过「${q.id}」：它的出处没有链接。`);
      continue;
    }
    if (!groups.has(url)) groups.set(url, []);
    groups.get(url).push(q);
  }
  const results = [];
  for (const [url, list] of groups) {
    const page = await getPage(url, { refresh: !!flags.refresh });
    const prep = page.ok ? prepText(page.text) : null;
    console.log(`出处 ${list[0].col["出处"]}：${url}`);
    console.log(`   ${page.ok ? `取到 ${page.chars} 字（${page.type}${page.fromCache ? "，缓存" : ""}）` : page.note}`);
    const group = [];
    for (const q of list) {
      const r = prep ? matchQuote(prep, q.col["原文"]) : { status: "取不到页面", level: 0, score: 0, snippet: "" };
      results.push({ quote: q, ...r });
      group.push({ quote: q, ...r });
      if (!flags.quiet) printMatch(q.id, q.col["原文"], r);
    }
    if (flags.quiet) printCompact(group);
  }

  const count = (status) => results.filter((r) => r.status === status).length;
  const kept = [];
  if (flags.write) {
    const lines = model.doc.lines.slice();
    for (const r of results) {
      const q = r.quote;
      const current = q.col["核对"];
      let next = r.status;
      if (r.status === "取不到页面" && current) next = current; // 脚本看不了页面，不动已有的标注
      if (r.status === "未匹配" && ["人工核对", "存疑"].includes(current)) {
        next = current;
        kept.push(q.id);
      }
      if (next !== current) lines[q.line] = rebuildRow(q, { 核对: next });
    }
    let end = model.doc.metaEnd;
    // 有出处处这次取不到的，不把核对日期写成今天：那些句子并没有重新核对过。
    const unreachable = results.filter((r) => r.status === "取不到页面" && !["人工核对", "存疑"].includes(r.quote.col["核对"]));
    if (!unreachable.length) end = setMeta(lines, end, "verified", today());
    else console.log(`提醒：有 ${unreachable.length} 句的出处这次取不到（${unreachable.map((r) => r.quote.id).join(" ")}），核对日期没有更新，画像仍按上次的核对日期算。`);
    const after = checkProfile(lines.join("\n"));
    setMeta(lines, end, "grade", after.grade);
    writeFileSync(file, lines.join("\n"), "utf8");
    console.log(`已写回核对日期、核对结果和等级 ${after.grade}：${file}${only ? "（只核对了 --only 指定的几句，其余原话的状态没动）" : ""}`);
  }
  for (const id of kept) console.log(`提醒：${id} 标的是人工核对或存疑，但脚本在页面里没找到，请复查。`);
  console.log(`合计 ${results.length} 句：已核对原文 ${count("已核对原文")}，近似匹配 ${count("近似匹配")}，未匹配 ${count("未匹配")}，取不到页面 ${count("取不到页面")}`);
  if (count("未匹配") || count("取不到页面")) process.exitCode = 2;
}

async function quote(url, flags) {
  if (!url) die(USAGE);
  const lines = flags.file ? readQuoteLines(String(flags.file)) : flags.text ? [String(flags.text)] : [];
  if (!lines.length) die("没有给原话。用 --text \"原话\" 或 --file 文件（一行一句）。");
  const page = await getPage(url, { refresh: !!flags.refresh });
  console.log(`${url}\n   ${page.ok ? `取到 ${page.chars} 字（${page.type}${page.fromCache ? "，缓存" : ""}）` : page.note}`);
  if (!page.ok) {
    process.exitCode = 2;
    return;
  }
  const prep = prepText(page.text);
  let bad = 0;
  lines.forEach((line, i) => {
    const r = matchQuote(prep, line);
    if (r.status === "未匹配") bad++;
    if (!flags.quiet || r.status !== "已核对原文") printMatch(i + 1, line, r);
  });
  if (flags.quiet) console.log(`共 ${lines.length} 句：对上 ${lines.length - bad} 句，没对上 ${bad} 句。`);
  if (bad) process.exitCode = 2;
}

async function page(url, flags) {
  if (!url) die(USAGE);
  const res = await getPage(url, { refresh: !!flags.refresh, save: flags.save ? String(flags.save) : undefined });
  console.log(`${url}\n   ${res.ok ? `取到 ${res.chars} 字（${res.type}${res.fromCache ? "，缓存" : ""}）` : res.note}`);
  if (flags.save) console.log(`   原始文件已存到：${flags.save}`);
  if (!res.ok) {
    process.exitCode = 2;
    return;
  }
  const prep = prepText(res.text);
  const { flat } = prep;
  const around = Number(flags.around || 200);
  if (flags.find) {
    const limit = Number(flags.hits || 5);
    for (const word of String(flags.find).split(/[,，]/).map((s) => s.trim()).filter(Boolean)) {
      const needle = norm(word);
      const lo = needle.replace(/[\s\p{P}\p{S}]+/gu, "");
      let shown = 0;
      for (let at = prep.norm.indexOf(needle); at >= 0 && shown < limit; at = prep.norm.indexOf(needle, at + needle.length)) {
        console.log(`【${word}】…${flat.slice(Math.max(0, at - around), at + needle.length + around).replace(/\s+/g, " ")}…`);
        shown++;
      }
      if (!shown && lo) {
        const at = prep.loose.indexOf(lo);
        if (at >= 0) {
          console.log(`【${word}】（去掉标点后找到）…${prep.loose.slice(Math.max(0, at - around), at + lo.length + around)}…`);
          shown = 1;
        }
      }
      if (!shown) console.log(`【${word}】没有找到`);
    }
  } else {
    const from = Number(flags.from || 0);
    const len = Number(flags.all ? 60000 : flags.len || 3000);
    console.log(flat.slice(from, from + len).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n"));
    if (from + len < flat.length) console.log(`\n（还有 ${flat.length - from - len} 字，用 --from ${from + len} 接着看）`);
  }
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const [cmd, arg] = pos;
  if (flags.help || !cmd) {
    console.log(USAGE);
    return;
  }
  switch (cmd) {
    case "find":
      return find(arg);
    case "list":
      return find("");
    case "check":
      return check(arg, flags);
    case "cite":
      return cite(pos.slice(1));
    case "verify":
      return verify(arg, flags);
    case "quote":
      return quote(arg, flags);
    case "page":
      return page(arg, flags);
    default:
      die(`不认识的命令「${cmd}」。\n${USAGE}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => die(`出错：${error?.message || error}`));
}
