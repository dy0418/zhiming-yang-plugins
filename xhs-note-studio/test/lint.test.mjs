// 检查器（lint）的测试：一份干净的基准笔记应该是满分，然后逐项制造问题，看每条规则抓不抓得到、级别对不对。
// 在插件目录下运行：
//   node --test "test/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { lintDeck, renderLintMarkdown, tally, WEIGHT, PASS_SCORE } from "../skills/xhs-note/scripts/lib/lint-core.mjs";
import * as deck from "../skills/xhs-note/scripts/lib/deck-core.mjs";

const layouts = deck.loadLayouts();
const rules = deck.loadRules();
const styles = deck.loadStyles();
const run = (d, opts = {}) => lintDeck(d, { rules, layouts, styles, ...opts });
const hits = (report, rule) => report.findings.filter((f) => f.rule === rule);
const levels = (report, rule) => hits(report, rule).map((f) => f.level);
const sigOf = (d) => deck.deckSignature(d, layouts, rules);
const PLAN = { recipe: "memo", style: "notes", cover: "note", inner: ["note", "table", "checklist"], pages: 5, stickers: false };

/** 一份干净的基准：备忘录体，三页内页版式各不相同，标题三类钩子，开头是结论，结尾有提问。 */
function base() {
  return {
    meta: { title: "基准样张", style: "notes", recipe: "memo", seed: "s" },
    copy: {
      titles: ["别只拿DeepSeek聊天，它能干4件事"],
      body: [
        "别只拿 DeepSeek 聊天写文案了。它昨晚更新了，会自己操作电脑。",
        "官方放了 4 个演示，都是在一个叫 Harness 的工具里跑的：帮你搜商品、翻评论、问客服，加进购物车；按你的要求筛岗位，去招聘网站注册、填资料、投简历；把一张室内照片建成 3D 模型再做海报；给整份 PPT 换风格，逐页加动画。",
        "其实购物那一步值得注意：加完购物车，它停下来，等用户确认才付款。",
        "你会先让它干哪件？筛简历，还是比价？",
      ].join("\n\n"),
      tags: ["DeepSeek", "AI工具"],
    },
    pages: [
      { type: "cover", layout: "note", title: ["别只拿它聊天"], lines: ["官方演示了 4 件事"] },
      { type: "content", layout: "note", heading: "会干什么", lines: ["比价加购", "筛岗位投简历", "照片做海报", "整份 PPT 换风格", "改 PPT"] },
      { type: "content", layout: "table", heading: "数字", table: { columns: ["项目", "说明"], rows: [["甲", "乙"], ["丙", "丁"], ["戊", "己"]] } },
      { type: "content", layout: "checklist", heading: "清单", items: [{ t: "x" }, { t: "y" }, { t: "z" }] },
      { type: "end", layout: "end-note", title: ["先拿小事", "练练手"], text: "评论区报个数" },
    ],
  };
}
const withBody = (d, body) => ({ ...d, copy: { ...d.copy, body } });
const withTitle = (d, title) => ({ ...d, copy: { ...d.copy, titles: [title] } });
const withStyle = (d, style) => ({ ...d, meta: { ...d.meta, style } });
const paras = (d) => d.copy.body.split("\n\n");

test("基准笔记没有任何问题，满分通过", () => {
  const r = run(base());
  assert.deepEqual(r.findings, []);
  assert.equal(r.score, 100);
  assert.equal(r.pass, true);
  assert.equal(r.high + r.mid + r.low, 0);
  assert.equal(r.metrics.titleLength, 20);
  assert.deepEqual(r.metrics.hooks.sort(), ["contrast", "number", "warning"]);
  assert.equal(r.metrics.opening, "conclusion");
  assert.equal(r.metrics.style, "notes");
  assert.equal(r.metrics.comparedWith, 0);
  const p = run(base(), { plan: PLAN });
  assert.deepEqual(p.findings, [], "和方案一致的笔记不该有方案类的提醒");
});

test("打分：必须改扣 12、建议改扣 5、可以改扣 2；有必须改的项或低于 75 分就不通过", () => {
  assert.equal(WEIGHT.high, 12);
  assert.equal(WEIGHT.mid, 5);
  assert.equal(WEIGHT.low, 2);
  assert.equal(PASS_SCORE, 75);
  assert.deepEqual(tally([]), { score: 100, pass: true, high: 0, mid: 0, low: 0 });
  assert.deepEqual(tally([{ level: "high" }]), { score: 88, pass: false, high: 1, mid: 0, low: 0 });
  assert.deepEqual(tally([{ level: "high" }, { level: "mid" }, { level: "mid" }, { level: "low" }]), { score: 76, pass: false, high: 1, mid: 2, low: 1 });
  assert.deepEqual(tally([{ level: "mid" }, { level: "mid" }, { level: "mid" }, { level: "low" }, { level: "low" }]), { score: 81, pass: true, high: 0, mid: 3, low: 2 });
  assert.deepEqual(tally(Array(6).fill({ level: "mid" })), { score: 70, pass: false, high: 0, mid: 6, low: 0 });   // 没有必须改的，但分不够
  assert.equal(tally(Array(9).fill({ level: "high" })).score, 0);                                                    // 最低 0 分
});

