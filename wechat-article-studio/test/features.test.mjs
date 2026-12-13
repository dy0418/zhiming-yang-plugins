import assert from "node:assert/strict";
import test from "node:test";
import { detectBoosts, detectRisks, lengthBand, loadLibrary, matchFormulas } from "../skills/wechat-article-studio/scripts/lib/features.mjs";

const lib = loadLibrary();

test("爆款库能加载，要素和公式都编译成正则", () => {
  assert.ok(lib.boosts.length >= 10);
  assert.ok(lib.risks.length >= 5);
  assert.equal(lib.formulas.length, 15);
  for (const feature of lib.features) {
    assert.ok(feature.regexes.length > 0, feature.id);
    assert.ok(feature.regexes.every((regex) => regex instanceof RegExp), feature.id);
    assert.ok(feature.why.length > 0, feature.id);
  }
});

test("引用词表的风险项拿到了词表里的模式", () => {
  const absolute = lib.risks.find((feature) => feature.id === "absolute");
  assert.equal(absolute.lexicon, "absolute");
  assert.ok(absolute.regexes.length >= 3);
  assert.ok(absolute.regexes.some((regex) => regex.test("全网最好的课程")));
});

test("内置库写明了数据来源和日期", () => {
  assert.ok(lib.library.sources.length > 0);
  assert.ok(lib.library.sources.every((source) => source.url && source.date && source.facts.length));
  assert.match(lib.library.updated, /^\d{4}-\d{2}-\d{2}$/u);
  assert.ok(lib.library.about.includes("先验"));
});

test("识别数字、具体数量、身份、提问、反差、利害", () => {
  const ids = detectBoosts("为什么越努力的人，越不敢准时下班？", lib.features).map((boost) => boost.id);
  for (const id of ["question", "contrast"]) assert.ok(ids.includes(id), id);
  assert.ok(detectBoosts("为什么越加班越穷", lib.features).some((boost) => boost.id === "stakes"));
  assert.ok(detectBoosts("35岁的职场人最怕接到猎头电话", lib.features).some((boost) => boost.id === "identity"));
  assert.ok(detectBoosts("月薪5千和2万的人，差在哪", lib.features).some((boost) => boost.id === "metric"));
  assert.ok(detectBoosts("这5个真相没人明说", lib.features).some((boost) => boost.id === "suspense"));
  assert.ok(detectBoosts("千万别把同事当朋友", lib.features).some((boost) => boost.id === "warn"));
});

test("要素按权重从高到低排列，并带回命中的词", () => {
  const boosts = detectBoosts("被裁员那天，我才看懂公司的聊天群", lib.features);
  for (let i = 1; i < boosts.length; i += 1) assert.ok(boosts[i - 1].weight >= boosts[i].weight);
  assert.ok(boosts.every((boost) => typeof boost.word === "string" && boost.word.length > 0));
});

test("常见误报：最后、最近、第一次、最低工资不算绝对化用语", () => {
  for (const title of ["最后一次降价", "最近在忙什么", "第一次见面", "最低工资标准", "最好先问问自己"]) {
    assert.equal(detectRisks(title, lib.features).filter((risk) => risk.id === "absolute").length, 0, title);
  }
});

test("绝对化用语会被抓出来", () => {
  for (const title of ["全网最好的课程", "行业第一", "唯一的办法", "百分百有效", "国家级大师课"]) {
    assert.ok(detectRisks(title, lib.features).some((risk) => risk.id === "absolute"), title);
  }
});

test("标题党、诱导分享、感叹号堆叠、省略号结尾、无出处背书", () => {
  const riskOf = (title) => detectRisks(title, lib.features).map((risk) => risk.id);
  assert.ok(riskOf("震惊！快看这个方法").includes("clickbait"));
  assert.ok(riskOf("转发这条到朋友圈").includes("induce"));
  assert.ok(riskOf("太好了！！").includes("exclaim"));
  assert.ok(riskOf("结果竟然是……").includes("ellipsis"));
  assert.ok(riskOf("研究表明这样睡觉更健康").includes("unverifiable"));
  assert.ok(riskOf("根治失眠").includes("promise"));
});

test("风险项按严重程度排列", () => {
  const risks = detectRisks("震惊！不转不是中国人", lib.features);
  assert.equal(risks[0].id, "induce");
  assert.equal(risks[0].level, "block");
});

test("字数分档", () => {
  const config = lib.library.title.length;
  assert.equal(lengthBand(18, config).band, "ideal");
  assert.equal(lengthBand(18, config).points, 8);
  assert.equal(lengthBand(12, config).band, "ok");
  assert.equal(lengthBand(27, config).band, "ok");
  assert.equal(lengthBand(8, config).band, "short");
  assert.equal(lengthBand(31, config).band, "long");
  assert.equal(lengthBand(40, config).band, "over");
  assert.equal(lengthBand(3, config).band, "tiny");
  assert.equal(lengthBand(64, config).points, -10);
});

test("公式匹配给出名字", () => {
  const names = matchFormulas("为什么越努力的人，越容易辞职？", lib.formulas).map((formula) => formula.name);
  assert.ok(names.includes("提问"));
});

test("全部 15 个公式都能被自己的示例标题命中", () => {
  for (const formula of lib.formulas) {
    for (const example of formula.examples) {
      assert.ok(matchFormulas(example, lib.formulas).some((match) => match.id === formula.id), `${formula.id}：${example}`);
    }
  }
});
