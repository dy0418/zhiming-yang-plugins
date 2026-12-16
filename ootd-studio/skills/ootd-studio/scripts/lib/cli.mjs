// Strict command-line parsing and dispatch. An unknown flag, a missing value or an
// unexpected positional is a usage error, so a typo can never silently change a run.
import {
  APPEAL_MIN, MAX_ATTEMPTS, cmdCheck, cmdFinish, cmdGuard, cmdPersonaInit, cmdPersonaSetReference, cmdPersonaShow, cmdPick, cmdPublished, cmdReview, cmdShots, cmdStatus,
} from "./issue.mjs";
import { PROFILES, RATIOS, REINFORCEMENTS, SHOT_SETS } from "./shots.mjs";
import { InputError } from "./store.mjs";

const bool = (defaultValue = false) => ({ type: "bool", default: defaultValue });
const list = () => ({ type: "list", default: [] });
const str = (defaultValue) => ({ type: "string", default: defaultValue });
const studio = () => ({ type: "string", help: "作品目录，默认 <工作区>/ootd-studio" });
const profile = (defaultValue) => ({ ...str(defaultValue), choices: PROFILES, help: "尺度档位：street 街拍档（主流街拍）/ modest 保守档" });

const SPECS = {
  pick: {
    what: "按日期自动选题，写出一期的 brief.md、plan.md 和 issue.json",
    flags: {
      date: { ...str(null), help: "选题日期 YYYY-MM-DD，默认今天" },
      count: { type: "int", default: 5, help: "候选数量" },
      choose: { ...str("auto"), help: "采用第几名（1 起）或 auto（第 1 名）" },
      seed: { ...str(null), help: "换一个随机扰动" },
      climate: { ...str("any"), choices: ["north", "south", "any"], help: "north 北方 / south 南方 / any 不限" },
      weather: { ...str(null), choices: ["rain", "snow", "clear"], help: "当地天气" },
      audience: { ...str(null), help: "受众描述" },
      profile: profile("street"),
      force: { ...bool(), help: "覆盖同一期" },
      studio: studio(),
    },
    run: cmdPick,
    positional: 0,
  },
  shots: {
    what: "生成出图计划 shots.json，逐条做提示词审核",
    flags: {
      issue: { ...str(null), help: "期刊编号，默认最新一期" },
      set: { ...str("standard"), choices: Object.keys(SHOT_SETS), help: "镜头组合（full 只在街拍档可用）" },
      kinds: { ...list(), help: "自定义镜头，用 | 分隔，例如 cover|hero|detail" },
      lock: { ...bool(true), help: "锁定人设长相（需要定妆照）；--no-lock 关闭" },
      profile: profile(null),
      studio: studio(),
    },
    run: cmdShots,
    positional: 0,
  },
  check: {
    what: "体检一张生成图（格式、画幅、分辨率、解码、曝光、AI 标识）",
    flags: { issue: { ...str(null), help: "期刊编号，默认最新一期" }, studio: studio() },
    run: cmdCheck,
    positional: 2,
    usage: "check <镜头> <图片文件>",
  },
  review: {
    what: "记录目检结果与吸睛度；不通过时按原因补强提示词，吸睛度不足时换姿态，都给出新的 prompt",
    flags: {
      issue: { ...str(null), help: "期刊编号，默认最新一期" },
      verdict: { ...str(null), choices: ["pass", "fail"], help: "pass 或 fail" },
      note: { ...str(""), help: "目检说明；不通过时必填" },
      reasons: { ...list(), help: "不通过的原因代码，用 | 分隔" },
      appeal: { type: "int", default: null, help: `吸睛度 1–5（1 平淡，5 很想点开）；封面和全身主图低于 ${APPEAL_MIN} 分建议换姿态` },
      vary: { ...bool(), help: "配合 --verdict pass：换到下一个姿态重出这一张" },
      studio: studio(),
    },
    run: cmdReview,
    positional: 1,
    usage: "review <镜头> --verdict pass|fail [--appeal 1–5] [--vary] [--note …] [--reasons coverage|pose|…] ",
  },
  status: {
    what: "各镜头的状态与还缺什么",
    flags: { issue: { ...str(null), help: "期刊编号，默认最新一期" }, studio: studio() },
    run: cmdStatus,
    positional: 0,
  },
  guard: {
    what: "审核：文案（标题、摘要、正文），或手改过的生图提示词（--prompt）",
    flags: {
      part: { ...str("body"), choices: ["title", "summary", "body"], help: "title、summary 或 body" },
      file: { ...str(null), help: "审核这个文件" },
      text: { ...str(null), help: "审核这段文字" },
      prompt: { ...bool(), help: "按生图提示词的规则审核（年龄、安全句、禁用表述、画幅）" },
      ratio: { ...str(null), choices: Object.keys(RATIOS), help: "配合 --prompt：计划中的画幅，如 3:4" },
      profile: profile(null),
    },
    run: cmdGuard,
    positional: 0,
    usage: "guard --part title|summary|body (--file <文件> | --text <文字>)  或  guard --prompt --text <提示词> [--ratio 3:4] [--profile street|modest]",
  },
  finish: {
    what: "校验图片与文案，成稿并写出合规报告、发布清单，记入历史",
    flags: {
      issue: { ...str(null), help: "期刊编号，默认最新一期" },
      title: { ...str(""), help: "标题" },
      summary: { ...str(""), help: "摘要" },
      article: { ...str(null), help: "正文草稿文件" },
      "alt-titles": { ...list(), key: "altTitles", help: "备选标题，用 | 分隔" },
      force: { ...bool(), help: "已交付的一期重新成稿" },
      studio: studio(),
    },
    run: cmdFinish,
    positional: 0,
    usage: "finish --title … --summary … --article <草稿.md> [--alt-titles …|…]",
  },
  published: {
    what: "记录这一期已经发布",
    flags: { issue: { ...str(null), help: "期刊编号，默认最新一期" }, studio: studio() },
    run: cmdPublished,
    positional: 0,
  },
};

