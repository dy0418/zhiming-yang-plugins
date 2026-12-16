// 岗位比选的自测：自动补分、中间分提示、veto、扰动可复现、反超条件。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { run, runJson, write } from "./helpers.mjs";

const SAMPLE = {
  title: "比选自测",
  scale: 5,
  profile: { homeCity: "杭州", preferredProvinces: ["浙江"] },
  seed: 20271214,
  alternatives: [
    { id: "A", name: "杭州税务", competition: 45, level: "县（区）级及以下", location: "杭州市", note: "最低服务年限5年", scores: { fit: 4, growth: 3 } },
    { id: "B", name: "市公安", competition: 30, level: "市（地）级", location: "杭州市", note: "体能测评", scores: { fit: 3, growth: 4 } },
    { id: "C", name: "偏远县", competition: 12, level: "县（区）级及以下", location: "某艰苦边远县", note: "艰苦边远地区；最低服务年限5年", scores: { fit: 2, growth: 2 } },
  ],
};

test("criteria：默认六维度与权重", () => {
  const r = run("score-positions.mjs", ["criteria"]);
  assert.equal(r.code, 0);
  for (const key of ["odds", "level", "location", "fit", "growth", "security"]) assert.ok(r.stdout.includes(key), `应有维度 ${key}`);
});

/** 跑 rank 并把结果从 --out 文件读回；返回 { result, stdout, stderr }。 */
function rankJson(spec, name) {
  const path = write(`${name}-in.json`, JSON.stringify(spec));
  const outPath = write(`${name}-out.json`, "");
  const r = run("score-positions.mjs", ["rank", "--input", path, "--out", outPath]);
  if (r.code !== 0) throw new Error(`rank 退出码 ${r.code}：${r.text}`);
  return { result: JSON.parse(readFileSync(outPath, "utf8")), stdout: r.stdout, stderr: r.stderr };
}

test("rank：自动补分、中间分、排名与稳健性", () => {
  const { result: r } = rankJson(SAMPLE, "auto");
  const byId = Object.fromEntries(r.alternatives.map((a) => [a.id, a]));
  // odds 自动补分：45:1 → 4 分；12:1 → 5 分
  assert.equal(byId.A.scores.odds, 4);
  assert.equal(byId.C.scores.odds, 5);
  // level：县区 → 2，市 → 3
  assert.equal(byId.A.scores.level, 2);
  assert.equal(byId.B.scores.level, 3);
  // location：杭州市（家乡）→ 5；偏远县 → 1
  assert.equal(byId.A.scores.location, 5);
  assert.equal(byId.C.scores.location, 1);
  // security：最低服务5年 → 1；体能 → 3
  assert.equal(byId.A.scores.security, 1);
  assert.equal(byId.B.scores.security, 3);
  // fit/growth 是手填的，不在 estimated 里
  assert.deepEqual(byId.A.estimated, []);
  assert.equal(r.alternatives.length, 3);
  assert.ok(r.flip);
  assert.ok(r.flip.robustness > 0.5 && r.flip.robustness < 0.95, `B 的稳健性应在这个样例的 86% 附近，实际 ${r.flip.robustness}`);
  assert.equal(r.flip.verdict, "稳健");
  const byId2 = Object.fromEntries(r.alternatives.map((a) => [a.id, a]));
  assert.ok(byId2.C.top1Share < 0.05, "垫底候选的第一占比应接近 0");
});

test("rank：同一输入同一结果（可复现）", () => {
  const a = rankJson(SAMPLE, "repro1").result;
  const b = rankJson(SAMPLE, "repro2").result;
  assert.equal(JSON.stringify(a.alternatives.map((x) => x.total)), JSON.stringify(b.alternatives.map((x) => x.total)));
});

test("rank：手填分覆盖自动补分", () => {
  const spec = { ...SAMPLE, alternatives: [{ ...SAMPLE.alternatives[0], scores: { fit: 4, growth: 3, odds: 1 } }, SAMPLE.alternatives[1], SAMPLE.alternatives[2]] };
  const a = rankJson(spec, "override").result.alternatives.find((x) => x.id === "A");
  assert.equal(a.scores.odds, 1); // 手填 1 分，不是自动补的 4 分
});

test("rank：超界分数截断到 1-scale", () => {
  const spec = { ...SAMPLE, alternatives: [{ ...SAMPLE.alternatives[0], scores: { fit: 9, growth: 0 } }, SAMPLE.alternatives[1], SAMPLE.alternatives[2]] };
  const r = run("score-positions.mjs", ["rank", "--input", write("clamp.json", JSON.stringify(spec))]);
  assert.ok(r.stderr.includes("已截到边界"));
});

test("rank：veto 排除一个候选后剩两个可比", () => {
  const spec = { ...SAMPLE, alternatives: [{ ...SAMPLE.alternatives[0], veto: ["异地"] }, SAMPLE.alternatives[1], SAMPLE.alternatives[2]] };
  const r = rankJson(spec, "veto").result;
  assert.equal(r.alternatives.find((x) => x.id === "A").rank, null);
  assert.ok(r.alternatives.filter((x) => x.rank).length === 2);
});

test("rank：全部 veto 时报错", () => {
  const spec = { ...SAMPLE, alternatives: [{ ...SAMPLE.alternatives[0], veto: ["x"] }, { ...SAMPLE.alternatives[1], veto: ["y"] }] };
  const r = run("score-positions.mjs", ["rank", "--input", write("allveto.json", JSON.stringify(spec))]);
  assert.equal(r.code, 1);
});

test("rank：单个候选报错、未知 key 提示、criteria 自定义", () => {
  const one = { ...SAMPLE, alternatives: [SAMPLE.alternatives[0]] };
  assert.equal(run("score-positions.mjs", ["rank", "--input", write("one.json", JSON.stringify(one))]).code, 1);
  const unknown = { ...SAMPLE, alternatives: [{ ...SAMPLE.alternatives[0], scores: { fit: 3, growth: 3, mystery: 5 } }, SAMPLE.alternatives[1], SAMPLE.alternatives[2]] };
  const r = run("score-positions.mjs", ["rank", "--input", write("unknown.json", JSON.stringify(unknown))]);
  assert.ok(r.stderr.includes("mystery"));
  const custom = { ...SAMPLE, criteria: [{ key: "odds", weight: 60 }, { key: "fit", weight: 40, hint: "只看这两项" }] };
  const r2 = run("score-positions.mjs", ["rank", "--input", write("custom.json", JSON.stringify(custom)), "--out", write("custom-out.json", "")]);
  assert.equal(r2.code, 0);
  const parsed = JSON.parse(readFileSync(write("custom-check.json", "").replace("custom-check.json", "custom-out.json"), "utf8"));
  assert.equal(parsed.criteria.length, 2);
  assert.ok(r2.stdout.includes("竞争与概率 60"));
});

test("rank：--out 写结果文件", () => {
  const path = write("out-candidates.json", JSON.stringify(SAMPLE));
  const outPath = write("out-result.json", "");
  const r = run("score-positions.mjs", ["rank", "--input", path, "--out", outPath]);
  assert.equal(r.code, 0);
  const parsed = JSON.parse(readFileSync(outPath, "utf8"));
  assert.ok(parsed.flip);
  assert.equal(parsed.criteria.length, 6);
});
