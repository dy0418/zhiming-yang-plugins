// 创作方案（plan）的测试：轮换规则、确定性、三份数据文件之间对不对得上。在插件目录下运行：
//   node --test "test/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import * as plan from "../skills/xhs-note/scripts/lib/plan-core.mjs";
import * as deck from "../skills/xhs-note/scripts/lib/deck-core.mjs";

const layouts = deck.loadLayouts();
const rules = deck.loadRules();
const recipes = plan.loadRecipes();
const styles = deck.loadStyles();
const make = (opts) => plan.makePlan({ recipes, rules, layouts, seed: "2026-12-15", ...opts });

/** 一篇够用的历史特征：没写的字段就是“上一篇没记录”，轮换不该被它卡住。 */
const sig = (extra) => ({
  title: "上一篇", style: "cyber", swatch: null, recipe: null, cover: "big-title", coverLines: 3, markAt: 1, hasKicker: true, hasTagPills: true,
  inner: ["points", "points", "points", "points"], innerCounts: [4, 4, 4, 4], pages: 7, endLayout: "end", endTitle: "先点赞收藏", endText: "关注我",
  opening: "date-lead", firstLine: "12 月 11 日，OpenAI 发布了", titleHooks: ["number"], seed: null, ...extra,
});

test("三份数据文件对得上：体裁引用的风格、版式、钩子、开头、结尾都存在", () => {
  const styleIds = styles.styles.map((s) => s.id);
  const hookIds = Object.keys(rules.hooks);
  assert.ok(recipes.recipes.length >= 6, "至少要有六个体裁，轮换才有得换");
  for (const r of recipes.recipes) {
    for (const key of ["looks", "covers", "inner", "end", "openings", "endings", "hooks", "roles", "kinds"]) assert.ok(Array.isArray(r[key]) && r[key].length, r.id + "." + key);
    for (const k of r.kinds) assert.ok(recipes.kinds[k], r.id + " 的选题类型 " + k + " 不存在");
    for (const s of r.looks) assert.ok(styleIds.includes(s), r.id + " 的风格 " + s + " 不存在");
    for (const c of r.covers) assert.ok(layouts.cover.includes(c), r.id + " 的封面 " + c + " 不是封面版式");
    for (const slot of r.inner) {
      assert.ok(Array.isArray(slot) && slot.length, r.id + " 的内页位置要给可选版式");
      for (const l of slot) assert.ok(layouts.content.includes(l), r.id + " 的内页 " + l + " 不是内页版式");
    }
    for (const e of r.end) assert.ok(layouts.end.includes(e), r.id + " 的结尾 " + e + " 不是结尾版式");
    for (const o of r.openings) assert.ok(recipes.openings[o], r.id + " 的开头 " + o + " 不存在");
    for (const e of r.endings) assert.ok(recipes.endings[e], r.id + " 的结尾互动 " + e + " 不存在");
    for (const h of r.hooks) assert.ok(hookIds.includes(h), r.id + " 的钩子 " + h + " 不存在");
    assert.equal(r.roles.length, r.inner.length, r.id + " 的 roles 要和内页位置一一对应");
    const [lo, hi] = r.innerCount;
    assert.ok(1 <= lo && lo <= hi && hi <= r.inner.length, r.id + " 的 innerCount " + r.innerCount + " 超出内页位置数");
    assert.ok(r.looks.length >= 1 && r.covers.length >= 1 && r.end.length >= 1 && r.voice && r.tips, r.id + " 缺字段");
  }
  for (const id of ["news", "howto", "list", "opinion", "compare"]) assert.ok(recipes.recipes.some((r) => r.kinds.includes(id)), "没有适合 " + id + " 的体裁");
});

