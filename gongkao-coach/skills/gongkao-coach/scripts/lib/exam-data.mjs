// 行测卷面数据：模块、题型题量、经验权重与目标值。零依赖，被诊断、配速、备考规划几个脚本共用。
//
// 每题权重、建议秒数、目标正确率都是备考经验的归纳，不是官方标准——官方从不公布行测每题分值。
// 题型题量的核对日期见各卷的 verified 字段；每届以考试公告和大纲为准，练习旧真题时选对应的旧题型。

export const MODULE_ORDER = ["政治", "常识", "言语", "数量", "判断", "资料"];

/**
 * 模块。targetSec：平均每题秒数；tractability：丢掉的分里靠专项训练能拿回的比例；
 * coverage：建议的做题比例；base：没有诊断数据时课时分配的基数。
 */
export const MODULES = {
  政治: { label: "政治理论", targetSec: 30, tractability: 0.8, coverage: 1, base: 0.5 },
  常识: { label: "常识判断", targetSec: 30, tractability: 0.35, coverage: 1, base: 0.5 },
  言语: { label: "言语理解", targetSec: 55, tractability: 0.6, coverage: 1, base: 1 },
  数量: { label: "数量关系", targetSec: 75, tractability: 0.5, coverage: 0.65, base: 0.8 },
  判断: { label: "判断推理", targetSec: 54, tractability: 0.65, coverage: 1, base: 1 },
  资料: { label: "资料分析", targetSec: 85, tractability: 0.75, coverage: 1, base: 1.4 },
};

export const SUBS = {
  "判断.图形": { label: "图形推理", targetSec: 45, tractability: 0.65, coverage: 1 },
  "判断.定义": { label: "定义判断", targetSec: 55, tractability: 0.65, coverage: 1 },
  "判断.类比": { label: "类比推理", targetSec: 30, tractability: 0.65, coverage: 1 },
  "判断.逻辑": { label: "逻辑判断", targetSec: 70, tractability: 0.65, coverage: 1 },
};

const ALIAS = {
  政治: "政治",
  政治理论: "政治",
  常识: "常识",
  常识判断: "常识",
  言语: "言语",
  言语理解: "言语",
  言语理解与表达: "言语",
  数量: "数量",
  数量关系: "数量",
  判断: "判断",
  判断推理: "判断",
  资料: "资料",
  资料分析: "资料",
  图形: "判断.图形",
  图形推理: "判断.图形",
  定义: "判断.定义",
  定义判断: "判断.定义",
  类比: "判断.类比",
  类比推理: "判断.类比",
  逻辑: "判断.逻辑",
  逻辑判断: "判断.逻辑",
};

/** 把用户写的模块名规范成内部名称；不认识就报错并列出可用的写法。 */
export function resolveModule(name) {
  const key = String(name).replace(/\s+/g, "").replace(/[.．/、\-—_]+/g, ".");
  if (ALIAS[key]) return ALIAS[key];
  if (key.startsWith("判断.") && ALIAS[key.slice(3)]) return ALIAS[key.slice(3)];
  if (key.startsWith("判断") && ALIAS[key.slice(2)]) return ALIAS[key.slice(2)];
  const err = new Error(`不认识的模块名：${name}。可以写：政治、常识、言语、数量、判断、资料，或 判断.图形、判断.定义、判断.类比、判断.逻辑`);
  err.code = "MODULE";
  throw err;
}

/** 各题型的经验分值权重（机构估算口径，非官方）。使用时按整卷题量归一化到 100 分。 */
export const REL_WEIGHT = {
  政治: 0.8,
  常识: 0.5,
  言语: 0.8,
  数量: 0.8,
  "判断.图形": 0.7,
  "判断.定义": 0.7,
  "判断.类比": 0.6,
  "判断.逻辑": 0.8,
  资料: 1,
  判断: 0.7,
};

/**
 * 三档目标对应的正确率：60 分档（过线）、70 分档（进面常见水平）、80 分档（优势）。
 * 带 coverage 的题型先按比例挑题做。数字是经验值，用 --target 选择，用 --custom 换卷后仍然适用。
 */
