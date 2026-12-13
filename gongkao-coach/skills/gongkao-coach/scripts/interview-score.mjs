#!/usr/bin/env node
// 面试模拟评分与走势。零依赖，需要 Node.js 18 及以上。
//
//   node interview-score.mjs score --scores "综合分析:7,言语表达:7,应变:6,计划组织:7,人际交往:7,岗位匹配:7,情绪控制:7,举止仪表:8"
//        [--profile structural|leaderless] [--form 结构化] [--note 备注] [--tag 标签…] [--weights "综合分析:30,…"] [--skip 专业能力] [--no-log] [--json]
//   node interview-score.mjs trend [--last 5] [--json]
//
// 测评要素的名称取自《国家公务员录用面试暂行办法》（人发〔2001〕65号）第九条；
// 各要素的权重和等级线是备考经验的归纳，不是官方标准——各招录机关的面试评分表并不相同。
// 每次评分默认记到学习档案目录的 interview-log.jsonl，用 trend 看走势；不想记就加 --no-log。

import { join } from "node:path";
import { parseArgs, die, readJsonl, appendJsonl, r1, mdTable, studyDir, today } from "./lib/cli.mjs";

const HELP = `面试模拟评分与走势

  score  给一次模拟面试打分（各要素 1–10 分，加权成百分制）
         node interview-score.mjs score --scores "综合分析:7,言语表达:7,应变:6,计划组织:7,人际交往:7,岗位匹配:7,情绪控制:7,举止仪表:8"
              [--profile structural|leaderless] [--form 结构化] [--note 备注] [--tag 标签] [--no-log] [--json]
  trend  历次成绩和各要素的走势
         node interview-score.mjs trend [--last 5] [--json]

--profile  评分表：structural 结构化面试的通用测评要素（默认）；leaderless 无领导小组讨论（不评岗位匹配和专业能力）。
--form     面试形式的说明，写进记录，例如 结构化、结构化小组、无领导小组讨论。
--weights  自定义权重，例如 --weights "综合分析:30,言语表达:20"。--skip 本次不评的要素，例如 --skip 专业能力。
记录文件默认是 <工作区>/gongkao-study/interview-log.jsonl，--dir 换目录，--no-log 这次不记。`;

/** 九项测评要素（人发〔2001〕65号 第九条）。what：看什么；drill：怎么练；anchor：合格线附近的表现。 */
const DIMS = {
  综合分析: {
    full: "综合分析能力",
    what: "能否透过现象看本质，从多个角度有条理地分析问题并得出结论",
    drill: "每天精读一篇权威评论，按“亮观点—析原因—提对策”三步复述并录音回听",
    anchor: "观点明确，能从两三个层面说清原因和影响，结尾有对策",
  },
  言语表达: {
    full: "言语表达能力",
    what: "口齿、流畅度、条理性，用词是否准确得体",
    drill: "先写逐字稿再脱稿说；用“第一、第二”管住条理；每天朗读十分钟",
    anchor: "基本不停顿、不重复，序次清楚，听众不用费力跟",
  },
  应变: {
    full: "应变能力",
    what: "面对突发、意外或压力情境，反应快不快，办法可行不可行",
    drill: "应急题先定轻重缓急再分情况处理；请同伴随机追问、故意打断",
    anchor: "先稳住场面再处理，分情况给办法，最后有复盘",
  },
  计划组织: {
    full: "计划组织协调能力",
    what: "一项工作能不能想周全：目标、对象、内容、方式、人财物、预案、总结",
    drill: "按“目的—准备—实施—总结”列提纲，重点说清对象、方式和内容，不念流程",
    anchor: "目的清楚，环节之间有重点，能说出本岗位可能遇到的难点",
  },
  人际交往: {
    full: "人际交往的意识与技巧",
    what: "对领导、同事、群众关系的处理是否主动得体，是否以工作为重",
    drill: "先反思自己，再主动沟通；每答完一句都问一句“这对工作有什么帮助”",
    anchor: "心态阳光，沟通方式具体，落点回到把工作做好",
  },
  情绪控制: {
    full: "自我情绪控制",
    what: "紧张、被质疑、被打断时沉不沉着",
    drill: "全真模考练脱敏；被追问时先停一秒再答；考前做几轮慢呼吸",
    anchor: "全程语速平稳，被追问时不慌、不抢话",
  },
  岗位匹配: {
    full: "求职动机与拟任职位的匹配性",
    what: "求职动机是否真实稳定，经历、能力和认识与岗位是否对得上",
    drill: "查清报考单位的职能和近期重点工作，把自己的经历整理成两三个能对应岗位的故事",
    anchor: "动机具体可信，说得出岗位是干什么的、自己能带来什么",
  },
  专业能力: {
    full: "专业能力",
    what: "岗位所需的专业知识（只在设专业题时评）",
    drill: "梳理报考岗位相关的法律法规和业务流程",
    anchor: "专业表述准确，能和实际工作场景对应",
  },
  举止仪表: {
    full: "举止仪表",
    what: "礼仪、精神面貌、坐姿手势、眼神交流",
    drill: "把进场、问好、落座、作答、离场完整走一遍并录像回看",
    anchor: "举止自然大方，有眼神交流，没有多余的小动作",
  },
};

