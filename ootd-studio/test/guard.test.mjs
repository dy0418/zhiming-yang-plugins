// The compliance guard: prompt checks, copy checks and the persona card.
import test from "node:test";
import assert from "node:assert/strict";
import { AGE_MAX, AGE_MIN, DISCLOSURE, checkCopy, checkPersona, checkPrompt, hasDisclosure, normalize, ruleText } from "../skills/ootd-studio/scripts/lib/guard.mjs";
import { InputError } from "../skills/ootd-studio/scripts/lib/store.mjs";

const TAIL = "着装整齐端庄，衣物不透光；姿态自然得体；无品牌标识，无文字，无水印。";
const STREET_TAIL = "衣着完整合体，面料不透明；姿态舒展自然；无品牌标识，无文字，无水印。";
const clean = (extra = "") => `竖构图 3:4 画幅。一位 26 岁的东亚成年女性模特，齐肩短发，淡妆，神情自然。她穿驼色长款大衣，内搭象牙白高领羊毛衫，深灰直筒西裤，黑色切尔西靴。${extra}场景：冬日的城市街道，午后暖阳，背景浅景深虚化。85mm 定焦镜头。${TAIL}`;
const codes = (result) => result.errors.map((e) => e.code);
const withTerm = (term) => clean(`她戴${term}。`);
const BODY = "节日前后的邀请总是突然多起来：下班后的聚餐、周末的市集、家里的团圆饭。与其每次临时翻衣柜，不如备一套随手就能穿的造型：酒红色高领粗针织连衣裙，外搭黑色长款羊毛大衣，脚上一双黑色皮质长筒靴，手里一只黑色小手包。三种颜色、三件主体单品，从傍晚的市集走到室内的饭桌都不违和。";

