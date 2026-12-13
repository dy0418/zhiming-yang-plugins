#!/usr/bin/env node
// 训练计划：按目标、水平、场地、每周次数配一周的课，核对每个肌群的周训练量，安排有氧，算下一课的加重。
// 零依赖，需要 Node.js 18 及以上。
//
//   node training-plan.mjs plan --goal fatloss|muscle|strength|maintain --level novice|intermediate|advanced
//        --venue gym|home|travel --days 3 [--minutes 45] [--equipment none|band|dumbbell|kettlebell|pullup|hotelgym（逗号分隔）]
//        [--cardio-minutes 现在每周有氧分钟数] [--save --dir 档案目录] [--json]
//   node training-plan.mjs next [--session 课名或代码] [--dir 档案目录] [--json]     按最近一次的训练记录给出下一课的重量和次数
//   node training-plan.mjs e1rm --weight 千克 --reps 次数                        估算一次最大重量（1RM）和各百分比的重量
//   node training-plan.mjs library [--venue home --equipment band]                列出这个场地能做的动作
//
// 场地决定器械：健身房全套；居家和出差按 --equipment 来。同一个课表模板在三处都能排，因为动作是按“现有器械里选难度合适的”现配的。
// 周训练量的参考区间是经验口径，有氧的量出自卫健委文件和世卫组织指南，见 references/sources.md。

import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { existsSync } from "node:fs";
import { parseArgs, die, num, r1, mdTable, coachDir, readTargets, saveTargets, readJsonl } from "./lib/cli.mjs";
import { EXERCISES, EX_BY_ID, CANDIDATES, FALLBACK, TEMPLATES, scheduleCodes, WEEKDAYS, VOLUME_BANDS } from "./lib/exercise-data.mjs";
import { GOALS, GOAL_IDS } from "./lib/goal-data.mjs";
import { LIMITS } from "./lib/exchange-data.mjs";

const USAGE = `用法：
  node training-plan.mjs plan --goal fatloss|muscle|strength|maintain --level novice|intermediate|advanced --venue gym|home|travel
        --days 1~6 [--minutes 分钟] [--equipment none|band|dumbbell|kettlebell|pullup|hotelgym] [--cardio-minutes 分钟]
        [--save --dir 档案目录] [--json]
  node training-plan.mjs next [--session 课名或代码] [--dir 档案目录] [--json]
  node training-plan.mjs e1rm --weight 千克 --reps 次数
  node training-plan.mjs library [--venue home --equipment band]`;

export const LEVELS = { novice: "新手", intermediate: "进阶", advanced: "高阶" };
export const VENUES = { home: "居家", gym: "健身房", travel: "出差" };
const LEVEL_NUM = { novice: 1, intermediate: 2, advanced: 3 };
const DAY_CN = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
/** 判断周训练量高低时只看这些大肌群。 */
export const MAIN_MUSCLES = ["胸", "背", "肩", "大腿前侧", "大腿后侧", "臀", "核心"];
const EQUIP_NAMES = { barbell: "杠铃", machine: "器械", cable: "绳索", dumbbell: "哑铃", kettlebell: "壶铃", band: "弹力带", pullup: "单杠", bench: "卧推凳" };
const GAP_NAMES = { ipush: "斜上推", vpush: "肩推", "side-delt": "侧平举", "face-pull": "面拉", ham: "腿弯举", hpull: "划船", vpull: "下拉", hpush: "卧推", calf: "提踵" };

/** 场地和 --equipment 决定能用哪些器械。 */
export function equipmentFor(venue, equipArg) {
  if (!Object.keys(VENUES).includes(venue)) die(`场地要填 gym、home 或 travel，收到的是：${venue}`);
  if (venue === "gym") return ["barbell", "machine", "cable", "dumbbell", "kettlebell", "pullup", "bench"];
  const raw = equipArg === undefined ? (venue === "home" ? "dumbbell" : "none") : String(equipArg);
  const list = raw.split(/[,，+]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const x of list) if (!["none", "band", "dumbbell", "kettlebell", "pullup", "bench", "hotelgym"].includes(x)) die(`器械要填 none、band、dumbbell、kettlebell、pullup、bench、hotelgym，可以逗号分隔；收到的是：${x}`);
  if (list.includes("hotelgym")) return ["dumbbell", "machine", "cable", "bench"];
  return list.filter((x) => x !== "none");
}

const canUse = (ex, avail) => (ex.needsAny.length ? ex.needsAny.some((n) => avail.includes(n)) : true) && ex.needs.every((n) => avail.includes(n));