/** 两套评分表。权重是经验值，各招录机关的评分表并不相同。 */
const PROFILES = {
  structural: {
    name: "结构化面试·通用测评要素",
    weights: { 综合分析: 25, 言语表达: 15, 应变: 12, 计划组织: 12, 人际交往: 12, 情绪控制: 6, 岗位匹配: 8, 专业能力: 5, 举止仪表: 5 },
  },
  leaderless: {
    name: "无领导小组讨论",
    weights: { 综合分析: 20, 言语表达: 20, 应变: 10, 计划组织: 15, 人际交往: 20, 情绪控制: 10, 岗位匹配: 0, 专业能力: 0, 举止仪表: 5 },
  },
};

const ALIAS = {
  综合分析: "综合分析",
  分析: "综合分析",
  言语表达: "言语表达",
  表达: "言语表达",
  应变: "应变",
  应急: "应变",
  计划组织: "计划组织",
  计划组织协调: "计划组织",
  组织: "计划组织",
  人际交往: "人际交往",
  人际: "人际交往",
  沟通: "人际交往",
  情绪控制: "情绪控制",
  情绪: "情绪控制",
  岗位匹配: "岗位匹配",
  匹配: "岗位匹配",
  求职动机: "岗位匹配",
  专业能力: "专业能力",
  专业: "专业能力",
  举止仪表: "举止仪表",
  仪表: "举止仪表",
  举止: "举止仪表",
};

const LEVELS = [
  [85, "优秀", "考场上有竞争力，保持状态并打磨细节"],
  [75, "良好", "主流水平，补齐最弱的一两项就能上一个台阶"],
  [65, "中等", "能完成作答，但内容或条理有明显短板"],
  [60, "及格", "框架有了，离稳定发挥还有距离"],
  [0, "待提高", "先把常考题型的作答框架练熟，做到开口能说满时间"],
];
const TARGET = 8;
const band = (s) => (s >= 9 ? "很扎实" : s >= 8 ? "达标" : s >= 7 ? "基本达标，还有提升空间" : s >= 6 ? "偏弱，明显拉低总分" : "短板，优先补");

function resolveDim(name, keys) {
  const v = String(name).replace(/\s+/g, "");
  if (keys.includes(v)) return v;
  if (ALIAS[v] && keys.includes(ALIAS[v])) return ALIAS[v];
  const fuzzy = keys.find((k) => DIMS[k].full.includes(v) || v.includes(k) || k.includes(v));
  if (fuzzy) return fuzzy;
  const err = new Error(`不认识的测评要素：${name}。这套评分表可以写：${keys.join("、")}`);
  err.code = "DIM";
  throw err;
}

function parsePairs(str, keys, label) {
  const out = {};
  for (const part of String(str).split(/[,，;；]+/)) {
    if (!part.trim()) continue;
    const m = /^([^:：]+)[:：](\d+(?:\.\d+)?)$/.exec(part.trim());
    if (!m) die(`${label} 写成 名称:数字，用逗号分开（看不懂：${part.trim()}）`);
    out[resolveDim(m[1].trim(), keys)] = Number(m[2]);
  }
  return out;
}

const levelOf = (total) => LEVELS.find(([min]) => total >= min);