test("合规：极限词、绝对化、功效承诺、站外引流是必须改；催促、夸大、未经证实是建议改", () => {
  for (const [word, kind] of [["最好用", "极限词"], ["顶尖", "绝对化"], ["稳赚", "功效承诺"], ["加微信", "站外引流"]]) {
    const r = run(withBody(base(), "这个工具" + word + "。\n\n你觉得呢？"));
    assert.deepEqual(levels(r, "compliance"), ["high"], word);
    assert.equal(hits(r, "compliance")[0].message, "「" + word + "」（" + kind + "）");
  }
  for (const [word, kind] of [["秒杀", "诱导催促"], ["出大事", "夸大"], ["网传", "未经证实"]]) {
    const r = run(withBody(base(), "有人说" + word + "要涨价。\n\n你觉得呢？"));
    assert.deepEqual(levels(r, "compliance"), ["mid"], word);
  }
  const page = base();
  page.pages[1].lines.push("史上最强的一次更新");
  const r = run(page);
  const words = hits(r, "compliance").map((f) => f.message).join("，");
  assert.ok(words.includes("「史上最」") && words.includes("「最强」"), "配图上的字也要查，两个词都报：" + words);
  assert.ok(hits(r, "compliance").every((f) => f.where === "配图"));
  const title = run(withTitle(base(), "史上最强的AI工具来了吗"));
  assert.deepEqual(levels(title, "compliance"), ["high", "high"], "「史上最」和「最强」各报一次");
  assert.equal(hits(title, "compliance")[0].where, "标题");
  const both = run(withBody(withTitle(base(), "最好用的工具是哪个"), "最好用的其实看需求。\n\n你觉得呢？"));
  assert.equal(hits(both, "compliance").length, 2, "标题和正文各报一次");
  const quote = run(withBody(base(), "官方原话是「媲美其他开源模型，但仍与顶尖模型存在差距」。\n\n你怎么看这句话？"));
  assert.deepEqual(levels(quote, "compliance"), ["high"], "引号里是原话也照样提醒，由作者决定");
});

test("AI 腔：套话攒够三处是建议改，一两处是可以改；介绍结构的句子和 emoji 小标题是建议改", () => {
  const one = run(withBody(base(), "这篇说大白话。\n\n" + base().copy.body));
  assert.deepEqual(levels(one, "ai-phrase"), ["low"]);
  assert.ok(hits(one, "ai-phrase")[0].message.includes("大白话×1"));
  const many = run(withBody(base(), "总的来说，这是一篇干货，带你一次讲清。\n\n" + base().copy.body));
  assert.deepEqual(levels(many, "ai-phrase"), ["mid"]);
  const meta = run(withBody(base(), "这篇给你梳理一下新在哪、怎么用。\n\n" + base().copy.body));
  assert.deepEqual(levels(meta, "meta"), ["mid"]);
  const structure = run(withBody(base(), "下面分 3 个方面来说。\n\n" + base().copy.body));
  assert.deepEqual(levels(structure, "meta"), ["mid"], "数字两边有空格也要认得出");
  const emoji = run(withBody(base(), "🖥️ 新在哪\n它昨晚更新了，会自己操作电脑。\n\n📊 数据\n官方放了 4 个演示。\n\n你觉得呢？"));
  assert.deepEqual(levels(emoji, "emoji-heading"), ["mid"]);
  const oneEmoji = run(withBody(base(), "🖥️ 新在哪\n它昨晚更新了，会自己操作电脑，其实挺好。\n\n官方放了 4 个演示。\n\n你觉得呢？"));
  assert.deepEqual(levels(oneEmoji, "emoji-heading"), [], "一处 emoji 小标题不算问题");
  const coverPill = base();
  coverPill.pages[0].lines.push("一次讲清");
  assert.deepEqual(levels(run(coverPill), "ai-phrase"), ["low"], "配图上的套话也要报");
});

test("AI 腔：新闻导语开头、列举腔、两头都占的平衡句", () => {
  const lead = run(withBody(base(), "12 月 14 日晚，DeepSeek 把 V4.1 Flash 升级到了 1214 版。\n\n" + paras(base())[1] + "\n\n你觉得呢？"));
  assert.deepEqual(levels(lead, "opening"), ["mid"]);
  assert.equal(lead.metrics.opening, "date-lead");
  const enumBody = run(withBody(base(), "留心三点。\n\n一，系统要对。\n\n二，开关要开。\n\n三，权限要给。\n\n你觉得呢？"));
  assert.deepEqual(levels(enumBody, "enum"), ["mid"]);
  const hedge = run(withBody(base(), "它一方面很强，另一方面也贵。其实不好说。\n\n官方放了 4 个演示。\n\n你觉得呢？"));
  assert.deepEqual(levels(hedge, "hedge"), ["low"]);
});

