// 估计模型的测试。期望值尽量手算，不从被测代码里抄。
import test from "node:test";
import assert from "node:assert/strict";
import {
  triangular, convolve, quantile, meanOf, normCdf, weighted, stdev, bandOf,
  scoreDistribution, assessCandidate, valueScore, decisionScore, scoreTargets, admitBands,
  DEFAULTS, GAMMA, GOAL_WEIGHTS, VALUE_DIMS, CLIMB, BALANCED, SAFE,
} from "../skills/kaoyan-baokao-advisor/scripts/lib/model.mjs";
import { near, near6 } from "./helpers.mjs";

const sum = (d) => d.reduce((a, b) => a + b, 0);

// 三年数据：加权（最近的 0.5、0.3、0.2）之后三个锚点都能手算
const X = {
  id: "x",
  years: [
    { year: 2024, line: 320, admitMin: 325, admitAvg: 350 },
    { year: 2025, line: 335, admitMin: 338, admitAvg: 361 },
    { year: 2026, line: 328, admitMin: 331, admitAvg: 356, admitted: 38, retest: 47, retestWeight: 0.3, recommended: 38, applicants: 610 },
  ],
  est: [323, 338, 345],
};

test("三角分布：质量为 1，峰在正常估分处，越界截断到满分", () => {
  const t = triangular(50, 62, 68, 100);
  assert.ok(near6(sum(t), 1));
  assert.equal(t.indexOf(Math.max(...t)), 62);
  assert.equal(t[49], 0);
  assert.equal(t[69], 0);
  const capped = triangular(90, 95, 120, 100); // 乐观分超过满分：截到 100
  assert.equal(capped.length, 101);
  assert.ok(near6(sum(capped), 1));
  assert.ok(capped[99] > 0 && capped[100] === 0); // 三角分布在两端密度为零，峰在 95
  assert.equal(capped.indexOf(Math.max(...capped)), 95);
});

test("三角分布的退化情形：三点相同是点质量，正常等于一端时是半个三角", () => {
  assert.equal(triangular(70, 70, 70, 100)[70], 1);
  const right = triangular(50, 50, 70, 100);
  assert.ok(right[50] > right[51] && right[51] > right[69] && right[70] === 0);
  assert.ok(near6(sum(right), 1));
  const left = triangular(50, 70, 70, 100);
  assert.ok(left[70] > left[69] && left[69] > left[51] && left[50] === 0);
});

test("卷积：质量守恒，均值相加", () => {
  const a = triangular(50, 62, 68, 100);
  const b = triangular(95, 110, 122, 150);
  const c = convolve(a, b);
  assert.ok(near6(sum(c), 1));
  assert.ok(near(meanOf(c), meanOf(a) + meanOf(b), 1e-9));
  assert.equal(c.length, a.length + b.length - 1);
});

test("正态分布函数与分位数", () => {
  assert.ok(near(normCdf(0), 0.5, 1e-9));
  assert.ok(near(normCdf(1.96), 0.975, 1e-4));
  assert.ok(near(normCdf(-1.96), 0.025, 1e-4));
  const d = new Float64Array(31);
  d[10] = 0.25;
  d[20] = 0.75;
  assert.equal(quantile(d, 0.2), 10);
  assert.equal(quantile(d, 0.25), 10); // 正好等于时就算达到
  assert.equal(quantile(d, 0.26), 20);
  assert.equal(quantile(d, 0.3), 20);
  assert.equal(quantile(d, 0.9), 20);
});

test("加权平均：最近的权重最高", () => {
  assert.ok(near(weighted([320, 335, 328]), 328.5, 1e-9)); // 0.2×320 + 0.3×335 + 0.5×328
  assert.ok(near(weighted([340, 352]), 347.2, 1e-9)); // 两个值：0.3 与 0.2 归一
  assert.equal(weighted([300]), 300);
  assert.ok(weighted([300, 340]) > weighted([340, 300])); // 后出现的更重要
  assert.ok(near(weighted([100, 200, 300, 400], [1, 1, 1]), 300)); // 只看最近三个
});

