// cost.mjs 测试：BOM 汇总、robotaxi 回本、订阅收入。
import { test } from "node:test";
import { run, ok, eq, FIXTURES, tempDir } from "./helpers.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

test("bom：8×300+1800+4×350+4000=9600 元", () => {
  const r = run("cost.mjs", ["bom", join(FIXTURES, "bom-sample.csv")]);
  eq(r.status, 0);
  ok(r.stdout.includes("0.960 万元"));
  ok(r.stdout.includes("9600 元"));
  ok(r.stdout.includes("域控制器 42%"), "占比最高项 4000/9600");
  ok(r.stdout.includes("0.560 万元来自"), "假设价小计 2400+1800+1400");
});

test("bom：非法行退出 2", () => {
  const dir = tempDir();
  const file = join(dir, "b.csv");
  writeFileSync(file, "item,qty,unit_cost,note\nx,0,100,\n", "utf8");
  eq(run("cost.mjs", ["bom", file]).status, 2);
});

test("robotaxi：手算回本", () => {
  // 日收 300*2=600，年 350 天=21 万；年运营 400*350+15000=15.5 万；投入 30 万 → 回本 30/5.5=5.5 年
  const r = run("cost.mjs", ["robotaxi", "--price", "20", "--daily-km", "300", "--fare", "2", "--days", "350", "--ops", "400", "--insurance", "15000", "--conversion", "10"]);
  ok(r.stdout.includes("5.5 年"));
  ok(r.stdout.includes("5 年净现金流"));
});

test("robotaxi：收入低于运营成本时不回本", () => {
  const r = run("cost.mjs", ["robotaxi", "--price", "20", "--daily-km", "50", "--fare", "1"]);
  ok(r.stdout.includes("不回本"));
});

test("robotaxi：缺参数退出 1", () => {
  eq(run("cost.mjs", ["robotaxi", "--price", "20"]).status, 1);
});

test("subscription：20 万台×30%×60 元×12 月 = 4320 万", () => {
  const r = run("cost.mjs", ["subscription", "--cars", "200000", "--attach", "0.3", "--monthly", "60"]);
  eq(r.status, 0);
  ok(r.stdout.includes("4320 万元"));
  ok(r.stdout.includes("付费用户"));
});

test("subscription --md 写文件", () => {
  const out = join(tempDir(), "sub.md");
  run("cost.mjs", ["subscription", "--cars", "10000", "--attach", "0.5", "--monthly", "30", "--months", "12", "--md", out]);
  ok(readFileSync(out, "utf8").includes("180 万元"));
});

test("template-bom 表头与列", () => {
  const lines = run("cost.mjs", ["template-bom"]).stdout.trim().split("\n");
  eq(lines[0], "item,qty,unit_cost,note");
  for (const l of lines.slice(1)) eq(l.split(",").length, 4, l);
});