test("AI 腔：段落太整齐、长句、没有口语词、没有数字", () => {
  const same = ["这是一段长度差不多的文字用来测试整齐程度大概是这么多字了啊", "这是另一段长度差不多的文字用来测试整齐程度大概是这么多字了", "这是第三段长度差不多的文字用来测试整齐程度大概是这么多字了吧", "这是第四段长度差不多的文字用来测试整齐程度大概是这么多字了呢"];
  const uniform = run(withBody(base(), same.join("\n\n") + "\n\n你觉得呢？"));
  assert.deepEqual(levels(uniform, "uniform"), ["low"]);
  assert.ok(hits(uniform, "uniform")[0].message.includes("字上下"));
  const long = run(withBody(base(), [
    "官方放了一个特别特别长的演示，" + "用来测试长句检测能不能发现超过六十个字的句子，".repeat(3),
    "第二个演示也写得特别长，" + "这样才会有两句超过六十个字从而触发提醒，".repeat(3),
    "其实还行。",
    "你觉得呢？",
  ].join("\n\n")));
  assert.deepEqual(levels(long, "long-sentence"), ["low"]);
  const dry = run(withBody(base(), "新版本已发布。\n\n操作电脑功能已上线。\n\n系统要求已公布。\n\n官方演示已上传。"));
  assert.deepEqual(levels(dry, "no-colloquial"), ["mid"]);
  assert.deepEqual(levels(dry, "vague"), ["low"]);
  assert.deepEqual(levels(dry, "no-ending"), ["mid"]);
  assert.deepEqual(levels(dry, "uniform"), [], "短段落不参与“太整齐”的判断");
});

test("第一句和第一段：第一句超过 45 字是建议改，第一段超过 110 字是可以改", () => {
  const longFirst = run(withBody(base(), "别只拿" + "很".repeat(50) + "好用的 DeepSeek 聊天写文案了因为它现在会自己操作电脑了。\n\n" + paras(base()).slice(1).join("\n\n")));
  assert.deepEqual(levels(longFirst, "first-line"), ["mid"]);
  const bigPara = run(withBody(base(), ["别只拿它聊天了。" + paras(base())[1], paras(base())[2], paras(base())[3]].join("\n\n")));
  assert.deepEqual(levels(bigPara, "first-line"), ["low"], "第一句短、第一段很长，只报“一大块”");
  assert.ok(hits(bigPara, "first-line")[0].message.includes("第一段"));
});

test("结尾：没有互动是建议改，客套话是可以改，后面跟一行来源说明不影响判断", () => {
  const withoutQuestion = base().copy.body.replace(/\n\n你会先让它干哪件？[^\n]*$/, "");
  const none = run(withBody(base(), withoutQuestion));
  assert.deepEqual(levels(none, "no-ending"), ["mid"]);
  const canned = run(withBody(base(), withoutQuestion + "\n\n大家怎么看？"));
  assert.deepEqual(levels(canned, "canned-ending"), ["low"]);
  const withSource = run(withBody(base(), base().copy.body + "\n\n数字来自官方公告，12 月 15 日查的。"));
  assert.deepEqual(withSource.findings, []);
  const vote = run(withBody(base(), withoutQuestion + "\n\n想要的扣 1，不需要的扣 2。"));
  assert.deepEqual(levels(vote, "no-ending"), []);
});

test("标题：超过 20 字必须改；太短是可以改；没有标题必须改", () => {
  const long = run(withTitle(base(), "DeepSeek更新了会替你用电脑干4件事真的假的"));
  assert.deepEqual(levels(long, "title-length"), ["high"]);
  const short = run(withTitle(base(), "更新了"));
  assert.deepEqual(levels(short, "title-length"), ["low"]);
  const none = run({ ...base(), copy: { ...base().copy, titles: [], title: "" } });
  assert.deepEqual(levels(none, "title-missing"), ["high"]);
});

test("标题：钩子不到两类是建议改；容易被判标题党的词是建议改", () => {
  const weak = run(withTitle(base(), "午饭吃什么"));
  assert.deepEqual(levels(weak, "title-hook"), ["mid"]);
  assert.ok(hits(weak, "title-hook")[0].fix.includes("至少两类"));
  const bait = run(withTitle(base(), "震惊！DeepSeek能干4件事了"));
  assert.deepEqual(levels(bait, "clickbait"), ["mid"]);
  assert.deepEqual(run(withTitle(base(), "DeepSeek能干4件事，你别不信")).findings.filter((f) => f.rule === "clickbait"), []);
});