test("标准差与档位边界", () => {
  assert.equal(stdev([5]), 0);
  assert.equal(stdev([3, 3]), 0);
  assert.equal(stdev([2, 4]), 1);
  assert.equal(bandOf(0), CLIMB);
  assert.equal(bandOf(0.349), CLIMB);
  assert.equal(bandOf(0.35), BALANCED);
  assert.equal(bandOf(0.649), BALANCED);
  assert.equal(bandOf(0.65), SAFE);
  assert.equal(bandOf(1), SAFE);
});

test("定位：三个锚点和波动是手算出来的值", () => {
  const r = assessCandidate(X);
  assert.equal(r.status, "ok");
  assert.ok(near(r.anchors.line, 328.5, 1e-9));
  assert.ok(near(r.anchors.min, 331.9, 1e-9)); // 328.5 + (0.2×5 + 0.3×3 + 0.5×3)
  assert.ok(near(r.anchors.avg, 356.3, 1e-9)); // 331.9 + (0.2×25 + 0.3×23 + 0.5×25)
  assert.ok(near(r.anchors.sigma, Math.max(6, stdev([320, 335, 328])), 1e-12));
  assert.equal(r.anchors.lineLast, 328);
  assert.equal(r.anchors.lineMax, 335);
  assert.equal(r.anchors.lineMin, 320);
  assert.equal(r.confidence, "高");
  assert.equal(r.band, BALANCED);
});

test("把握的两个手算点：正好在预测复试线上，远高于、远低于锚点", () => {
  // 复试线 320、330、330 加权后正好是 328；没有复试信息时用默认的复试占比 0.4、复录比 1.2
  const Y = { id: "y", years: [{ year: 2024, line: 320 }, { year: 2025, line: 330 }, { year: 2026, line: 330 }] };
  const at = (s) => assessCandidate({ ...Y, est: [s, s, s] });
  const onLine = at(328);
  assert.ok(near(onLine.anchors.line, 328));
  // 贴线胜出率 = 1 − Φ(2 × 0.6 × (1 − 1/1.2) ÷ 0.4) = 1 − Φ(0.5)
  assert.ok(near(onLine.params.p0, 1 - normCdf(0.5), 1e-9));
  assert.ok(near(onLine.p.total, 0.5 * onLine.params.p0, 1e-9)); // 过线一半，胜出率就是贴线胜出率
  assert.ok(at(420).p.total > 0.999);
  assert.ok(at(250).p.total < 1e-5);
  // 缺录取分数时边缘分 = 328 + 6 = 334，稳妥分 = 334 + 20 = 354，波动取下限 6
  // 正好在边缘分上：过线概率 × 50%；正好在稳妥分上：过线概率 × 90%
  assert.ok(near(at(334).anchors.min, 334) && near(at(354).anchors.avg, 354));
  assert.ok(near(at(334).p.total, (1 - normCdf(-1)) * 0.5, 1e-9));
  assert.ok(near(at(354).p.total, (1 - normCdf(-26 / 6)) * 0.9, 1e-9));
});

test("把握随估分单调上升，两端给出的是区间", () => {
  let prev = -1;
  for (const shift of [0, 5, 10, 15, 20, 30, 40]) {
    const r = assessCandidate({ ...X, est: [300 + shift, 320 + shift, 335 + shift] });
    assert.ok(r.p.total > prev, `位移 ${shift}`);
    assert.ok(r.p.total >= 0 && r.p.total <= 1);
    assert.ok(r.p.high > r.p.low);
    prev = r.p.total;
  }
});

