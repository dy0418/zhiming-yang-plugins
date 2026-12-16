#!/usr/bin/env node
// 国标清单查询与在线复核（全国标准信息公共服务平台 std.samr.gov.cn）。零依赖，Node.js ≥ 18。
//
//   node check-std.mjs list [关键词]                 看内置清单（可过滤）
//   node check-std.mjs query <关键词> [--all]        联网检索该平台并打印结果
//   node check-std.mjs check [编号|编号:关键词…] [--md <输出.md>] [--force]
//                                                    对内置清单逐条联网复核（省流量可传部分编号）
//   node check-std.mjs show <编号>                   看清单里某条的核验记录
//
// 复核逻辑：把平台的实时返回与清单里的 nature/issue/act/state 比对；任何字段不一致都标 ⚠，
// 检索不到时标 ？（可能是限流或标准号变更，不能当「废止」理解）。
// 退出码：0 一致；1 用法错误；2 网络故障；3 有不一致（仍写报告）。

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, fail, usage, saveMd, mdTable, readJson } from "./lib/cli.mjs";
import { Checker, stripHtml } from "./lib/net.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const WATCHLIST = join(SCRIPT_DIR, "standards-watchlist.json");

const SEARCH = "https://std.samr.gov.cn/gb/search/gbQueryPage?searchText={q}&sortOrder=asc&pageSize=50&pageNumber={page}";

const checker = new Checker("zhidrive-std", { intervalMs: 1600 });

async function searchPlatform(term, page = 1) {
  const url = SEARCH.replace("{q}", encodeURIComponent(term)).replace("{page}", String(page));
  const { text } = await checker.get(url, { headers: { accept: "application/json" } });
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error("平台返回了网页而不是数据（可能限流），稍后再试");
  }
  const rows = (j.rows || []).map((r) => ({
    code: String(r.C_STD_CODE || "").replace(/<\/?sacinfo>/g, "").trim(),
    name: String(r.C_C_NAME || "").replace(/<\/?sacinfo>/g, "").trim(),
    nature: r.STD_NATURE || "",
    issue: r.ISSUE_DATE || "",
    act: r.ACT_DATE || "",
    state: r.STATE || "",
    id: r.id || "",
  }));
  return { total: j.total || 0, rows };
}

function fmtRow(r) {
  return [r.code, r.name, r.nature, "发布 " + r.issue, "实施 " + r.act, r.state].join(" | ");
}

const HELP = `国标清单查询与在线复核（check-std.mjs）

用法：
  node check-std.mjs list [关键词]
  node check-std.mjs query <关键词>
  node check-std.mjs check [编号…] [--md <输出.md>] [--force]
  node check-std.mjs show <编号>

内置清单：${SCRIPT_DIR}\\standards-watchlist.json（核验日期见文件 fetchedAt）。`;

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0];

if (!cmd || flags.help) {
  usage(HELP);
  process.exit(0);
}

const list = readJson(WATCHLIST);
const byCode = new Map(list.standards.map((s) => [s.code.replace(/\s+/g, ""), s]));

if (cmd === "list") {
  const kw = (pos[1] || "").toLowerCase();
  const rows = list.standards.filter((s) => !kw || (s.code + s.name).toLowerCase().includes(kw));
  console.log("内置清单 " + rows.length + " 条（核验 " + list.fetchedAt + "，来源 " + list.source + "）：\n");
  for (const r of rows) console.log(fmtRow(r) + (r.note ? "\n    注：" + r.note : ""));
  process.exit(0);
}

if (cmd === "show") {
  const code = (pos[1] || "").replace(/\s+/g, "");
  const r = byCode.get(code);
  if (!r) fail("清单里没有 " + code + "。用 list 看编号。", 1);
  console.log(JSON.stringify(r, null, 2));
  process.exit(0);
}

if (cmd === "query") {
  const term = pos[1];
  if (!term) fail("用法：check-std.mjs query <关键词>", 1);
  try {
    const { total, rows } = await searchPlatform(term);
    console.log("检索「" + term + "」命中 " + total + " 条：\n");
    for (const r of rows) console.log(fmtRow(r));
  } catch (e) {
    fail(e.message, 2);
  }
  process.exit(0);
}

if (cmd === "check") {
  const wanted = pos.slice(1).map((s) => s.replace(/\s+/g, ""));
  const targets = wanted.length ? wanted.map((c) => byCode.get(c)).filter(Boolean) : list.standards;
  const skipped = wanted.filter((c) => !byCode.get(c));
  for (const c of skipped) console.error("提示：清单里没有 " + c + "，跳过。");
  if (!targets.length) fail("没有可复核的条目。", 1);

  const cacheKey = "std-all-" + (flags.force ? "force-" : "") + new Date().toISOString().slice(0, 10);
  const cache = flags.force ? null : checker.cached(cacheKey);
  let results;
  if (cache && !wanted.length) {
    results = cache.results;
    console.log("（使用今天 " + cache.at + " 的复核缓存；--force 强制重查）\n");
  } else {
    results = [];
    for (const s of targets) {
      const entry = { code: s.code, name: s.name, expected: { nature: s.nature, issue: s.issue, act: s.act, state: s.state }, ok: null, actual: null, detail: "" };
      try {
        const numPart = (s.code.match(/\d{3,}/) || [s.code])[0];
        const { rows } = await searchPlatform(numPart);
        const hit = rows.find((r) => r.code.replace(/\s+/g, "") === s.code.replace(/\s+/g, ""));
        if (!hit) {
          entry.ok = false;
          entry.detail = "平台检索不到该编号（可能限流、改号或废止；不要直接当废止处理，换关键词再查）";
        } else {
          entry.actual = { nature: hit.nature, issue: hit.issue, act: hit.act, state: hit.state };
          const diffs = [];
          for (const k of Object.keys(entry.expected)) {
            if ((entry.expected[k] || "") !== (entry.actual[k] || "")) diffs.push(k + "：" + entry.expected[k] + " → " + entry.actual[k]);
          }
          entry.ok = diffs.length === 0;
          entry.detail = diffs.join("；") || "一致";
        }
      } catch (e) {
        entry.ok = null;
        entry.detail = "查询失败：" + e.message;
      }
      results.push(entry);
      const mark = entry.ok === true ? "OK" : entry.ok === false ? "⚠" : "?";
      console.log("[" + mark + "] " + s.code + " " + s.name + " —— " + entry.detail);
    }
    checker.store(cacheKey, { at: new Date().toISOString(), results });
  }

  const bad = results.filter((r) => r.ok === false);
  const unknown = results.filter((r) => r.ok === null);
  const table = mdTable(
    ["编号", "名称", "复核结果", "说明"],
    results.map((r) => [r.code, r.name, r.ok === true ? "一致" : r.ok === false ? "不一致 ⚠" : "未能核验 ?", r.detail])
  );
  const body = [
    "- 复核时间：" + new Date().toISOString().slice(0, 10) + "；来源：全国标准信息公共服务平台。",
    "- 一致 " + results.filter((r) => r.ok === true).length + " 条；不一致 " + bad.length + " 条；未能核验 " + unknown.length + " 条。",
    "- 「不一致」逐字段列出清单值 → 平台值，交付文件引用前先改；「未能核验」不作为任何结论依据。",
    "",
    table,
  ].join("\n");
  if (flags.md) {
    saveMd(flags.md, "国家标准在线复核报告", body, { 条数: String(results.length) });
    console.log("已写出 " + flags.md);
  }
  process.exit(bad.length ? 3 : 0);
}

usage(HELP);
process.exit(1);