test("标题：标题里的数字在正文和配图里找不到，必须改；写成汉字数字也算兑现", () => {
  const missing = run(withTitle(base(), "DeepSeek能干7件事，你别不信"));
  assert.deepEqual(levels(missing, "title-promise"), ["high"]);
  assert.ok(hits(missing, "title-promise")[0].message.includes("7"));
  assert.deepEqual(levels(run(withTitle(base(), "DeepSeek更新了9次，别错过")), "title-promise"), ["high"]);
  const cn = run(withBody(base(), base().copy.body.replace("4 个演示", "四个演示")));
  assert.deepEqual(levels(cn, "title-promise"), [], "配图上写着「4 件事」，正文写成「四个」也算兑现");
  const two = run(withTitle(base(), "2句话讲清"));
  assert.deepEqual(levels(two, "title-promise"), ["high"]);
  const twoOk = run(withBody(withTitle(base(), "2句话讲清"), "其实两下就懂了。\n\n" + base().copy.body));
  assert.deepEqual(levels(twoOk, "title-promise"), [], "标题写 2，正文写「两」也算");
  const ver = run(withTitle(base(), "GPT-6.3来了，能干4件事"));
  assert.deepEqual(levels(ver, "title-promise"), ["high"], "小数点前后的数字是整体：标题的 6.3 正文里没有");
  const verOk = run(withBody(withTitle(base(), "GPT-6.3来了，能干4件事"), "GPT-6.3 昨晚发布了。\n\n" + base().copy.body));
  assert.deepEqual(levels(verOk, "title-promise"), []);
});

test("标题和封面：封面上的字要和标题对得上；标题的词正文里要接得住", () => {
  const off = base();
  off.pages[0] = { type: "cover", layout: "poster", title: ["今晚吃什么"], subtitle: "外卖攻略" };
  assert.deepEqual(levels(run(off), "cover-title"), ["mid"]);
  const on = base();
  on.pages[0] = { type: "cover", layout: "poster", title: ["别只拿它聊天"], subtitle: "DeepSeek 能干 4 件事" };
  assert.deepEqual(levels(run(on), "cover-title"), []);
  const latin = base();
  latin.pages[0] = { type: "cover", layout: "number", label: "DeepSeek 新版", figure: "39.2 → 61.1" };
  assert.deepEqual(levels(run(latin), "cover-title"), [], "共有的英文名也算对得上");
  assert.deepEqual(levels(run(withTitle(base(), "今晚外卖点什么")), "title-body"), ["low"]);
});

test("版式：内页全是同一种版式必须改；连续三页相同是建议改；每页条数都一样是可以改", () => {
  const points = () => ({ type: "content", layout: "points", items: [{ t: "a" }, { t: "b" }, { t: "c" }] });
  const all = base();
  all.pages = [all.pages[0], points(), points(), points(), all.pages[4]];
  assert.deepEqual(levels(run(all), "layout-monotony"), ["high"]);
  const three = base();
  three.pages = [three.pages[0], points(), points(), points(), { type: "content", layout: "table", table: { columns: ["a"], rows: [["1"]] } }, three.pages[4]];
  assert.deepEqual(levels(run(three), "layout-monotony"), ["mid"]);
  const two = base();
  two.pages = [two.pages[0], points(), points(), { type: "content", layout: "table", table: { columns: ["a"], rows: [["1"]] } }, two.pages[4]];
  assert.deepEqual(levels(run(two), "layout-monotony"), []);
  const counts = base();
  counts.pages[1].lines = ["a", "b", "c"];
  assert.deepEqual(levels(run(counts), "count-monotony"), ["low"]);
  assert.deepEqual(levels(run(base()), "count-monotony"), []);
});

test("版式：封面是模板默认样子、贴纸太多、页面认不出类型", () => {
  const tpl = base();
  tpl.pages[0] = { type: "cover", layout: "big-title", kicker: "新模型解读", title: ["GPT-6.3来了", { t: "这5点", mark: true }, "和你有关"], tags: ["AI模型", "ChatGPT", "一次讲清"] };
  assert.deepEqual(levels(run(tpl), "cover-template"), ["low"]);
  const noPills = base();
  noPills.pages[0] = { type: "cover", layout: "big-title", title: ["GPT-6.3来了", { t: "这5点", mark: true }, "和你有关"] };
  assert.deepEqual(levels(run(noPills), "cover-template"), [], "去掉胶囊标签就不算模板脸");
  const stickers = base();
  stickers.pages[0].stickers = ["✨", "🌸", "🌈"];
  assert.deepEqual(levels(run(stickers), "stickers"), ["low"]);
  const kind = base();
  kind.pages[2] = { layout: "note", heading: "没写 type" };
  const kr = run(kind);
  assert.deepEqual(levels(kr, "page-kind"), ["high"]);
  assert.ok(hits(kr, "page-kind")[0].fix.includes("写上 type"));
  assert.equal(hits(kr, "page-kind")[0].where, "第 3 个页面");
});