test("贴线进复试的胜出率：复试占比越高越大，差额比例越大越小", () => {
  const base = { id: "p", years: [{ year: 2026, line: 300, admitted: 20 }] };
  const p0Of = (last) => assessCandidate({ ...base, years: [{ ...base.years[0], ...last }] }).params.p0;
  assert.ok(near(p0Of({}), 1 - normCdf(0.5), 1e-9)); // 默认：复试 40%，复录比 1.2
  assert.ok(p0Of({ retestWeight: 0.1 }) < p0Of({ retestWeight: 0.5 })); // 复试占比越低，贴线越难翻盘
  assert.ok(p0Of({ retest: 40 }) < p0Of({ retest: 22 })); // 差额比例越大，要拉回的差距越大
  assert.equal(p0Of({ retestWeight: 0 }), DEFAULTS.p0Min); // 下限
  assert.ok(near(p0Of({ retest: 20 }), 0.5, 1e-9)); // 刚好等额复试：贴线的人也有一半机会
  assert.ok(p0Of({ retestWeight: 0.9, retest: 20 }) <= 0.5 + 1e-9); // 公式的最大值是 0.5
});

test("数据缺口各有提示，估计用保守的默认值，置信度是低", () => {
  const r = assessCandidate({ id: "y", years: [{ year: 2026, line: 300, admitted: 3 }], est: [310, 325, 340] });
  assert.equal(r.confidence, "低");
  assert.ok(near(r.anchors.line, 300));
  assert.ok(near(r.anchors.min, 306)); // 缺录取最低分：上浮 6
  assert.ok(near(r.anchors.avg, 326)); // 缺录取均分：再上浮 20
  assert.ok(near(r.anchors.sigma, DEFAULTS.sigmaFloor + DEFAULTS.sigmaData[1] + DEFAULTS.sigmaSmall5));
  for (const text of ["只录取 3 人", "没有录取最低分", "没有录取均分", "只有 1 年复试线", "没有复试人数", "没有报考人数"]) assert.ok(r.quality.some((q) => q.includes(text)), text);
  const full = assessCandidate(X);
  assert.deepEqual(full.quality, []);
  assert.equal(full.confidence, "高");
});

test("名额少、年份少、今年计划变动，都会让复试线的波动变大", () => {
  const base = { years: [{ year: 2024, line: 300, admitted: 40 }, { year: 2025, line: 302, admitted: 40 }, { year: 2026, line: 301, admitted: 40 }], est: [300, 320, 340] };
  const sigmaOf = (c) => assessCandidate({ ...base, ...c }).anchors.sigma;
  const normal = sigmaOf({});
  assert.equal(normal, DEFAULTS.sigmaFloor);
  assert.ok(sigmaOf({ years: base.years.slice(1) }) > normal);
  assert.ok(sigmaOf({ years: base.years.map((y) => ({ ...y, admitted: 10 })) }) > normal);
  assert.ok(sigmaOf({ years: base.years.map((y) => ({ ...y, admitted: 8 })) }) > normal);
  assert.ok(sigmaOf({ years: base.years.map((y) => ({ ...y, admitted: 4 })) }) > sigmaOf({ years: base.years.map((y) => ({ ...y, admitted: 8 })) }));
  assert.ok(sigmaOf({ thisYear: { plan: 20 } }) > normal);
  assert.equal(sigmaOf({ thisYear: { plan: 36 } }), normal); // 减少 10%：不追加
  const cut = assessCandidate({ ...base, thisYear: { plan: 20 } });
  assert.ok(cut.quality.some((q) => q.includes("减少 50%")));
});

test("没有带复试线的年份、估分不合法时，返回无法测算和原因", () => {
  assert.equal(assessCandidate({ id: "n", years: [] }).status, "no-data");
  assert.equal(assessCandidate({ id: "n", years: [{ year: 2026 }] }).status, "no-data");
  const bad = assessCandidate({ school: "青屿大学", years: X.years, est: [340, 320, 300] });
  assert.equal(bad.status, "bad-score");
  assert.match(bad.reason, /青屿大学/);
  assert.match(bad.reason, /保守 ≤ 正常 ≤ 乐观/);
  const over = assessCandidate({ id: "over", years: X.years, subjects: [{ name: "英语", full: 100, est: [90, 95, 120] }, { name: "数学", full: 150, est: [100, 110, 120] }] });
  assert.equal(over.status, "bad-score");
  assert.match(over.reason, /满分 100/);
});

