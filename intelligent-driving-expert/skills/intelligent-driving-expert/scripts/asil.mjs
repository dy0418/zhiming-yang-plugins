#!/usr/bin/env node
// 功能安全工具：HARA 定级、ASIL 分解、安全指标目标。零依赖，Node.js ≥ 18。
// 分级表与指标目标按 ISO 26262（GB/T 34590 对应采标）通用口径整理〔转〕，
// 量产项目请对照标准原文和公司流程复核。
//
//   node asil.mjs hara <hara.csv> [--md <输出.md>]      S/E/C → ASIL 定级并出报告
//   node asil.mjs level <S> <E> <C>                     单条查询（S/E/C 各 1-4）
//   node asil.mjs decompose <ASIL>                      列出可用的分解方案
//   node asil.mjs metrics <ASIL>                        该等级的 SPFM/LFM/PMHF 目标
//   node asil.mjs road <hara.csv>                       逐条给风险控制方向提示（方法论，非标准）
//
// hara.csv 列：id,situation,hazard,s1,e1,c1,note  （s1/e1/c1 为 1-4 的整数）
// 退出码：0 成功；1 用法错误；2 输入错误。

import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, fail, usage, mdTable, saveMd, todayStr } from "./lib/cli.mjs";
import { readCsv, writeCsv } from "./lib/csv.mjs";

const ASIL_TABLE = {
  S1: "QM",
  S2: { 1: { 1: "QM", 2: "QM", 3: "A", 4: "B" }, 2: { 1: "QM", 2: "A", 3: "B", 4: "C" }, 3: { 1: "QM", 2: "A", 3: "B", 4: "C" }, 4: { 1: "A", 2: "B", 3: "C", 4: "D" } },
  S3: { 1: { 1: "QM", 2: "A", 3: "B", 4: "C" }, 2: { 1: "A", 2: "B", 3: "C", 4: "D" }, 3: { 1: "A", 2: "B", 3: "C", 4: "D" }, 4: { 1: "B", 2: "C", 3: "D", 4: "D" } },
};

const ORDER = ["QM", "A", "B", "C", "D"];

// ISO 26262-9 的 ASIL 分解方案（2018 版表 3 通用口径〔转〕）。
const DECOMPOSITION = {
  D: ["B(D)+B(D)", "C(D)+A(D)", "D(D)+A(B)", "D(D)+QM(B)"],
  C: ["B(C)+A(C)", "C(C)+A(B)", "C(C)+QM(B)"],
  B: ["B(B)+A(A)", "B(B)+QM(A)"],
  A: ["A(A)+QM(A)"],
  QM: ["QM（无分解需求）"],
};

// ISO 26262-5 的硬件架构度量目标（通用口径〔转〕）。
const METRICS = {
  QM: { spfm: "无强制目标（建议 60%）", lfm: "无强制目标", pmhf: "无强制目标" },
  A: { spfm: "无强制目标", lfm: "无强制目标", pmhf: "< 1000 FIT（10⁻⁶/h，建议）" },
  B: { spfm: "≥ 90%", lfm: "≥ 60%", pmhf: "< 100 FIT（10⁻⁷/h）" },
  C: { spfm: "≥ 97%", lfm: "≥ 80%", pmhf: "< 100 FIT（10⁻⁷/h）" },
  D: { spfm: "≥ 99%", lfm: "≥ 90%", pmhf: "< 10 FIT（10⁻⁸/h）" },
};

function level(s, e, c) {
  for (const v of [s, e, c]) {
    if (!Number.isInteger(v) || v < 1 || v > 4) return null;
  }
  if (s === 1) return "QM";
  return ASIL_TABLE["S" + s][e][c];
}

function describe(s, e, c) {
  const S = ["", "轻微伤", "重伤（大概率可康复）", "危及生命（大概率存活）", "危及生命（存亡不确定）或致命"];
  const E = ["", "极低概率（几乎不可能）", "低概率", "中等概率", "高概率（几乎必然，多数驾驶人会遇到）"];
  const C = ["", "多数驾驶人能控制/避免", "多数驾驶人一般能控制/避免", "约半数驾驶人能控制/避免", "多数驾驶人无法控制/避免"];
  return "S" + s + "：" + S[s] + "；E" + e + "：" + E[e] + "；C" + c + "：" + C[c];
}

const HELP = `功能安全工具（asil.mjs）

用法：
  node asil.mjs hara <hara.csv> [--md <输出.md>] [--csv <输出.csv>]
  node asil.mjs level <S> <E> <C>
  node asil.mjs decompose <ASIL>
  node asil.mjs metrics <ASIL>
  node asil.mjs road <hara.csv>

hara.csv 列：id,situation,hazard,s1,e1,c1,note
定级表按 ISO 26262-3（GB/T 34590.3）通用口径整理〔转〕，量产前对照标准原文复核。`;

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0];

if (!cmd || flags.help) {
  usage(HELP);
  process.exit(0);
}