const PERSONA = {
  init: {
    what: "建人设卡（虚构的成年模特），给出定妆照提示词",
    flags: {
      name: { ...str(null), help: "人设名" }, age: { type: "int", default: null, help: "年龄，25–40" },
      hair: { ...str(null), help: "发型" }, look: { ...str(null), help: "长相描述" },
      force: { ...bool(), help: "覆盖已有的人设卡" }, studio: studio(),
    },
    run: cmdPersonaInit, positional: 0,
  },
  "set-reference": {
    what: "登记定妆照（或用户本人照片）为参考图",
    flags: {
      invocation: { ...str(null), help: "generate_image 返回的 invocation_id" },
      "user-photo": { ...bool(), key: "userPhoto", help: "这是用户提供的照片" },
      consent: { ...str(null), choices: ["self", "written"], help: "self 本人 / written 已取得书面同意" },
      studio: studio(),
    },
    run: cmdPersonaSetReference, positional: 1,
    usage: "persona set-reference <图片文件> --invocation <id>  或  --user-photo --consent self|written",
  },
  show: { what: "查看人设卡与校验结果", flags: { studio: studio() }, run: cmdPersonaShow, positional: 0 },
};

function parseFlags(argv, flags) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const eq = token.indexOf("=");
    const raw = token.slice(2);
    const name = eq >= 0 ? raw.slice(0, eq - 2) : raw;
    const inline = eq >= 0 ? raw.slice(eq - 1) : undefined;
    let key = name, negate = false;
    if (name.startsWith("no-") && flags[name.slice(3)]?.type === "bool") { key = name.slice(3); negate = true; }
    const def = flags[key];
    if (!def) throw new InputError(`未知的参数 --${name}`);
    if (negate && inline !== undefined) throw new InputError(`--${name} 不带值`);
    let value;
    if (def.type === "bool") {
      if (negate) value = false;
      else if (inline === undefined) value = true;
      else throw new InputError(`--${name} 不带值`);
    } else {
      value = inline !== undefined ? inline : argv[++i];
      if (value === undefined || value.startsWith("--")) throw new InputError(`--${name} 需要一个值`);
    }
    if (def.type === "int") {
      if (!/^-?\d+$/.test(String(value))) throw new InputError(`--${name} 需要整数，收到「${value}」`);
      value = Number(value);
    } else if (def.type === "list") {
      value = String(value).split("|").map((item) => item.trim()).filter(Boolean);
    }
    if (def.choices && (def.type !== "string" || value !== def.default) && !def.choices.includes(value)) {
      throw new InputError(`--${name} 只能是 ${def.choices.join("、")}，收到「${value}」`);
    }
    out[def.key || key] = value;
  }
  for (const [name, def] of Object.entries(flags)) {
    const key = def.key || name;
    if (out[key] === undefined && def.default !== undefined) out[key] = def.default;
  }
  return out;
}