test("同质化：和上一篇风格、封面、内页前三页一样是必须改；体裁、页数一样分别是建议改和可以改", () => {
  const other = base();
  other.copy = { ...other.copy, titles: ["DeepSeek新版会操作电脑，怎么试"], body: "DeepSeek 新版会操作电脑，怎么试？\n\n先装 Harness，其实不难。" };
  const r = run(base(), { history: [sigOf(other)] });
  assert.deepEqual(levels(r, "same-style"), ["high"]);
  assert.deepEqual(levels(r, "same-cover"), ["high"]);
  assert.deepEqual(levels(r, "same-inner"), ["high"]);
  assert.deepEqual(levels(r, "same-recipe"), ["mid"]);
  assert.deepEqual(levels(r, "same-pages"), ["low"]);
  assert.equal(r.metrics.comparedWith, 1);
  // 换掉风格和内页骨架之后，这三条就不该再报
  const fresh = withStyle(base(), "clean");
  fresh.pages = [fresh.pages[0], { type: "content", layout: "steps", items: [{ t: "a" }] }, { type: "content", layout: "clip", clip: { lines: ["x"] } }, { type: "content", layout: "chat", chat: { lines: [{ from: "me", text: "q" }] } }, fresh.pages[4]];
  const fr = run(fresh, { history: [sigOf(other)] });
  for (const rule of ["same-style", "same-inner"]) assert.deepEqual(levels(fr, rule), [], rule);
});

test("同质化：结尾页一字不差、开头写法相同、标题太像，都是建议改", () => {
  const other = withStyle(base(), "clean");
  other.copy = { ...other.copy, titles: ["DeepSeek新版会操作电脑，怎么试"], body: "DeepSeek 新版会操作电脑，怎么试？\n\n先装 Harness，其实不难。" };
  other.pages = [other.pages[0], { type: "content", layout: "steps", items: [{ t: "a" }] }, { type: "content", layout: "steps", items: [{ t: "a" }] }, { type: "content", layout: "steps", items: [{ t: "a" }] }, other.pages[4]];
  const prev = sigOf(other);
  // 结尾页：标题和说明都一样，报两次；只差一个字就只报一次；都不一样就不报
  assert.equal(hits(run(base(), { history: [prev] }), "same-end").length, 2);
  const half = base();
  half.pages[4].text = "换一句说明";
  assert.equal(hits(run(half, { history: [prev] }), "same-end").length, 1);
  const none = base();
  none.pages[4] = { type: "end", layout: "end-note", title: ["工具再新", "也得会用"], text: "下回更新接着答" };
  assert.deepEqual(levels(run(none, { history: [prev] }), "same-end"), []);
  // 开头：两篇都是日期导语才报；一篇日期导语一篇结论不报
  const lead = withBody(base(), "12 月 14 日，DeepSeek 升级了新版。\n\n" + paras(base())[1] + "\n\n你觉得呢？");
  const otherLead = { ...other, copy: { ...other.copy, body: "12 月 14 日，DeepSeek 升级了新版。\n\n先装 Harness，其实不难。" } };
  assert.deepEqual(levels(run(lead, { history: [sigOf(otherLead)] }), "same-opening"), ["mid"]);
  assert.deepEqual(levels(run(lead, { history: [prev] }), "same-opening"), []);
  // 标题太像
  const alike = withTitle(base(), "别只拿DeepSeek聊天，它能干4件事啊");
  assert.deepEqual(levels(run(alike, { history: [sigOf(base())] }), "same-title"), ["mid"]);
});

test("同质化：历史里同一篇自己不算；没有完整特征的历史条目不拿来比；只和最近三篇比标题", () => {
  const self = run(base(), { history: [sigOf(base())] });
  assert.deepEqual(self.findings, [], "拿自己比自己会满盘皆错");
  assert.equal(self.metrics.comparedWith, 0);
  const partial = run(base(), { history: [{ title: "只有字段", style: "notes", cover: "note", pages: null }] });
  assert.deepEqual(partial.findings, [], "pages 为空的特征不参与比较");
  assert.equal(partial.metrics.comparedWith, 0);
  const far = [];
  for (let i = 0; i < 5; i++) far.push({ ...sigOf(base()), title: "第 " + i + " 篇旧笔记", style: "clean", cover: "poster", pages: 9 });
  far[1].title = "别只拿DeepSeek聊天，它能干4件";
  assert.deepEqual(levels(run(base(), { history: far }), "same-title"), [], "四篇之前的标题不比");
  const near = far.slice();
  near[4].title = "别只拿DeepSeek聊天，它能干4件";
  assert.deepEqual(levels(run(base(), { history: near }), "same-title"), ["mid"]);
  assert.deepEqual(levels(run(base(), { history: far.slice(0, 4) }), "same-title"), ["mid"], "只回看最近三篇：第四篇不算，第二篇到第四篇里最像的要报");
});