/**
 * 给课表里的一个位置配动作：在器械够用的候选里，取难度不超纲里最靠后的那个；同一课里已经用过的动作尽量不重复。
 * 其余候选当替换动作，难度超纲的当进阶动作。一个都配不出来返回 null；
 * 能做的只有本课已经排过的那个动作时返回 { dup }，让这一课把它并给前面的同一个动作，而不是排两遍。
 */
function resolveSlot(pattern, avail, level, used) {
  const ids = CANDIDATES[pattern] || [];
  let usable = ids.map((id) => EX_BY_ID[id]).filter((e) => canUse(e, avail));
  if (!usable.length && FALLBACK[pattern]) {
    // 这个动作模式在现有器械下一个都做不了（比如哑铃居家做不了上斜卧推）：退到同类模式，用卧推顶上
    usable = (CANDIDATES[FALLBACK[pattern]] || []).map((id) => EX_BY_ID[id]).filter((e) => canUse(e, avail));
  }
  if (!usable.length) return null;
  const ok = usable.filter((e) => e.lvl <= LEVEL_NUM[level]);
  const pool = ok.length ? ok : usable;
  let pick = pool[pool.length - 1];
  const fresh = [...pool].reverse().find((e) => !used.includes(e.id));
  if (fresh && fresh !== pick) pick = fresh;
  if (used.includes(pick.id)) return { dup: pick.id };
  return { ex: pick, alternates: usable.filter((e) => e !== pick), harder: usable.filter((e) => e.lvl > LEVEL_NUM[level]) };
}

const isBodyweight = (ex) => ex.kind !== "core" && ex.kind !== "hold" && !ex.needs.length && !ex.needsAny.length;

/** 次数区间：练力量偏低次数，增肌和减脂 8~12 次起，自重动作偏高次数；静态动作按秒。 */
export function repsFor(ex, role, goal) {
  if (ex.kind === "hold") return { text: "30~45 秒", range: [30, 45], unit: "秒" };
  if (ex.kind === "core") return { text: "10~15 次", range: [10, 15], unit: "次" };
  if (isBodyweight(ex)) return goal === "strength" ? { text: "6~10 次", range: [6, 10], unit: "次" } : { text: "10~15 次", range: [10, 15], unit: "次" };
  if (goal === "strength") {
    if (role === "main") return { text: "4~6 次", range: [4, 6], unit: "次" };
    return ex.kind === "compound" ? { text: "6~10 次", range: [6, 10], unit: "次" } : { text: "10~12 次", range: [10, 12], unit: "次" };
  }
  if (goal === "muscle") return role === "main" ? { text: "8~12 次", range: [8, 12], unit: "次" } : { text: "10~15 次", range: [10, 15], unit: "次" };
  if (goal === "fatloss") return { text: "8~12 次", range: [8, 12], unit: "次" };
  return { text: "10~15 次", range: [10, 15], unit: "次" };
}

function setsFor(role, level, shrink) {
  if (shrink >= 2) return 2;
  if (shrink === 1) return role === "main" ? 3 : 2;
  if (role === "main") return level === "advanced" ? 4 : 3;
  if (role === "assist") return level === "novice" ? 2 : 3;
  if (role === "accessory") return 2;
  return level === "novice" ? 2 : 3;
}

/** 配对做时两组动作之间、每一轮之间的休息秒数，按场地：健身房时间宽裕，出差的课要短。 */
const PAIR_REST = { gym: [90, 120], home: [75, 105], travel: [60, 90] };

function restFor(ex, goal, venue, paired) {
  if (ex.kind === "core") return venue === "travel" ? 30 : 45;
  if (ex.kind === "isolation") return venue === "travel" ? 45 : 75;
  if (paired) return PAIR_REST[venue][0];
  return goal === "strength" ? 180 : venue === "travel" ? 75 : 150;
}

const REGION = { squat: "lower", hinge: "lower", lunge: "lower", quad: "lower", ham: "lower", calf: "lower", hpush: "push", ipush: "push", vpush: "push", triceps: "push", "side-delt": "push", hpull: "pull", vpull: "pull", biceps: "pull", "face-pull": "pull" };

/** 把一课里的动作按部位两两配对（腿配推、腿配拉、推配拉），时间紧时交替做能省休息时间。返回的是在 steps 里的下标。 */
function pairUp(list) {
  const queues = { lower: [], push: [], pull: [], core: [] };
  list.forEach((s, i) => queues[REGION[s.ex.pattern] || "core"].push(i));
  const pairs = [];
  for (;;) {
    const keys = Object.keys(queues).filter((k) => queues[k].length).sort((a, b) => queues[b].length - queues[a].length);
    if (keys.length < 2) break;
    pairs.push([queues[keys[0]].shift(), queues[keys[1]].shift()]);
  }
  return { pairs, singles: Object.values(queues).flat() };
}

