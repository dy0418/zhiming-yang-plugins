import assert from "node:assert/strict";
import test from "node:test";
import { loadLibrary } from "../skills/wechat-article-studio/scripts/lib/features.mjs";
import { MIN_ADJUST_N, prepareContext, readTitles, renderTitlesMarkdown, scoreOne, scoreTitles } from "../skills/wechat-article-studio/scripts/lib/score.mjs";
import { syntheticCorpus } from "./helpers.mjs";

const lib = loadLibrary();

function contextFor(rows) {
  const prepared = prepareContext(rows, { boosts: lib.boosts });
  return { library: lib.library, features: lib.features, boosts: lib.boosts, formulas: lib.formulas, lifts: prepared.lifts, shrink: prepared.shrink, prepared };
}

const GOOD = "真正拉开差距的，是下班后的2小时";
const PLAIN = "关于时间管理的一些思考";
const CLICKBAIT = "震惊！全网都在转的时间管理方法，不转不是中国人！";

test("好标题排在平庸标题前面，标题党垫底", () => {
  const { items } = scoreTitles([PLAIN, CLICKBAIT, GOOD], contextFor([]));
  const byTitle = Object.fromEntries(items.map((item) => [item.title, item]));
  assert.ok(byTitle[GOOD].score > byTitle[PLAIN].score);
  assert.equal(byTitle[GOOD].rank, 1);
  assert.equal(byTitle[CLICKBAIT].rank, 3);
  assert.equal(byTitle[CLICKBAIT].worstRisk, "block");
  assert.equal(byTitle[GOOD].worstRisk, null);
});

test("分数在 0—100 之间，等级和分数对得上", () => {
  const { items } = scoreTitles([GOOD, PLAIN, CLICKBAIT, "震惊！震惊！不转不是中国人！转发抽奖！！"], contextFor([]));
  for (const item of items) {
    assert.ok(item.score >= 0 && item.score <= 100, item.title);
    assert.ok(item.adjusted >= 0 && item.adjusted <= 100, item.title);
    const expected = item.adjusted >= 75 ? "A" : item.adjusted >= 65 ? "B" : item.adjusted >= 50 ? "C" : "D";
    assert.equal(item.grade, expected, item.title);
  }
  assert.ok(items[items.length - 1].score <= 30);
});

test("每个标题都带解释：要素、字数分档、像哪种公式", () => {
  const [item] = scoreTitles([GOOD], contextFor([])).items;
  assert.equal(item.length, 16);
  assert.equal(item.band, "ideal");
  assert.ok(item.boosts.some((boost) => boost.id === "num"));
  assert.ok(item.boosts.some((boost) => boost.id === "reveal"));
  assert.ok(item.formulas.some((formula) => formula.id === "viewpoint"));
});

test("重复标题只保留一条，空标题被丢弃", () => {
  const result = scoreTitles([GOOD, ` ${GOOD} `, "   ", "1. 「关于时间管理的一些思考」", "关于时间管理的一些思考"], contextFor([]));
  assert.equal(result.duplicates, 2);
  assert.equal(result.items.length, 2);
  assert.equal(result.items.find((item) => item.title.startsWith("关于")).title, "关于时间管理的一些思考");
});

test("没有样本时不出画像，也不做数据校正", () => {
  const ctx = contextFor([]);
  assert.equal(ctx.prepared.profile, null);
  assert.equal(ctx.prepared.adjustment.enabled, false);
  assert.match(ctx.prepared.adjustment.reason, /不满/u);
  assert.equal(scoreOne(GOOD, ctx).delta, 0);
});

test("爆款不满 20 条时只出画像", () => {
  const ctx = contextFor(syntheticCorpus({ viral: 12, sub: 30 }));
  assert.ok(ctx.prepared.profile);
  assert.equal(ctx.prepared.profile.n, 12);
  assert.equal(ctx.prepared.adjustment.enabled, false);
  assert.ok(ctx.prepared.profile.features.every((feature, index, all) => index === 0 || all[index - 1].n >= feature.n));
});

test("爆款和非爆款各满 20 条时启用数据校正", () => {
  const ctx = contextFor(syntheticCorpus({ viral: 24, sub: 24 }));
  assert.equal(ctx.prepared.adjustment.enabled, true);
  assert.equal(ctx.prepared.adjustment.nViral, MIN_ADJUST_N + 4);
  assert.ok(ctx.prepared.adjustment.shrink > 0 && ctx.prepared.adjustment.shrink <= 1);
  const withNumber = scoreOne("下班后的2小时，我用这3招多读书", ctx);
  const plain = scoreOne("关于团队协作的一些体会", ctx);
  assert.ok(withNumber.delta > 0, `delta ${withNumber.delta}`);
  assert.equal(plain.delta, 0);
  assert.ok(withNumber.drivers.some((driver) => driver.id === "num"));
});

test("数据校正后的分数仍然在 0—100 之间", () => {
  const ctx = contextFor(syntheticCorpus({ viral: 40, sub: 40 }));
  for (const item of scoreTitles([GOOD, PLAIN, CLICKBAIT, "千万别把加班当成努力"], ctx).items) {
    assert.ok(item.adjusted >= 0 && item.adjusted <= 100, item.title);
    assert.equal(item.adjusted, Math.min(100, Math.max(0, item.score + item.delta)));
  }
});

test("readTitles 读取 txt 和 json，坏 JSON 报错", () => {
  const read = () => "1. 甲\n\n- 乙\n# 标题\n\n---\n| 丙 | 丁 |\n";
  assert.deepEqual(readTitles("a.txt", read).titles, ["1. 甲", "- 乙", "丙"]);
  assert.deepEqual(readTitles("a.json", () => '{"titles":["甲","乙"]}').titles, ["甲", "乙"]);
  assert.deepEqual(readTitles("a.json", () => '[{"title":"甲","note":"x"},"乙"]').titles, ["甲", "乙"]);
  assert.match(readTitles("a.json", () => "{oops").error, /不是合法 JSON/u);
  assert.match(readTitles("a.json", () => '{"other":[]}').error, /没有标题数组/u);
});

test("renderTitlesMarkdown 写明数据来源并画出排名表", () => {
  const ctx = contextFor([]);
  const { items } = scoreTitles([GOOD, PLAIN], ctx);
  const markdown = renderTitlesMarkdown({ note: "说明文字", titles: items, corpus: { exists: false, adjustment: { enabled: false, reason: "没有样本" } } }, { topic: "下班后" });
  assert.match(markdown, /# 标题评分｜下班后/u);
  assert.match(markdown, /样本库还是空的/u);
  assert.match(markdown, /数据校正：未启用，没有样本/u);
  assert.match(markdown, /\| 1 \| 真正拉开差距的/u);
  assert.ok(markdown.indexOf("| 1 |") < markdown.indexOf("| 2 |"));
});

test("renderTitlesMarkdown 在有画像时写出样本量和长度分布", () => {
  const ctx = contextFor(syntheticCorpus({ viral: 12, sub: 0 }));
  const { items } = scoreTitles([GOOD], ctx);
  const markdown = renderTitlesMarkdown({ note: "说明", titles: items, corpus: { exists: true, category: "职场", profile: ctx.prepared.profile, adjustment: ctx.prepared.adjustment } });
  assert.match(markdown, /10w\+ 爆款 12 条/u);
  assert.match(markdown, /类目「职场」/u);
  assert.match(markdown, /中位 \d+ 字/u);
});