export const TIERS = {
  60: { 政治: 0.5, 常识: 0.45, 言语: 0.65, 数量: 0.45, "判断.图形": 0.6, "判断.定义": 0.7, "判断.类比": 0.75, "判断.逻辑": 0.6, 资料: 0.8 },
  70: { 政治: 0.65, 常识: 0.55, 言语: 0.75, 数量: 0.55, "判断.图形": 0.75, "判断.定义": 0.8, "判断.类比": 0.85, "判断.逻辑": 0.7, 资料: 0.9 },
  80: { 政治: 0.75, 常识: 0.7, 言语: 0.85, 数量: 0.75, "判断.图形": 0.9, "判断.定义": 0.92, "判断.类比": 0.95, "判断.逻辑": 0.85, 资料: 0.95 },
};

/** 内置卷子。2025 年度起国考行测分出“政治理论”模块，题量随之调整；旧真题用 2024 年度及以前的卷型。 */
export const PAPERS = {
  "guokao-fusheng": {
    name: "国考行测·省级以上综合管理类",
    note: "2025 年度起的题型",
    minutes: 120,
    counts: { 政治: 20, 常识: 15, 言语: 30, 数量: 15, "判断.图形": 10, "判断.定义": 10, "判断.类比": 5, "判断.逻辑": 10, 资料: 20 },
    verified: "2026-12-13",
  },
  "guokao-dishi": {
    name: "国考行测·市地级以下综合管理类",
    note: "2025 年度起的题型",
    minutes: 120,
    counts: { 政治: 20, 常识: 15, 言语: 30, 数量: 10, "判断.图形": 10, "判断.定义": 10, "判断.类比": 5, "判断.逻辑": 10, 资料: 20 },
    verified: "2026-12-13",
  },
  "guokao-zhifa": {
    name: "国考行测·行政执法类",
    note: "2025 年度起的题型",
    minutes: 120,
    counts: { 政治: 20, 常识: 15, 言语: 30, 数量: 10, "判断.图形": 10, "判断.定义": 10, "判断.类比": 5, "判断.逻辑": 10, 资料: 20 },
    verified: "2026-12-13",
  },
  "guokao-2024-fusheng": {
    name: "国考行测·省级以上综合管理类",
    note: "2024 年度及以前的题型，刷旧真题用",
    minutes: 120,
    counts: { 常识: 20, 言语: 40, 数量: 15, "判断.图形": 10, "判断.定义": 10, "判断.类比": 10, "判断.逻辑": 10, 资料: 20 },
    verified: "2026-12-13",
  },
  "guokao-2024-dishi": {
    name: "国考行测·市地级以下综合管理类",
    note: "2024 年度及以前的题型，刷旧真题用",
    minutes: 120,
    counts: { 常识: 20, 言语: 40, 数量: 10, "判断.图形": 10, "判断.定义": 10, "判断.类比": 10, "判断.逻辑": 10, 资料: 20 },
    verified: "2026-12-13",
  },
};

/** 根据 --paper 或 --custom 生成一张卷子：{ id, name, minutes, counts, verified }。 */
export function buildPaper(args) {
  const bad = (msg) => {
    const err = new Error(msg);
    err.code = "PAPER";
    throw err;
  };
  if (args.custom) {
    const counts = {};
    for (const part of String(args.custom).split(/[,，;；\s]+/)) {
      if (!part) continue;
      const m = /^([^:：]+)[:：](\d+)$/.exec(part);
      if (!m) bad(`--custom 里看不懂这一段：${part}（写成 模块:题量，例如 资料:20）`);
      const unit = resolveModule(m[1]);
      counts[unit] = Number(m[2]);
    }
    const paper = { id: "custom", name: String(args.name || "自定义卷"), note: "", minutes: Number(args.minutes || 120), counts, verified: null };
    checkPaper(paper, bad);
    return paper;
  }
  if (!args.paper) bad("没有指定卷子。用 --paper 选一张内置卷（" + Object.keys(PAPERS).join("、")+"），或用 --custom 自定义题量。");
  const id = String(args.paper);
  if (!PAPERS[id]) bad(`不认识的卷子：${id}。可选：${Object.keys(PAPERS).join("、")}；或用 --custom 自定义题量。`);
  const base = PAPERS[id];
  return { id, name: base.name, note: base.note, minutes: base.minutes, counts: { ...base.counts }, verified: base.verified };
}