test("规则文件里的正则都能编译，词表格式正确", () => {
  assert.ok(Array.isArray(rules.banned) && rules.banned.length >= 40);
  for (const row of rules.banned) assert.equal(row.length, 2, "banned 每项是 [类别, 词]：" + row);
  for (const id of Object.keys(rules.hooks)) {
    assert.ok(rules.hooks[id].name && rules.hooks[id].tip, "钩子 " + id + " 缺 name 或 tip");
    new RegExp(rules.hooks[id].test, "u");
  }
  new RegExp(rules.clickbait.test, "u");
  new RegExp(rules.emojiHeading, "u");
  for (const p of [...rules.metaPatterns, ...rules.enumPatterns, ...rules.hedgePatterns, ...rules.cannedEndings]) new RegExp(p);
  for (const key of ["aiPhrases", "colloquial"]) assert.ok(Array.isArray(rules[key]) && rules[key].length >= 10, key);
  assert.equal(typeof rules.titleHookMinimum, "number");
});

test("版式清单：三类版式齐全；既像封面又像内页的版式，不写 type 就认不出", () => {
  for (const k of ["cover", "content", "end"]) assert.ok(layouts[k].length >= 2, k);
  for (const s of layouts.sparse) assert.ok(layouts.content.includes(s), "sparse 里的 " + s + " 不是内页版式");
  for (const must of ["poster", "number", "headline", "split-title", "sticky", "note", "chat"]) assert.ok(layouts.cover.includes(must), "封面缺 " + must);
  for (const must of ["table", "stats", "checklist", "clip", "timeline", "callout", "note", "chat"]) assert.ok(layouts.content.includes(must), "内页缺 " + must);
  assert.ok(layouts.end.includes("end-note"));
  assert.ok(layouts.end.every((e) => !layouts.cover.includes(e) && !layouts.content.includes(e)), "结尾版式不该和别的混用");
  // note 和 chat 两种页面都能用：这是有意为之，所以这种页面必须写 type
  const shared = [...new Set(deck.sharedLayouts(layouts))].sort();
  assert.deepEqual(shared, ["chat", "note"]);
  for (const l of shared) assert.equal(deck.pageKind({ layout: l }, layouts), null, l + " 不写 type 不该被猜成某一类");
  assert.equal(deck.pageKind({ type: "content", layout: "note" }, layouts), "content");
  assert.equal(deck.pageKind({ type: "cover", layout: "chat" }, layouts), "cover");
  assert.equal(deck.pageKind({ layout: "points" }, layouts), "content");
  assert.equal(deck.pageKind({ layout: "poster" }, layouts), "cover");
  assert.equal(deck.pageKind({}, layouts), null);
  assert.equal(deck.pageKind({ layout: "zzz" }, layouts), null);
});

test("inferKind 从标题猜类型，猜不出按 news", () => {
  assert.equal(plan.inferKind("DeepSeek 自动电脑操作怎么配置"), "howto");
  assert.equal(plan.inferKind("iPhone 和华为 Mate 差别有多大"), "compare");
  assert.equal(plan.inferKind("新手养猫避坑清单"), "list");
  assert.equal(plan.inferKind("别再乱买显卡了，我的看法"), "opinion");
  assert.equal(plan.inferKind("DeepSeek V4.1-Flash-1214 发布"), "news");
  assert.equal(plan.inferKind(""), "news");
});

test("同样的输入得到同样的方案，换一个 pick 换一套", () => {
  const strip = (p) => ({ ...p, generatedAt: null });      // 生成时间每次都不一样，比的时候去掉
  const a = strip(make({ title: "DeepSeek V4.1-Flash-1214 发布", history: [sig()] }));
  const b = strip(make({ title: "DeepSeek V4.1-Flash-1214 发布", history: [sig()] }));
  assert.deepEqual(a, b);
  const picks = new Set([0, 1, 2, 3, 4].map((pick) => {
    const p = make({ title: "DeepSeek V4.1-Flash-1214 发布", history: [sig()], pick });
    return [p.recipe, p.style, p.cover, p.inner.join(">")].join("|");
  }));
  assert.ok(picks.size >= 3, "五个 pick 至少给出三套不同的方案，实际 " + picks.size);
});