test("和方案对不对：风格、封面不一致是建议改；页数、内页、体裁没记是可以改", () => {
  assert.deepEqual(levels(run(base(), { plan: { ...PLAN, style: "clean" } }), "plan-style"), ["mid"]);
  assert.deepEqual(levels(run(base(), { plan: { ...PLAN, cover: "chat" } }), "plan-cover"), ["mid"]);
  assert.deepEqual(levels(run(withStyle(base(), "clean"), { plan: { ...PLAN, style: "clean" } }), "plan-style"), []);
  assert.deepEqual(levels(run(base(), { plan: { ...PLAN, pages: 6 } }), "plan-pages"), ["low"]);
  assert.deepEqual(levels(run(base(), { plan: { ...PLAN, inner: ["chat", "clip", "table"] } }), "plan-inner"), ["low"]);
  assert.deepEqual(levels(run(base(), { plan: { ...PLAN, recipe: "qa" } }), "plan-recipe"), ["low"]);
  const noRecipe = base();
  delete noRecipe.meta.recipe;
  assert.deepEqual(levels(run(noRecipe, { plan: PLAN }), "plan-recipe"), ["low"]);
  assert.deepEqual(levels(run(base(), { plan: {} }), "plan-recipe"), [], "没有方案就不比");
});

test("和方案对不对：方案说不放贴纸时，风格自带的贴纸也要显式关掉", () => {
  const cream = withStyle(base(), "cream");
  const creamPlan = { ...PLAN, style: "cream" };
  const r = run(cream, { plan: creamPlan });
  assert.deepEqual(levels(r, "plan-stickers"), ["low"]);
  assert.ok(hits(r, "plan-stickers")[0].message.includes("cream"));
  const off = { ...cream, pages: cream.pages.map((p, i) => (i === 0 ? { ...p, stickers: [] } : p)) };
  assert.deepEqual(levels(run(off, { plan: creamPlan }), "plan-stickers"), []);
  assert.deepEqual(levels(run(cream, { plan: { ...creamPlan, stickers: true } }), "plan-stickers"), []);
  const explicit = base();
  explicit.pages[0].stickers = ["✨"];
  assert.deepEqual(levels(run(explicit, { plan: PLAN }), "plan-stickers"), ["low"]);
  const knowledge = withStyle(base(), "knowledge");
  assert.deepEqual(levels(run(knowledge, { plan: { ...PLAN, style: "knowledge" } }), "plan-stickers"), ["low"], "干货卡风格默认带贴纸");
});

test("已发布过的那种模板笔记，单篇就不通过，连发第二篇分数很低", () => {
  const template = (title) => ({
    meta: { title, style: "cyber" },
    copy: {
      titles: [title],
      body: "12 月 11 日，OpenAI 发布新旗舰 GPT-6.3 Astra。网上跑分满天飞，这篇只说和你有关的 5 件事。\n\n👂 第一次能直接听和看\n声音直接当 token 读。\n\n⏳ 能自己连干一天\n新功能叫 persistent mode。\n\n💰 价格没涨\nAPI 价格和上一版一样。\n\n你最想让它替你干哪件事？",
      tags: ["GPT-6.3", "ChatGPT"],
    },
    pages: [
      { type: "cover", layout: "big-title", kicker: "OpenAI 新旗舰", title: ["GPT-6.3来了", { t: "这5点", mark: "accent" }, "和你有关"], subtitle: "会听会看、能连干一天", tags: ["AI模型", "ChatGPT", "一次讲清"] },
      { type: "content", layout: "points", heading: "第一次，它能直接听和看", items: [{ t: "声音直接当 token 读", d: "以前要先把语音转文字。" }, { t: "还会自己挑重点回看", d: "挑几秒用更高帧率重看。" }, { t: "长视频，成本约为 1/20", d: "对比上一版。" }, { t: "普通人怎么试", d: "丢一段视频或录音，直接提问。" }] },
      { type: "content", layout: "points", heading: "新功能：让它自己干一天", items: [{ t: "官方叫 persistent mode", d: "入口是 Codex。" }, { t: "能连干几个小时到一天多", d: "官方说的。" }, { t: "官方内部评测", d: "给足 24 小时。" }, { t: "别读错这两个数字", d: "是 max 档成绩。" }] },
      { type: "content", layout: "points", heading: "写代码，强在哪", items: [{ t: "终端任务 67.3%", d: "四个模型里最高。" }, { t: "成本约为十分之一", d: "同一项测试。" }, { t: "代码迁移 89.6%", d: "换语言重写。" }, { t: "做网页更讨喜", d: "近八成评审更偏好它。" }] },
      { type: "content", layout: "points", heading: "价格与用量", items: [{ t: "价格：没涨", d: "和上一版一样。" }, { t: "速度：快 25%", d: "标准档、快速档都提速。" }, { t: "用量：3 倍", d: "付费用户拿到的量。" }, { t: "免费版先不用等", d: "名单里没有。" }] },
      { type: "end", title: ["别只刷跑分", "这5点先收藏"], text: "关注我，新模型发布都拆成大白话" },
    ],
  });
  const firstDeck = template("GPT-6.3来了，这5点和你有关");
  const first = run(firstDeck);
  assert.equal(first.pass, false);
  const seen = first.findings.map((f) => f.rule);
  for (const rule of ["ai-phrase", "meta", "emoji-heading", "opening", "layout-monotony", "count-monotony", "cover-template"]) {
    assert.ok(seen.includes(rule), "单篇就该报：" + rule);
  }
  const second = run(template("GPT-6.4来了，这6点和你有关"), { history: [sigOf(firstDeck)] });
  assert.equal(second.pass, false);
  assert.ok(second.high >= 3, "同风格、同封面、同内页骨架都该是必须改，实际必须改 " + second.high + " 项");
  assert.ok(second.score <= 40, "连发第二篇的分数应该很低，实际 " + second.score);
  assert.ok(second.findings.some((f) => f.rule === "same-style" && f.message.includes("GPT-6.3来了")), "提醒里要点名上一篇的标题");
});

