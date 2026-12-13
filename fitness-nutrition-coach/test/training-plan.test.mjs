import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildPlan, repsFor, estimate1rm, progressExercise, equipmentFor, nextSession, MAIN_MUSCLES,
} from "../skills/fitness-nutrition-coach/scripts/training-plan.mjs";
import { EX_BY_ID, CANDIDATES, FALLBACK } from "../skills/fitness-nutrition-coach/scripts/lib/exercise-data.mjs";
import { run, runJson, write, tmp } from "./helpers.mjs";

const VENUES = [
  ["gym", undefined],
  ["home", "dumbbell"],
  ["home", "none"],
  ["home", "band,pullup"],
  ["home", "kettlebell"],
  ["travel", undefined],
  ["travel", "band"],
  ["travel", "hotelgym"],
];
const LV = { novice: 1, intermediate: 2, advanced: 3 };
const fits = (ex, avail) => (ex.needsAny.length ? ex.needsAny.some((n) => avail.includes(n)) : ex.needs.every((n) => avail.includes(n)));
/** 这个位置在现有器械下能配出的全部动作（含回退模式）。 */
const usable = (pattern, avail) => {
  let list = (CANDIDATES[pattern] || []).map((id) => EX_BY_ID[id]).filter((e) => fits(e, avail));
  if (!list.length && FALLBACK[pattern]) list = CANDIDATES[FALLBACK[pattern]].map((id) => EX_BY_ID[id]).filter((e) => fits(e, avail));
  return list;
};

const sets = (weight, reps, rpe) => ({ weight, reps, ...(rpe ? { rpe } : {}) });

test("场地决定器械；居家默认哑铃，出差默认只有自重", () => {
  assert.ok(equipmentFor("gym").includes("barbell") && equipmentFor("gym").includes("bench"));
  assert.deepEqual(equipmentFor("home"), ["dumbbell"]);
  assert.deepEqual(equipmentFor("travel"), []);
  assert.deepEqual(equipmentFor("home", "none"), []);
  assert.deepEqual(equipmentFor("home", "band,pullup"), ["band", "pullup"]);
  assert.deepEqual(equipmentFor("home", "Band+Dumbbell"), ["band", "dumbbell"]);
  assert.ok(equipmentFor("travel", "hotelgym").includes("cable") && !equipmentFor("travel", "hotelgym").includes("barbell"));
  assert.equal(run("training-plan.mjs", ["plan", "--venue", "park"]).code, 1);
  assert.equal(run("training-plan.mjs", ["plan", "--venue", "home", "--equipment", " tractor"]).code, 1);
});

test("次数区间按目标、动作类型、是否负重定", () => {
  const bar = { kind: "compound", needs: ["barbell"], needsAny: [] };
  assert.deepEqual(repsFor(bar, "main", "strength").range, [4, 6]);
  assert.deepEqual(repsFor(bar, "assist", "strength").range, [6, 10]);
  assert.deepEqual(repsFor(bar, "main", "muscle").range, [8, 12]);
  assert.deepEqual(repsFor(bar, "main", "fatloss").range, [8, 12]);
  assert.deepEqual(repsFor({ kind: "isolation", needs: ["cable"], needsAny: [] }, "accessory", "fatloss").range, [8, 12]);
  assert.deepEqual(repsFor(bar, "main", "maintain").range, [10, 15]);
  const bw = { kind: "compound", needs: [], needsAny: [] };
  assert.deepEqual(repsFor(bw, "main", "fatloss").range, [10, 15]);
  assert.deepEqual(repsFor(bw, "main", "strength").range, [6, 10]);
  assert.equal(repsFor({ kind: "hold", needs: [], needsAny: [] }, "core", "fatloss").unit, "秒");
  assert.equal(repsFor({ kind: "core", needs: [], needsAny: [] }, "core", "fatloss").unit, "次");
});

