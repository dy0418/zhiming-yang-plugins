// 量表计分的测试。每个分档的界值按已核对的原始文献写死在这里。
import test from "node:test";
import assert from "node:assert/strict";
import { ALIASES, SCALES, bandText, parseAnswers, score } from "../skills/general-practice-medicine/scripts/lib/scales.mjs";

const throws = (fn, pattern) => assert.throws(fn, (e) => e instanceof RangeError && pattern.test(e.message));
// 把总分凑成 total 的合法答案：先把最后一题设成 lastItem，再把剩下的分数从第一题起往后堆（每题不超过 max）
const answersOf = (id, total, lastItem = 0) => {
  const s = SCALES[id];
  const a = Array(s.count).fill(0);
  a[s.count - 1] = lastItem;
  let rest = total - lastItem;
  for (let i = 0; rest > 0 && (lastItem ? i < s.count - 1 : i < s.count); i++) {
    a[i] = Math.min(s.max, rest);
    rest -= a[i];
  }
  return a;
};
const bandAt = (id, total) => score(id, answersOf(id, total)).band;

test("六个量表都在，别名都指向存在的量表，每个量表都有出处和核对状态", () => {
  assert.deepEqual(Object.keys(SCALES).sort(), ["auditc", "frail", "gad7", "isi", "phq9", "stopbang"]);
  for (const id of Object.values(ALIASES)) assert.ok(SCALES[id], `别名指向了不存在的量表：${id}`);
  for (const s of Object.values(SCALES)) {
    assert.ok(s.source.length > 20, s.name);
    assert.ok(s.status === "verified" || s.status === "relayed", s.name);
    assert.equal(s.items.length, s.count, s.name);
  }
});

test("PHQ-9 的分档界值是 5、10、15、20（Kroenke 2001）", () => {
  for (const [total, band] of [
    [0, "无或极轻微的抑郁症状"],
    [4, "无或极轻微的抑郁症状"],
    [5, "轻度"],
    [9, "轻度"],
    [10, "中度"],
    [14, "中度"],
    [15, "中重度"],
    [19, "中重度"],
    [20, "重度"],
    [27, "重度"],
  ]) {
    assert.equal(bandAt("phq9", total), band, `总分 ${total}`);
  }
  assert.equal(bandText(SCALES.phq9), "0–4 无或极轻微的抑郁症状；5–9 轻度；10–14 中度；15–19 中重度；20–27 重度");
});

test("PHQ-9：第 9 题得分大于 0 就有自伤风险的提醒，为 0 时没有；总分再低也要提醒", () => {
  const flagged = score("phq9", answersOf("phq9", 1, 1)); // 只有第 9 题得 1 分
  assert.equal(flagged.total, 1);
  assert.equal(flagged.band, "无或极轻微的抑郁症状");
  assert.match(flagged.flag, /第 9 题/);
  assert.match(flagged.flag, /120/);
  assert.match(flagged.flag, /独处/);
  assert.equal(score("phq9", answersOf("phq9", 9, 0)).flag, undefined);
  assert.equal(score("phq9", answersOf("phq9", 3, 3)).flag !== undefined, true);
});

test("GAD-7 的分档界值是 5、10、15", () => {
  for (const [total, band] of [
    [0, "极轻微的焦虑症状"],
    [4, "极轻微的焦虑症状"],
    [5, "轻度"],
    [9, "轻度"],
    [10, "中度"],
    [14, "中度"],
    [15, "重度"],
    [21, "重度"],
  ]) {
    assert.equal(bandAt("gad7", total), band, `总分 ${total}`);
  }
  assert.equal(SCALES.gad7.status, "relayed"); // 分档没有读到原文，必须如实标〔转〕
});

test("ISI 的分档界值是 8、15、22", () => {
  for (const [total, band] of [
    [0, "无临床意义的失眠"],
    [7, "无临床意义的失眠"],
    [8, "亚临床失眠"],
    [14, "亚临床失眠"],
    [15, "中度临床失眠"],
    [21, "中度临床失眠"],
    [22, "重度临床失眠"],
    [28, "重度临床失眠"],
  ]) {
    assert.equal(bandAt("isi", total), band, `总分 ${total}`);
  }
  assert.equal(SCALES.isi.status, "relayed");
});

test("AUDIT-C：男 ≥4、女 ≥3 为阳性，必须给性别", () => {
  const m = (total) => score("auditc", answersOf("auditc", total), "m").band;
  const f = (total) => score("auditc", answersOf("auditc", total), "f").band;
  assert.equal(m(0), "阴性");
  assert.equal(m(3), "阴性");
  assert.equal(m(4), "阳性");
  assert.equal(m(12), "阳性");
  assert.equal(f(2), "阴性");
  assert.equal(f(3), "阳性");
  assert.equal(f(12), "阳性");
  assert.equal(score("auditc", answersOf("auditc", 4), "m").cutoff, 4);
  assert.equal(score("auditc", answersOf("auditc", 3), "f").cutoff, 3);
  throws(() => score("auditc", answersOf("auditc", 4)), /性别/);
  assert.equal(bandText(SCALES.auditc), "男 ≥4 分、女 ≥3 分为阳性");
  assert.equal(SCALES.auditc.status, "relayed");
});

