#!/usr/bin/env node
// 政策与地方条例在线复核。零依赖，Node.js ≥ 18。
//
//   node check-policy.mjs list                        看部委政策清单
//   node check-policy.mjs local [关键词]              看地方条例清单
//   node check-policy.mjs check [--md <输出.md>] [--force]
//                                                     复核：政策原文页可达且标题含关键词
//   node check-policy.mjs localcheck [--md <输出.md>] [--force]
//                                                     复核：地方条例在 flk 的状态与清单一致
//   node check-policy.mjs search <关键词>             在 gov.cn 政策库标题检索新文件
//
// 退出码：0 一致；1 用法错误；2 网络故障；3 有不一致。

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, fail, usage, saveMd, mdTable, readJson } from "./lib/cli.mjs";
import { Checker, stripHtml } from "./lib/net.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const POLICY = join(SCRIPT_DIR, "policy-watchlist.json");
const LOCAL = join(SCRIPT_DIR, "local-regulations.json");

const checker = new Checker("zhidrive-policy", { intervalMs: 1400 });
const flkChecker = new Checker("zhidrive-flk", { intervalMs: 1600 });

const FLK_SEARCH = "https://flk.npc.gov.cn/law-search/search/list";
const LOCAL_CODES = [230, 260, 270, 290, 295, 300];
const STATUS = { 1: "已废止", 2: "已修改", 3: "有效", 4: "尚未生效" };

// 缓冲退出：带未决句柄直接 process.exit 在 Windows 上偶发 libuv 断言（退出码 127）。
// done(code) 抛哨兵，由文件底部 catch 统一置 exitCode 并兜底退出；不改变各命令块内的流程。
function done(code = 0) {
  throw { __exit: code };
}

const HELP = `政策与地方条例在线复核（check-policy.mjs）

用法：
  node check-policy.mjs list
  node check-policy.mjs local [关键词]
  node check-policy.mjs check [--md <输出.md>] [--force]
  node check-policy.mjs localcheck [--md <输出.md>] [--force]
  node check-policy.mjs search <关键词>`;

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0];