test("估算 1RM 用 Epley 公式", () => {
  assert.equal(estimate1rm(60, 8), 76);
  assert.ok(Math.abs(estimate1rm(100, 1) - 310 / 3) < 1e-9);
  const r = run("training-plan.mjs", ["e1rm", "--weight", "60", "--reps", "8"]);
  assert.equal(r.code, 0);
  assert.ok(r.stdout.includes("76 千克") && r.stdout.includes("80% | 60 千克") && r.stdout.includes("经验公式"));
  assert.ok(run("training-plan.mjs", ["e1rm", "--weight", "60", "--reps", "12"]).stdout.includes("误差会变大"));
  assert.equal(run("training-plan.mjs", ["e1rm", "--weight", "60", "--reps", "0"]).code, 1);
});

test("下一课的加重：先加次数，都到上限再加重量", () => {
  const squat = { repsRange: [8, 12], unit: "次", needs: [], needsAny: ["dumbbell"], pattern: "squat", harder: [] };
  const more = progressExercise(squat, [sets(14, 10, 7), sets(14, 9, 8), sets(14, 8, 8)]);
  assert.equal(more.action, "reps");
  assert.ok(more.text.includes("14×11，14×10，14×9"));
  const up = progressExercise(squat, [sets(14, 12, 7), sets(14, 12, 8), sets(14, 12, 8)]);
  assert.equal(up.action, "load");
  assert.equal(up.weight, 16);
  const upperBar = { repsRange: [4, 6], unit: "次", needs: ["barbell"], needsAny: [], pattern: "hpush", harder: [] };
  assert.equal(progressExercise(upperBar, [sets(80, 6, 8), sets(80, 6, 8)]).weight, 82.5);
  const lowerBar = { repsRange: [4, 6], unit: "次", needs: ["barbell"], needsAny: [], pattern: "hinge", harder: [] };
  assert.equal(progressExercise(lowerBar, [sets(120, 6, 8), sets(120, 6, 8)]).weight, 125);
  // 做到上限但已经力竭：不加
  const tired = progressExercise(squat, [sets(14, 12, 10), sets(14, 10, 10)]);
  assert.equal(tired.action, "keep");
  assert.equal(tired.weight, 14);
  // 自重动作到上限：换更难的变式
  const pushup = { repsRange: [10, 15], unit: "次", needs: [], needsAny: [], pattern: "hpush", harder: ["下斜俯卧撑"] };
  const variation = progressExercise(pushup, [sets(undefined, 15, 7), sets(undefined, 15, 7)]);
  assert.equal(variation.action, "variation");
  assert.ok(variation.text.includes("下斜俯卧撑"));
  const none = progressExercise({ ...pushup, harder: [] }, [{ reps: 15 }, { reps: 15 }]);
  assert.ok(none.text.includes("放慢"));
  // 静态动作按秒加
  const hold = progressExercise({ repsRange: [30, 45], unit: "秒", needs: [], needsAny: [], pattern: "core", harder: [] }, [{ reps: 40 }, { reps: 35 }, { reps: 30 }]);
  assert.ok(hold.text.includes("45 秒，40 秒，35 秒"));
  // 没记录
  assert.equal(progressExercise(squat, []).action, "none");
});

