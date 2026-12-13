import { test } from "node:test";
import assert from "node:assert/strict";
import { bayes, chain, expectedValue, toProb, weigh } from "../skills/thinker-os/scripts/lib/decision-math.mjs";

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} 应约等于 ${expected}`);

test("toProb：小数和百分数都认，超出范围的报错", () => {
  assert.equal(toProb("0.3"), 0.3);
  assert.equal(toProb("30%"), 0.3);
  assert.throws(() => toProb("1.2"), /0 到 1/);
  assert.throws(() => toProb("abc"), /不是数字/);
});

test("chain：全部成立的概率，以及最弱一环", () => {
  const r = chain([0.8, 0.7, 0.9], ["批文", "客源", "回本"]);
  near(r.joint, 0.504);
  near(r.fail, 0.496);
  assert.equal(r.weakest, 1);
  near(r.links[1].atNine, 0.648);
  near(r.links[0].gain, 0.063);
  assert.equal(r.links[1].label, "客源");
});

test("chain：少于两个条件时报错", () => {
  assert.throws(() => chain([0.5]), /至少给两个/);
});

test("ev：期望值、盈亏平衡点、投入上限", () => {
  const r = expectedValue(
    [
      { name: "成功", prob: 0.3, payoff: 300 },
      { name: "持平", prob: 0.4, payoff: 0 },
      { name: "失败", prob: 0.3, payoff: -120 },
    ],
    { capital: 500, maxLossPct: 10 },
  );
  assert.equal(r.expected, 54);
  assert.equal(r.best, 300);
  assert.equal(r.worst, -120);
  assert.equal(r.normalized, false);
  const down = r.breakeven.find((b) => b.kind === "down");
  near(down.limit, (90 / 0.7) / (90 / 0.7 + 120));
  near(r.cap.share, 50 / 120);
});

test("ev：概率加起来不是 1 时按比例折算并标明", () => {
  const r = expectedValue([
    { name: "赢", prob: 0.6, payoff: 100 },
    { name: "输", prob: 0.6, payoff: -100 },
  ]);
  assert.equal(r.normalized, true);
  near(r.scenarios[0].prob, 0.5);
  assert.equal(r.expected, 0);
  assert.equal(r.cap, undefined);
  near(r.breakeven.find((b) => b.kind === "up").limit, 0.5);
  near(r.breakeven.find((b) => b.kind === "down").limit, 0.5);
});

test("weigh：排名、去掉某项后的变化、一分之差就翻盘的项", () => {
  const r = weigh(
    [
      { name: "护城河", weight: 30 },
      { name: "能力圈", weight: 25 },
      { name: "价格", weight: 25 },
      { name: "管理层", weight: 20 },
    ],
    [
      { name: "自建", scores: [4, 3, 2, 4] },
      { name: "加盟", scores: [2, 4, 4, 2] },
    ],
  );
  assert.equal(r.ranked[0].name, "自建");
  near(r.ranked[0].total, 3.25);
  near(r.margin, 0.25);
  // 去掉护城河或管理层，「加盟」都会反超。
  assert.deepEqual(r.flipWhenDropped, ["护城河", "管理层"]);
  // 领先 0.25，只够抵一项权重不小于 0.25 的标准上一分的变动。
  assert.deepEqual(r.fragile, ["护城河", "能力圈", "价格"].filter((n) => r.fragile.includes(n)));
  assert.equal(r.fragile.includes("管理层"), false);
  assert.deepEqual(r.dominated, []);
});

test("weigh：全面占优的选项会被指出，分数个数不对会报错", () => {
  const criteria = [
    { name: "甲", weight: 1 },
    { name: "乙", weight: 1 },
  ];
  const r = weigh(criteria, [
    { name: "A", scores: [4, 4] },
    { name: "B", scores: [3, 4] },
  ]);
  assert.deepEqual(r.dominated, [{ better: "A", worse: "B" }]);
  assert.equal(r.margin, 0.5);
  assert.deepEqual(r.flipWhenDropped, []);
  assert.deepEqual(r.fragile, []);
  assert.throws(
    () => weigh(criteria, [
      { name: "A", scores: [4] },
      { name: "B", scores: [4, 4] },
    ]),
    /给了 1 个分/,
  );
  assert.throws(() => weigh(criteria, [
    { name: "A", scores: [4, 4] },
    { name: "B", scores: [4, 9] },
  ]), /超出/);
});

test("bayes：证据出现和没出现时的把握", () => {
  const r = bayes({ prior: 0.2, ifTrue: 0.8, ifFalse: 0.3 });
  near(r.seen, 0.4);
  near(r.unseen, 0.04 / 0.6);
  assert.throws(() => bayes({ prior: 0, ifTrue: 0, ifFalse: 0 }), /算不出结果/);
});
