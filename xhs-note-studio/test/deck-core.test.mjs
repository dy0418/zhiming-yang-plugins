// deck-core 的测试：风格 id、标题行、页面类型、开头分类、钩子识别、一篇笔记的特征。在插件目录下运行：
//   node --test "test/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import * as deck from "../skills/xhs-note/scripts/lib/deck-core.mjs";

const layouts = deck.loadLayouts();
const rules = deck.loadRules();
const styles = deck.loadStyles();

test("styleIdOf：字符串、带覆盖项的对象、没写，都给得出一个内置风格", () => {
  assert.equal(deck.styleIdOf({ meta: { style: "cyber" } }), "cyber");
  assert.equal(deck.styleIdOf({ meta: { style: { base: "poster", palette: { bg: "#FFE44A" } } } }), "poster");
  assert.equal(deck.styleIdOf({ meta: { style: { palette: { bg: "#FFE44A" } } } }), "cream");
  assert.equal(deck.styleIdOf({ meta: {} }), "cream");
  assert.equal(deck.styleIdOf({}), "cream");
  assert.equal(deck.styleIdOf(null), "cream");
  for (const s of styles.styles) assert.equal(typeof s.id, "string");
});

test("swatchOf 只认覆盖项里的六位十六进制底色", () => {
  assert.equal(deck.swatchOf({ meta: { style: { base: "poster", palette: { bg: "#FFE44A" } } } }), "#ffe44a");
  assert.equal(deck.swatchOf({ meta: { style: { palette: { bg: "yellow" } } } }), null);
  assert.equal(deck.swatchOf({ meta: { style: "poster" } }), null);
  assert.equal(deck.swatchOf({ meta: { style: { palette: { bg: "#ABC" } } } }), null);
});

test("titleLines 和渲染器同一个规则：数组一行一项，字符串按换行拆，对象带 mark", () => {
  assert.deepEqual(deck.titleLines(["新手养猫", { t: "这5样", mark: true }, "钱别乱花"]), [
    { t: "新手养猫", mark: false }, { t: "这5样", mark: true }, { t: "钱别乱花", mark: false },
  ]);
  assert.deepEqual(deck.titleLines("周末\n去处清单"), [{ t: "周末", mark: false }, { t: "去处清单", mark: false }]);
  assert.deepEqual(deck.titleLines([{ t: "a", mark: "none" }, { t: "b", mark: false }, { t: "c", mark: "accent" }]), [
    { t: "a", mark: false }, { t: "b", mark: false }, { t: "c", mark: true },
  ]);
  assert.deepEqual(deck.titleLines([{ text: "旧字段名" }]), [{ t: "旧字段名", mark: false }]);
  assert.deepEqual(deck.titleLines(["  ", ""]), []);
  assert.deepEqual(deck.titleLines(undefined), []);
});

test("paragraphsOf 按空行分段，去掉空段", () => {
  assert.deepEqual(deck.paragraphsOf("a\n\n\nb\n \n c\nd\n\n"), ["a", "b", "c\nd"]);
  assert.deepEqual(deck.paragraphsOf(""), []);
  assert.deepEqual(deck.paragraphsOf(null), []);
});

test("classifyOpening：日期导语、提问、数字、场景、结论，其余是 other", () => {
  assert.equal(deck.classifyOpening("12 月 11 日，OpenAI 发布新旗舰 GPT-6.3 Astra。"), "date-lead");
  assert.equal(deck.classifyOpening("昨晚 DeepSeek 把 V4.1 Flash 升级到了 1214 版。"), "date-lead");
  assert.equal(deck.classifyOpening("2026年12月15日，某品牌官宣新机。"), "date-lead");
  assert.equal(deck.classifyOpening("12 月 14 日放假一天。"), "number");                 // 有日期没有“发布”类动词，不算导语
  assert.equal(deck.classifyOpening("昨晚 DeepSeek 把 V4.1 Flash 升级到了 1214 版。"), "date-lead");
  assert.equal(deck.classifyOpening("昨晚刷到热搜，点进去一看是它更新了。"), "scene");   // 时间词后面是刷到，是在讲场景
  assert.equal(deck.classifyOpening("今天打开 App，发现它更新了。"), "other");            // 没有主语动作的“打开”不算场景，也不算导语
  assert.equal(deck.classifyOpening("DeepSeek 真能替你用电脑了？"), "question");
  assert.equal(deck.classifyOpening("39.2 到 61.1，涨了一大截。"), "number");
  assert.equal(deck.classifyOpening("昨晚刷到热搜，点进去一看是它更新了。"), "scene");
  assert.equal(deck.classifyOpening("我上周让它帮我整理文件。"), "scene");
  assert.equal(deck.classifyOpening("先说结论：能用，但别急着撒手。"), "conclusion");
  assert.equal(deck.classifyOpening("别只拿它聊天写文案了。"), "conclusion");
  assert.equal(deck.classifyOpening("官方放了 4 个演示。"), "other");
  assert.equal(deck.classifyOpening(""), "none");
});