test("STOP-Bang：0 到 2 低危，3 到 4 中间，5 到 8 高危（Chung 2016）", () => {
  const at = (total) => {
    const a = Array(8).fill(0).map((_, i) => (i < total ? 1 : 0));
    return score("stopbang", a);
  };
  assert.equal(at(0).band, "低危");
  assert.equal(at(2).band, "低危");
  assert.equal(at(3).band, "中间（需要结合其他指标）");
  assert.equal(at(4).band, "中间（需要结合其他指标）");
  assert.equal(at(5).band, "高危");
  assert.equal(at(8).band, "高危");
  // 只有 3、4 分才提示要结合其他指标
  assert.match(at(3).flag, /中间区/);
  assert.match(at(4).flag, /中间区/);
  assert.equal(at(2).flag, undefined);
  assert.equal(at(5).flag, undefined);
  assert.equal(SCALES.stopbang.status, "verified");
  assert.equal(bandText(SCALES.stopbang), "0–2 低危；3–4 中间（需要结合其他指标）；5–8 高危");
});

test("FRAIL：0 健壮，1 到 2 衰弱前期，3 到 5 衰弱（Morley 2012）", () => {
  const at = (total) => score("frail", Array(5).fill(0).map((_, i) => (i < total ? 1 : 0))).band;
  assert.equal(at(0), "健壮");
  assert.equal(at(1), "衰弱前期");
  assert.equal(at(2), "衰弱前期");
  assert.equal(at(3), "衰弱");
  assert.equal(at(5), "衰弱");
  assert.equal(SCALES.frail.status, "verified");
  assert.equal(bandText(SCALES.frail), "0 健壮；1–2 衰弱前期；3–5 衰弱");
});

test("答案的解析：题数、取值范围、是否题的各种写法", () => {
  assert.deepEqual(parseAnswers(SCALES.phq9, ["0", "1", "2", "3", "0", "1", "2", "3", "0"]), [0, 1, 2, 3, 0, 1, 2, 3, 0]);
  throws(() => parseAnswers(SCALES.phq9, ["1", "2"]), /9 题.*2 个/);
  throws(() => parseAnswers(SCALES.phq9, ["1", "2", "3", "4", "0", "0", "0", "0", "0"]), /第 4 题.*4/);
  throws(() => parseAnswers(SCALES.phq9, ["1", "2", "3", "-1", "0", "0", "0", "0", "0"]), /第 4 题/);
  throws(() => parseAnswers(SCALES.phq9, ["1", "2", "3", "1.5", "0", "0", "0", "0", "0"]), /第 4 题/);
  throws(() => parseAnswers(SCALES.phq9, ["1", "2", "3", "", "0", "0", "0", "0", "0"]), /第 4 题/);
  const yes = ["是", "y", "Y", "yes", "1", "有", "true"];
  const no = ["否", "n", "N", "no", "0", "无", "false"];
  assert.deepEqual(parseAnswers(SCALES.stopbang, [...yes, "否"]), [1, 1, 1, 1, 1, 1, 1, 0]);
  assert.deepEqual(parseAnswers(SCALES.frail, no.slice(0, 5)), [0, 0, 0, 0, 0]);
  throws(() => parseAnswers(SCALES.frail, ["是", "否", "也许", "是", "否"]), /第 3 题.*是 或 否/);
  throws(() => parseAnswers(SCALES.frail, ["2", "0", "0", "0", "0"]), /第 1 题/);
});

test("计分结果带上出处、状态和“不是诊断”的提醒", () => {
  const r = score("phq9", answersOf("phq9", 12));
  assert.equal(r.total, 12);
  assert.equal(r.band, "中度");
  assert.equal(r.range, "0 到 27");
  assert.equal(r.scale, "PHQ-9");
  assert.equal(r.basis.length, 2);
  assert.ok(r.basis[0].startsWith("〔核〕Kroenke"));
  assert.match(r.caution, /不是诊断/);
  for (const id of Object.keys(SCALES)) {
    const [tag] = score(id, answersOf(id, 0), id === "auditc" ? "m" : null).basis[0];
    assert.equal(tag, "〔", id);
    assert.equal(score(id, answersOf(id, 0), id === "auditc" ? "m" : null).basis[0].slice(0, 3), `〔${SCALES[id].status === "verified" ? "核" : "转"}〕`, id);
  }
  throws(() => score("mmse", [1]), /不认识/);
});