export function help() {
  const lines = ["ootd.mjs <命令> [参数]    输出都是 JSON；退出码 0 成功、2 用法或环境错误、3 审核未通过", ""];
  for (const [name, spec] of Object.entries(SPECS)) {
    lines.push(`${name}`, `  ${spec.what}`);
    if (spec.usage) lines.push(`  用法：${spec.usage}`);
    for (const [flag, def] of Object.entries(spec.flags)) {
      lines.push(`    --${flag}${def.type === "bool" ? "" : " <值>"}${def.default !== undefined && def.default !== null && def.type !== "list" ? `（默认 ${def.default === "" ? "空" : def.default}）` : ""}${def.choices ? `，可选 ${def.choices.join("、")}` : ""}${def.help ? `：${def.help}` : ""}`);
    }
    lines.push("");
  }
  lines.push("persona init|set-reference|show");
  for (const [name, spec] of Object.entries(PERSONA)) {
    lines.push(`  persona ${name}`, `    ${spec.what}`);
    if (spec.usage) lines.push(`    用法：${spec.usage}`);
    for (const [flag, def] of Object.entries(spec.flags)) lines.push(`    --${flag}${def.type === "bool" ? "" : " <值>"}${def.choices ? `，可选 ${def.choices.join("、")}` : ""}${def.help ? `：${def.help}` : ""}`);
  }
  lines.push("", `审核不过时的原因代码（review --reasons）：${Object.keys(REINFORCEMENTS).join("、")}，每个镜头最多生成 ${MAX_ATTEMPTS} 次。`);
  lines.push(`尺度档位：${PROFILES.join("（默认）、")}。街拍档按主流街拍的尺度和姿态出图，保守档是高领、及膝、站姿、平视。`);
  lines.push(`吸睛度（review --appeal）1–5：封面和全身主图低于 ${APPEAL_MIN} 分时，用 --vary 换一个姿态重出。`);
  return lines.join("\n");
}

export function dispatch(argv) {
  const [name, ...rest] = argv;
  if (!name || name === "help" || name === "--help" || name === "-h") return { ok: true, help: help() };
  if (name === "persona") {
    const [sub, ...tail] = rest;
    const spec = PERSONA[sub];
    if (!spec) throw new InputError(`persona 后面接 ${Object.keys(PERSONA).join("、")} 之一，收到「${sub ?? ""}」。运行 help 查看用法。`);
    return run(spec, tail, `persona ${sub}`);
  }
  const spec = SPECS[name];
  if (!spec) throw new InputError(`没有命令「${name}」。可用：${Object.keys(SPECS).join("、")}、persona。运行 help 查看用法。`);
  return run(spec, rest, name);
}

function run(spec, argv, label) {
  const positional = argv.filter((token) => !token.startsWith("--"));
  // Everything after a flag that needs a value is consumed by parseFlags; collect the true positionals.
  const cleaned = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) { cleaned.push(token); continue; }
    const name = token.slice(2).split("=")[0];
    const base = name.startsWith("no-") && !spec.flags[name] ? name.slice(3) : name;
    if (spec.flags[base]?.type !== "bool" && !token.includes("=")) i++;
  }
  if (cleaned.length !== spec.positional) {
    throw new InputError(`${label} 需要 ${spec.positional} 个位置参数，收到 ${cleaned.length} 个。${spec.usage ? `用法：${spec.usage}` : ""}`);
  }
  const args = { ...parseFlags(argv, spec.flags), _: cleaned };
  const result = spec.run(args);
  return { ok: true, ...result };
}