test("检查结果的 Markdown：先结论，再按级别排的问题表；竖线不弄散表格", () => {
  const bad = withBody(withTitle(base(), "DeepSeek更新了会替你用电脑干4件事真的假的"), "新版本已发布。\n\n操作电脑已上线。");
  const r = run(bad);
  const md = renderLintMarkdown(r, { title: "某笔记" });
  assert.ok(md.includes("## 检查结果：某笔记"));
  assert.ok(md.includes("**不通过**，得分 " + r.score));
  assert.ok(md.includes(r.high + " 项必须改"));
  assert.ok(md.includes("| 级别 | 位置 | 问题 | 怎么改 |"));
  const mustAt = md.indexOf("| 必须改 | 标题 |");
  const midAt = md.indexOf("| 建议改 | 正文 |");
  const lowAt = md.indexOf("| 可以改 |");
  assert.ok(mustAt > 0 && midAt > mustAt, "必须改的排在建议改前面");
  if (r.low) assert.ok(lowAt > midAt, "可以改的排在最后");
  assert.ok(md.includes("钩子：") && md.includes("风格 notes"));
  const ok = renderLintMarkdown(run(base()));
  assert.ok(ok.includes("**通过**，得分 100"));
  assert.ok(!ok.includes("| 级别 |"), "没有问题就不出表");
  const other = base();
  other.copy = { ...other.copy, titles: ["上|一篇的标题"] };
  const piped = renderLintMarkdown(run(base(), { history: [sigOf(other)] }));
  assert.ok(piped.includes("《上／一篇的标题》"), "问题里的竖线要换成全角");
  assert.ok(!piped.includes("《上|一篇"));
});

test("边界：内页只有前两页相同不算骨架相同；两篇都是“数字打头”才算开头相同", () => {
  const other = withStyle(base(), "clean");
  other.copy = { ...other.copy, titles: ["DeepSeek新版怎么试"], body: "DeepSeek 新版怎么试？\n\n其实不难。" };
  other.pages = [other.pages[0], { type: "content", layout: "points", items: [{ t: "a" }] }, { type: "content", layout: "points", items: [{ t: "a" }] }, { type: "content", layout: "table", table: { columns: ["a"], rows: [["1"]] } }, other.pages[4]];
  const mine = base();
  mine.pages = [mine.pages[0], { type: "content", layout: "points", items: [{ t: "a" }, { t: "b" }] }, { type: "content", layout: "points", items: [{ t: "a" }] }, { type: "content", layout: "checklist", items: [{ t: "a" }] }, mine.pages[4]];
  assert.deepEqual(levels(run(mine, { history: [sigOf(other)] }), "same-inner"), [], "只有前两页相同不算");
  assert.deepEqual(levels(run(mine, { history: [sigOf(other)] }), "same-opening"), []);
  const numA = withBody(withStyle(withTitle(base(), "39.2到61.1，涨了多少"), "clean"), "39.2 到 61.1，涨了。\n\n官方放了 4 个演示。\n\n你觉得呢？");
  const numB = withBody(base(), "61.1 的成绩官方自己测的。\n\n官方放了 4 个演示。\n\n你觉得呢？");
  const r = run(numB, { history: [sigOf(numA)] });
  assert.equal(r.metrics.opening, "number");
  assert.deepEqual(levels(r, "same-opening"), ["mid"]);
});