function minutesOf(steps, venue, paired) {
  let sec = (venue === "travel" ? 5 : 8) * 60;
  if (!paired) {
    for (const s of steps) sec += s.sets * (40 + s.rest);
  } else {
    const [between, after] = PAIR_REST[venue];
    const { pairs, singles } = pairUp(steps);
    for (const [a, b] of pairs) sec += Math.max(steps[a].sets, steps[b].sets) * (40 + between + 40 + after);
    for (const k of singles) sec += steps[k].sets * (40 + steps[k].rest);
  }
  return Math.round(sec / 60);
}

/**
 * 排一节课，并压到给定的分钟数内：先去掉点缀动作，再给主项配对，再减组数，最后去掉辅项。
 * 每压一步都留下记录，写在计划里让人知道完整版还有什么。
 */
function buildSession(code, ctx) {
  const tpl = TEMPLATES[code];
  const used = [];
  const resolved = [];
  for (const slot of tpl.slots) {
    if (slot.only && !slot.only.includes(ctx.goal)) continue;
    const r = resolveSlot(slot.p, ctx.avail, ctx.level, used);
    if (!r) {
      resolved.push({ slot, missing: true });
      continue;
    }
    if (r.dup) {
      // 只有自重的新手练下肢日：第二个深蹲的位置还是徒手深蹲。不排两遍，并给前面那个，让它多做一组
      resolved.push({ slot, missing: true, dup: r.dup });
      continue;
    }
    used.push(r.ex.id);
    resolved.push({ slot, ...r });
  }
  const missing = resolved.filter((x) => x.missing && !x.dup).map((x) => x.slot.p);
  const keep = resolved.filter((x) => !x.missing);
  const mergedCount = {};
  for (const x of resolved.filter((y) => y.dup)) mergedCount[x.dup] = (mergedCount[x.dup] || 0) + 1;
  const stages = [
    { drop: [], pair: false, shrink: 0, note: "" },
    { drop: ["accessory"], pair: false, shrink: 0, note: "去掉了点缀动作" },
    { drop: ["accessory"], pair: true, shrink: 0, note: "去掉了点缀动作，主项和辅项两两配对做" },
    { drop: ["accessory"], pair: true, shrink: 1, note: "去掉了点缀动作，动作两两配对，主项 3 组、其余 2 组" },
    { drop: ["accessory"], pair: true, shrink: 2, note: "去掉了点缀动作，动作两两配对，每个动作 2 组" },
    { drop: ["accessory", "assist"], pair: true, shrink: 2, note: "只留主项和核心，每个动作 2 组" },
  ];
  let chosen = stages[0];
  let steps = [];
  for (const st of stages) {
    steps = keep
      .filter((x) => !st.drop.includes(x.slot.role))
      .map((x) => {
        const reps = repsFor(x.ex, x.slot.role, ctx.goal);
        // 替换动作按难度接近程度排，最接近的排前面
        const near = [...x.alternates].sort((a, b) => Math.abs(a.lvl - x.ex.lvl) - Math.abs(b.lvl - x.ex.lvl) || a.lvl - b.lvl);
        // 只有自重和弹力带动作用得上“换更难的变式”，有负重的动作靠加重量进步
        const loadless = x.ex.needsAny.length === 0 && (x.ex.needs.length === 0 || (x.ex.needs.length === 1 && x.ex.needs[0] === "band"));
        return {
          ex: x.ex,
          role: x.slot.role,
          pattern: x.slot.p,
          sets: setsFor(x.slot.role, ctx.level, st.shrink) + (mergedCount[x.ex.id] || 0),
          reps,
          rest: restFor(x.ex, ctx.goal, ctx.venue, st.pair),
          paired: st.pair,
          alternates: near,
          harder: loadless ? x.harder : [],
          merged: mergedCount[x.ex.id] || 0,
        };
      });
    chosen = st;
    if (minutesOf(steps, ctx.venue, st.pair) <= ctx.minutes) break;
  }
  // 时间有余就把组数加回去：配对的动作一对一起加，每对各加 1 组
  let topped = false;
  if (chosen.pair) {
    const { pairs: idxPairs, singles: idxSingles } = pairUp(steps);
    const tryGrow = (idxs) => {
      const next = steps.map((s, i) => (idxs.includes(i) && s.sets < setsFor(s.role, ctx.level, 0) ? { ...s, sets: s.sets + 1 } : s));
      if (next.every((s, i) => s === steps[i])) return;
      if (minutesOf(next, ctx.venue, true) <= ctx.minutes) {
        steps = next;
        topped = true;
      }
    };
    for (let round = 0; round < 3; round++) for (const pr of idxPairs) tryGrow(pr);
    for (const k of idxSingles) tryGrow([k]);
  }
  const { pairs, singles } = chosen.pair ? pairUp(steps) : { pairs: [], singles: steps.map((_, i) => i) };
  const ordered = [];
  let n = 0;
  if (chosen.pair) {
    for (const [a, b] of pairs) {
      ordered.push({ ...steps[a], order: `${n + 1}a` }, { ...steps[b], order: `${n + 1}b` });
      n++;
    }
  }
  for (const k of singles) ordered.push({ ...steps[k], order: String(++n) });
  const dropped = keep.filter((x) => chosen.drop.includes(x.slot.role)).map((x) => x.ex.name);
  // 这一课为了压进时长做了哪些改动，如实写出来
  const parts = [];
  if (chosen.drop.includes("accessory") && keep.some((x) => x.slot.role === "accessory")) parts.push("去掉了点缀动作");
  if (chosen.drop.includes("assist")) parts.push("去掉了辅项");
  if (chosen.pair) parts.push("动作两两配对做");
  if (chosen.shrink === 1) parts.push("主项 3 组、其余 2 组");
  if (chosen.shrink === 2) parts.push("每个动作先按 2 组排");
  if (topped) parts.push("时间有余的动作加回了组数");
  if (Object.keys(mergedCount).length) parts.push("排在两个位置的同一个动作合并成一处，多做一组");
  const trimmed = parts.join("，");
  return {
    code,
    name: tpl.name,
    weekDay: ctx.weekDay,
    minutes: minutesOf(steps, ctx.venue, chosen.pair),
    paired: chosen.pair,
    pairRest: PAIR_REST[ctx.venue][0],
    trimmed,
    over: Math.max(0, minutesOf(steps, ctx.venue, chosen.pair) - ctx.minutes),
    steps: ordered.map((s) => ({
      id: s.ex.id,
      name: s.ex.name,
      note: s.ex.note || "",
      role: s.role,
      pattern: s.pattern,
      sets: s.sets,
      reps: s.reps.text,
      repsRange: s.reps.range,
      unit: s.reps.unit,
      rest: s.rest,
      paired: s.paired,
      order: s.order,
      needs: s.ex.needs,
      needsAny: s.ex.needsAny,
      alternates: s.alternates.map((e) => e.name),
      harder: s.harder.map((e) => e.name),
      merged: s.merged,
      primary: s.ex.primary,
      secondary: s.ex.secondary,
    })),
    dropped,
    merged: steps.filter((s) => s.merged > 0).map((s) => s.ex.name),
    missing,
    fullMinutes: minutesOf(
      keep.map((x) => ({ ex: x.ex, role: x.slot.role, sets: setsFor(x.slot.role, ctx.level, 0), rest: restFor(x.ex, ctx.goal, ctx.venue, false) })),
      ctx.venue,
      false
    ),
  };
}