function score() {
  const profileId = String(args.profile || "structural");
  if (!PROFILES[profileId]) die(`--profile 只支持 structural（结构化面试）和 leaderless（无领导小组讨论），收到的是：${profileId}`);
  const profile = PROFILES[profileId];
  const allDims = Object.keys(profile.weights);
  const form = String(args.form || (profileId === "leaderless" ? "无领导小组讨论" : "结构化"));
  if (!args.scores) {
    const example = allDims.filter((d) => profile.weights[d] > 0).map((d) => `${d}:7`).join(",");
    die(`没有给分数。用 --scores 给各要素打分（1–10），例如 --scores "${example}"`);
  }

  let weights = { ...profile.weights };
  if (args.weights) {
    const custom = parsePairs(String(args.weights), allDims, "--weights");
    for (const d of allDims) weights[d] = custom[d] ?? 0;
  }
  for (const s of [].concat(args.skip || [])) {
    for (const name of String(s).split(/[,，;；\s]+/).filter(Boolean)) weights[resolveDim(name, allDims)] = 0;
  }

  const given = parsePairs(String(args.scores), allDims, "--scores");
  const scored = Object.keys(given);
  if (!scored.length) die("--scores 里没有有效的分数。");
  const bad = scored.filter((d) => !(given[d] >= 1 && given[d] <= 10)).map((d) => `${d}:${given[d]}`).join("，");
  if (bad) die(`要素分数要在 1 到 10 之间，收到的是：${bad}`);
  const wSum = scored.reduce((a, d) => a + weights[d], 0);
  if (!wSum) die("打分的要素权重都是 0：检查 --weights 和 --skip。");
  const totalW = allDims.reduce((a, d) => a + weights[d], 0) || 1;
  // 评到的要素占整套评分表权重的比例；太低说明总分只反映了一部分要素
  const coverage = r1((wSum / totalW) * 100);

  const rows = allDims
    .filter((d) => weights[d] > 0 || given[d] !== undefined)
    .map((d) => {
      const s = given[d];
      const w = weights[d] / wSum; // 没打分的要素不参与，权重在打分的要素里重新归一
      return {
        dim: d,
        name: DIMS[d].full,
        score: s === undefined ? null : s,
        weight: s === undefined ? null : r1(w * 100),
        w, // 精确的权重比例，算总分用它，显示才用取舍后的百分比
        gapToTarget: s === undefined ? null : r1(TARGET - s),
        // 离满分还差多少分（百分制），用来排“最拉分的要素”
        lost: s === undefined ? null : r1((10 - s) * w * 10),
        band: s === undefined ? "未评" : band(s),
        what: DIMS[d].what,
        drill: DIMS[d].drill,
        anchor: DIMS[d].anchor,
      };
    });
  const total = r1(rows.reduce((a, r) => a + (r.score === null ? 0 : r.score * r.w * 10), 0));
  const [, level, levelNote] = levelOf(total);
  const byLost = rows.filter((d) => d.lost !== null).sort((a, b) => b.lost - a.lost);
  const record = {
    date: today(),
    time: new Date().toTimeString().slice(0, 5),
    form,
    profile: profileId,
    scores: given,
    total,
    level,
    note: args.note ? String(args.note) : "",
    tags: [].concat(args.tag || []).map(String),
  };
  let logPath = null;
  let count = null;
  if (!args["no-log"]) {
    logPath = join(studyDir(args), "interview-log.jsonl");
    count = readJsonl(logPath).rows.length + 1;
    appendJsonl(logPath, record);
  }
  const result = {
    ...record,
    profileName: profile.name,
    levelNote,
    coverage,
    dims: rows,
    weakest: byLost.slice(0, 3).map((r) => r.dim),
    loggedTo: logPath,
    sessionNo: count,
  };
  if (args.json) return console.log(JSON.stringify(result, null, 2));
  console.log(renderScore(result));
}

function renderScore(r) {
  const byLost = r.dims.filter((d) => d.lost !== null).sort((a, b) => b.lost - a.lost);
  const out = [`# 面试评分：${r.form}（${r.profileName}）`, ""];
  out.push(`**总分**：${r.total} / 100　　**等级**：${r.level}——${r.levelNote}`);
  out.push(byLost.length ? `**最拉分的要素**：${byLost.slice(0, 3).map((d) => `${d.name}（失 ${d.lost} 分）`).join("、")}` : "**最拉分的要素**：—");
  if (r.note) out.push(`**本次备注**：${r.note}`);
  if (r.coverage < 70) out.push(`**提醒**：这次只评到评分表 ${r.coverage}% 权重的要素，总分只反映这些要素，补评其余要素后再看总分。`);
  out.push("");
  out.push("## 分项");
  out.push(
    mdTable(
      ["测评要素", "得分", "权重", "距 8 分目标", "评价"],
      r.dims.map((d) => [
        d.name,
        d.score === null ? "未评" : d.score,
        d.weight === null ? "—" : `${d.weight}%`,
        d.gapToTarget === null ? "—" : d.gapToTarget > 0 ? `差 ${d.gapToTarget}` : "已达到",
        `${d.band}${d.score !== null && d.score < TARGET ? `。合格表现：${d.anchor}` : ""}`,
      ]),
    ),
  );
  out.push("");
  out.push("## 最该练的三项");
  byLost.slice(0, 3).forEach((d, i) => out.push(`${i + 1}. **${d.name}**（看什么：${d.what}）。练法：${d.drill}。`));
  out.push("");
  if (r.loggedTo) out.push("## 记录", `已记入 ${r.loggedTo}（第 ${r.sessionNo} 次）。用 trend 子命令看走势。`, "");
  out.push("## 说明");
  out.push("- 测评要素的名称出自《国家公务员录用面试暂行办法》（人发〔2001〕65号）第九条；权重和等级线是备考经验的归纳，不是官方标准，各招录机关的评分表并不相同。");
  out.push("- 分数是批改者按各要素给的主观评分，脚本只做加权和排序。");
  return out.join("\n");
}