test("hashText 和 makeRng 可复现，不同种子序列不同", () => {
  assert.equal(plan.hashText("abc"), plan.hashText("abc"));
  assert.notEqual(plan.hashText("abc"), plan.hashText("abd"));
  const r1 = plan.makeRng(42), r2 = plan.makeRng(42), r3 = plan.makeRng(43);
  const seq = (r) => [r(), r(), r()];
  assert.deepEqual(seq(r1), seq(r2));
  assert.notDeepEqual(seq(plan.makeRng(42)), seq(r3));
  for (const v of seq(plan.makeRng(7))) assert.ok(v >= 0 && v < 1);
});

test("上一篇的体裁这次不用；上一篇没记录体裁时不卡住", () => {
  for (const id of ["brief", "qa", "memo", "data"]) {
    for (let pick = 0; pick < 6; pick++) {
      const p = make({ title: "某模型发布", history: [sig({ recipe: id })], pick });
      assert.notEqual(p.recipe, id, "pick " + pick + " 又选了上一篇的体裁 " + id);
    }
  }
  const p = make({ title: "某模型发布", history: [sig({ recipe: null })] });
  assert.ok(recipes.recipes.some((r) => r.id === p.recipe));
});

test("最近两篇的风格和封面这次不用", () => {
  for (let pick = 0; pick < 8; pick++) {
    const p = make({ title: "某模型发布", history: [sig({ style: "clean", cover: "note" }), sig({ style: "knowledge", cover: "poster" })], pick });
    assert.ok(!["clean", "knowledge"].includes(p.style), "style " + p.style + " 最近用过");
    assert.ok(!["note", "poster"].includes(p.cover), "cover " + p.cover + " 最近用过");
  }
});

test("只回看 LOOKBACK 篇：更早用过的体裁可以再用", () => {
  assert.equal(plan.LOOKBACK, 3);
  const old = ["brief", "qa", "memo", "data"];           // 最早的一篇用了 brief，它在回看范围之外
  const history = old.map((recipe) => sig({ recipe, style: "cyber", cover: "big-title" }));
  const seen = new Set([0, 1, 2, 3, 4, 5].map((pick) => make({ title: "某模型发布", history, pick }).recipe));
  assert.deepEqual([...seen].sort(), ["brief"], "四篇里只有最早的那篇的体裁可以再用");
});

test("内页数量在体裁范围内，且尽量和上一篇不一样", () => {
  for (let pick = 0; pick < 8; pick++) {
    const p = make({ title: "某模型发布", history: [sig({ inner: ["points", "points", "points"], pages: 5 })], pick });
    const r = recipes.recipes.find((x) => x.id === p.recipe);
    assert.ok(p.count >= Math.min(r.innerCount[0], r.inner.length) && p.count <= Math.min(r.innerCount[1], r.inner.length));
    if (r.innerCount[1] > r.innerCount[0]) assert.notEqual(p.count, 3, "上一篇 3 张内页，这次还是 3 张");
    assert.equal(p.pages, p.count + 2);
    assert.equal(p.inner.length, p.count);
    assert.equal(p.roles.length, p.count);
  }
});

test("内页版式来自方案给的位置，相邻不重复，也避开上一篇同一位置的版式", () => {
  for (let pick = 0; pick < 8; pick++) {
    const prev = sig({ inner: ["points", "table", "checklist", "callout"], recipe: null, style: "cyber", cover: "big-title" });
    const p = make({ title: "某模型发布", history: [prev], pick });
    const r = recipes.recipes.find((x) => x.id === p.recipe);
    p.inner.forEach((l, i) => {
      const slot = r.inner[i % r.inner.length];
      assert.ok(slot.includes(l), p.recipe + " 第 " + i + " 个位置没有 " + l);
      if (i && slot.length > 1) assert.notEqual(l, p.inner[i - 1], "相邻两页都是 " + l);
      if (slot.length > 1) assert.notEqual(l, prev.inner[i], "和上一篇同一位置都是 " + l);
    });
  }
});