test("只有一年数据，即使这一年数据齐全，置信度也是低；两年是中", () => {
  const one = assessCandidate({ id: "one", years: [{ year: 2026, line: 300, admitted: 30, admitMin: 304, admitAvg: 336, retest: 38 }], est: [300, 320, 335] });
  assert.equal(one.confidence, "低");
  assert.equal(one.quality.filter((q) => q.includes("只有 1 年")).length, 1);
  const two = assessCandidate({ id: "two", years: [{ year: 2025, line: 298, admitted: 30, admitMin: 302, admitAvg: 334 }, { year: 2026, line: 300, admitted: 30, admitMin: 304, admitAvg: 336 }], est: [300, 320, 335] });
  assert.equal(two.confidence, "中");
});

test("录取最低分低于复试线：边缘分只比复试线高 1 分，并给出提示", () => {
  const r = assessCandidate({ id: "neg", years: [{ year: 2025, line: 300, admitMin: 292, admitAvg: 322 }, { year: 2026, line: 304, admitMin: 298, admitAvg: 336 }], est: [300, 318, 330] });
  assert.ok(near(r.anchors.line, 302.4));
  assert.equal(r.anchors.cushion, 0);
  assert.ok(near(r.anchors.min, 303.4));
  assert.ok(r.quality.some((q) => q.includes("录取最低分低于复试线")));
  // 平均分高出最低分的幅度照常使用：(30 + 38) 的加权
  assert.ok(near(r.anchors.spread, 0.4 * 30 + 0.6 * 38));
});

test("只有输入不合法才转成「无法测算」，程序错误照常抛出", () => {
  const bad = assessCandidate({ id: "bad", years: X.years, est: [340, 320, 300] });
  assert.equal(bad.status, "bad-score");
  assert.match(bad.reason, /保守 ≤ 正常 ≤ 乐观/);
  // 读取估分时出了程序错误：不能被当成「估分不合法」吞掉
  const broken = { id: "broken", years: X.years, subjects: [{ name: "英语", full: 100, get est() { throw new TypeError("boom"); } }, { name: "数学", full: 150, est: [90, 110, 130] }] };
  assert.throws(() => assessCandidate(broken), /boom/);
});

test("没给估分：只出锚点，不出把握", () => {
  const r = assessCandidate({ id: "n", years: X.years }, {});
  assert.equal(r.status, "ok");
  assert.equal(r.score, null);
  assert.equal(r.p, null);
  assert.equal(r.band, null);
  assert.equal(r.need, null);
  assert.ok(r.quality.some((q) => q.includes("没有给估分")));
  assert.ok(r.anchors.line > 0);
});

test("分科估分：正常估分是各科正常之和，保守和乐观是总分分布的分位", () => {
  const subjects = [
    { name: "政治", full: 100, est: [55, 62, 68] },
    { name: "英语", full: 100, est: [48, 58, 65] },
    { name: "数学", full: 150, est: [95, 110, 122] },
    { name: "专业课", full: 150, est: [100, 115, 128] },
  ];
  const d = scoreDistribution({ id: "s", subjects });
  assert.equal(d.bySubject, true);
  assert.equal(d.exp, 62 + 58 + 110 + 115);
  assert.ok(d.low < d.exp && d.exp < d.high);
  assert.ok(near6(sum(d.dist), 1));
  assert.ok(d.low > 298 && d.high < 383); // 各科三点直接相加（298、383）比总分分布的分位宽得多
  assert.equal(scoreDistribution({ id: "t", est: [310, 330, 345] }).bySubject, false);
  assert.equal(scoreDistribution({ id: "t" }), null);
  assert.equal(scoreDistribution({ id: "t", subjects: [{ name: "只有一科", full: 100, est: [1, 2, 3] }] }, { est: [300, 320, 340] }).exp, 320);
});