/** 估算一次最大重量：Epley 公式 1RM = 重量 ×（1 + 次数 ÷ 30）。这是经验公式，次数在 10 次以内时比较准。 */
export function estimate1rm(weight, reps) {
  return weight * (1 + reps / 30);
}

const round25 = (x) => Math.round(x / 2.5) * 2.5;

/** 下一课怎么加重：先加次数，所有组都到次数区间上限了再加重量，回到区间下限。 */
export function progressExercise(planEx, sets) {
  const [lo, hi] = planEx.repsRange;
  const working = sets.filter((s) => Number(s.reps) > 0);
  if (!working.length) return { action: "none", text: "这一课没有记录到这个动作，按计划做。", weight: null, reps: planEx.reps };
  const unit = planEx.unit || "次";
  const minReps = Math.min(...working.map((s) => Number(s.reps)));
  const maxRpe = Math.max(...working.map((s) => Number(s.rpe) || 0));
  const lastWeights = working.map((s) => (s.weight === undefined || s.weight === null ? null : Number(s.weight)));
  const loaded = lastWeights.some((w) => w !== null);
  const topWeight = loaded ? Math.max(...lastWeights.filter((w) => w !== null)) : null;
  const allTop = minReps >= hi;
  if (allTop && maxRpe <= 9) {
    if (planEx.unit === "秒") return { action: "hold", text: `所有组都撑到了 ${hi} 秒：下一课每组多做 5~10 秒，或换成更难的变式。`, weight: null, reps: planEx.reps };
    if (!loaded) {
      const harder = (planEx.harder || []).length ? `换更难的变式（${planEx.harder[0]}）` : "下放放慢到 3 秒，或背包加点重量";
      return { action: "variation", text: `所有组都做到了 ${hi} ${unit}：${harder}，次数从 ${lo} 开始重新加。`, weight: null, reps: planEx.reps };
    }
    const lower = /squat|hinge|lunge|quad|ham|calf/.test(planEx.pattern);
    const inc = (planEx.needs || []).includes("barbell") ? (lower ? 5 : 2.5) : 2;
    return { action: "load", text: `所有组都到了 ${hi} ${unit}，余力也够：重量加 ${inc} 千克到 ${r1(topWeight + inc)} 千克，次数从 ${lo} 开始重新加。`, weight: r1(topWeight + inc), reps: planEx.reps };
  }
  if (maxRpe >= 10) return { action: "keep", text: "有做到力竭（RPE 10）的组：重量和次数都不加，先保证睡好、吃够，下一课再试。", weight: topWeight, reps: planEx.reps };
  if (planEx.unit === "秒") {
    const next = working.map((s) => `${Math.min(hi, Number(s.reps) + 5)} 秒`);
    return { action: "reps", text: `时长不变，每组多撑 5 秒：${next.join("，")}。`, weight: topWeight, reps: planEx.reps };
  }
  const next = working.map((s) => (s.weight !== undefined && s.weight !== null ? s.weight + "×" : "") + Math.min(hi, Number(s.reps) + 1));
  return { action: "reps", text: `重量不变，每组争取多做 1 次：${next.join("，")}。`, weight: topWeight, reps: planEx.reps };
}