test("开头写法避开上一篇；标题钩子避开上一篇用过的", () => {
  for (let pick = 0; pick < 8; pick++) {
    const p = make({ title: "某模型发布", history: [sig({ opening: "date-lead", titleHooks: ["number", "warning"] })], pick });
    const r = recipes.recipes.find((x) => x.id === p.recipe);
    assert.notEqual(p.opening, "date-lead");
    assert.ok(r.openings.includes(p.opening));
    for (const h of p.hooks) assert.ok(r.hooks.includes(h), "钩子 " + h + " 不在这个体裁的范围里");
    assert.ok(p.hooks.every((h) => !["number", "warning"].includes(h)) || r.hooks.every((h) => ["number", "warning"].includes(h)), "上一篇的钩子又用上了");
    assert.equal(new Set(p.hooks).size, p.hooks.length, "钩子不重复");
  }
});

test("大字报会指定一个底色，并且避开上一篇用过的底色；别的风格不带底色", () => {
  // 上一篇是清爽白底但改成了粉色底：下一篇如果是大字报，就不能再用这个粉色
  const prev = sig({ style: "clean", swatch: "#FFD1DC", cover: "note", recipe: "memo" });
  const posterPlans = [];
  for (let pick = 0; pick < 40; pick++) {
    const p = make({ title: "某模型发布", history: [prev], pick });
    if (p.style === "poster") {
      posterPlans.push(p);
      assert.ok(recipes.posterSwatches.includes(p.styleOverride), "大字报没给底色：" + p.styleOverride);
      assert.notEqual(p.styleOverride, "#FFD1DC", "上一篇用过的底色又用上了");
    } else {
      assert.equal(p.styleOverride, null, "不是大字报就不该带底色");
    }
  }
  assert.ok(posterPlans.length >= 3, "四十个方案里该有几个大字报，实际 " + posterPlans.length);
  // 大字报自己的六种底色都会被用到，不是只会出一种
  const swatches = new Set(posterPlans.map((p) => p.styleOverride));
  assert.ok(swatches.size >= 2, "大字报该换着用底色，实际只见到 " + [...swatches].join(" "));
});

test("emoji 贴纸只跟着奶油风和手账贴纸走", () => {
  const p = make({ title: "某模型发布", history: [sig()] });
  assert.equal(p.stickers, ["cream", "journal"].includes(p.style));
});

test("选题类型决定体裁范围；类型不认识就按标题猜；没有可用体裁时报错", () => {
  const p = make({ title: "DeepSeek 自动电脑操作怎么配置" });
  assert.ok(recipes.recipes.find((r) => r.id === p.recipe).kinds.includes("howto"));
  assert.equal(p.kind, "howto");
  const q = make({ title: "新手养猫避坑清单", kind: "bogus" });
  assert.equal(q.kind, "list");
  assert.ok(recipes.recipes.find((r) => r.id === q.recipe).kinds.includes("list"));
  assert.throws(() => make({ title: "x", recipes: { ...recipes, recipes: [{ ...recipes.recipes[0], kinds: ["opinion"] }] } }), /没有适合/);
  assert.throws(() => make({ title: "   " }), /选题标题/);
});