test("边界：每页都是 4 条算太整齐，都是 5 条不算；正文只有一个数字算太少", () => {
  const by = (n) => {
    const d = base();
    d.pages[1].lines = Array.from({ length: n }, (_, i) => "第" + i + "行");
    d.pages[3].items = Array.from({ length: n }, (_, i) => ({ t: "第" + i + "条" }));
    d.pages[2].table.rows = Array.from({ length: n }, (_, i) => ["甲" + i, "乙" + i]);
    return d;
  };
  assert.deepEqual(levels(run(by(4)), "count-monotony"), ["low"]);
  assert.deepEqual(levels(run(by(5)), "count-monotony"), []);
  const one = withBody(base(), "新版本发布了，有 1 个新功能。\n\n操作电脑已上线，其实还行。\n\n系统要求已公布。\n\n你会试吗？");
  assert.deepEqual(levels(run(one), "vague"), ["low"]);
  assert.deepEqual(levels(run(base()), "vague"), [], "基准正文有两个数字，不算太少");
});

test("边界：段落长度的参差程度不到三成算太整齐，两成多一点也算", () => {
  const mild = ["甲".repeat(26), "乙".repeat(26), "丙".repeat(26), "丁".repeat(14)];
  assert.deepEqual(levels(run(withBody(base(), mild.join("\n\n") + "\n\n你觉得呢？")), "uniform"), ["low"]);
  const varied = ["甲".repeat(26), "丁".repeat(14), "丙".repeat(60), "戊".repeat(30)];
  assert.deepEqual(levels(run(withBody(base(), varied.join("\n\n") + "\n\n你觉得呢？")), "uniform"), []);
});

test("边界：只和最近一篇比风格、封面、内页；更早的那篇不算", () => {
  const older = base();
  older.copy = { ...older.copy, titles: ["更早的一篇，长得一样"] };        // 标题不同才算另一篇
  const newer = withStyle(base(), "clean");
  newer.copy = { ...newer.copy, titles: ["DeepSeek新版怎么试"], body: "DeepSeek 新版怎么试？\n\n其实不难。" };
  newer.pages = [{ type: "cover", layout: "poster", title: ["怎么试"] }, { type: "content", layout: "steps", items: [{ t: "a" }] }, { type: "content", layout: "clip", clip: { lines: ["x"] } }, { type: "content", layout: "chat", chat: { lines: [{ from: "me", text: "q" }] } }, newer.pages[4]];
  const r = run(base(), { history: [sigOf(older), sigOf(newer)] });
  assert.deepEqual(levels(r, "same-style"), []);
  assert.deepEqual(levels(r, "same-cover"), []);
  assert.deepEqual(levels(r, "same-inner"), []);
  assert.equal(r.metrics.comparedWith, 2);
  assert.deepEqual(levels(run(base(), { history: [sigOf(newer), sigOf(older)] }), "same-style"), ["high"], "最近一篇是同风格时就报");
});

test("边界：只有三段、长度相同，不算太整齐；模板脸封面五个条件缺一个就不算", () => {
  const three = ["甲".repeat(26), "乙".repeat(26), "丙".repeat(26)];
  assert.deepEqual(levels(run(withBody(base(), three.join("\n\n") + "\n\n你觉得呢？")), "uniform"), []);
  const withKicker = base();
  withKicker.pages[0] = { type: "cover", layout: "big-title", kicker: "新模型解读", title: ["GPT-6.3来了", { t: "这5点", mark: true }, "和你有关"] };
  assert.deepEqual(levels(run(withKicker), "cover-template"), [], "没有胶囊标签就不算");
  const withPills = base();
  withPills.pages[0] = { type: "cover", layout: "big-title", title: ["GPT-6.3来了", { t: "这5点", mark: true }, "和你有关"], tags: ["AI模型", "ChatGPT"] };
  assert.deepEqual(levels(run(withPills), "cover-template"), [], "没有小标签就不算");
  const twoLines = base();
  twoLines.pages[0] = { type: "cover", layout: "big-title", kicker: "新模型解读", title: ["GPT-6.3来了", { t: "这5点和你有关", mark: true }], tags: ["AI模型", "ChatGPT"] };
  assert.deepEqual(levels(run(twoLines), "cover-template"), [], "不是三行就不算");
  const firstMarked = base();
  firstMarked.pages[0] = { type: "cover", layout: "big-title", kicker: "新模型解读", title: [{ t: "GPT-6.3来了", mark: true }, "这5点", "和你有关"], tags: ["AI模型", "ChatGPT"] };
  assert.deepEqual(levels(run(firstMarked), "cover-template"), [], "强调的不是中间一行就不算");
});