/** 有氧安排。减脂按卫健委的口径从每周 150 分钟逐步加到 250 分钟；其他目标按世卫组织每周 150 分钟中等强度。 */
export function cardioPlan(goal, venue, current = 0) {
  const suggestions = {
    gym: "跑步机快走或坡走、椭圆机、动感单车、划船机",
    home: "快走、爬楼梯、跳绳、健身操、跟练视频",
    travel: "快走、爬楼梯、酒店健身房的跑步机或单车",
  }[venue];
  if (goal === "fatloss") {
    const start = Math.max(LIMITS.minutesPerWeek, Math.round(current));
    const steps = [];
    let m = start;
    let week = 1;
    while (m < 250 && steps.length < 5) {
      steps.push({ weeks: week <= 2 ? "第 1~2 周" : `第 ${week} 周起`, minutes: m });
      m += 30;
      week += 2;
    }
    steps.push({ weeks: `第 ${week} 周起`, minutes: Math.min(m, 250) });
    return {
      target: "中等强度有氧，从每周 150 分钟逐渐加到至少 250 分钟，分在每周 5~7 天",
      source: "《体重管理指导原则（2024年版）》《成人肥胖食养指南（2024年版）》",
      steps,
      suggestions,
      vigorous: "高强度间歇（如跳绳、冲刺）更省时间，适合有基础但时间紧的人；1 分钟高强度约抵 2 分钟中等强度",
    };
  }
  return {
    target: "每周 150~300 分钟中等强度，或 75~150 分钟高强度有氧",
    source: "世卫组织《关于身体活动和久坐行为的指南》（2020）",
    steps: [{ weeks: "每周", minutes: LIMITS.minutesPerWeek }],
    suggestions,
    vigorous: "时间紧就用高强度：每次 20~25 分钟，1 分钟高强度约抵 2 分钟中等强度",
  };
}

