#!/usr/bin/env node
/**
 * 冒烟测试：把三个脚本各跑一遍，核对关键输出。
 *
 * 用法：node test/smoke.mjs      （在插件目录或者任意目录下运行都可以）
 * 输出写到系统临时目录，不碰工作区。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skill = resolve(here, "..", "skills", "travel-planning-expert");
const scripts = join(skill, "scripts");
const refs = join(skill, "references");
const work = mkdtempSync(join(tmpdir(), "travel-planning-smoke-"));

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "通过" : "失败"}　${name}${!ok && detail ? `　→ ${detail}` : ""}`);
};

function run(script, args) {
  const out = spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: "utf8" });
  return { code: out.status, out: `${out.stdout || ""}${out.stderr || ""}`, stdout: out.stdout || "" };
}
const has = (text, ...needles) => needles.every((n) => text.includes(n));

// ---------- budget-calc.mjs plan ----------
{
  const r = run("budget-calc.mjs", ["plan", "--budget", "6000", "--travelers", "3", "--days", "5", "--dest", "hot", "--season", "peak", "--transport", "960"]);
  check("plan：标准输出", r.code === 0 && has(r.out, "人均落地预算 4,560 元", "日均 912 元", "「舒适」档", "3 人 5 天 4 晚"), r.out);
  const j = run("budget-calc.mjs", ["plan", "--budget", "6000", "--travelers", "3", "--days", "5", "--dest", "hot", "--season", "peak", "--transport", "960", "--json"]);
  let data = null;
  try {
    data = JSON.parse(j.stdout);
  } catch {}
  const sum = data ? data.rows.reduce((n, row) => n + row.perPerson, 0) : 0;
  check("plan：JSON 口径", j.code === 0 && data && Math.abs(data.perDay - 912) < 0.01 && data.band === "comfort" && Math.abs(sum - 6000) <= 1 && data.rows.length === 7, j.out);
}
{
  const r = run("budget-calc.mjs", ["plan", "--budget", "2000", "--days", "5", "--dest", "hot", "--season", "peak", "--transport", "960"]);
  check("plan：预算低于紧凑档", r.code === 0 && has(r.out, "低于「紧凑」档的下限", "天数缩到"), r.out);
}
{
  const r = run("budget-calc.mjs", ["plan", "--budget", "6000", "--days", "5", "--dest", "hot", "--season", "peak", "--transport", "960", "--style", "premium"]);
  check("plan：点名档位而预算不够", r.code === 0 && has(r.out, "预算撑不住", "「品质」档"), r.out);
}
{
  const r = run("budget-calc.mjs", ["plan", "--total", "12000", "--travelers", "2", "--days", "4", "--dest", "jp-kr", "--profile", "roadtrip"]);
  check("plan：总额换人均与行程类型", r.code === 0 && has(r.out, "人均预算 6,000 元", "日本、韩国", "自驾环线型"), r.out);
}
{
  const r = run("budget-calc.mjs", ["plan", "--budget", "5000", "--dest", "mars"]);
  check("plan：目的地档代码不认识时报错", r.code === 1 && has(r.out, "--dest"), r.out);
}
{
  const r = run("budget-calc.mjs", ["plan", "--budget", "1000", "--days", "5", "--dest", "hot", "--transport", "960"]);
  check("plan：大交通吃光预算时报错", r.code === 1 && has(r.out, "没有余下"), r.out);
}

// ---------- budget-calc.mjs check ----------
{
  const items = JSON.stringify([
    { name: "往返高铁", category: "transport", amount: 960 },
    { name: "亲子酒店 4 晚", category: "住宿", amount: 2800, scope: "group" },
    { name: "门票", category: "activity", amount: 55, currency: "MYR", rate: 2 },
  ]);
  const r = run("budget-calc.mjs", ["check", "--budget", "6000", "--travelers", "3", "--items", items]);
  // 960 + 2800/3 + 55×2 = 2,003.33
  check("check：逐项加总", r.code === 0 && has(r.out, "已列费用人均 2,003 元", "占人均预算的 33%"), r.out);
  const p = run("budget-calc.mjs", ["check", "--budget", "6000", "--travelers", "3", "--items", items, "--dest", "hot", "--days", "5", "--transport", "960"]);
  check("check：带推演额度", p.code === 0 && has(p.out, "推演额度（人均）"), p.out);
}
{
  const r = run("budget-calc.mjs", ["check", "--budget", "6000", "--items", JSON.stringify([{ name: "x", category: "火车", amount: 1 }])]);
  check("check：类目不认识时报错", r.code === 1 && has(r.out, "category"), r.out);
}

// ---------- schedule-check.mjs ----------
const example = join(refs, "schedule-example.json");
{
  const r = run("schedule-check.mjs", [example]);
  check(
    "schedule：示例行程",
    r.code === 0 && has(r.out, "5 天，43 个时间块", "按「带学龄儿童」的标准", "11,620 元") && !/\[(节奏|时序|强度|费用)\]/.test(r.out),
    r.out,
  );
  const j = run("schedule-check.mjs", [example, "--json"]);
  let data = null;
  try {
    data = JSON.parse(j.stdout);
  } catch {}
  check("schedule：示例的 JSON", j.code === 0 && data && data.days.length === 5 && data.days[1].visitHours === 4.5 && data.totalCostGroup === 11620, j.out);
}
{
  const bad = {
    title: "问题行程",
    travelers: 2,
    with: ["kids"],
    days: [
      {
        label: "D1",
        date: "2027-07-14",
        title: "排得太满",
        intensity: 5,
        blocks: [
          { start: "07:00", "end": "09:00", kind: "visit", title: "甲" },
          { start: "08:30", "end": "10:00", kind: "visit", title: "乙" },
          { start: "08:00", "end": "08:30", kind: "meal", title: "丙" },
          { start: "10:00", "end": "13:00", kind: "visit", title: "丁" },
          { start: "13:00", "end": "14:00", kind: "meal", title: "午" },
          { start: "14:00", "end": "17:00", kind: "visit", title: "戊" },
          { start: "17:00", "end": "23:30", kind: "show", title: "夜" },
        ],
      },
      { label: "D2", date: "2027-07-15", intensity: 4, blocks: [{ start: "09:00", "end": "17:00", kind: "visit", title: "己", cost: 500 }] },
      { label: "D3", date: "2027-07-16", intensity: 4, blocks: [{ start: "09:00", "end": "17:00", kind: "visit", title: "庚" }] },
      { label: "D4", date: "2027-07-17", intensity: 4, blocks: [{ start: "09:00", "end": "17:00", kind: "visit", title: "辛" }] },
    ],
  };
  const file = join(work, "bad-schedule.json");
  writeFileSync(file, JSON.stringify(bad));
  const r = run("schedule-check.mjs", [file, "--daily-budget", "300"]);
  check("schedule：能查出重叠、超时、强度和费用", r.code === 0 && has(r.out, "[时序]", "没有按开始时间排", "「丙」", "[节奏]", "07:00 就开始游览", "[强度]", "连续 4 天强度在 4 以上", "没有一个强度不超过 2 的慢日", "[费用]", "没有写 cost"), r.out);
  const o = run("schedule-check.mjs", [file, "--allow-overlap"]);
  check("schedule：--allow-overlap 只放过重叠", o.code === 0 && !o.out.includes("）重叠") && has(o.out, "没有按开始时间排"), o.out);
}
{
  const file = join(work, "broken.json");
  writeFileSync(file, JSON.stringify({ travelers: 2, days: [{ blocks: [{ start: "8点", end: "10:00", kind: "visit", title: "x" }] }] }));
  const r = run("schedule-check.mjs", [file]);
  check("schedule：时间格式不对时报错", r.code === 1 && has(r.out, "起止时间要写成 HH:MM"), r.out);
  const w = run("schedule-check.mjs", [example, "--with", "babies"]);
  check("schedule：同行人代码不认识时报错", w.code === 1 && has(w.out, "--with"), w.out);
}

// ---------- build-trip-deck.mjs ----------
{
  const probe = run("build-trip-deck.mjs", [join(refs, "deck-example.json"), "-o", join(work, "probe.pptx")]);
  if (probe.code !== 0 && has(probe.out, "找不到 pptxgenjs")) {
    console.log("跳过　deck：本机没有安装 pptxgenjs，没有生成 PPT");
  } else {
    check("deck：每天一页", probe.code === 0 && has(probe.out, "15 页") && existsSync(join(work, "probe.pptx")), probe.out);
    const two = run("build-trip-deck.mjs", [join(refs, "deck-example.json"), "-o", join(work, "two.pptx"), "--days-per-slide", "2"]);
    check("deck：每页两天", two.code === 0 && has(two.out, "13 页") && existsSync(join(work, "two.pptx")), two.out);
    const raw = JSON.parse(readFileSync(join(refs, "deck-example.json"), "utf8"));
    raw.budget.rows[0][1] = 100;
    const badFile = join(work, "bad-deck.json");
    writeFileSync(badFile, JSON.stringify(raw));
    const bad = run("build-trip-deck.mjs", [badFile, "-o", join(work, "bad.pptx")]);
    check("deck：预算合计对不上时报错", bad.code === 1 && has(bad.out, "对不上"), bad.out);
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} 项通过，${failed.length} 项失败。临时文件在 ${work}`);
process.exitCode = failed.length ? 1 : 0;
