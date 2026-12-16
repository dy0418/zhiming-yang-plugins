#!/usr/bin/env node
// 需求追溯检查（V 模型双向追溯）。零依赖，Node.js ≥ 18。
//
//   node trace.mjs check <requirements.csv> [--md <输出.md>] [--levels <级别串>]
//   node trace.mjs template
//
// requirements.csv 列：
//   id          需求编号（如 SYS-001、LSW-012、TS-101、VR-033）
//   level       层级：scene场景 / sys系统 / lsw逻辑系统 / sw软件 / hw硬件 / ts技术安全 req...（可自定义，默认 scene,sys,lsw,sw,hw,ts,vr）
//   upstream    上游 id，多个用分号分隔；顶层需求留空
//   verify      验证方法（analysis/sim/hil/track/road/audit；逗号分隔）
//   title       需求名
//
// 检查：孤儿（无上游且非顶层）、断链（上游 id 不存在）、无验证方法、
//       每层到顶层场景的可达性、验证方法分层建议。
// 退出码：0 无问题；1 用法错误；3 有问题（仍会写报告）。

import { parseArgs, fail, usage, saveMd, mdTable } from "./lib/cli.mjs";
import { readCsv } from "./lib/csv.mjs";

const DEFAULT_LEVELS = ["scene", "sys", "lsw", "sw", "hw", "ts", "vr"];

function splitIds(s) {
  return (s || "").split(/[;,；、]/).map((x) => x.trim()).filter(Boolean);
}

const HELP = `需求追溯检查（trace.mjs）

用法：
  node trace.mjs check <requirements.csv> [--md <输出.md>] [--levels scene,sys,lsw,sw,hw,ts,vr]
  node trace.mjs template`;

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0];

if (!cmd || flags.help) {
  usage(HELP);
  process.exit(0);
}

if (cmd === "template") {
  const tpl = [
    { id: "SCN-001", level: "scene", upstream: "", verify: "", title: "城市主干路跟车启停场景" },
    { id: "SYS-001", level: "sys", upstream: "SCN-001", verify: "sim", title: "跟车目标纵向控制（含静止目标）" },
    { id: "LSW-001", level: "lsw", upstream: "SYS-001", verify: "analysis", title: "ACC 控制策略与舒适度约束" },
    { id: "SW-001", level: "sw", upstream: "LSW-001", verify: "analysis;sim", title: "纵向控制模块软件需求" },
    { id: "TS-001", level: "ts", upstream: "SYS-001", verify: "hil;track", title: "制动失效时的最小风险策略（ASIL D 项）" },
    { id: "VR-001", level: "vr", upstream: "SW-001;TS-001", verify: "track;road", title: "场地+道路综合验证跟车与降级" },
  ];
  console.log("id,level,upstream,verify,title");
  for (const r of tpl) console.log([r.id, r.level, r.upstream, r.verify, r.title].join(","));
  process.exit(0);
}

if (cmd === "check") {
  const file = pos[1];
  if (!file) fail("用法：trace.mjs check <requirements.csv>", 1);
  let rows;
  try {
    rows = readCsv(file);
  } catch (e) {
    fail("读不到 " + file + "：" + e.message, 2);
  }
  if (!rows.length) fail("CSV 没有数据行。列：id,level,upstream,verify,title", 1);
  const byId = new Map();
  for (const r of rows) {
    if (!r.id) fail("存在没有 id 的行", 2);
    if (byId.has(r.id)) fail("id 重复：" + r.id, 2);
    byId.set(r.id.trim(), r);
  }
  const levels = (flags.levels ? String(flags.levels).split(",") : DEFAULT_LEVELS).map((s) => s.trim()).filter(Boolean);
  const problems = [];
  const orphans = [];
  const broken = [];
  const unverified = [];

  for (const r of rows) {
    const ups = splitIds(r.upstream);
    const isTop = ups.length === 0;
    if (isTop && r.level !== levels[0] && !levels.includes(r.level)) {
      problems.push(r.id + "：层级 " + r.level + " 不在层级表里（--levels）");
    }
    if (isTop && r.level !== levels[0]) orphans.push(r.id + "（层级 " + r.level + " 无上游；顶层应为 " + levels[0] + "）");
    for (const u of ups) {
      if (!byId.has(u)) broken.push(r.id + " → " + u + "（上游不存在）");
    }
    const verify = splitIds(r.verify.replace(/,/g, ";"));
    if (!verify.length && r.level !== levels[0]) unverified.push(r.id + "（层级 " + r.level + "）");
  }

  // 可达性：每个需求沿 upstream 能到某条顶层需求
  function reachesTop(id, seen) {
    if (seen.has(id)) return false;
    seen.add(id);
    const r = byId.get(id);
    const ups = splitIds(r.upstream);
    if (!ups.length) return r.level === levels[0] ? true : false;
    return ups.some((u) => byId.has(u) && reachesTop(u, seen));
  }
  const unreachable = [];
  for (const r of rows) {
    if (!reachesTop(r.id.trim(), new Set())) unreachable.push(r.id + "（沿上游追溯不到 " + levels[0] + " 层）");
  }

  const layerStats = levels.map((lv) => {
    const items = rows.filter((r) => r.level === lv);
    const verified = items.filter((r) => splitIds(r.verify.replace(/,/g, ";")).length);
    return [lv, String(items.length), String(verified.length)];
  });

  const all = [...new Set([...problems, ...orphans, ...broken, ...unverified, ...unreachable])];
  const body = [
    "## 层级覆盖",
    "",
    mdTable(["层级", "需求数", "有验证方法数"], layerStats),
    "",
    "## 问题清单（共 " + all.length + " 条）",
    "",
    all.length ? all.map((p) => "- " + p).join("\n") : "未发现问题。",
    "",
    "## 说明",
    "",
    "- 孤儿：非顶层需求没有上游，改需求时最容易失控的就是它们。",
    "- 断链：上游编号写错或被删掉，先修编号再谈追溯。",
    "- 无验证方法：写了需求但不打算验证，等于没有。底层软件需求可用 analysis；系统层至少 sim/hil 之一。",
    "- 不可达：沿上游追溯不到顶层场景，说明这条需求的业务来源断了，要么挂到场景，要么删除。",
    "- ASIL 相关需求（ts 层或安全标注）必须在 verify 里出现 track/road/audit 至少一种实车或审核手段。",
  ].join("\n");
  const meta = { 输入: file, 需求数: String(rows.length) };
  if (flags.md) {
    saveMd(flags.md, "需求追溯检查报告", body, meta);
    console.log("已写出 " + flags.md);
  }
  const head = all.length
    ? "发现 " + all.length + " 条追溯问题（明细" + (flags.md ? "已写入报告" : "，加 --md 写报告") + "）"
    : "未发现追溯问题。";
  console.log(head);
  if (all.length) console.log(all.slice(0, 10).join("；") + (all.length > 10 ? " …" : ""));
  process.exit(all.length ? 3 : 0);
}

usage(HELP);
process.exit(1);