export function buildPlan(input) {
  const goal = String(input.goal ?? "fatloss");
  const level = String(input.level ?? "novice");
  const venue = String(input.venue ?? "gym");
  if (!GOAL_IDS.includes(goal)) die(`目标要填 ${GOAL_IDS.join("、")}，收到的是：${goal}`);
  if (!LEVELS[level]) die(`水平要填 novice、intermediate 或 advanced，收到的是：${level}`);
  const days = num(input.days ?? 3, "每周几次（--days）", { min: 1, max: 6 });
  const avail = equipmentFor(venue, input.equipment);
  const minutes = num(input.minutes ?? (venue === "travel" ? 25 : venue === "home" ? 45 : 60), "每次分钟（--minutes）", { min: 10, max: 180 });
  const cardio = num(input.cardioMinutes ?? 0, "现在每周有氧分钟（--cardio-minutes）", { min: 0, max: 2000 });

  const codes = scheduleCodes(goal, level, days);
  const weekdays = WEEKDAYS[days];
  const sessions = codes.map((code, i) => buildSession(code, { goal, level, venue, avail, minutes, weekDay: DAY_CN[weekdays[i] - 1] }));

  const volume = {};
  const freq = {};
  for (const s of sessions) {
    const seen = new Set();
    for (const st of s.steps) {
      for (const m of st.primary) volume[m] = (volume[m] || 0) + st.sets;
      for (const m of st.secondary) volume[m] = (volume[m] || 0) + st.sets * 0.5;
      for (const m of [...st.primary, ...st.secondary]) seen.add(m);
    }
    for (const m of seen) freq[m] = (freq[m] || 0) + 1;
  }
  const band = VOLUME_BANDS[goal][level];
  const volumeRows = Object.entries(volume)
    .sort((a, b) => b[1] - a[1])
    .map(([m, v]) => ({ muscle: m, sets: r1(v), times: freq[m], band, verdict: v < band[0] ? "偏低" : v > band[1] ? "偏高" : "在区间内" }));

  const flags = [];
  if (days === 1) flags.push("每周只练一次：同一个肌群每周练两次比练一次增肌效果更好（Schoenfeld 等，2016）。能加到两次就加。");
  if (venue === "travel") flags.push("出差版按“保持”来练：目标是不断练、力量不掉，不追加重。出差期间热量目标按维持走，回家后再接着推进。");
  if (!avail.length && venue !== "gym") flags.push("只有自重：次数是主要的进步手段。做到上限就换更难的变式，或把下放放慢到 3 秒。");
  const gaps = [...new Set(sessions.flatMap((s) => s.missing))];
  if (gaps.length) flags.push(`现有器械配不出这些位置的动作：${gaps.map((g) => GAP_NAMES[g] || g).join("、")}。想补齐就添一件器械，一根弹力带或一副哑铃就够。`);
  if (avail.includes("band") && avail.length === 1) flags.push("只有一根弹力带：带子越短、越厚阻力越大。配不出阻力的动作，可以用“暂停 2 秒”和放慢速度来加难度。");
  // 偏低、偏高的提醒只看大肌群；手臂、小腿这类点缀部位不单独提
  const low = volumeRows.filter((r) => MAIN_MUSCLES.includes(r.muscle) && r.verdict === "偏低");
  if (goal !== "fatloss" && input.cardioMinutes !== undefined && cardio < LIMITS.minutesPerWeek) flags.push(`现在每周的有氧只有 ${cardio} 分钟，不到 150 分钟。先从每天快走 20~30 分钟补起，不必一次到位。`);
  if (low.length && (goal === "muscle" || goal === "strength")) flags.push(`这几个肌群的周组数偏低：${low.map((r) => `${r.muscle} ${r.sets} 组`).join("、")}。时间够的时候给它们各加 1~2 组。`);
  for (const s of sessions) {
    if (s.over > 0) flags.push(`${s.name}精简到只剩主项和核心也要 ${s.minutes} 分钟，超过 ${minutes} 分钟的限制：把这一课换到时间宽裕的那天，或把时长放宽。`);
    if (s.dropped.length) flags.push(`${s.name}为了压进 ${minutes} 分钟，去掉了：${s.dropped.join("、")}（完整版约 ${s.fullMinutes} 分钟）。`);
    if (s.merged.length) flags.push(`${s.name}里${s.merged.join("、")}排在两个位置，现有器械下又换不出别的动作，已合并成一处、多做一组。`);
  }

  return {
    goal,
    goalLabel: GOALS[goal].label,
    level,
    levelLabel: LEVELS[level],
    venue,
    venueLabel: VENUES[venue],
    equipment: avail,
    equipmentLabel: avail.length ? avail.map((e) => EQUIP_NAMES[e]).join("、") : "只有自重",
    days,
    minutes,
    sessions,
    volume: volumeRows,
    volumeBand: band,
    cardio: cardioPlan(goal, venue, cardio),
    flags: [...new Set(flags)],
  };
}

function sessionMarkdown(s) {
  const rows = s.steps.map((st) => [
    st.order,
    st.name,
    st.sets,
    st.reps,
    st.paired ? `${st.rest} 秒（配对）` : `${st.rest} 秒`,
    st.alternates.slice(0, 2).join("；") || "—",
  ]);
  const notes = s.steps.filter((st) => st.note).map((st) => `- ${st.name}：${st.note}`);
  const harder = s.steps.filter((st) => st.harder.length).map((st) => `- ${st.name}：进阶可选 ${st.harder.join("、")}`);
  const out = [`### ${s.weekDay} · ${s.name}（约 ${s.minutes} 分钟）`, ""];
  if (s.trimmed) out.push(`> ${s.trimmed}。`, "");
  if (s.paired) out.push(`> 标着同一序号 a、b 的两个动作配对做：做完 a 一组，休息 ${s.pairRest} 秒接 b 一组，两个动作各算一组；一轮做完再休息。`, "");
  out.push(mdTable(["序号", "动作", "组数", "次数", "组间休息", "替换动作"], rows), "");
  if (notes.length) out.push("要点：", "", ...notes, "");
  if (harder.length) out.push("进阶：", "", ...harder, "");
  return out.join("\n");
}