function trend() {
  const logPath = join(studyDir(args), "interview-log.jsonl");
  const { rows, bad } = readJsonl(logPath);
  if (bad.length) console.error(`提醒：记录文件里有 ${bad.length} 行不是合法的 JSON，已跳过。`);
  const sessions = rows.filter((r) => r && typeof r === "object" && Number.isFinite(r.total));
  const last = Math.max(1, Number(args.last) || 5);
  const dims = [...new Set(sessions.flatMap((s) => Object.keys(s.scores || {})))];
  const out = [`# 面试走势（共 ${sessions.length} 次）`, ""];
  if (args.json) {
    console.log(JSON.stringify({ log: logPath, count: sessions.length, last, sessions }, null, 2));
    return;
  }
  if (!sessions.length) {
    out.push(`记录文件里还没有成绩：${logPath}`, "", "每次模拟面试后用 score 子命令打分，就会自动记一笔。");
    console.log(out.join("\n"));
    return;
  }
  const short = (d) => DIMS[d]?.full || d;
  out.push(
    mdTable(
      ["次数", "日期", "形式", "总分", "等级", ...dims.map(short)],
      sessions.map((s, i) => [i + 1, s.date || "", s.form || "", s.total, s.level || "", ...dims.map((d) => (s.scores?.[d] === undefined ? "—" : s.scores[d]))]),
    ),
  );
  out.push("");
  const recent = sessions.slice(-last);
  const earlier = sessions.slice(0, -last);
  const avg = (list, pick) => {
    const v = list.map(pick).filter((x) => Number.isFinite(x));
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  if (!earlier.length) {
    const s = sessions[sessions.length - 1];
    out.push(`记录还不到 ${last + 1} 次，先看分数本身：最近一次 ${s.total} 分（${s.level || ""}）。多练几次再看走势。`);
  } else {
    const a = avg(recent, (s) => s.total);
    const b = avg(earlier, (s) => s.total);
    const delta = r1(a - b);
    out.push(`最近 ${recent.length} 次平均 ${r1(a)} 分，之前平均 ${r1(b)} 分，${delta > 0.4 ? `提高 ${delta} 分` : delta < -0.4 ? `下降 ${Math.abs(delta)} 分` : "基本持平"}。`, "");
    const moves = dims
      .map((d) => {
        const x = avg(recent, (s) => s.scores?.[d]);
        const y = avg(earlier, (s) => s.scores?.[d]);
        return x === null || y === null ? null : { dim: d, delta: r1(x - y), now: r1(x) };
      })
      .filter(Boolean);
    const up = moves.filter((m) => m.delta > 0.4).sort((x, y) => y.delta - x.delta);
    const flat = moves.filter((m) => Math.abs(m.delta) <= 0.4);
    const down = moves.filter((m) => m.delta < -0.4);
    if (up.length) out.push(`- 有起色：${up.map((m) => `${short(m.dim)} +${m.delta}`).join("，")}`);
    if (flat.length) out.push(`- 没有起色：${flat.map((m) => `${short(m.dim)}（最近平均 ${m.now} 分）`).join("，")}`);
    if (down.length) out.push(`- 下滑了：${down.map((m) => `${short(m.dim)} ${m.delta}`).join("，")}`);
    const forms = [...new Set(sessions.map((s) => s.form).filter(Boolean))];
    if (forms.length > 1) out.push(`- 这些记录混了 ${forms.length} 种面试形式（${forms.join("、")}），不同形式的分数不宜直接对比。`);
  }
  out.push("", `记录文件：${logPath}`);
  console.log(out.join("\n"));
}

// ---------- 入口（放在文件末尾，上面的常量都已初始化） ----------

const args = parseArgs();
const cmd = args._[0] === "trend" ? "trend" : "score";
if (args.help) {
  console.log(HELP);
  process.exit(0);
}
try {
  if (cmd === "trend") trend();
  else score();
} catch (e) {
  die(e.code ? e.message : `脚本出错：${e.message}`);
}
