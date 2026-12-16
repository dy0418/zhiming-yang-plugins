// metrics.mjs 测试：MPI 手算、区间、提示、estimate。
import { test } from "node:test";
import { run, ok, eq, FIXTURES, tempDir } from "./helpers.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// fixture：里程 120.5+95.2+88+132.3+101.7=537.7 km；takeover×3、disengage×1、collision×1
test("analyze：MPI 与接管间隔与手算一致", () => {
  const r = run("metrics.mjs", ["analyze", join(FIXTURES, "events-sample.csv")]);
  eq(r.status, 0);
  ok(r.stdout.includes("5.579"), "MPI=3/537.7*1000=" + (3 / 537.7 * 1000).toFixed(3));
  ok(r.stdout.includes("179.2"), "接管间隔=537.7/3");
});

test("analyze：碰撞率换算到每百万公里", () => {
  const r = run("metrics.mjs", ["analyze", join(FIXTURES, "events-sample.csv")]);
  ok(r.stdout.includes("1859.77"), (1 / 537.7 * 1e6).toFixed(2));
});

test("analyze：里程不足给统计无效提示", () => {
  const r = run("metrics.mjs", ["analyze", join(FIXTURES, "events-sample.csv")]);
  ok(r.stdout.includes("不具备统计意义"));
});

test("analyze：零碰撞短里程提示不能说更安全", () => {
  const dir = tempDir();
  const file = join(dir, "e.csv");
  writeFileSync(file, "date,mileage_km,event_type,severity,note\n2026-11-01,500,,,纯里程\n", "utf8");
  const r = run("metrics.mjs", ["analyze", file]);
  ok(r.stdout.includes("不能得出"));
});

test("analyze：事件与里程都空的行报错", () => {
  const dir = tempDir();
  const file = join(dir, "e.csv");
  writeFileSync(file, "date,mileage_km,event_type,severity,note\n2026-11-01,0,,,\n", "utf8");
  eq(run("metrics.mjs", ["analyze", file]).status, 2);
});

test("analyze：负里程报错", () => {
  const dir = tempDir();
  const file = join(dir, "e.csv");
  writeFileSync(file, "date,mileage_km,event_type,severity,note\n2026-11-01,-5,,,x\n", "utf8");
  eq(run("metrics.mjs", ["analyze", file]).status, 2);
});

test("analyze：baseline 对比段", () => {
  const out = join(tempDir(), "m.md");
  run("metrics.mjs", ["analyze", join(FIXTURES, "events-sample.csv"), "--baseline", "3.1", "--md", out]);
  const md = readFileSync(out, "utf8");
  ok(md.includes("与基线对比"));
  ok(md.includes("0.03"), "3.1 次/亿公里 = 0.03 次/百万公里");
});

test("estimate：样本积累速度", () => {
  // MPI 2 次/千公里、30km/h、8h、1 台 → 日里程 240km，每 500km 一次接管 → 100 次需 50000km → 209 天
  const r = run("metrics.mjs", ["estimate", "--mpi", "2", "--speed", "30", "--hours", "8", "--fleet", "1"]);
  ok(r.stdout.includes("209 个运营日") || r.stdout.includes("209"), "ceil(100*500/240)=209");
});

test("estimate：非法参数退出 1", () => {
  eq(run("metrics.mjs", ["estimate", "--mpi", "0", "--speed", "30"]).status, 1);
});