test("所有目标、水平、场地、次数的组合都能排出课，而且课是站得住的", () => {
  for (const goal of ["fatloss", "muscle", "strength", "maintain"]) {
    for (const level of ["novice", "intermediate", "advanced"]) {
      for (const [venue, equipment] of VENUES) {
        for (const days of [1, 2, 3, 4, 5, 6]) {
          const p = buildPlan({ goal, level, venue, equipment, days });
          assert.equal(p.sessions.length, days);
          assert.equal(new Set(p.sessions.map((s) => s.weekDay)).size, days);
          assert.ok(p.volume.length > 0);
          for (const s of p.sessions) {
            assert.ok(s.steps.length >= 3, `${goal} ${level} ${venue} ${days} ${s.name} 只有 ${s.steps.length} 个动作`);
            const ids = s.steps.map((x) => x.id);
            assert.equal(new Set(ids).size, ids.length, `${s.name} 里有重复动作`);
            assert.equal(new Set(s.steps.map((x) => x.order)).size, s.steps.length, `${s.name} 的序号重复`);
            for (const st of s.steps) {
              const ex = EX_BY_ID[st.id];
              assert.ok(ex, st.id);
              assert.ok(st.sets >= 2, `${st.name} 只有 ${st.sets} 组`);
              assert.ok(st.repsRange[0] < st.repsRange[1], st.name);
              assert.ok(Array.isArray(st.alternates) && Array.isArray(st.harder));
              assert.ok(st.rest > 0);
            }
            if (s.over > 0) assert.ok(p.flags.some((f) => f.includes(s.name) && f.includes("超过")), `${s.name} 超时了却没提醒`);
            else assert.ok(s.minutes <= p.minutes, `${s.name} ${s.minutes} 分钟，超过 ${p.minutes}`);
          }
        }
      }
    }
  }
});

test("选出来的动作用现有器械做得出来；有得选时不超纲，没得选才用难的", () => {
  for (const goal of ["fatloss", "muscle", "strength", "maintain"]) {
    for (const level of ["novice", "intermediate", "advanced"]) {
      for (const [venue, equipment] of VENUES) {
        const avail = equipmentFor(venue, equipment);
        const p = buildPlan({ goal, level, venue, equipment, days: 3 });
        for (const st of p.sessions.flatMap((s) => s.steps)) {
          const ex = EX_BY_ID[st.id];
          assert.ok(fits(ex, avail), `${st.name} 需要 ${[...ex.needs, ...ex.needsAny].join("/")}，但场地是 ${venue}/${equipment}`);
          const inLevel = usable(st.pattern, avail).some((e) => e.lvl <= LV[level]);
          if (inLevel) assert.ok(ex.lvl <= LV[level], `${level} 的课里排了难度 ${ex.lvl} 的 ${st.name}`);
        }
      }
    }
  }
  // 新手在健身房从器械和哑铃开始，不直接上杠铃
  const novice = buildPlan({ goal: "fatloss", level: "novice", venue: "gym", days: 3 });
  assert.ok(novice.sessions.flatMap((s) => s.steps).every((st) => !EX_BY_ID[st.id].needs.includes("barbell")));
  const trained = buildPlan({ goal: "muscle", level: "intermediate", venue: "gym", days: 4 });
  assert.ok(trained.sessions.flatMap((s) => s.steps).some((st) => EX_BY_ID[st.id].needs.includes("barbell")));
});

test("健身房增肌分化：大肌群的周组数落在参考区间里", () => {
  const p = buildPlan({ goal: "muscle", level: "intermediate", venue: "gym", days: 4 });
  const v = Object.fromEntries(p.volume.map((r) => [r.muscle, r]));
  for (const m of ["胸", "背", "大腿前侧", "大腿后侧", "臀"]) {
    assert.ok(v[m].sets >= v[m].band[0], `${m} 每周 ${v[m].sets} 组，低于 ${v[m].band[0]}`);
    assert.ok(v[m].times >= 2, `${m} 每周只练 ${v[m].times} 次`);
  }
  assert.ok(p.sessions.every((s) => s.minutes <= 60));
  assert.deepEqual(p.sessions.map((s) => s.name), ["上肢 A", "下肢 A", "上肢 B", "下肢 B"]);
  assert.ok(p.volume.every((r) => ["偏低", "在区间内", "偏高"].includes(r.verdict)));
  for (const m of MAIN_MUSCLES) if (v[m].verdict === "偏低") assert.ok(p.flags.some((f) => f.includes(m)), `${m} 偏低要在提醒里出现`);
});