test("signaturesFromLog：有目录就读 deck，记了体裁就用记的，只有字段也能用，什么都没有就跳过", () => {
  const good = {
    meta: { title: "t", style: { base: "clean", palette: { bg: "#FFE44A" } }, recipe: "qa", seed: "s" },
    copy: { titles: ["DeepSeek真能用电脑？新手先看3问"], body: "DeepSeek 真能替你用电脑了？\n\n能。官方演示了 4 件事。" },
    pages: [
      { type: "cover", layout: "chat", chat: { lines: [{ from: "me", text: "a" }, { from: "them", text: "b", big: true }] } },
      { type: "content", layout: "table", table: { columns: ["a"], rows: [["1"]] } },
      { type: "content", layout: "checklist", items: [{ t: "x" }, { t: "y" }] },
      { type: "end", layout: "end-note", title: ["工具再新", "也得会用"], text: "下回接着答" },
    ],
  };
  const readDeck = (dir) => (dir === "ok" ? good : dir === "bad" ? { pages: "nope" } : null);
  const log = [
    { title: "旧版记录只有目录", dir: "ok", status: "published", time: "2026-12-14T00:00:00Z", recipe: "brief" },
    { title: "坏 deck", dir: "bad", style: "cyber", cover: "big-title", status: "draft" },
    { title: "只有字段", style: "notes", cover: "note", recipe: "memo", status: "draft" },
    { title: "什么都没有", status: "skipped" },
    "junk",
  ];
  const out = plan.signaturesFromLog(log, readDeck, layouts, rules);
  assert.equal(out.length, 3, "没有信息的条目要跳过");
  assert.equal(out[0].recipe, "brief");                   // 记录里的体裁优先
  assert.equal(out[0].style, "clean");
  assert.equal(out[0].swatch, "#ffe44a");
  assert.deepEqual(out[0].inner, ["table", "checklist"]);
  assert.deepEqual(out[0].innerCounts, [1, 2]);
  assert.equal(out[0].cover, "chat");
  assert.equal(out[0].coverLines, 0, "对话封面没有 title 字段");
  assert.equal(out[0].endLayout, "end-note");
  assert.equal(out[0].opening, "question");
  assert.deepEqual(out[0].titleHooks.sort(), ["identity", "number", "question"]);
  assert.equal(out[0].pages, 4);
  assert.equal(out[1].partial, true);
  assert.equal(out[1].style, "cyber");
  assert.equal(out[2].recipe, "memo");
});

test("renderPlanMarkdown 列出方案的全部要点", () => {
  const p = make({ title: "某模型发布", history: [sig()] });
  const md = plan.renderPlanMarkdown(p, rules);
  for (const word of ["创作方案", "体裁", "风格", "封面", "内页", "页数", "结尾", "开头", "标题钩子", "每一页写什么", p.voice, p.tips, "plan.json"]) {
    assert.ok(md.includes(word), "方案里缺：" + word);
  }
  assert.ok(md.includes(p.recipeName));
  assert.ok(md.includes(plan.styleName(p.style)));
});

test("styleName / layoutName 给得出中文名，不认识的返回原值", () => {
  assert.equal(plan.styleName("notes"), "备忘录");
  assert.equal(plan.styleName("nope"), "nope");
  assert.equal(plan.styleName(""), "");
  assert.equal(plan.layoutName("split-title"), "上下对比");
  assert.equal(plan.layoutName("end-note"), "手写字条结尾");
  assert.equal(plan.layoutName("zzz"), "zzz");
});

test("结尾版式避开上一篇；结尾互动的写法取自这个体裁", () => {
  const seenEnds = new Set();
  for (const r of recipes.recipes) {
    for (const used of r.end) {
      for (const kind of r.kinds) {
        const p = make({ title: "某模型发布", kind, history: [sig({ recipe: "zzz", style: "cyber", cover: "big-title", endLayout: used })], pick: 0 });
        if (p.recipe !== r.id) continue;                       // 这个 pick 选到了别的体裁，换下一个再看
        assert.notEqual(p.end, used, r.id + "：上一篇的结尾版式 " + used + " 又用上了");
        assert.ok(r.end.includes(p.end));
        assert.ok(r.endings.includes(p.ending), r.id + " 的结尾互动要取自它自己的列表");
        seenEnds.add(p.end);
      }
    }
  }
  assert.deepEqual([...seenEnds].sort(), ["end", "end-note"], "两种结尾版式都要用得上");
  // 只有一种结尾可选的体裁（备忘录体只有手写字条），上一篇用过也只好再用，不该卡住
  const memo = make({ title: "某模型发布", history: [sig({ recipe: null, style: "cyber", cover: "big-title", endLayout: "end-note" })] });
  if (memo.recipe === "memo") assert.equal(memo.end, "end-note");
});