try {
if (!cmd || flags.help) {
  usage(HELP);
  done();
}

if (cmd === "list") {
  const p = readJson(POLICY);
  console.log("部委政策清单 " + p.policies.length + " 条（核验 " + p.fetchedAt + "）：\n");
  for (const x of p.policies) {
    console.log("- " + x.title);
    console.log("  " + x.code + "　" + x.date + "　" + x.url);
    console.log("  要点：" + x.highlights);
  }
  console.log("\n未核实条目（引用前先核）：");
  for (const u of p.unverified || []) console.log("- [" + u.tag + "] " + u.title + "：" + u.claim);
  done();
}

if (cmd === "local") {
  const l = readJson(LOCAL);
  const kw = (pos[1] || "").toLowerCase();
  const rows = l.regulations.filter((r) => !kw || r.title.toLowerCase().includes(kw));
  console.log("地方条例清单 " + rows.length + " 条（核验 " + l.fetchedAt + "，来源 " + l.source + "）：\n");
  for (const r of rows) {
    console.log("- " + r.title + "　" + r.status + "　公布 " + r.gbrq + "　施行 " + r.sxrq + (r.note ? "\n  注：" + r.note : ""));
  }
  if (l.shenzhenRevised && (!kw || "深圳".includes(kw) || "深圳经济特区智能网联汽车管理条例".includes(kw))) {
    console.log("\n深圳修订版要点（" + l.shenzhenRevised.fetchedAt + " 从 flk 原文核出）：");
    for (const f of l.shenzhenRevised.facts) console.log("  - " + f);
  }
  done();
}

if (cmd === "check") {
  const p = readJson(POLICY);
  const cacheKey = "policy-all-" + (flags.force ? "force-" : "") + new Date().toISOString().slice(0, 10);
  const cache = flags.force ? null : checker.cached(cacheKey);
  let results;
  if (cache) {
    results = cache.results;
    console.log("（使用今天 " + cache.at + " 的复核缓存；--force 强制重查）\n");
  } else {
    results = [];
    for (const x of p.policies) {
      const entry = { title: x.title, code: x.code, url: x.url, ok: null, detail: "" };
      try {
        const { status, text } = await checker.get(x.url);
        const body = stripHtml(text);
        const titleOk = body.includes(x.expect);
        const notFound = /您访问的页面不存在|已撤稿或删除|页面不存在或已删除/.test(body);
        if (status === 200 && titleOk && !notFound) {
          entry.ok = true;
          entry.detail = "原文可达，标题匹配";
        } else {
          entry.ok = false;
          entry.detail = "http " + status + (notFound ? "，页面已失效/撤稿" : titleOk ? "" : "，标题关键词未命中（页面可能改版）");
        }
      } catch (e) {
        entry.ok = null;
        entry.detail = "访问失败：" + e.message;
      }
      results.push(entry);
      console.log("[" + (entry.ok === true ? "OK" : entry.ok === false ? "⚠" : "?") + "] " + x.code + " " + x.title + " —— " + entry.detail);
    }
    checker.store(cacheKey, { at: new Date().toISOString(), results });
  }
  const bad = results.filter((r) => r.ok === false);
  const table = mdTable(
    ["文号", "标题", "复核结果", "说明"],
    results.map((r) => [r.code, r.title, r.ok === true ? "可达" : r.ok === false ? "失效 ⚠" : "未能核验 ?", r.detail])
  );
  const body = [
    "- 复核时间：" + new Date().toISOString().slice(0, 10) + "；方法：访问 gov.cn 原文页并核对标题关键词。",
    "- 可达 " + results.filter((r) => r.ok === true).length + " 条；失效 " + bad.length + " 条；未能核验 " + results.filter((r) => r.ok === null).length + " 条。",
    "- 「失效」说明 gov.cn 改版或撤稿：换用发文机关官网检索，不要引用失效链接。",
    "",
    table,
  ].join("\n");
  if (flags.md) {
    saveMd(flags.md, "部委政策在线复核报告", body, { 条数: String(results.length) });
    console.log("已写出 " + flags.md);
  }
  done(bad.length ? 3 : 0);
}

if (cmd === "localcheck") {
  const l = readJson(LOCAL);
  const cacheKey = "flk-local-" + (flags.force ? "force-" : "") + new Date().toISOString().slice(0, 10);
  const cache = flags.force ? null : flkChecker.cached(cacheKey);
  let results;
  if (cache) {
    results = cache.results;
    console.log("（使用今天 " + cache.at + " 的复核缓存；--force 强制重查）\n");
  } else {
    results = [];
    const seen = new Map();
    for (const keyword of ["智能网联汽车", "自动驾驶"]) {
      await flkChecker.pace();
      let j;
      try {
        const res = await fetch(FLK_SEARCH, {
          method: "POST",
          headers: { "user-agent": "intelligent-driving-expert-plugin/0.1.0 (low-volume fact verification)", "content-type": "application/json", accept: "application/json", referer: "https://flk.npc.gov.cn/" },
          body: JSON.stringify({ searchRange: 1, sxrq: [], gbrq: [], sxx: [], searchType: 1, searchContent: keyword, orderByParam: { order: "-1", sort: "" }, pageNum: 1, pageSize: 30, flfgCodeId: LOCAL_CODES }),
          signal: AbortSignal.timeout(30000),
        });
        const text = await res.text();
        j = JSON.parse(text);
      } catch (e) {
        fail("国家法律法规数据库访问失败：" + e.message + "（站点限流，稍后再试）", 2);
      }
      for (const r of j.rows || []) {
        const title = String(r.title || "").replace(/<[^>]+>/g, "").trim();
        seen.set(r.bbbs, { title, status: STATUS[r.sxx] || "未标注", gbrq: r.gbrq || "", sxrq: r.sxrq || "", bbbs: r.bbbs });
      }
    }
    for (const reg of l.regulations) {
      const entry = { title: reg.title, expected: { status: reg.status, gbrq: reg.gbrq, sxrq: reg.sxrq }, ok: null, actual: null, detail: "" };
      const hit = seen.get(reg.bbbs);
      if (!hit) {
        entry.ok = false;
        entry.detail = "flk 检索不到该 bbbs（条例可能被废止并移出列表，或关键词命中数超页）";
      } else {
        entry.actual = { status: hit.status, gbrq: hit.gbrq, sxrq: hit.sxrq };
        const diffs = [];
        if (reg.status !== hit.status) diffs.push("状态：" + reg.status + " → " + hit.status);
        if ((reg.sxrq || "") !== (hit.sxrq || "")) diffs.push("施行日期：" + reg.sxrq + " → " + hit.sxrq);
        entry.ok = diffs.length === 0;
        entry.detail = diffs.join("；") || "一致";
      }
      results.push(entry);
      console.log("[" + (entry.ok === true ? "OK" : entry.ok === false ? "⚠" : "?") + "] " + reg.title + " —— " + entry.detail);
    }
    flkChecker.store(cacheKey, { at: new Date().toISOString(), results });
  }
  const bad = results.filter((r) => r.ok === false);
  const table = mdTable(
    ["条例", "复核结果", "说明"],
    results.map((r) => [r.title, r.ok === true ? "一致" : r.ok === false ? "不一致 ⚠" : "未能核验 ?", r.detail])
  );
  const body = [
    "- 复核时间：" + new Date().toISOString().slice(0, 10) + "；来源：国家法律法规数据库（地方法规）。",
    "- 一致 " + results.filter((r) => r.ok === true).length + " 条；不一致 " + bad.length + " 条。",
    "- 「不一致」逐字段列出清单值 → 数据库值；状态变「已修改」时通常有新版本，引用前先确认版本。",
    "",
    table,
  ].join("\n");
  if (flags.md) {
    saveMd(flags.md, "地方条例在线复核报告", body, { 条数: String(results.length) });
    console.log("已写出 " + flags.md);
  }
  done(bad.length ? 3 : 0);
}

if (cmd === "search") {
  const q = pos[1];
  if (!q) fail("用法：check-policy.mjs search <关键词>", 1);
  const url = "https://sousuo.www.gov.cn/search-gov/data?t=zhengcelibrary&q=" + encodeURIComponent(q) + "&timetype=timeqb&sort=score&sortType=1&searchfield=title&p=1&n=15";
  try {
    const { text } = await checker.get(url, { headers: { accept: "application/json" } });
    const j = JSON.parse(text);
    const cat = ((j.searchVO || {}).catMap) || {};
    let n = 0;
    for (const k of ["bumenfile", "gongwen", "otherfile"]) {
      for (const it of ((cat[k] || {}).listVO || [])) {
        const title = String(it.title || "").replace(/<\/?em>/g, "").replace(/<br\s*\/?>/g, "").trim();
        console.log("- [" + k + "] " + (it.pubtimeStr || "") + " " + title);
        console.log("  " + (it.url || ""));
        n++;
      }
    }
    if (!n) console.log("标题检索没有命中。试试更短的词，或到 https://sousuo.www.gov.cn 手工检索。");
  } catch (e) {
    fail("检索失败：" + e.message, 2);
  }
  done();
}

usage(HELP);
done(1);
} catch (e) {
  if (e && e.__exit !== undefined) {
    process.exitCode = e.__exit;
    const t = setTimeout(() => process.exit(e.__exit), 150);
    if (t.unref) t.unref();
  } else {
    console.error(e && e.stack ? e.stack : String(e));
    process.exit(1);
  }
}