test("全身课每个大肌群一周练到两三次", () => {
  const p = buildPlan({ goal: "fatloss", level: "novice", venue: "gym", days: 3 });
  const v = Object.fromEntries(p.volume.map((r) => [r.muscle, r.times]));
  for (const m of ["胸", "背", "大腿前侧", "臀"]) assert.ok(v[m] >= 2, `${m} 一周只练 ${v[m]} 次`);
  assert.deepEqual(p.sessions.map((s) => s.name), ["全身 A", "全身 B", "全身 A"]);
});

test("出差的课压得进 25 分钟，并提示按保持来练", () => {
  for (const [goal, level, equipment] of [["maintain", "intermediate", undefined], ["fatloss", "novice", "band"], ["maintain", "intermediate", "hotelgym"], ["muscle", "advanced", "none"]]) {
    const p = buildPlan({ goal, level, venue: "travel", equipment, days: 3 });
    for (const s of p.sessions) {
      assert.ok(s.minutes <= 25, `${s.name} ${s.minutes} 分钟`);
      assert.ok(s.steps.every((st) => st.sets <= 3));
    }
    assert.ok(p.flags.some((f) => f.includes("出差版")));
  }
  const p = buildPlan({ goal: "fatloss", level: "novice", venue: "travel", equipment: "band", days: 3 });
  assert.ok(p.equipmentLabel.includes("弹力带"));
  assert.ok(p.flags.some((f) => f.includes("去掉")), "为了压时长去掉的动作要写出来");
  const body = buildPlan({ goal: "maintain", level: "novice", venue: "home", equipment: "none", days: 2 });
  assert.equal(body.equipmentLabel, "只有自重");
  assert.ok(body.flags.some((f) => f.includes("只有自重")));
});

test("提醒：每周只练一次、器械配不出的位置、有氧不够", () => {
  const one = buildPlan({ goal: "fatloss", level: "novice", venue: "home", days: 1 });
  assert.ok(one.flags.some((f) => f.includes("每周只练一次")));
  const gap = buildPlan({ goal: "muscle", level: "intermediate", venue: "home", equipment: "none", days: 4 });
  assert.ok(gap.flags.some((f) => f.includes("配不出") && f.includes("侧平举")), "只有自重时侧平举配不出来，要提醒");
  // 只有自重的新手练下肢日：两个深蹲的位置都只能是徒手深蹲，合并成一处多做一组，而不是排两遍
  const merged = buildPlan({ goal: "muscle", level: "novice", venue: "home", equipment: "none", days: 4 });
  const lower = merged.sessions.find((s) => s.code === "lower-A");
  assert.deepEqual(lower.merged, ["徒手深蹲"]);
  const squat = lower.steps.find((st) => st.id === "bw-squat");
  assert.equal(squat.merged, 1);
  assert.ok(squat.sets >= 3);
  assert.ok(merged.flags.some((f) => f.includes("下肢 A") && f.includes("合并")));
  assert.ok(lower.trimmed.includes("合并"));
  const cardio = buildPlan({ goal: "maintain", level: "intermediate", venue: "gym", days: 3, cardioMinutes: 60 });
  assert.ok(cardio.flags.some((f) => f.includes("150 分钟")));
  assert.equal(buildPlan({ goal: "maintain", level: "intermediate", venue: "gym", days: 3 }).cardio.target, "每周 150~300 分钟中等强度，或 75~150 分钟高强度有氧");
  const loss = buildPlan({ goal: "fatloss", level: "novice", venue: "home", days: 3 });
  assert.ok(loss.cardio.target.includes("250 分钟") && loss.cardio.steps.at(-1).minutes === 250);
  assert.equal(new Set(loss.flags).size, loss.flags.length, "同一句提醒不重复");
});