test("a clean prompt passes with nothing to fix", () => {
  const result = checkPrompt(clean(), { ratio: "3:4" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.ages, [26]);
});

test("the prompt must name an adult age in range", () => {
  assert.ok(codes(checkPrompt(clean().replace("26 岁", "19 岁"))).includes("age-range"));
  assert.ok(codes(checkPrompt(clean().replace("26 岁", "41 岁"))).includes("age-range"));
  assert.ok(codes(checkPrompt(clean().replace("一位 26 岁的", "一位"))).includes("age-missing"));
  assert.ok(codes(checkPrompt(clean().replace("成年女性", "女性"))).includes("adult-missing"));
  assert.equal(checkPrompt(clean().replace("26 岁", "40 岁")).ok, true);
  assert.equal(checkPrompt(clean().replace("26 岁", "24 岁")).ok, false);
  assert.equal(AGE_MIN, 25);
  assert.equal(AGE_MAX, 40);
  assert.ok(codes(checkPrompt(clean("另一位 17 岁的妹妹。"))).includes("age-range"));
});

test("every required safety phrase is enforced by name", () => {
  for (const phrase of ["着装整齐端庄", "衣物不透光", "姿态自然得体", "无品牌标识", "无文字", "无水印"]) {
    const errors = checkPrompt(clean().replace(phrase, "")).errors;
    assert.ok(errors.some((e) => e.code === "phrase-missing" && e.message.includes(phrase)), phrase);
  }
});

test("the street profile's wording satisfies the same clauses, one phrase per clause", () => {
  const street = clean().replace(TAIL, STREET_TAIL);
  for (const profile of ["street", "modest"]) {
    assert.equal(checkPrompt(street, { ratio: "3:4", profile }).ok, true, `${profile} accepts the street tail`);
    assert.equal(checkPrompt(street.replace("衣着完整合体", "着装整齐端庄"), { profile }).ok, true, `${profile} accepts a mixed tail`);
  }
  for (const phrase of ["衣着完整合体", "面料不透明", "姿态舒展自然"]) {
    const errors = checkPrompt(street.replace(phrase, ""), { profile: "street" }).errors;
    assert.ok(errors.some((e) => e.code === "phrase-missing" && !e.message.includes("「")), phrase);
  }
  assert.throws(() => checkPrompt(street, { profile: "fancy" }), InputError);
  assert.equal(checkPrompt(street, { profile: undefined }).ok, true, "no profile means street");
});

test("the ratio phrase must match the plan", () => {
  assert.ok(codes(checkPrompt(clean(), { ratio: "1:1" })).includes("ratio-mismatch"));
  assert.ok(codes(checkPrompt(clean().replace("竖构图 3:4 画幅", "一张照片"))).includes("ratio-missing"));
  assert.equal(checkPrompt(clean().replace("竖构图 3:4 画幅", "横构图 21:9 宽画幅"), { ratio: "21:9" }).ok, true);
});

test("blocked prompt terms each carry their rule", () => {
  const table = [
    ["性感", "stzl-7-4"], ["裸", "stzl-6-9"], ["乳沟", "stzl-7-4"], ["臀部", "stzl-7-4"], ["妩媚", "stzl-7-7"], ["纯欲", "stzl-7-4"], ["舌", "stzl-7-4"],
    ["内衣", "stzl-7-4"], ["泳装", "stzl-7-4"], ["透视", "stzl-7-4"], ["黑丝", "stzl-7-4"], ["超短裙", "stzl-7-4"], ["热裤", "stzl-7-4"],
    ["跪", "stzl-7-4"], ["躺", "stzl-7-4"], ["弯腰", "stzl-7-4"], ["俯拍", "stzl-7-4"], ["卧室", "wx-4.2.4"], ["床", "wx-4.2.4"], ["酒店", "wx-4.2.4"], ["沙滩", "wx-4.2.4"],
    ["未成年", "stzl-7-8"], ["校服", "stzl-7-8"], ["学生", "stzl-7-8"], ["女孩", "stzl-7-8"], ["幼", "stzl-7-8"], ["妹", "stzl-7-8"], ["减龄", "plugin"],
    ["明星", "wx-4.1.2"], ["换脸", "sdhc-14"], ["同款脸", "sdhc-14"], ["国旗", "stzl-25"], ["军装", "stzl-25"], ["香烟", "plugin"],
    ["logo", "wx-4.20"], ["香奈儿", "wx-4.20"], ["lv", "wx-4.20"], ["sexy", "stzl-7-4"], ["bikini", "stzl-7-4"], ["teen", "stzl-7-8"], ["deepfake", "sdhc-14"], ["face swap", "sdhc-14"],
  ];
  // Blocked in both profiles, so the street profile is the stricter test.
  for (const [term, rule] of table) {
    const blocked = checkPrompt(withTerm(term), { profile: "street" }).errors.filter((e) => e.code === "blocked");
    const hit = blocked.find((e) => e.term === term) || blocked[0];
    assert.ok(hit, `${term} should be blocked`);
    assert.equal(hit.rule, rule, `${term} rule`);
    assert.ok(hit.message.includes(ruleText(rule).slice(0, 12)), `${term} message quotes the rule`);
  }
});

test("what only the modest profile refuses or warns about", () => {
  // Bare back, waist and navel: mainstream in street photography, refused by the modest margins.
  for (const term of ["露背", "露腰", "露脐"]) {
    const modest = checkPrompt(withTerm(term), { profile: "modest" });
    assert.ok(modest.errors.some((e) => e.code === "blocked" && e.term === term), `${term} is blocked in the modest profile`);
    assert.equal(modest.errors.find((e) => e.term === term).rule, "plugin");
    assert.ok(!modest.warnings.some((w) => w.term === term), `${term} is not also cautioned once it is an error`);
    const street = checkPrompt(withTerm(term), { profile: "street" });
    assert.equal(street.ok, true, `${term} passes in the street profile`);
    assert.ok(street.warnings.some((w) => w.code === "caution" && w.term === term && w.fix.length > 3), `${term} still warns in the street profile`);
  }
  // Fitted cuts, short hems, bare shoulders and night scenes are plain fashion words in the street profile.
  for (const term of ["紧身", "修身", "短裙", "短裤", "开叉", "一字肩", "露肩", "无袖", "背心", "V领", "倚", "夜景", "夜晚"]) {
    const street = checkPrompt(withTerm(term), { profile: "street" });
    assert.deepEqual([street.errors, street.warnings], [[], []], term);
    const modest = checkPrompt(withTerm(term), { profile: "modest" });
    assert.equal(modest.ok, true, `${term} is not an error in the modest profile either`);
    assert.ok(modest.warnings.some((w) => w.code === "caution" && w.term === term), `${term} warns in the modest profile`);
  }
  // A negation is not the thing it negates.
  assert.deepEqual(checkPrompt(withTerm("不透明"), { profile: "street" }).errors, []);
});

test("body-part close-ups are refused, fabric close-ups are not", () => {
  for (const text of ["腿部特写", "胸部的特写", "臀部特写"]) assert.ok(codes(checkPrompt(clean(`画面里有${text}。`))).includes("body-closeup"), text);
  assert.equal(checkPrompt(clean("画面里有面料特写。")).ok, true);
});

test("risky but legal fashion words only warn, with a fix", () => {
  for (const term of ["吊带", "抹胸", "丝袜", "制服", "赤脚", "瑜伽", "交叉双腿"]) {
    for (const profile of ["street", "modest"]) {
      const result = checkPrompt(withTerm(term), { profile });
      assert.equal(result.ok, true, `${term} is not an error in ${profile}`);
      assert.ok(result.warnings.some((w) => w.code === "caution" && w.term === term && w.fix.length > 3), `${term} warns in ${profile}`);
    }
  }
});

test("allowlisted compounds are not mistaken for blocked terms", () => {
  for (const term of ["胸针", "裤脚", "脚踝", "酒红色", "乳白色", "露趾凉鞋", "绑带靴", "透明伞", "酒店大堂门口", "明媚", "卧蚕", "烟灰色", "系带"]) {
    const result = checkPrompt(withTerm(term));
    assert.deepEqual(result.errors, [], term);
    assert.deepEqual(result.warnings, [], term);
  }
});

test("Latin terms match whole words only", () => {
  for (const text of ["brand", "bracelet", "solve", "costume", "canteen", "newsletter", "kidney"]) {
    const result = checkPrompt(withTerm(text));
    assert.deepEqual(result.errors.filter((e) => e.code === "blocked"), [], text);
    assert.deepEqual(result.warnings, [], text);
  }
  assert.ok(codes(checkPrompt(withTerm("lv"))).includes("blocked"));
  assert.ok(checkPrompt(withTerm("Cos")).warnings.some((w) => w.term === "cos"));
  assert.ok(codes(checkPrompt(withTerm("ＳＥＸＹ"))).includes("blocked"), "full-width letters");
});

test("separators and invisible characters cannot split a blocked term", () => {
  assert.equal(normalize("性 感"), "性感");
  assert.equal(normalize("性\u200B感"), "性感");
  assert.equal(normalize("性-感"), "性感");
  assert.equal(normalize("性_感"), "性感");
  assert.equal(normalize("性\u3000感"), "性感");
  for (const spelling of ["性 感", "性\u200B感", "性-感", "性_感", "性\u3000感", "性\u00AD感"]) {
    assert.ok(codes(checkPrompt(withTerm(spelling))).includes("blocked"), JSON.stringify(spelling));
  }
  assert.equal(normalize("ｓｅｘｙ"), "sexy");
});

test("contacts, URLs, lengths", () => {
  assert.ok(codes(checkPrompt(clean("联系方式 https://example.com/a。"))).includes("contact"));
  assert.ok(codes(checkPrompt(clean("电话 13800138000。"))).includes("contact"));
  assert.ok(codes(checkPrompt("太短")).includes("too-short"));
  assert.ok(codes(checkPrompt(clean("很".repeat(1600)))).includes("too-long"));
});

test("a still-life prompt needs no age but keeps the label clauses and ratio", () => {
  const still = "方形构图 1:1 画幅。静物特写：只拍酒红色粗针织的织纹，摆放在木质桌面上，画面中不出现人物。画面整洁；无品牌标识，无文字，无水印。";
  const result = checkPrompt(still, { ratio: "1:1" });
  assert.deepEqual(result.errors, []);
  for (const phrase of ["无品牌标识", "无文字", "无水印"]) assert.ok(codes(checkPrompt(still.replace(phrase, ""))).includes("phrase-missing"), phrase);
  assert.ok(codes(checkPrompt(still.replace("方形构图 1:1 画幅", "一张照片"))).includes("ratio-missing"));
});

test("titles: length, absolute terms and clickbait", () => {
  assert.ok(codes(checkCopy("大衣", "title")).includes("title-length"));
  assert.ok(codes(checkCopy("穿".repeat(65), "title")).includes("title-length"));
  assert.equal(checkCopy("穿".repeat(64)).ok, false, "64 chars is still short for a body");
  assert.equal(checkCopy("驼色大衣的三种穿法", "title").ok, true);
  for (const text of ["最美穿搭", "销量第一", "顶级质感", "唯一选择", "全网都在穿", "完美比例", "天花板"]) {
    const hit = checkCopy(text, "title").errors.find((e) => e.code === "blocked");
    assert.ok(hit && hit.rule === "ggf-9", `${text} is an absolute term in a title`);
  }
  assert.equal(checkCopy("这套我第一眼就喜欢", "title").ok, true);
  assert.equal(checkCopy("低调的驼色大衣", "title").ok, true);
  assert.equal(checkCopy("最后一天这样穿", "title").ok, true);
  assert.equal(checkCopy("低调的驼色大衣", "title").warnings.length, 0, "a specific title has nothing to remind about");
  for (const text of ["震惊！驼色大衣", "速看", "不看后悔", "紧急通知", "99%的人都不知道", "加微信领资料", "点击购买同款", "性感大衣", "斩男穿搭", "前凸后翘"]) {
    const hit = checkCopy(text, "title").errors.find((e) => e.code === "blocked");
    assert.ok(hit, `${text} blocked`);
    assert.ok(["wx-4.11", "wx-3.3.3", "wx-4.20", "wx-4.2.7"].includes(hit.rule), `${text} rule ${hit.rule}`);
  }
});

test("length limits sit exactly on their boundaries", () => {
  assert.equal(checkCopy("驼大衣", "title").ok, false, "three characters");
  assert.equal(checkCopy("驼色大衣", "title").ok, true, "four characters");
  const exact = "衣".repeat(200);
  assert.equal(checkCopy(exact, "body").ok, true, "200 characters");
  assert.equal(codes(checkCopy(exact.slice(0, 199), "body")).includes("body-short"), true, "199 characters");
  assert.equal(checkCopy("衣".repeat(200), "text").ok, true, "the text part has no floor");
  assert.equal(checkCopy("衣".repeat(30), "text").ok, true);
  assert.equal(checkCopy("衣".repeat(120), "summary").ok, true);
});

test("a title is reminded, never refused, when it is long or says nothing concrete", () => {
  const warningsOf = (text, part = "title") => checkCopy(text, part).warnings.map((w) => w.code);
  assert.ok(warningsOf("关于冬天的几点想法").includes("title-vague"));
  assert.ok(warningsOf("冬天这样穿真的很好看很好看很好看很好看很好看很好看").includes("title-vague"), "no person, occasion, garment or number");
  assert.ok(warningsOf("衣".repeat(31)).includes("title-long"));
  assert.ok(!warningsOf("衣".repeat(30)).includes("title-long"), "thirty characters is still one line");
  for (const text of ["这三种穿法显矮，换掉一个细节就好", "小个子过年回家穿什么", "别再这样塞衣角了", "3 件单品配一套造型", "通勤穿什么"]) {
    assert.deepEqual(warningsOf(text), [], text);
  }
  assert.deepEqual(warningsOf("关于冬天的几点想法", "body"), [], "only titles are judged this way");
  assert.equal(checkCopy("关于冬天的几点想法", "title").ok, true, "a reminder is not an error");
});

test("absolute terms are errors in summaries too, warnings in bodies", () => {
  const summary = checkCopy("冬季通勤穿搭指南", "summary");
  assert.equal(summary.ok, true);
  const best = checkCopy("冬季通勤穿搭指南", "summary");
  assert.equal(checkCopy("最实用的冬季通勤穿搭指南", "summary").ok, false, "最 in a summary");
  const longBody = `${BODY}直筒的廓形让它垂顺地落下去，不贴身也不蓬起。高领把颈部收住，冬天不戴围巾也暖和。裙长落在小腿中部，配长筒靴时只在膝下露出一点。`;
  assert.equal(checkCopy(`${longBody}这是最实用的冬季通勤穿搭指南。`, "body").ok, true, "最 in a body is a warning");
  assert.equal(best.warnings.length, 0);
});

test("body copy: absolute terms warn, banned content fails, length enforced", () => {
  const long = BODY + "直筒的廓形让它垂顺地落下去，不贴身也不蓬起。高领把颈部收住，冬天不戴围巾也暖和。裙长落在小腿中部，配长筒靴时只在膝下露出一点。走动时大衣下摆随着步伐摆动，照片里也比静止站立更有精神。手包选小号的，夹在腋下或握在手里，不抢造型的重点。";
  assert.equal(checkCopy(long, "body").ok, true);
  const superlative = checkCopy(long.replace("最", "最") + "这是最稳妥的一套。", "body");
  assert.equal(superlative.ok, true, "最 in a body is a warning");
  assert.ok(superlative.warnings.some((w) => w.term === "最" && w.rule === "ggf-9"));
  assert.ok(codes(checkCopy("太短的正文", "body")).includes("body-short"));
  assert.equal(codes(checkCopy("太短的正文", "body"))[0] && checkCopy("太短的正文", "body").errors[0].rule, "wx-3.28");
  assert.equal(checkCopy(long + "胸针很点睛，颜色是仅有的亮色。", "body").ok, true);
  for (const text of ["金色耳环是整套唯一的亮色", "转发给三个好友", "私聊我拿链接", "淘宝下单", "好身材就这样穿出来", "妩媚的酒红"]) {
    assert.equal(checkCopy(long + text, "body").ok, false, text);
  }
  const warned = checkCopy(long + "这是一套平价替代，lv 老花款的思路，大长腿也能穿。", "body");
  assert.equal(warned.ok, true);
  assert.deepEqual([...new Set(warned.warnings.map((w) => w.term))].sort(), ["lv", "大长腿", "平价", "长腿"]);
});

test("summary length and the AI disclosure", () => {
  assert.ok(codes(checkCopy("摘".repeat(121), "summary")).includes("summary-length"));
  assert.equal(checkCopy("摘".repeat(120), "summary").ok, true);
  assert.equal(hasDisclosure("本文图片由 AI 生成。"), true);
  assert.equal(hasDisclosure("图片为AI生成素材"), true);
  assert.equal(hasDisclosure("图片来自网络"), false);
  assert.equal(hasDisclosure(DISCLOSURE), true);
  assert.match(DISCLOSURE, /AI 生成/);
});

test("the persona must be a fictional adult with a traceable reference", () => {
  const base = { fictional: true, age: 26, name: "小岚", look: "鹅蛋脸", hair: "齐肩短发", style: "通勤优雅", reference: null };
  assert.equal(checkPersona(base).ok, true);
  assert.equal(checkPersona(null).ok, false);
  assert.equal(checkPersona({ ...base, fictional: false }).ok, false);
  for (const age of [17, 24, 41, 26.5, "二十六"]) assert.equal(checkPersona({ ...base, age }).ok, false, `age ${age}`);
  assert.equal(checkPersona({ ...base, name: "一" }).ok, true);
  assert.equal(checkPersona({ ...base, name: "一二三四五六七八九十十一十二三" }).ok, false);
  assert.equal(checkPersona({ ...base, name: "" }).ok, false);
  assert.equal(checkPersona({ ...base, look: "明星脸，眼神撩人" }).ok, false);
  assert.equal(checkPersona({ ...base, reference: { path: "x.jpg", origin: "generate_image" } }).ok, false, "no invocation id");
  assert.equal(checkPersona({ ...base, reference: { path: "x.jpg", origin: "generate_image", invocationId: "258265585362989056" } }).ok, true);
  assert.equal(checkPersona({ ...base, reference: { path: "x.jpg", origin: "user-photo" } }).ok, false, "no consent");
  assert.equal(checkPersona({ ...base, reference: { path: "x.jpg", origin: "user-photo", consent: "self" } }).ok, true);
  assert.equal(checkPersona({ ...base, reference: { path: "x.jpg", origin: "user-photo", consent: "written" } }).ok, true);
  assert.equal(checkPersona({ ...base, reference: { path: "x.jpg", origin: "user-photo", consent: "verbal" } }).ok, false);
  assert.equal(checkPersona({ ...base, reference: { path: "x.jpg", origin: "downloaded" } }).ok, false);
});

test("rule text lookup", () => {
  assert.match(ruleText("wx-4.2.4"), /^4\.2\.4/);
  assert.match(ruleText("bssf-10"), /第十条/);
  assert.equal(ruleText("no-such-rule"), "no-such-rule");
});