function checkPaper(paper, bad) {
  const keys = Object.keys(paper.counts);
  if (!keys.length) bad("卷子上一道题都没有。");
  if (keys.includes("判断") && keys.some((k) => k.startsWith("判断."))) bad("“判断”只能给整体题量，或者给四个子模块的题量，不能都给。");
  for (const [k, v] of Object.entries(paper.counts)) if (!Number.isInteger(v) || v <= 0) bad(`${label(k)} 的题量必须是正整数，收到的是：${v}`);
  if (!(paper.minutes > 0)) bad(`考试时长要大于 0，收到的是：${paper.minutes}`);
}

export const parentOf = (unit) => unit.split(".")[0];
export const label = (unit) => (SUBS[unit] ? SUBS[unit].label : MODULES[unit] ? MODULES[unit].label : unit);

/**
 * 一张卷子参与分析的单元。collapse 为真时判断推理按整体算，否则拆成四个子模块。
 * 每个单元带：total 题量、w 归一化后的每题分值（整卷满分 100）、info（秒数、可提升性、做题比例）。
 */
export function analysisUnits(paper, { collapse = true } = {}) {
  const units = [];
  for (const m of MODULE_ORDER) {
    const subs = Object.keys(paper.counts).filter((k) => k.startsWith(m + "."));
    if (subs.length && !collapse) {
      for (const s of subs) units.push({ unit: s, total: paper.counts[s], rel: REL_WEIGHT[s], info: SUBS[s] });
    } else if (subs.length) {
      const total = subs.reduce((a, k) => a + paper.counts[k], 0);
      const avg = (f) => subs.reduce((a, k) => a + paper.counts[k] * f(SUBS[k]), 0) / total;
      units.push({
        unit: m,
        total,
        rel: subs.reduce((a, k) => a + paper.counts[k] * REL_WEIGHT[k], 0) / total,
        info: { ...MODULES[m], targetSec: avg((s) => s.targetSec), tractability: avg((s) => s.tractability), coverage: 1 },
      });
    } else if (paper.counts[m]) {
      units.push({ unit: m, total: paper.counts[m], rel: REL_WEIGHT[m], info: MODULES[m] });
    }
  }
  const sum = units.reduce((a, u) => a + u.total * u.rel, 0);
  for (const u of units) u.w = (u.rel * 100) / sum;
  return units;
}

/** 某个单元在指定分档的目标正确率；整体式的判断推理按子模块题量取平均。 */
export function tierTarget(tier, unit, paper) {
  const t = TIERS[tier];
  if (!t) throw new Error("没有这个分档：" + tier);
  if (t[unit] !== undefined) return t[unit];
  if (unit === "判断") {
    const subs = Object.keys(paper.counts).filter((k) => k.startsWith("判断."));
    if (subs.length) return subs.reduce((a, k) => a + paper.counts[k] * t[k], 0) / subs.reduce((a, k) => a + paper.counts[k], 0);
  }
  return 0.7;
}

/** 按各单元的目标秒数分配整卷时间，留出涂卡缓冲。返回每个单元的秒数。 */
export function timeBudget(paper, units, bufferMin) {
  const avail = Math.max(paper.minutes - bufferMin, 1) * 60;
  const need = {};
  let sum = 0;
  for (const u of units) {
    need[u.unit] = u.total * (u.info.coverage || 1) * u.info.targetSec;
    sum += need[u.unit];
  }
  const out = {};
  for (const u of units) out[u.unit] = (need[u.unit] / sum) * avail;
  return out;
}

export const paperTotal = (paper) => Object.values(paper.counts).reduce((a, b) => a + b, 0);