test("下一课：按最近一次的记录给方案，没记录的按计划做", () => {
  const session = {
    code: "full-A",
    name: "全身 A",
    exercises: [
      { id: "goblet-squat", name: "高脚杯深蹲", order: "1a", repsRange: [8, 12], unit: "次", pattern: "squat", needs: [], harder: [] },
      { id: "plank", name: "平板支撑", order: "2", repsRange: [30, 45], unit: "秒", pattern: "core", needs: [], harder: [] },
    ],
  };
  const rows = [
    { date: "2026-12-01", session: "全身 A", exercises: [{ name: "高脚杯深蹲", sets: [sets(12, 10, 7)] }] },
    { date: "2026-12-05", session: "全身B", exercises: [{ name: "高脚杯深蹲", sets: [sets(50, 1, 10)] }] },
    { date: "2026-12-08", session: "全身A", exercises: [{ name: "高脚杯深蹲", sets: [sets(14, 12, 7), sets(14, 12, 8)] }] },
  ];
  const r = nextSession(session, rows);
  assert.equal(r.lastDate, "2026-12-08");
  assert.equal(r.logged, 2);
  const sq = r.lines.find((l) => l.name === "高脚杯深蹲");
  assert.equal(sq.action, "load");
  assert.equal(sq.weight, 16);
  assert.equal(sq.last, "14×12@7，14×12@8");
  assert.ok(r.lines.find((l) => l.name === "平板支撑").text.includes("没有记录"));
  assert.equal(nextSession(session, []).lastDate, null);
});

test("命令行：计划能存盘，下一课读记录，动作库按场地筛", () => {
  const dir = join(tmp, "coach");
  const j = runJson("training-plan.mjs", ["plan", "--goal", "muscle", "--level", "intermediate", "--venue", "gym", "--days", "4", "--minutes", "60", "--save", "--dir", dir]);
  assert.equal(j.sessions.length, 4);
  assert.ok(existsSync(join(dir, "targets.json")));
  const saved = JSON.parse(readFileSync(join(dir, "targets.json"), "utf8"));
  assert.equal(saved.training.daysPerWeek, 4);
  assert.equal(saved.training.sessions[0].exercises[0].repsRange.length, 2);
  assert.equal(saved.history[0].what, "training");

  const md = run("training-plan.mjs", ["plan", "--goal", "fatloss", "--level", "novice", "--venue", "travel", "--equipment", "band", "--days", "2"]);
  assert.equal(md.code, 0);
  for (const s of ["## 训练计划（减脂 · 新手 · 出差 · 每周 2 次 · 每次 25 分钟）", "### 一周安排", "### 怎么用力", "### 有氧安排", "### 每个肌群的周训练量", "经验口径"]) assert.ok(md.stdout.includes(s), s);

  write(join("coach", "training-log.jsonl"), JSON.stringify({ date: "2026-12-10", session: "上肢 A", exercises: [{ name: "杠铃卧推", sets: [sets(60, 10, 7), sets(60, 10, 7.5), sets(60, 9, 8)] }] }) + "\n");
  const next = run("training-plan.mjs", ["next", "--session", "上肢A", "--dir", dir]);
  assert.equal(next.code, 0);
  assert.ok(next.stdout.includes("## 下一课：上肢 A") && next.stdout.includes("60×11，60×11，60×10"), next.stdout);

  const lib = run("training-plan.mjs", ["library", "--venue", "home", "--equipment", "band"]);
  assert.ok(lib.stdout.includes("弹力带深蹲") && !lib.stdout.includes("杠铃卧推"));
  assert.equal(run("training-plan.mjs", ["next", "--dir", join(tmp, "nowhere")]).code, 1, "没有计划就报错");
  assert.equal(run("training-plan.mjs", ["plan", "--goal", "flexible"]).code, 1);
  assert.equal(run("training-plan.mjs", ["plan", "--goal", "muscle", "--days", "7"]).code, 1);
  assert.equal(run("training-plan.mjs", ["--help"]).code, 0);
});