test("关键分：一半把握的分数不低于预测复试线，不高于稳妥把握的分数", () => {
  const r = assessCandidate(X);
  assert.ok(r.need.half > r.anchors.line);
  assert.ok(r.need.half <= r.need.safe);
});

test("历年数据表：报录比、复录比、推免占比、国家线自动补上，乱序输入排好", () => {
  const r = assessCandidate(X, {}, { lineOf: (y) => (y.year === 2026 ? 264 : null) });
  const last = r.years[2];
  assert.ok(near(last.ratio, 610 / 38, 1e-12));
  assert.ok(near(last.retestRatio, 47 / 38, 1e-12));
  assert.equal(last.recommendedShare, 0.5);
  assert.equal(last.national, 264);
  assert.equal(last.lineGap, 328 - 264);
  assert.equal(r.years[0].national, null);
  assert.equal(r.years[0].lineGap, null);
  assert.equal(r.years[0].cushion, 5);
  assert.deepEqual(r.years.map((y) => y.year), [2024, 2025, 2026]);
  const shuffled = assessCandidate({ ...X, years: [...X.years].reverse() }, {}, { lineOf: (y) => (y.year === 2026 ? 264 : null) });
  assert.deepEqual(shuffled.years.map((y) => y.year), [2024, 2025, 2026]);
  assert.equal(shuffled.p.total, r.p.total);
  assert.equal(shuffled.years[2].national, 264);
});

test("价值评分：按读研目的加权，缺的维度不计入并标出", () => {
  const v = { discipline: 2, platform: 2, location: 5, funding: 5, fit: 2 };
  assert.equal(valueScore(v).score, 64);
  assert.equal(valueScore(v, "就业").score, 68);
  assert.equal(valueScore(v, "读博").score, 57);
  const strong = { discipline: 5, platform: 3, location: 1, funding: 3, fit: 3 };
  assert.ok(valueScore(strong, "读博").score > valueScore(strong, "就业").score);
  assert.ok(valueScore({ discipline: 1, platform: 3, location: 5, funding: 3, fit: 3 }, "读博").score < valueScore({ discipline: 1, platform: 3, location: 5, funding: 3, fit: 3 }, "就业").score);
  const missing = valueScore({ discipline: 5, fit: 1 }, "读博");
  assert.equal(missing.score, 66);
  assert.equal(missing.partial, true);
  assert.deepEqual([...missing.missing].sort(), ["funding", "location", "platform"]);
  assert.equal(valueScore({ discipline: 9, platform: 0 }, "就业"), null); // 打分超出 1 到 5 的维度不算，全不算就是空
  assert.equal(valueScore(null), null);
  assert.equal(valueScore({}, "就业"), null);
  assert.equal(valueScore("abc"), null);
  assert.equal(valueScore({ discipline: 5 }).partial, true);
  for (const key of Object.keys(GOAL_WEIGHTS)) assert.deepEqual(Object.keys(GOAL_WEIGHTS[key]).sort(), VALUE_DIMS.map((d) => d[0]).sort());
});

test("参考分：稳健偏好更看重把握，进取偏好更看重价值", () => {
  assert.ok(decisionScore(80, 0.4, "稳健") < decisionScore(80, 0.4, "均衡"));
  assert.ok(decisionScore(80, 0.4, "均衡") < decisionScore(80, 0.4, "进取"));
  assert.equal(decisionScore(80, 1, "稳健"), 80);
  assert.equal(decisionScore(80, 0.5, "没说"), decisionScore(80, 0.5, "均衡"));
  assert.equal(decisionScore(null, 0.5, "均衡"), null);
  assert.equal(decisionScore(80, null, "均衡"), null);
  // 价值高、把握中 对 价值中、把握高：稳健选后者，进取选前者
  const a = { value: 100, p: 0.75 };
  const b = { value: 80, p: 0.95 };
  assert.ok(decisionScore(a.value, a.p, "稳健") < decisionScore(b.value, b.p, "稳健"));
  assert.ok(decisionScore(a.value, a.p, "进取") > decisionScore(b.value, b.p, "进取"));
});

