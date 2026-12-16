// asil.mjs 测试：定级表、分解、指标、hara 命令。
import { test } from "node:test";
import { run, ok, eq, FIXTURES, tempDir } from "./helpers.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

test("level：S1 一律 QM", () => {
  ok(run("asil.mjs", ["level", "1", "4", "4"]).stdout.match(/ASIL：(.+)/)[1].trim().startsWith("QM"));
});

test("level：S3E4C4 → D", () => {
  ok(run("asil.mjs", ["level", "3", "4", "4"]).stdout.includes("ASIL：D"));
});

test("level：S3E4C1 → B（表的角点）", () => {
  ok(run("asil.mjs", ["level", "3", "4", "1"]).stdout.includes("ASIL：B"));
});

test("level：S2E1C3 → A（表的角点）", () => {
  ok(run("asil.mjs", ["level", "2", "1", "3"]).stdout.includes("ASIL：A"));
});

test("level：S2E4C4 → D", () => {
  ok(run("asil.mjs", ["level", "2", "4", "4"]).stdout.includes("ASIL：D"));
});

test("level：非法输入报错退出 1", () => {
  eq(run("asil.mjs", ["level", "5", "1", "1"]).status, 1);
  eq(run("asil.mjs", ["level", "3", "x", "1"]).status, 1);
});

test("decompose：D 与 QM", () => {
  const d = run("asil.mjs", ["decompose", "D"]).stdout;
  ok(d.includes("B(D)+B(D)"));
  ok(d.includes("D(D)+QM(B)"));
  ok(run("asil.mjs", ["decompose", "QM"]).stdout.includes("无分解需求"));
  eq(run("asil.mjs", ["decompose", "E"]).status, 1);
});

test("metrics：ASIL D 的三个指标", () => {
  const out = run("asil.mjs", ["metrics", "D"]).stdout;
  ok(out.includes("99%"), "SPFM 99");
  ok(out.includes("90%"), "LFM 90");
  ok(out.includes("10 FIT"), "PMHF 10 FIT");
});

test("hara：fixture 定级与汇总", () => {
  const out = join(tempDir(), "hara.md");
  const r = run("asil.mjs", ["hara", join(FIXTURES, "hara-sample.csv"), "--md", out]);
  eq(r.status, 0);
  ok(r.stdout.includes("最高等级：ASIL D"));
  ok(r.stdout.includes("QM 1 条"));
  const md = readFileSync(out, "utf8");
  ok(md.includes("| H1"), "H1 在表里");
  ok(md.includes("ISO 26262-3"), "标注转述口径");
});

test("hara：非法 S/E/C 报错退出 2", () => {
  const dir = tempDir();
  const bad = join(dir, "bad.csv");
  writeFileSync(bad, "id,situation,hazard,s1,e1,c1,note\nH1,x,y,9,1,1,\n", "utf8");
  eq(run("asil.mjs", ["hara", bad]).status, 2);
});

test("road：给出控制方向提示", () => {
  const r = run("asil.mjs", ["road", join(FIXTURES, "hara-sample.csv")]);
  ok(r.stdout.includes("风险控制方向提示"));
  ok(r.stdout.includes("H1（ASIL D）"));
});