function planMarkdown(p) {
  const sched = p.sessions.map((s) => [s.weekDay, s.name, `约 ${s.minutes} 分钟`, s.steps.map((st) => st.name).join("、")]);
  const rows = p.volume.map((r) => [r.muscle, r.sets, r.times, `${r.band[0]}~${r.band[1]}`, r.verdict]);
  const c = p.cardio;
  return [
    `## 训练计划（${p.goalLabel} · ${p.levelLabel} · ${p.venueLabel} · 每周 ${p.days} 次 · 每次 ${p.minutes} 分钟）`,
    "",
    `器械：${p.equipmentLabel}。`,
    "",
    "### 一周安排",
    "",
    mdTable(["周几", "课", "时长", "动作"], sched),
    "",
    ...p.sessions.map((s) => sessionMarkdown(s)),
    "### 怎么用力",
    "",
    `- ${p.level === "novice" ? "新手期留 3~4 次余力：前 2~4 周先把动作练稳，每次课都可以试着加一点。" : `主项留 1~3 次余力${p.goal === "strength" ? "（大重量主项留 1~2 次）" : ""}，辅项留 1~2 次，核心练到接近做不动。`}`,
    "- 加重规则是“双重渐进”：先在同一个重量上每组比上次多做 1 次，直到所有组都做到次数区间上限；再加重量，上肢 +2.5 千克（哑铃 +1~2.5 千克），下肢杠铃 +5 千克，回到区间下限重新加次数。",
    "- 自重和静态动作：先把次数或秒数加到区间上限，再换更难的变式，或把下放放慢到 3 秒。",
    "- 每练 4~6 周安排 1 周减载：组数减半，重量和次数不变。这是教练圈的经验做法，不是哪份文件的推荐。",
    "- 课前的热身：5~8 分钟快走或原地活动，再加几组空杆或轻重量（主项重量的 40%~50%，每组 8~10 次，做 2~3 组）。",
    "",
    "### 有氧安排",
    "",
    `- 目标：${c.target}。依据：${c.source}。`,
    `- 怎么做：${c.suggestions}。${c.vigorous}。`,
    ...c.steps.map((st) => `- ${st.weeks}：每周 ${st.minutes} 分钟。`),
    "",
    "### 每个肌群的周训练量",
    "",
    mdTable(["肌群", "每周组数", "每周练几次", "参考区间", "判断"], rows),
    "",
    "> 参考区间是教练圈的经验口径，方向来自 Schoenfeld 等 2017 年的量效关系综述（周组数与肌肉增长呈量效关系），不是哪份文件的推荐值。",
    "",
    ...(p.flags.length ? ["### 提醒", "", ...p.flags.map((f) => `- ${f}`), ""] : []),
    "",
  ].join("\n");
}

// ---------- next：按训练记录给出下一课 ----------

const normName = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, "");

export function nextSession(planSession, logRows) {
  const rows = logRows.filter((r) => [planSession.code, planSession.name].some((k) => normName(r.session) === normName(k))).sort((a, b) => a.date.localeCompare(b.date));
  const last = rows.length ? rows[rows.length - 1] : null;
  const prev = rows.length > 1 ? rows[rows.length - 2] : null;
  const lines = planSession.exercises.map((ex) => {
    const logged = last ? (last.exercises || []).find((e) => e.id === ex.id || normName(e.name) === normName(ex.name)) : null;
    const res = progressExercise({ ...ex, harder: ex.harder || [] }, logged ? logged.sets || [] : []);
    const lastText = logged ? (logged.sets || []).map((s) => (s.weight !== undefined && s.weight !== null ? `${s.weight}×${s.reps}` : `×${s.reps}`) + (s.rpe ? `@${s.rpe}` : "")).join("，") : "没有记录";
    return { name: ex.name, order: ex.order, last: lastText, ...res };
  });
  return { session: planSession, lastDate: last ? last.date : null, previousDate: prev ? prev.date : null, logged: rows.length, lines };
}

