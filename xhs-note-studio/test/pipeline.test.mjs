// 自动选题与发布历史的回归测试。在插件目录下运行：
//   node --test "test/*.test.mjs"
// 全程不联网：榜单解析用 test/fixtures/topics 里的离线样本，逻辑用例用手写的小样本。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "../skills/xhs-note/scripts/lib/pipeline-core.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const SCRIPTS = join(ROOT, "skills", "xhs-note", "scripts");
const FIXTURES = join(here, "fixtures", "topics");
// 样本是 2026-12-14 下午抓的，把“现在”固定在这个时间之后，资讯才算新鲜
const NOW = Date.parse("2026-12-14T16:00:00Z");
const pl = core.loadLexicon();
const fx = (id) => readFileSync(join(FIXTURES, id + ".txt"), "utf8");
const temps = [];
after(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
function tmp() {
  const dir = mkdtempSync(join(tmpdir(), "xhs-pipeline-test-"));
  temps.push(dir);
  return dir;
}
/** 手写一个条目。默认来自热度榜第一名、热度 1、中性、没有领域。 */
function mk(title, o = {}) {
  return {
    title, raw: title, desc: o.desc || "", url: "",
    sourceId: o.sourceId || "baidu", sourceName: o.sourceName || "测试榜",
    sourceKind: o.sourceKind || "rank", rank: o.rank || 1, heat: o.heat ?? 1, heatText: o.heatText || "",
    domains: o.domains || [], tone: o.tone || "neutral", hits: o.hits || {}, toneWord: o.toneWord || "",
  };
}
const oneEach = (items, opts) => core.selectCandidates(items.map((it) => [it]), pl, opts).list;
const clustered = (items, opts) => core.selectCandidates(core.clusterItems(items, pl), pl, opts).list;

function run(args, env = {}) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, "pipeline.mjs"), ...args], {
    encoding: "utf8", timeout: 90000, cwd: ROOT,
    env: { ...process.env, CLAUDE_PROJECT_DIR: tmp(), ...env },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

// ------------------------------------------------------------ 文本

test("normalizeTitle 去掉话题符号、问答前缀、全文尾巴和首尾成对引号", () => {
  assert.equal(core.normalizeTitle("#如何评价 DeepSeek V4.1？#"), "DeepSeek V4.1");
  assert.equal(core.normalizeTitle("如何看一个话题…全文"), "如何看一个话题");
  assert.equal(core.normalizeTitle("“DeepSeek想要变成人了”"), "DeepSeek想要变成人了");
  // 引号在中间、只去掉收尾的那一个会变成孤引号，所以这种不动
  assert.equal(core.normalizeTitle("东北第一城 又迎“榜一大哥”"), "东北第一城 又迎“榜一大哥”");
  assert.equal(core.normalizeTitle("<b>新品&amp;发布</b>"), "新品&发布");
  assert.equal(core.normalizeTitle("A\u200BI\u00A0手机"), "AI 手机");
  assert.equal(core.normalizeTitle("   "), "");
});

test("decodeEntities 处理数字实体和常用命名实体", () => {
  assert.equal(core.decodeEntities("&#20013;&#x6587;&nbsp;&amp;&hellip;&copy;"), "中文 &…\u00a9");
  assert.equal(core.decodeEntities("&unknown;"), "&unknown;");
});

test("formatCount 按万和亿缩写，亿保留两位小数", () => {
  assert.equal(core.formatCount(7904798), "790.5万");
  assert.equal(core.formatCount(2750208), "275万");
  assert.equal(core.formatCount(395300000), "3.95亿");
  assert.equal(core.formatCount(999), "999");
  assert.equal(core.formatCount("x"), "");
});

test("isDigest 认出拼在一起的摘要标题", () => {
  assert.equal(core.isDigest("8点1氪丨OpenAI据悉计划最早于2027年初IPO；奥迪A6L跌至26万"), true);
  assert.equal(core.isDigest("派早报：民航局将充电宝 3C 要求扩大"), true);
  assert.equal(core.isDigest("小米发布新机，售价 3999 元起"), false);
});

test("dice 衡量两个标题的相邻字对重合度", () => {
  assert.equal(core.dice(core.bigrams("小米SU7交付"), core.bigrams("小米SU7交付")), 1);
  assert.equal(core.dice(core.bigrams("手机"), core.bigrams("汽车")), 0);
  const d = core.dice(core.bigrams("新车上市"), core.bigrams("新车发布"));
  assert.ok(d > 0.2 && d < 0.8, "部分重合应落在 0 和 1 之间，实际 " + d);
});

// ------------------------------------------------------------ 词典

test("ASCII 关键词不区分大小写，且前后不能紧贴字母数字", () => {
  const ai = core.compileKeywords(["AI"])[0].re;
  assert.equal(ai.test("daily"), false);
  assert.equal(ai.test("AIGC"), false);
  assert.equal(ai.test("AI 生成视频"), true);
  assert.equal(ai.test("AI视频"), true);
  const l2 = core.compileKeywords(["L2"])[0].re;
  assert.equal(l2.test("L20 芯片"), false);
  assert.equal(l2.test("L2级辅助驾驶"), true);
  assert.equal(core.compileKeywords(["GPT"])[0].re.test("gpt-6.3"), true);
});

test("classify：负面优先于时政，时政优先于正面", () => {
  assert.deepEqual(core.classify(pl, "如何评价 Deepseek V4.1-Flash-1214").domains, ["ai"]);
  assert.equal(core.classify(pl, "小米SU7碰撞后起火，发布会被叫停").tone, "negative");
  // 负面和时政同时出现时，按负面算
  assert.equal(core.classify(pl, "习近平对甘肃会宁地震作出重要指示").tone, "negative");
  assert.equal(core.classify(pl, "习近平将出席G20峰会，达成多项合作").tone, "political");
  const pos = core.classify(pl, "小米新机发布");
  assert.equal(pos.tone, "positive");
  assert.ok(pos.domains.includes("tech"));
  assert.equal(core.classify(pl, "某地天气晴朗").tone, "neutral");
  // 灾情报道里的“第一夜”不是正面消息
  assert.equal(core.classify(pl, "会宁震后第一夜").tone, "negative");
  assert.equal(core.classify(pl, "GPT-6.3 第一次线下活动举行").tone, "neutral");
});

test("classify：领域只看标题，倾向会看摘要", () => {
  const a = core.classify(pl, "某公司宣布新突破", "银行基金美元");
  assert.deepEqual(a.domains, []);
  assert.equal(a.tone, "positive");
  assert.equal(core.classify(pl, "新机发布", "涉及一起诈骗").tone, "negative");
});

test("classify：王者荣耀不算荣耀手机，黄仁勋算 AI", () => {
  const a = core.classify(pl, "20min做出网页版王者荣耀，GPT-6.3藏不住了");
  assert.ok(a.domains.includes("ai") && a.domains.includes("internet"));
  assert.ok(!a.domains.includes("tech"), "不应因“荣耀”二字算作科技");
  assert.ok(core.classify(pl, "黄仁勋年薪只剩 1 美元").domains.includes("ai"));
});

test("词典里没有单字的负面词，避免“方案”“误区”被误杀", () => {
  const lex = pl.raw;
  // 负面词全部是两个字符以上；时政词只保留“党”一个单字
  assert.deepEqual(lex.negative.filter((k) => [...k].length === 1), []);
  assert.deepEqual(lex.political.filter((k) => [...k].length === 1), ["党"]);
  assert.equal(core.classify(pl, "AI 方案与常见误区盘点").tone, "positive");
});

// ------------------------------------------------------------ 榜单解析

test("parseBaidu 读出百度热搜的词条、热度和链接", () => {
  const items = core.parseBaidu(fx("baidu"));
  assert.equal(items.length, 16);
  assert.equal(items[0].title, "习近平对甘肃会宁地震作出重要指示");
  assert.equal(items[0].heat, 7904798);
  assert.equal(items[0].heatText, "790.5万");
  assert.match(items[0].url, /^https:\/\/www\.baidu\.com\/s\?wd=/);
});

test("百度电视剧榜把类型和演员放进简介", () => {
  const items = core.parseBaidu(fx("baidu-tv"));
  assert.equal(items[0].title, "九门");
  assert.match(items[0].desc, /陈伟霆/);
});

test("页面结构变了要报错，不能悄悄返回空", () => {
  assert.throws(() => core.parseBaidu("<html>别的内容</html>"), /页面结构变了/);
  assert.throws(() => core.parseDouyin("{}"), /接口结构变了/);
  assert.throws(() => core.parseZhihu('{"data":{}}'), /接口结构变了/);
  assert.throws(() => core.parseKr36('{"data":{}}'), /接口结构变了/);
  assert.throws(() => core.parseDoubanTv("{}"), /接口结构变了/);
});

test("抖音、知乎、头条、B站、36氪、豆瓣的解析", () => {
  const dy = core.parseDouyin(fx("douyin"));
  assert.equal(dy.length, 16);
  assert.equal(dy[0].title, "武汉今晚将迎大到暴雪");
  assert.equal(dy[0].heatText, "1187.3万");
  const zh = core.parseZhihu(fx("zhihu"));
  assert.equal(zh.length, 12);
  assert.equal(zh[1].title, "如何评价 Deepseek V4.1-Flash-1214？");
  assert.equal(zh[1].heatText, "1962 万");
  const tt = core.parseToutiao(fx("toutiao"));
  assert.equal(tt.length, 14);
  assert.equal(tt[0].title, "财政部：明年适当提高养老金");
  assert.equal(tt[0].heatText, "6762.1万");
  const bl = core.parseBilibili(fx("bili"));
  assert.equal(bl.length, 12);
  assert.match(bl[0].url, /^https:\/\/www\.bilibili\.com\/video\//);
  assert.equal(bl[0].heatText, "275万播放");
  const kr = core.parseKr36(fx("kr36"));
  assert.equal(kr.length, 14);
  assert.match(kr[0].title, /^8点1氪/);
  const db = core.parseDoubanTv(fx("douban-tv"));
  assert.equal(db.length, 8);
  assert.equal(db[0].heatText, "6.5分");
});

test("东方财富和 RSS 的解析，发布时间要能读出来", () => {
  const em = core.parseEastmoney(fx("eastmoney"));
  assert.equal(em.length, 8);
  assert.equal(em[0].publishedAt, new Date(2026, 11, 14, 22, 49, 30).getTime());
  const it = core.parseRss(fx("ithome"));
  assert.equal(it.length, 10);
  assert.equal(it[0].title, "领英调查：近三分之一美国人遇到过求职诈骗，近半数受害者选择沉默");
  assert.equal(it[0].publishedAt, Date.parse("Mon, 14 Dec 2026 14:53:50 GMT"));
  assert.equal(core.parseRss(fx("qbitai"))[0].title, "2026年度AI十大趋势发布｜量子位智库");
  assert.equal(core.parseRss("<rss></rss>").length, 0);
});

// ------------------------------------------------------------ 热度折算

test("rankWeight 第一名是 1，最后一名约 0.15", () => {
  assert.equal(core.rankWeight(0, 50), 1);
  assert.ok(Math.abs(core.rankWeight(49, 50) - 0.15) < 1e-9);
  assert.equal(core.rankWeight(0, 1), 1);
});

test("recencyWeight 六小时内最高，超过两天丢弃", () => {
  const h = 36e5;
  assert.equal(core.recencyWeight(1 * h), 0.6);
  assert.equal(core.recencyWeight(10 * h), 0.35);
  assert.equal(core.recencyWeight(30 * h), 0.15);
  assert.equal(core.recencyWeight(72 * h), 0);
  assert.equal(core.recencyWeight(NaN), 0.15);
});

test("buildItems 给条目标上领域和倾向，丢掉过期资讯和摘要标题", () => {
  const latest = { id: "t", name: "测试资讯", kind: "latest", weight: 1, hints: ["tech"] };
  const raw = [
    { title: "小米新机发布", publishedAt: NOW - 2 * 36e5 },
    { title: "三天前的旧闻", publishedAt: NOW - 72 * 36e5 },
    { title: "8点1氪丨新机发布；汽车上市；手机开售", publishedAt: NOW - 36e5 },
  ];
  const items = core.buildItems(latest, raw, pl, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "小米新机发布");
  assert.deepEqual(items[0].domains, ["tech"]);
  assert.equal(items[0].tone, "positive");
  assert.equal(items[0].rank, 1);
  assert.ok(Math.abs(items[0].heat - 0.6) < 1e-9);
  const rank = { id: "r", name: "测试榜", kind: "rank", weight: 1, hints: [] };
  const two = core.buildItems(rank, [{ title: "A" }, { title: "B" }], pl, NOW);
  assert.equal(two[1].rank, 2);
  assert.ok(Math.abs(two[1].heat - 0.15) < 1e-9);
});

// ------------------------------------------------------------ 聚类

test("同一个话题跨平台会被并成一组", () => {
  const items = [
    mk("Deepseek V4.1-Flash-1214", { sourceId: "zhihu", rank: 2 }),
    mk("DeepSeek V4.1 Flash 正式发布", { sourceId: "baidu", rank: 6 }),
    mk("GPT6.3复原圆明园", { sourceId: "toutiao" }),
    mk("GPT6.3 复原圆明园，网友直呼震撼", { sourceId: "douyin" }),
  ];
  assert.equal(core.clusterItems(items, pl).length, 2);
});

test("同一个品牌的不同新闻不会被并成一组", () => {
  const items = [mk("小米SU7交付破万"), mk("小米新机发布"), mk("华为发布新平板")];
  assert.equal(core.clusterItems(items, pl).length, 3);
});

test("作品级关键词一个就够，普通英文词要两个以上且至少一条来自热度榜", () => {
  const latest = (title) => mk(title, { sourceKind: "latest", sourceId: "ithome" });
  const hot = (title) => mk(title, { sourceId: "bili" });
  assert.equal(core.clusterItems([hot("《原神》角色预告"), latest("原神新版本上线")], pl).length, 1);
  // 两句的相邻字对重合度低于 0.6，只靠共有的 redmi、k90 两个词
  assert.equal(core.clusterItems([hot("Redmi K90 首销"), latest("首销现场排起长队，Redmi K90 一机难求")], pl).length, 1);
  assert.equal(core.clusterItems([latest("Redmi K90 首销"), latest("首销现场排起长队，Redmi K90 一机难求")], pl).length, 2);
});

test("停用词和年份不算共有词", () => {
  const t = core.titleTokens("2026 新 App 上线 Pro Max with AI", pl);
  assert.deepEqual([...t], []);
  assert.deepEqual([...core.titleTokens("DeepSeek V4.1-Flash 发布", pl)], ["deepseek", "v4.1-flash", "DeepSeek"]);
});

test("orderMembers：上过热榜的按名次在前，全是资讯时选最有代表性的", () => {
  const a = mk("百度上的标题", { sourceId: "baidu", rank: 6, heat: 0.9 });
  const b = mk("知乎上的标题", { sourceId: "zhihu", rank: 1, heat: 0.5 });
  assert.equal(core.orderMembers([a, b])[0], b);
  const c = mk("vivo S70 系列手机配套氘气闪柔小方灯 A3 亮相", { sourceKind: "latest", sourceId: "ithome", heat: 0.6 });
  const d = mk("vivo S70 系列手机发布", { sourceKind: "latest", sourceId: "ithome", heat: 0.3 });
  const e = mk("vivo S70 系列手机发布：天玑版与骁龙版", { sourceKind: "latest", sourceId: "ithome", heat: 0.35 });
  assert.equal(core.orderMembers([c, e, d])[0].title, "vivo S70 系列手机发布");
});

// ------------------------------------------------------------ 打分与挑选

test("scoreCluster 的分数由热度、领域、正面、多平台四部分组成", () => {
  const one = core.scoreCluster([mk("X", { heat: 1, domains: ["ai"], tone: "positive", sourceId: "zhihu" })]);
  assert.ok(Math.abs(one.score - (10 + 1.2 + 0.6)) < 1e-9);
  const two = core.scoreCluster([
    mk("X", { heat: 1, domains: ["ai"], tone: "positive", sourceId: "zhihu" }),
    mk("Y", { heat: 0.5, domains: [], tone: "neutral", sourceId: "baidu" }),
  ]);
  assert.ok(Math.abs(two.score - (15 + 1.2 + 0.6 + 0.8)) < 1e-9);
  const hinted = core.scoreCluster([mk("Z", { heat: 0.3, sourceId: "ithome" })], { hintsOf: { ithome: ["tech"] } });
  assert.ok(Math.abs(hinted.score - (3 + 0.4)) < 1e-9);
  assert.equal(core.scoreCluster([mk("N", { tone: "negative" }), mk("P", { tone: "political" })]).tone, "negative");
});

test("泛热点必须正面，而且要在某个热榜前 15 名", () => {
  const ok = oneEach([mk("岁末压轴的双子座流星雨来了", { tone: "positive", rank: 15 })], { n: 3 });
  assert.equal(ok.length, 1);
  assert.equal(ok[0].group, "general");
  assert.equal(oneEach([mk(" neutral topic ", { tone: "neutral", rank: 1 })], { n: 3 }).length, 0);
  assert.equal(oneEach([mk("某榜单第十五名开外", { tone: "positive", rank: 16 })], { n: 3 }).length, 0);
  assert.equal(oneEach([mk("最新资讯里的正面消息", { tone: "positive", sourceKind: "latest" })], { n: 3 }).length, 0);
});

test("负面和时政话题永远不会成为候选", () => {
  const list = oneEach([
    mk("某地发生事故", { tone: "negative", heat: 1, domains: ["tech"] }),
    mk("某国大选结果", { tone: "political", heat: 1, domains: ["finance"] }),
    mk("新机发布", { tone: "positive", domains: ["tech"], heat: 0.2 }),
  ], { n: 3 });
  assert.equal(list.length, 1);
  assert.equal(list[0].title, "新机发布");
});

test("同一领域最多占两个名额，补位时先用泛热点", () => {
  const ai = (i) => mk("AI 话题 " + i, { heat: 0.9 - i * 0.05, domains: ["ai"], tone: "positive" });
  const tech = (i) => mk("数码话题 " + i, { heat: 0.6 - i * 0.05, domains: ["tech"], tone: "positive" });
  const general = (i) => mk("泛热点 " + i, { heat: 0.4 - i * 0.1, tone: "positive" });
  const list = oneEach([ai(0), ai(1), ai(2), ai(3), ai(4), tech(0), tech(1), tech(2), general(0), general(1)], { n: 6 });
  assert.equal(list.length, 6);
  assert.equal(list.filter((c) => c.group === "domain").length, 4);
  assert.equal(list.filter((c) => c.group === "general").length, 2);
  // AI 五条分数都最高，但只占两个名额，另外两个领域名额给了分数更低的数码；结果按分数排
  assert.deepEqual(list.map((c) => c.title), ["AI 话题 0", "AI 话题 1", "数码话题 0", "数码话题 1", "泛热点 0", "泛热点 1"]);
});

test("候选带上了来源、名次和命中词", () => {
  const [c] = clustered([
    mk("DeepSeek 新模型发布", { domains: ["ai"], hits: { ai: ["DeepSeek"] }, tone: "positive", toneWord: "发布", sourceId: "zhihu", sourceName: "知乎热榜", rank: 2 }),
    mk("DeepSeek 新模型发布", { domains: ["ai"], tone: "positive", sourceId: "baidu", sourceName: "百度热搜", rank: 6 }),
  ], { n: 3 });
  assert.equal(c.title, "DeepSeek 新模型发布");
  assert.equal(c.primaryDomain, "ai");
  assert.deepEqual(c.domainNames, ["AI"]);
  assert.match(c.angle, /新模型/);
  assert.deepEqual(c.sources.map((s) => s.name + "#" + s.rank), ["知乎热榜#2", "百度热搜#6"]);
  assert.deepEqual(c.why, ["ai：DeepSeek", "正面词：发布"]);
  assert.equal(c.onHotList, true);
});

test("写过的类似话题会跳过，并计入统计", () => {
  const r = core.selectCandidates([[mk("GPT-6.3 实测：复原圆明园", { domains: ["ai"], heat: 1 })], [mk("手机充电宝新规", { domains: ["tech"], heat: 0.5 })]], pl, {
    n: 4, historyTitles: ["GPT-6.3 实测：一分钟复原圆明园"],
  });
  assert.equal(r.list.length, 1);
  assert.equal(r.list[0].title, "手机充电宝新规");
  assert.equal(r.stats.history, 1);
});

test("--domains 只看指定领域", () => {
  const list = oneEach([
    mk("新机发布", { domains: ["tech"], tone: "positive", heat: 0.9 }),
    mk("新模型发布", { domains: ["ai"], tone: "neutral", heat: 0.3 }),
  ], { n: 3, domainFilter: new Set(["ai"]) });
  // 科技那条不再算领域组，但它是正面热榜话题，会以泛热点身份出现
  assert.deepEqual(list.filter((c) => c.group === "domain").map((c) => c.title), ["新模型发布"]);
  assert.deepEqual(list.filter((c) => c.group === "general").map((c) => c.title), ["新机发布"]);
});

test("候选数量不会超过 n", () => {
  const items = Array.from({ length: 12 }, (_, i) => mk("泛热点 " + i, { tone: "positive" }));
  assert.equal(oneEach(items, { n: 6 }).length, 6);
  assert.equal(oneEach(items, { n: 3 }).length, 3);
});

// ------------------------------------------------------------ 汇总

test("collectTopics 在离线样本上 14 个来源全部正常，且不碰网络", () => {
  return core.collectTopics({ pl, fixtureDir: FIXTURES, now: NOW, fetchImpl: () => { throw new Error("不该联网"); } }).then((results) => {
    assert.equal(results.length, core.SOURCE_DEFS.length);
    assert.deepEqual(results.filter((r) => !r.ok).map((r) => r.def.id), []);
    const by = Object.fromEntries(results.map((r) => [r.def.id, r]));
    assert.equal(by.baidu.items.length, 16);
    assert.equal(by.kr36.ok, true);
    assert.ok(by["kr36"].count > by["kr36"].items.length, "摘要标题应该被丢掉一些");
    assert.equal(by.douyin.items[0].tone, "negative");
    assert.equal(by.baidu.items[1].tone, "political");
  });
});

test("某个来源失败不影响其他来源", () => {
  const dir = tmp();
  for (const f of readdirSync(FIXTURES)) if (f !== "bili.txt") writeFileSync(join(dir, f), fx(f.replace(".txt", "")));
  return core.collectTopics({ pl, fixtureDir: dir, now: NOW, fetchImpl: () => { throw new Error("不该联网"); } }).then((results) => {
    const bili = results.find((r) => r.def.id === "bili");
    assert.equal(bili.ok, false);
    assert.match(bili.error, /离线样本不存在/);
    assert.ok(results.filter((r) => r.ok).length >= 10);
    assert.ok(core.buildReport(results, pl, { n: 6 }).candidates.length > 0);
  });
});

test("--extra 能把平台话题并进同一个话题", () => {
  const extra = { name: "小红书创作话题", items: [{ title: "Deepseek V4.1-Flash-1214", stat: "1.2亿浏览" }] };
  return core.collectTopics({ pl, fixtureDir: FIXTURES, now: NOW, extra, fetchImpl: () => { throw new Error("不该联网"); } }).then((results) => {
    assert.equal(results.at(-1).def.name, "小红书创作话题");
    const report = core.buildReport(results, pl, { n: 8 });
    const hit = report.candidates.find((c) => c.sources.some((s) => s.id === "extra"));
    assert.ok(hit, "平台话题应该出现在候选里");
    assert.ok(hit.sources.some((s) => s.heatText === "1.2亿浏览"));
  });
});

test("buildReport 端到端：跨平台的 AI 热点排第一，负面和时政被剔除", () => {
  return core.collectTopics({ pl, fixtureDir: FIXTURES, now: NOW, fetchImpl: () => { throw new Error("不该联网"); } }).then((results) => {
    const report = core.buildReport(results, pl, { n: 8 });
    assert.equal(report.candidates.length, 8);
    assert.match(report.candidates[0].title, /Deepseek V4\.1/);
    assert.ok(report.candidates[0].sources.length >= 2, "第一名应该跨了至少两个平台");
    for (const c of report.candidates) {
      assert.ok(c.tone === "positive" || c.tone === "neutral");
      assert.ok(c.sources.length >= 1 && c.why.length >= 1 && c.angle);
    }
    assert.ok(report.stats.excluded.negative >= 5);
    assert.ok(report.stats.excluded.political >= 1);
    assert.ok(report.stats.clusters < report.stats.items, "应该有话题被合并");
    const md = core.renderMarkdown(report);
    assert.match(md, /热点选题候选/);
    assert.match(md, /来源状态/);
    for (const c of report.candidates) assert.ok(md.includes(c.title.replace(/\|/g, "／")), "表格里应有：" + c.title);
  });
});

test("buildReport 带上发布历史后，写过的题目不再出现", () => {
  return core.collectTopics({ pl, fixtureDir: FIXTURES, now: NOW, fetchImpl: () => { throw new Error("不该联网"); } }).then((results) => {
    const report = core.buildReport(results, pl, { n: 8, historyTitles: ["Deepseek V4.1-Flash-1214 发布"] });
    assert.equal(report.candidates.some((c) => /Deepseek V4\.1/.test(c.title)), false);
    assert.ok(report.stats.history >= 1);
  });
});

// ------------------------------------------------------------ 发布历史

test("appendLog 只收规定内的状态和非空标题", () => {
  const file = join(tmp(), "xhs-notes", "publish-log.jsonl");
  assert.throws(() => core.appendLog(file, { status: "published" }), /缺少 title/);
  assert.throws(() => core.appendLog(file, { status: "done", title: "X" }), /status 只能是/);
  assert.equal(existsSync(file), false, "参数不合法时不应创建文件");
  const line = core.appendLog(file, { status: "draft", title: "GPT-6.3来了", dir: "D:/x" });
  assert.equal(line.status, "draft");
  assert.equal(core.readLog(file).length, 1);
});

test("readLog 跳过空行和坏行，historyTitles 只取最近 30 天", () => {
  const file = join(tmp(), "log.jsonl");
  writeFileSync(file, ['{"time":"2026-11-01T00:00:00Z","status":"published","title":"一个月前写过"}', "not json", "", ""].join("\n"));
  core.appendLog(file, { status: "published", title: "今天写的" });
  assert.equal(core.readLog(file).length, 2);
  assert.deepEqual(core.historyTitles(core.readLog(file), { now: Date.parse("2026-12-14T16:00:00Z") }), ["今天写的"]);
  assert.equal(core.defaultLogPath().endsWith(join("xhs-notes", "publish-log.jsonl")), true);
});

// ------------------------------------------------------------ 命令行

test("topics 离线跑通：打印候选表并写出 json 和 md", () => {
  const out = tmp();
  const r = run(["topics", "--fixture-dir", FIXTURES, "--out", out, "--now", "2026-12-14T16:00:00Z", "--no-history", "--n", "6"]);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /热点选题候选（2026-12-1\d/);
  assert.match(r.out, /\| 东方财富要闻 \| 正常/);
  const files = readdirSync(out).sort();
  assert.equal(files.length, 2);
  assert.ok(files[0].endsWith(".json") && files[1].endsWith(".md"));
  const report = JSON.parse(readFileSync(join(out, files[0]), "utf8"));
  assert.equal(report.candidates.length, 6);
  assert.equal(report.historyFile, null);
});

test("topics --json 只输出 JSON，并带上结果文件路径", () => {
  const r = run(["topics", "--fixture-dir", FIXTURES, "--out", tmp(), "--now", "2026-12-14T16:00:00Z", "--no-history", "--json"]);
  assert.equal(r.status, 0, r.err);
  const report = JSON.parse(r.out);
  assert.equal(report.sources.length, core.SOURCE_DEFS.length);
  assert.ok(report.file.endsWith(".json"));
});

test("所有来源都失败时退出码是 3", () => {
  const r = run(["topics", "--fixture-dir", tmp(), "--out", tmp(), "--no-history"]);
  assert.equal(r.status, 3);
  assert.match(r.err + r.out, /所有来源都失败/);
});

test("sources 列出全部榜单", () => {
  const r = run(["sources"]);
  assert.equal(r.status, 0);
  const rows = r.out.trim().split("\n").length - 2;
  assert.equal(rows, core.SOURCE_DEFS.length);
  assert.match(r.out, /req_trace=\d+/);
});

test("log 记录与查看：时间按本地时区显示，风格、封面、体裁各记一笔", () => {
  const file = join(tmp(), "publish-log.jsonl");
  const a = run(["log", "--status", "published", "--title", "GPT-6.3来了", "--url", "https://www.xiaohongshu.com/explore/1", "--file", file,
    "--note", "第一条", "--style", "cyber", "--cover", "big-title", "--recipe", "brief"]);
  assert.equal(a.status, 0, a.err);
  assert.match(a.out, /已记录/);
  const entry = JSON.parse(readFileSync(file, "utf8").trim());
  assert.equal(entry.style, "cyber");
  assert.equal(entry.cover, "big-title");
  assert.equal(entry.recipe, "brief");
  assert.equal(entry.note, "第一条");
  const b = run(["log", "--list", "--file", file]);
  assert.equal(b.status, 0, b.err);
  assert.match(b.out, /\| published \| GPT-6\.3来了 \| cyber \/ big-title \/ brief \| https/);
  // 列表里是本地时间，不是 UTC 原样截出来的（否则会差出几个小时）
  const local = new Date(entry.time);
  const p = (n) => String(n).padStart(2, "0");
  const shown = local.getFullYear() + "-" + p(local.getMonth() + 1) + "-" + p(local.getDate()) + " " + p(local.getHours()) + ":" + p(local.getMinutes());
  assert.ok(b.out.includes(shown), "列表里应该是本地时间 " + shown + "，实际：\n" + b.out);
  const c = run(["log", "--status", "published", "--file", file]);
  assert.equal(c.status, 2);
});

test("log 给了笔记目录时，自动从 deck.json 记下风格、封面、结尾和体裁；手写的优先", () => {
  const file = join(tmp(), "publish-log.jsonl");
  const dir = tmp();
  writeFileSync(join(dir, "deck.json"), JSON.stringify({
    meta: { style: "notes", recipe: "memo" }, copy: { titles: ["标题"], body: "正文" },
    pages: [{ type: "cover", layout: "note", title: ["x"] }, { type: "content", layout: "table", table: { columns: ["a"], rows: [["1"]] } }, { type: "end", layout: "end-note", title: ["x"] }],
  }), "utf8");
  const r = run(["log", "--status", "draft", "--title", "备忘录样片", "--dir", dir, "--file", file]);
  assert.equal(r.status, 0, r.err);
  const first = JSON.parse(readFileSync(file, "utf8").trim());
  assert.equal(first.style, "notes");
  assert.equal(first.cover, "note");
  assert.equal(first.end, "end-note");
  assert.equal(first.recipe, "memo");
  assert.equal(first.dir, dir);
  run(["log", "--status", "draft", "--title", "另一篇", "--dir", dir, "--file", file, "--style", "clean"]);
  const second = JSON.parse(readFileSync(file, "utf8").trim().split("\n").pop());
  assert.equal(second.style, "clean", "命令行写的风格优先");
  assert.equal(second.cover, "note", "没手写的仍然从 deck.json 取");
  writeFileSync(join(dir, "deck.json"), "{bad", "utf8");
  const broken = run(["log", "--status", "skipped", "--title", "坏目录", "--dir", dir, "--file", file]);
  assert.equal(broken.status, 0, broken.err);
  const third = JSON.parse(readFileSync(file, "utf8").trim().split("\n").pop());
  assert.equal(third.style, undefined, "deck.json 坏了就不记风格，但记录照样写进去");
  assert.equal(third.title, "坏目录");
});

test("plan：写出 plan.json，避开历史里用过的，缺标题或参数不对报错", () => {
  const out = tmp();
  const history = join(tmp(), "history.jsonl");
  writeFileSync(history, JSON.stringify({ time: "2026-12-14T14:41:00.000Z", status: "published", title: "上一篇", style: "cyber", cover: "big-title", recipe: "brief" }) + "\n");
  const r = run(["plan", "--title", "DeepSeek V4.1-Flash-1214 发布", "--history", history, "--out", out]);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /## 创作方案：DeepSeek V4\.1-Flash-1214 发布/);
  assert.match(r.out, /赛博潮酷/, "要列出上一篇用过的风格");
  assert.match(r.out, /大标题/);
  assert.match(r.out, /\| brief \|/, "要列出上一篇用过的体裁");
  const plan = JSON.parse(readFileSync(join(out, "plan.json"), "utf8"));
  assert.equal(plan.title, "DeepSeek V4.1-Flash-1214 发布");
  assert.notEqual(plan.recipe, "brief");
  assert.notEqual(plan.style, "cyber");
  assert.notEqual(plan.cover, "big-title");
  assert.equal(plan.historyFile, history);
  const j = run(["plan", "--title", "x", "--history", history, "--out", out, "--json"]);
  assert.equal(j.status, 0, j.err);
  const pj = JSON.parse(j.out);
  assert.equal(pj.history.length, 1);
  assert.equal(pj.history[0].partial, true, "只有字段没有目录的历史条目也认");
  assert.equal(run(["plan", "--out", out]).status, 2, "缺 --title");
  assert.equal(run(["plan", "--title", "x", "--pick", "99"]).status, 2, "--pick 超出范围");
  assert.equal(run(["plan", "x", "y"]).status, 2, "多余的位置参数");
  assert.equal(run(["plan", "--title", "x", "--kind", "bogus"]).status, 0, "不认识的类型按标题猜，不报错");
  // 默认读工作区的发布历史；没有历史也照样出方案，只是没有要避开的
  const none = run(["plan", "--title", "第一篇", "--out", out]);
  assert.equal(none.status, 0, none.err);
  assert.match(none.out, /发布历史是空的/);
  assert.match(run(["plan", "--help"]).out, /plan --title/);
});

test("默认的发布历史放在工作区的 xhs-notes 下", () => {
  const ws = tmp();
  const r = run(["log", "--list"], { CLAUDE_PROJECT_DIR: ws });
  assert.equal(r.status, 0);
  assert.ok(r.out.includes(join(ws, "xhs-notes", "publish-log.jsonl")));
});

test("参数错误时退出码是 2，并说明原因", () => {
  assert.equal(run(["topics", "--sources", "nope"]).status, 2);
  assert.equal(run(["topics", "--n", "99"]).status, 2);
  assert.equal(run(["topics", "--domains", "ai,bogus"]).status, 2);
  assert.equal(run(["nope"]).status, 2);
  assert.match(run(["topics", "--sources", "nope"]).err, /没有 nope/);
  const h = run(["--help"]);
  assert.equal(h.status, 0);
  assert.match(h.out, /用法/);
});

// ------------------------------------------------------------ 补充：空结果与历史

test("fetchSource 遇到解析出 0 条的响应要报错", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "empty.txt"), "<rss></rss>");
  const def = { id: "empty", name: "空榜", url: "https://example.invalid/rss", parse: core.parseRss };
  await assert.rejects(core.fetchSource(def, { fixtureDir: dir, fetchImpl: () => { throw new Error("不该联网"); } }), /解析到 0 条/);
});

test("topics 默认会读发布历史，写过的题目不再出现", () => {
  const out = tmp();
  const history = join(tmp(), "publish-log.jsonl");
  core.appendLog(history, { status: "published", title: "Deepseek V4.1-Flash-1214 发布" });
  const r = run(["topics", "--fixture-dir", FIXTURES, "--out", out, "--now", "2026-12-14T16:00:00Z", "--n", "6", "--history", history]);
  assert.equal(r.status, 0, r.err);
  const report = JSON.parse(readFileSync(join(out, readdirSync(out).find((f) => f.endsWith(".json"))), "utf8"));
  assert.equal(report.historyFile, history);
  assert.equal(report.candidates.some((c) => /Deepseek V4\.1/.test(c.title)), false);
  assert.ok(report.stats.history >= 1);
});