test("目标分数拆解：按估分比例分配，抬到单科线以上，总数对得上", () => {
  const c = {
    id: "t",
    subjects: [
      { name: "政治", full: 100, est: [50, 60, 70] },
      { name: "英语", full: 100, est: [30, 40, 50] },
      { name: "数学", full: 150, est: [90, 110, 130] },
      { name: "专业课", full: 150, est: [90, 110, 130] },
    ],
  };
  const t = scoreTargets(c, { line: 250, avg: 300 }, { total: 264, sub100: 35, subOver100: 53 });
  assert.equal(t.floorTotal, 264);
  assert.equal(t.passTotal, 264);
  assert.deepEqual(t.rows.map((r) => r.need), [35, 35, 53, 53]); // 满分 100 的看 35，满分 150 的看 53
  assert.ok(t.rows[1].pass >= 35 && t.rows[1].pass < t.rows[2].pass); // 英语按比例只分到 26 分左右，要抬到单科线
  assert.equal(t.passTotal, t.rows.reduce((a, r) => a + r.pass, 0));
  assert.equal(t.safeTotal, t.rows.reduce((a, r) => a + r.safe, 0));
  for (const r of t.rows) {
    assert.ok(r.pass <= r.full && r.safe <= r.full);
    assert.ok(r.pass >= r.need && r.safe >= r.need);
    assert.equal(r.gap, r.safe - r.est);
  }
  assert.equal(t.safeTotal, 300);
  const floor = scoreTargets(c, { line: 100, avg: 120 }, { total: 0, sub100: 30, subOver100: 45 });
  assert.equal(floor.passTotal, 30 + 30 + 45 + 45); // 目标低于单科线之和，只能到单科线之和
  const high = scoreTargets(c, { line: 480, avg: 560 }, null);
  assert.equal(high.safeTotal, 500); // 目标高于满分之和，封顶
  assert.equal(scoreTargets({ id: "x", subjects: [{ name: "只有一科", full: 100, est: [1, 2, 3] }] }, { line: 1, avg: 2 }, null), null);
  assert.equal(scoreTargets({ id: "x" }, { line: 1, avg: 2 }, null), null);
});

test("分段录取率：分段计数、自上而下的累计、写法的识别", () => {
  const rows = [
    { score: 368, admitted: "是" }, { score: 361, admitted: true }, { score: 355, admitted: "1" }, { score: 349, admitted: "否" }, { score: 342, admitted: "录取" },
    { score: 338, admitted: 0 }, { score: 331, admitted: "no" }, { score: 327, admitted: "y" }, { score: 322, admitted: "false" }, { score: 318, admitted: "待定" },
  ];
  const r = admitBands(rows, 10);
  assert.equal(r.total, 10);
  assert.equal(r.admittedTotal, 5);
  assert.equal(r.unknown, 1);
  assert.equal(r.min, 318);
  assert.equal(r.max, 368);
  assert.deepEqual(
    r.bands.map((b) => [b.from, b.to, b.n, b.admitted, b.aboveN, b.aboveAdmitted]),
    [[360, 369, 2, 2, 2, 2], [350, 359, 1, 1, 3, 3], [340, 349, 2, 1, 5, 4], [330, 339, 2, 0, 7, 4], [320, 329, 2, 1, 9, 5], [310, 319, 1, 0, 10, 5]]
  );
  const five = admitBands(rows, 5);
  assert.equal(five.bands.length, 10);
  assert.ok(five.bands.every((b) => b.n === 1));
  assert.equal(admitBands([], 10), null);
  assert.equal(admitBands(null, 10), null);
  const clean = admitBands([{ score: "abc" }, { score: -5 }, { score: 300, admitted: 1 }], 10);
  assert.equal(clean.total, 1);
  assert.equal(clean.admittedTotal, 1);
});