test("兜底：最近几篇把能选的都用光了，也不该卡住", () => {
  // 对比类只有“数据对比”一个体裁：最近三篇都是它，也只能再用
  const used = ["data", "data", "data"].map((recipe) => sig({ recipe, style: "poster", cover: "number", endLayout: "end" }));
  const p = make({ title: "A 和 B 差多少", kind: "compare", history: used });
  assert.equal(p.recipe, "data");
  assert.ok(layouts.cover.includes(p.cover));
  // 上一篇第一个内页位置正好是问答体唯一可选的版式：退而求其次，也不能给出 undefined
  for (let pick = 0; pick < 30; pick++) {
    const q = make({ title: "某模型发布", history: [sig({ inner: ["chat", "clip", "table", "callout"], recipe: null, style: "cyber", cover: "big-title" })], pick });
    for (const l of q.inner) assert.ok(layouts.content.includes(l), "pick " + pick + " 给出了无效的内页版式：" + l);
    assert.ok(layouts.cover.includes(q.cover));
    assert.ok(layouts.end.includes(q.end));
  }
});

test("选体裁时把结尾能不能轮开算进去：只有一种结尾可选的体裁先放一放", () => {
  const brief = recipes.recipes.find((r) => r.id === "brief");
  const book = {
    kinds: recipes.kinds, openings: recipes.openings, endings: recipes.endings, posterSwatches: recipes.posterSwatches,
    recipes: [
      { ...brief, id: "two", name: "两种结尾", looks: ["clean"], covers: ["poster"], end: ["end", "end-note"] },
      { ...brief, id: "one", name: "一种结尾", looks: ["doodle"], covers: ["poster"], end: ["end-note"] },
    ],
  };
  const prevNote = sig({ recipe: null, style: "cyber", cover: "big-title", endLayout: "end-note" });
  for (let pick = 0; pick < 12; pick++) {
    const p = plan.makePlan({ title: "某模型发布", kind: "news", recipes: book, rules, seed: "s", pick, history: [prevNote] });
    assert.equal(p.recipe, "two", "上一篇用了字条结尾，只有字条结尾的体裁先不选（pick " + pick + "）");
    assert.equal(p.end, "end");
  }
  // 上一篇是按钮结尾时，两个体裁都轮得开，都会被选到
  const prevButton = sig({ recipe: null, style: "cyber", cover: "big-title", endLayout: "end" });
  const seen = new Set([0, 1, 2, 3, 4].map((pick) => plan.makePlan({ title: "某模型发布", kind: "news", recipes: book, rules, seed: "s", pick, history: [prevButton] }).recipe));
  assert.deepEqual([...seen].sort(), ["one", "two"]);
});

test("开头的写法真的会避开上一篇用过的那一种", () => {
  for (const used of ["conclusion", "question", "scene", "number", "promise"]) {
    let checked = 0;
    for (let pick = 0; pick < 12; pick++) {
      const p = make({ title: "某模型发布", history: [sig({ opening: used })], pick });
      if (recipes.recipes.find((x) => x.id === p.recipe).openings.length < 2) continue;
      assert.notEqual(p.opening, used, "上一篇的开头是 " + used + "，这次又用了（pick " + pick + "）");
      checked += 1;
    }
    assert.ok(checked >= 6, "总得有几套方案能验到 " + used + "，实际 " + checked);
  }
});

test("同一天不同的选题，方案不一样；贴纸只跟着奶油风和手账贴纸走", () => {
  const a = [], b = [], seen = new Set();
  for (let pick = 0; pick < 60; pick++) {
    const sigOf = (p) => [p.recipe, p.style, p.cover].join("|");
    a.push(sigOf(make({ title: "DeepSeek 发布新版本", pick })));
    b.push(sigOf(make({ title: "某品牌发布新款手机", pick })));
    for (const kind of ["news", "howto", "list", "opinion", "compare"]) {
      const p = make({ title: "某模型发布", kind, pick });
      assert.equal(p.stickers, ["cream", "journal"].includes(p.style), p.style + " 的贴纸规则不对");
      seen.add(p.style);
    }
  }
  assert.notDeepEqual(a, b, "选题不同，六十套方案不该完全一样");
  assert.ok(seen.has("journal") && seen.has("cream"), "要轮到手账贴纸和奶油风才算验到贴纸规则，实际见到：" + [...seen].join(" "));
  assert.ok(seen.size >= 12, "六十个方案、五类选题，该见到大部分风格，实际 " + seen.size + " 种");
});