if (cmd === "level") {
  const [s, e, c] = pos.slice(1).map(Number);
  const r = level(s, e, c);
  if (!r) fail("S/E/C 都要写 1-4 的整数。例如：asil.mjs level 3 4 3", 1);
  console.log(describe(s, e, c));
  console.log("ASIL：" + r + (r === "QM" ? "（无需按 ISO 26262 开发，建议保留 QM 过程证据）" : "（" + ORDER.indexOf(r) + " 级安全完整性）"));
  process.exit(0);
}

if (cmd === "decompose") {
  const a = String(pos[1] || "").toUpperCase();
  if (!DECOMPOSITION[a]) fail("ASIL 取值：A/B/C/D/QM", 1);
  console.log("ASIL " + a + " 的分解方案（独立项满足括号内等级要求，残留风险仍按原 ASIL 论证）：");
  for (const d of DECOMPOSITION[a]) console.log("  - " + d);
  console.log("注意：分解只用于冗余/独立通道；共享资源、共因失效不得作为分解依据。");
  process.exit(0);
}

if (cmd === "metrics") {
  const a = String(pos[1] || "").toUpperCase();
  if (!METRICS[a]) fail("ASIL 取值：A/B/C/D/QM", 1);
  const m = METRICS[a];
  console.log("ASIL " + a + " 的硬件指标目标〔转〕：");
  console.log("  单点故障度量 SPFM：" + m.spfm);
  console.log("  潜伏故障度量 LFM：" + m.lfm);
  console.log("  随机硬件失效概率度量 PMHF：" + m.pmhf);
  process.exit(0);
}

if (cmd === "hara" || cmd === "road") {
  const file = pos[1];
  if (!file) fail("用法：asil.mjs " + cmd + " <hara.csv>", 1);
  let rows;
  try {
    rows = readCsv(file);
  } catch (e) {
    fail("读不到 " + file + "：" + e.message, 2);
  }
  if (!rows.length) fail("CSV 里没有数据行。列：id,situation,hazard,s1,e1,c1,note", 1);
  const out = [];
  for (const r of rows) {
    const s = Number(r.s1), e = Number(r.e1), c = Number(r.c1);
    const lv = level(s, e, c);
    if (!lv) {
      fail("第 " + (out.length + 1) + " 行 S/E/C 不合法（要 1-4 的整数）：id=" + (r.id || "?") + " s1=" + r.s1 + " e1=" + r.e1 + " c1=" + r.c1, 2);
    }
    out.push({ ...r, asil: lv, desc: describe(s, e, c) });
  }
  const rowsOut = out.map((r) => [r.id, r.situation || "", r.hazard || "", r.s1 + r.e1 + r.c1, r.asil, r.note || ""]);
  const table = mdTable(["id", "场景", "危害事件", "S/E/C", "ASIL", "备注"], rowsOut);
  const qm = out.filter((r) => r.asil === "QM").length;
  const maxLv = out.map((r) => r.asil).sort((a, b) => ORDER.indexOf(b) - ORDER.indexOf(a))[0];
  const body = [
    "## 定级结果",
    "",
    table,
    "",
    "## 汇总",
    "",
    "- 共 " + out.length + " 条危害事件；QM " + qm + " 条，安全完整性等级 " + (out.length - qm) + " 条；全表最高等级 **ASIL " + maxLv + "**。",
    "- 定级表按 ISO 26262-3 / GB/T 34590.3 通用口径整理〔转〕，量产前须对照标准原文与公司安全流程复核。",
    "- 最高等级条目须进入安全概念（功能安全要求 → 技术安全要求），并在验证环节覆盖。",
  ];
  let hintsText = "";
  if (cmd === "road") {
    const hints = ["", "## 风险控制方向提示（方法论，非标准要求）", ""];
    for (const r of out.filter((x) => x.asil !== "QM")) {
      hints.push("- " + r.id + "（ASIL " + r.asil + "）：从「避免（场景限制/ODD 收窄）→ 预警（HMI 提前量）→ 介入（降级/最小风险策略）→ 缓解（碰撞前动作）」里至少选两层展开，并把触发条件写进测试。");
    }
    body.push(...hints);
    hintsText = hints.join("\n");
  }
  const meta = { 输入: file, 条数: String(out.length) };
  if (flags.md) {
    saveMd(flags.md, "HARA 定级报告", body.join("\n"), meta);
    console.log("已写出 " + flags.md);
  }
  if (flags.csv) {
    writeCsv(flags.csv, out.map((r) => ({ id: r.id, situation: r.situation, hazard: r.hazard, s1: r.s1, e1: r.e1, c1: r.c1, asil: r.asil, note: r.note })));
    console.log("已写出 " + flags.csv);
  }
  console.log("");
  console.log(table);
  console.log("");
  if (hintsText) console.log(hintsText + "\n");
  console.log("最高等级：ASIL " + maxLv + "；QM " + qm + " 条。" + (flags.md ? "报告已写文件。" : "加 --md 输出报告文件。"));
  process.exit(0);
}

usage(HELP);
process.exit(1);