function nextMarkdown(r) {
  const rows = r.lines.map((l) => [l.order, l.name, l.last, l.text]);
  return [
    `## 下一课：${r.session.name}`,
    "",
    r.lastDate ? `最近一次是 ${r.lastDate}${r.previousDate ? `（上上次 ${r.previousDate}）` : ""}，共记录 ${r.logged} 次。` : "这个课还没有训练记录，第一次按计划做，重量选做完所列次数后还能再做 2~3 次的。",
    "",
    mdTable(["序号", "动作", "上次", "这次怎么做"], rows),
    "",
    "",
  ].join("\n");
}

// ---------- 命令行 ----------

function main() {
  const args = parseArgs();
  const cmd = args._[0];
  if (args.help === true || !cmd) {
    console.log(USAGE);
    return;
  }
  if (cmd === "plan") {
    const p = buildPlan({
      goal: args.goal,
      level: args.level,
      venue: args.venue,
      days: args.days,
      minutes: args.minutes,
      equipment: args.equipment,
      cardioMinutes: args["cardio-minutes"],
    });
    if (args.save === true) {
      const dir = coachDir(args);
      const data = readTargets(dir);
      data.training = {
        goal: p.goal,
        level: p.level,
        venue: p.venue,
        equipment: p.equipment,
        daysPerWeek: p.days,
        minutes: p.minutes,
        sessions: p.sessions.map((s) => ({
          code: s.code,
          name: s.name,
          weekDay: s.weekDay,
          minutes: s.minutes,
          exercises: s.steps.map((st) => ({ id: st.id, name: st.name, order: st.order, sets: st.sets, reps: st.reps, repsRange: st.repsRange, unit: st.unit, pattern: st.pattern, needs: st.needs, harder: st.harder })),
        })),
      };
      const out = saveTargets(dir, data, { what: "training", note: `训练计划：${p.goalLabel}，${p.venueLabel}，每周 ${p.days} 次` });
      console.error(`已保存：${out}`);
    }
    if (args.json === true) console.log(JSON.stringify(p, null, 2));
    else process.stdout.write(planMarkdown(p));
    return;
  }
  if (cmd === "next") {
    const dir = coachDir(args);
    const data = readTargets(dir);
    const plan = data.training && data.training.sessions;
    if (!plan || !plan.length) die(`targets.json 里没有训练计划（${join(dir, "targets.json")}）。先用 plan --save 存一份。`);
    const logPath = join(dir, "training-log.jsonl");
    if (!existsSync(logPath)) die(`找不到训练记录：${logPath}。练完用 checkin.mjs workout 记一下。`);
    const { rows } = readJsonl(logPath);
    const wanted = args.session ? plan.filter((s) => [s.code, s.name].some((k) => normName(k) === normName(args.session))) : plan;
    if (!wanted.length) die(`没有叫“${args.session}”的课。现有的课：${plan.map((s) => s.name).join("、")}。`);
    const results = wanted.map((s) => nextSession(s, rows));
    if (args.json === true) console.log(JSON.stringify(results, null, 2));
    else process.stdout.write(results.map(nextMarkdown).join("\n"));
    return;
  }
  if (cmd === "e1rm") {
    const w = num(args.weight, "重量千克（--weight）", { min: 1, max: 1000 });
    const reps = num(args.reps, "次数（--reps）", { min: 1, max: 20 });
    const oneRm = estimate1rm(w, reps);
    const percents = [60, 65, 70, 75, 80, 85, 90, 95];
    console.log(`用 ${w} 千克做了 ${reps} 次：估算一次最大重量（1RM）约 ${r1(oneRm)} 千克（Epley 公式，经验公式，次数在 10 次以内比较准）。`);
    console.log(mdTable(["占 1RM", "重量"], percents.map((pc) => [`${pc}%`, `${round25((oneRm * pc) / 100)} 千克`])));
    if (reps > 10) console.log("提示：次数超过 10 次，估算误差会变大，当参考看。");
    return;
  }
  if (cmd === "library") {
    const venue = args.venue ? String(args.venue) : null;
    const avail = venue ? equipmentFor(venue, args.equipment) : null;
    const list = EXERCISES.filter((e) => !avail || canUse(e, avail));
    process.stdout.write(
      mdTable(
        ["动作", "代号", "动作模式", "主要肌群", "需要", "难度"],
        list.map((e) => [e.name, e.id, e.pattern, e.primary.join("、"), [...e.needs, ...e.needsAny].map((n) => EQUIP_NAMES[n]).join("或") || "无", e.lvl])
      ) + "\n"
    );
    return;
  }
  die(`不认识的子命令：${cmd}\n${USAGE}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
