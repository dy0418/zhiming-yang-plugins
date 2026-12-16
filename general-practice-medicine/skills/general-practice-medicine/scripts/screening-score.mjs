#!/usr/bin/env node
// 常用量表的计分：PHQ-9、GAD-7、ISI、AUDIT-C、STOP-Bang、FRAIL。零依赖，需要 Node.js 18 及以上。
//
//   node screening-score.mjs --list [量表]                 列出量表的题目和选项（施测时用）
//   node screening-score.mjs <量表> <答案> [答案…] [--sex m|f]
//   node screening-score.mjs <量表> --answers 1,1,2,1,0,0,1,0,0 [--sex m|f]
//
// 答案按题目顺序给：是否题写 是 或 否（也可以写 1 或 0、y 或 n）；其他量表每题写 0 到该量表最高分的整数。
// AUDIT-C 的阳性界值分性别，必须加 --sex。
// 公共参数：--json 输出 JSON；--md 按 Markdown 输出。
// 退出码：0 成功；1 输入有误（题数不对、答案越界、没给性别）。
// 脚本只做两件事：把答案加起来，对分档。筛查不是诊断。题目原文、施测说明和各分档的核对状态见
// references/screening-tools.md；输出里〔核〕〔转〕的标记写进成稿时不能去掉。

import { TAG, fail, parseArgs, parseSex } from "./lib/cli.mjs";
import { ALIASES, SCALES, bandText, parseAnswers, score } from "./lib/scales.mjs";

const HELP = `常用量表的计分

用法：
  node screening-score.mjs --list [量表]
  node screening-score.mjs <量表> <答案> [答案…] [--sex m|f]
  node screening-score.mjs <量表> --answers 1,1,2,1,0,0,1,0,0 [--sex m|f]

量表（括号里是别名）：
  phq9     PHQ-9      患者健康问卷抑郁量表，9 题，每题 0 到 3 分（phq-9、phq）
  gad7     GAD-7      广泛性焦虑障碍量表，7 题，每题 0 到 3 分（gad-7、gad）
  isi      ISI        失眠严重程度指数，7 题，每题 0 到 4 分
  auditc   AUDIT-C    饮酒量三题，3 题，每题 0 到 4 分，必须加 --sex
  stopbang STOP-Bang  睡眠呼吸暂停筛查，8 道是否题（stop-bang、stop）
  frail    FRAIL      衰弱量表，5 道是否题

答案按题目顺序给。是否题写 是 或 否（也可以写 1 或 0、y 或 n）；其他量表每题写 0 到最高分的整数。
--list    列出题目和选项。      --json 输出 JSON。      --md 按 Markdown 输出。
筛查不是诊断。PHQ-9 第 9 题得分大于 0 时，脚本会单独提醒，必须进一步评估自伤和自杀风险。`;

const out = (s = "") => process.stdout.write(s + "\n");

const resolveScale = (key) => {
  const id = ALIASES[String(key ?? "").trim().toLowerCase()];
  if (!id) fail(`不认识的量表「${key ?? ""}」。可以写：${[...new Set(Object.values(ALIASES))].join("、")}`, 1);
  return id;
};

function listOne(scale) {
  const per = scale.binary ? "每题 1 分" : `每题 0 到 ${scale.max} 分`;
  out(`${scale.name}（${scale.full}）　${scale.time}　${scale.count} 题，${per}`);
  out(`  选项：${scale.options}`);
  scale.items.forEach((item, i) => out(`  ${i + 1}. ${item}`));
  out(`  计分：${bandText(scale)}　${TAG[scale.status]}`);
  out();
}

function print(r) {
  out(`${r.scale}　总分 ${r.total}　${r.band}`);
  const scale = Object.values(SCALES).find((s) => s.name === r.scale);
  out(`  ${scale.time}，${scale.count} 题，总分 ${r.range}。${scale.bands.length ? `分档：${bandText(scale)}。` : `阳性界值 ${r.cutoff} 分。`}`);
  out(`  各题得分：${r.answers.join(" ")}`);
  out("  依据");
  for (const b of r.basis) out(`    ${b}`);
  if (r.flag) {
    out("  注意");
    out(`    ${r.flag}`);
  }
  out("  提醒");
  out(`    ${r.caution}`);
}

function printMd(r) {
  out(`**${r.scale} 总分 ${r.total}，${r.band}。**`);
  out(`依据：${r.basis.join(" ")}`);
  if (r.flag) out(`注意：${r.flag}`);
  out(`提醒：${r.caution}`);
}

function main() {
  const [first, ...rest] = process.argv.slice(2);
  if (!first || first === "--help" || first === "-h" || first === "help") {
    out(HELP);
    return first ? 0 : 1;
  }
  const args = parseArgs([first === "--list" ? "" : first, ...rest].filter(Boolean));
  if (args.help === true) return out(HELP), 0;
  try {
    if (args.list === true || first === "--list") {
      if (args._.length) listOne(SCALES[resolveScale(args._[0])]);
      else Object.values(SCALES).forEach(listOne);
      return 0;
    }
    const id = resolveScale(args._[0]);
    const scale = SCALES[id];
    const raw = args.answers !== undefined ? String(args.answers).split(/[,，、\s]+/).filter(Boolean) : args._.slice(1);
    const r = score(id, parseAnswers(scale, raw), args.sex === undefined ? null : parseSex(args.sex));
    if (args.json === true) out(JSON.stringify(r, null, 2));
    else if (args.md === true) printMd(r);
    else print(r);
    return 0;
  } catch (e) {
    out(`输入有误：${e.message}`);
    return 1;
  }
}

process.exitCode = main();
