// 竞争与概率估算的自测：手算对照、可复现性、参数校验。
import test from "node:test";
import assert from "node:assert/strict";
import { normCdf } from "../skills/gongkao-apply-advisor/scripts/lib/stats.mjs";
import { interviewProbability } from "../skills/gongkao-apply-advisor/scripts/estimate-odds.mjs";
import { near, run, runJson, write } from "./helpers.mjs";

// interviewProbability 是从脚本里 export 的内部函数，直接对着手算值测。

test("odds：点估计与手算对照（无不确定度）", () => {
  // percentile 98、200 人、6 个名额：q=0.02，A~Bin(199,0.02)，P(A≤5)
  const { point } = interviewProbability(6, 200, 98, 0, 0, 0);
  const q = 0.02;
  const mean = 199 * q;
  const sd = Math.sqrt(199 * q * 0.98);
  const expected = normCdf((6 - 0.5 - mean) / sd);
  assert.ok(near(point, expected, 0.001));
  assert.ok(near(expected, 0.779, 0.02)); // 冒烟时的手工验算值
});

test("odds：压倒性劣势趋近 0，压倒性优势趋近 1", () => {
  assert.ok(interviewProbability(3, 500, 50, 0, 0, 0).point < 0.01);
  assert.ok(interviewProbability(60, 100, 97, 0, 0, 0).point > 0.99);
});

test("odds：不确定度拉低极端百分位的影响、同种子可复现", () => {
  const a = interviewProbability(6, 200, 98, 8, 5000, 2027);
  const b = interviewProbability(6, 200, 98, 8, 5000, 2027);
  assert.equal(a.mean, b.mean); // 同种子同一结果
  const c = interviewProbability(6, 200, 98, 8, 5000, 7);
  assert.ok(near(a.mean, c.mean, 0.05), "不同种子只应有蒙特卡洛噪声级别的差异");
  const noUnc = interviewProbability(6, 200, 98, 0, 0, 0).point;
  assert.ok(a.mean < noUnc, "百分位不确定性平均后应低于乐观的点估计");
});

test("CLI odds：JSON 字段与敏感性", () => {
  const r = runJson("estimate-odds.mjs", ["odds", "--json", "--hires", "2", "--applicants", "200", "--ratio", "3", "--percentile", "90", "--uncertainty", "8", "--runs", "4000"]);
  assert.equal(r.hires, 2);
  assert.equal(r.slots, 6);
  assert.equal(r.applicants, 200);
  assert.ok(r.sensitivity.length === 9);
  assert.ok(r.mean >= 0 && r.mean <= 1);
});

test("CLI odds：进面名额超过报名人数要报错", () => {
  const r = run("estimate-odds.mjs", ["odds", "--hires", "5", "--applicants", "6", "--ratio", "3", "--percentile", "50"]);
  assert.equal(r.code, 1);
  assert.ok(r.text.includes("面试人数"));
});

test("CLI chase：同权重 1:1 追分，不同权重按比例", () => {
  const a = runJson("estimate-odds.mjs", ["chase", "--json", "--gap", "2"]);
  assert.equal(a.catchUpPerPoint, 1);
  assert.ok(a.table.some((row) => row.gap === 2 && row.need === 2));
  const b = runJson("estimate-odds.mjs", ["chase", "--json", "--gap", "1.5", "--weights", "40,30"]);
  assert.ok(near(b.catchUpPerPoint, 40 / 30, 0.02)); // JSON 里的值按两位小数舍入
  assert.ok(b.table.some((row) => row.gap === 1.5 && row.need === 2));
});

test("CLI chase：非法权重报错", () => {
  const r = run("estimate-odds.mjs", ["chase", "--gap", "1", "--weights", "50"]);
  assert.equal(r.code, 1);
});

test("CLI line：合成成绩与概率", () => {
  const r = runJson("estimate-odds.mjs", ["line", "--json", "--sigma", "3", "--line", "62.4", "--scores", "行测:70,申论:65,专业:72", "--weights", "40,30,30"]);
  assert.ok(near(r.estimate, 69.1, 0.02)); // estimate 按 1 位小数舍入
  assert.ok(near(r.prob, normCdf((69.1 - 62.4) / 3), 0.02)); // prob 按 2 位小数舍入
  assert.equal(r.composed.length, 3);
  const single = runJson("estimate-odds.mjs", ["line", "--json", "--estimate", "70", "--sigma", "3", "--line", "70"]);
  assert.ok(near(single.prob, 0.5, 0.02));
});

test("CLI line：scores 与 weights 数量不匹配报错", () => {
  const r = run("estimate-odds.mjs", ["line", "--sigma", "3", "--line", "60", "--scores", "行测:70,申论:65", "--weights", "40,30,30"]);
  assert.equal(r.code, 1);
});

test("写一个参数文件占位（避免临时目录为空的误报）", () => {
  write("keep.json", JSON.stringify({ ok: true }));
});