test("titleHooks 和 isClickbait 按规则文件识别", () => {
  assert.deepEqual(deck.titleHooks("别只拿DeepSeek聊天，它能干4件事", rules).sort(), ["contrast", "number", "warning"]);
  assert.deepEqual(deck.titleHooks("DeepSeek真能用电脑？新手先看3问", rules).sort(), ["identity", "number", "question"]);
  assert.deepEqual(deck.titleHooks("新版本发布了", rules), ["fresh"]);
  assert.deepEqual(deck.titleHooks("午饭吃什么", rules), []);
  assert.equal(deck.isClickbait("震惊！DeepSeek 会用电脑了", rules), true);
  assert.equal(deck.isClickbait("DeepSeek 会用电脑了", rules), false);
});

test("pageText 取页面上的文字，不含图片地址、风格覆盖项和内部字段", () => {
  const p = { type: "content", layout: "photo-text", name: "配图", image: { src: "secret.jpg", focus: 20 }, style: { base: "clean" },
    heading: "第一单这样找", items: [{ t: "从熟人开始", d: "告诉朋友" }] };
  const text = deck.pageText(p).join("|");
  assert.ok(text.includes("第一单这样找") && text.includes("从熟人开始") && text.includes("告诉朋友"));
  for (const leak of ["secret.jpg", "clean", "photo-text", "配图", "20"]) assert.ok(!text.includes(leak), "不该出现：" + leak);
  assert.deepEqual(deck.pageText({}), []);
  assert.deepEqual(deck.allText({ a: ["x", { b: "y" }], c: 1 }), ["x", "y"]);
});

test("styleDef 按 id 找内置风格", () => {
  assert.equal(deck.styleDef(styles, "notes").name, "备忘录");
  assert.equal(deck.styleDef(styles, "nope"), null);
  assert.equal(deck.styleDef(null, "notes"), null);
});

test("deckSignature 把一篇笔记的长相记全", () => {
  const d = {
    meta: { title: "内部名", style: "clean", recipe: "brief", seed: "seed-1" },
    copy: { titles: ["DeepSeek更新，会替你用电脑了", "备选标题不该算"], body: "12 月 14 日晚，DeepSeek 把 V4.1 Flash 升级到了 1214 版。\n\n第二段。" },
    pages: [
      { type: "cover", layout: "big-title", alt: true, title: ["备选"], kicker: "x" },
      { type: "cover", layout: "big-title", kicker: "DeepSeek 新版本", title: ["DeepSeek更新", { t: "会替你", mark: "accent" }, "用电脑了"], tags: ["AI模型"] },
      { type: "content", layout: "points", items: [{ t: "a" }, { t: "b" }, { t: "c" }, { t: "d" }] },
      { type: "content", layout: "cards", items: [{ t: "a" }, { t: "b" }, { t: "c" }] },
      { layout: "chat", type: "content", chat: { lines: [{ from: "me", text: "q" }, { from: "them", text: "a" }] } },
      { type: "end", layout: "end", title: ["别只刷跑分", "这5点先收藏"], text: "关注我" },
    ],
  };
  const s = deck.deckSignature(d, layouts, rules);
  assert.equal(s.title, "DeepSeek更新，会替你用电脑了");     // 第一个标题才是发布用的
  assert.equal(s.style, "clean");
  assert.equal(s.recipe, "brief");
  assert.equal(s.seed, "seed-1");
  assert.equal(s.cover, "big-title");                        // 备选封面不算
  assert.equal(s.coverLines, 3);
  assert.equal(s.markAt, 1);
  assert.equal(s.hasKicker, true);
  assert.equal(s.hasTagPills, true);
  assert.deepEqual(s.inner, ["points", "cards", "chat"]);
  assert.deepEqual(s.innerCounts, [4, 3, 2]);
  assert.equal(s.pages, 5);
  assert.equal(s.endLayout, "end");
  assert.equal(s.endTitle, "别只刷跑分这5点先收藏");
  assert.equal(s.endText, "关注我");
  assert.equal(s.opening, "date-lead");
  assert.deepEqual(s.titleHooks.sort(), ["benefit", "fresh"]);
  const empty = deck.deckSignature({ pages: [] }, layouts, rules);
  assert.equal(empty.cover, "big-title");
  assert.deepEqual(empty.inner, []);
  assert.equal(empty.pages, 0);
  assert.equal(empty.opening, "none");
});
