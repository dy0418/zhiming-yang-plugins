import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { run, runJson, write, tmp } from "./helpers.mjs";

const S = "shenlun-grade.mjs";

const ANSWER_A = "一是基础设施薄弱。部分农村地区道路、水电、网络等基础设施不完善，制约了产业发展。二是人才短缺。年轻人外流，缺乏懂技术、会经营的人才。三是产业模式单一。以传统种养为主，产业链短，附加值低，抗风险能力弱。四是资金投入不足。财政投入有限，社会资本参与度不高，融资渠道狭窄。五是品牌意识不强。农产品缺乏统一标准和品牌，市场竞争力弱，销售渠道单一，难以形成规模效应，农民收入增长缓慢。";
const LETTER = [
  "关于垃圾分类的倡议书",
  "",
  "各位居民朋友们：",
  "",
  "随着城市生活垃圾量不断增加，垃圾分类已成为改善环境、节约资源的迫切需要。为此，我们向大家发出如下倡议：",
  "",
  "一、学习分类知识。主动了解可回收物、有害垃圾、厨余垃圾和其他垃圾的分类标准，掌握正确的投放方法。",
  "",
  "二、养成分类习惯。在家中设置分类垃圾桶，源头分类、定点投放，不随意丢弃。",
  "",
  "三、带动身边人。向家人、邻居宣传垃圾分类的意义，参与社区组织的志愿服务活动。",
  "",
  "垃圾分类，从我做起。让我们共同行动起来，为建设美丽家园贡献力量。",
  "",
  "XX社区居委会",
  "2026年12月13日",
  "",
].join("\n");
const ESSAY = [
  "以绣花功夫推进基层治理",
  "",
  "基层治理是国家治理的基石。近年来，从“街乡吹哨、部门报到”到“接诉即办”，各地在实践中探索出不少好经验，但也存在力量下沉不够、群众参与不足等问题。推进基层治理现代化，需要下足绣花功夫，在精细化、法治化、智能化上持续用力。",
  "",
  "推进基层治理，要靠精细化找准群众需求。群众的操心事、烦心事往往藏在细节里。把一条条热线电话当成治理的起点，就是从细微处回应群众关切。",
  "",
  "推进基层治理，要靠法治化定分止争。基层是利益矛盾的交汇点，只有把矛盾纠纷化解纳入法治轨道，群众才有稳定的预期。",
  "",
  "推进基层治理，要靠智能化提升效率。数字技术可以让数据少跑路、群众少跑腿，但也要防止重建设轻应用。",
  "",
  "基层治理千头万绪，说到底是做好“人”的文章。把每一针都落在群众需要的地方，治理的成效才会可感可及。",
  "",
].join("\n");

const count = (s) => [...s.replace(/\s/g, "")].length;
const grade = (answer, args) => runJson(S, ["grade", "--answer", answer, "--json", ...args]);

test("grade：归纳概括的字数、要点标记、要点命中和分数区间", () => {
  const a = write("a.txt", ANSWER_A);
  const rubric = write(
    "rubric-a.json",
    JSON.stringify({
      structureScore: 2,
      points: [
        { point: "基础设施薄弱", weight: 3, keywords: ["基础设施"] },
        { point: "人才短缺", weight: 3, keywords: ["人才"] },
        { point: "产业模式单一", weight: 3, keywords: ["产业"] },
        { point: "资金投入不足", weight: 3, keywords: ["资金", "融资"] },
        { point: "品牌意识不强", weight: 3, keywords: ["品牌"] },
        { point: "销售渠道单一", weight: 3, keywords: ["渠道"] },
        // 下面这条换了说法也没写到，应当是未命中
        { point: "技术支撑不足", weight: 0, keywords: ["技术支撑"] },
      ],
    })
  );
  const g = grade(a, ["--type", "归纳概括", "--score", "20", "--limit", "200", "--rubric", rubric]);
  assert.equal(g.type, "归纳概括");
  assert.equal(g.measured.chars, count(ANSWER_A));
  assert.equal(g.measured.han, (ANSWER_A.match(/\p{Script=Han}/gu) || []).length);
  assert.equal(g.measured.chars, g.measured.han + g.measured.punct + g.measured.alnum);
  assert.equal(g.measured.paragraphs, 1);
  assert.equal(g.measured.pointMarks, 5); // 一是到五是
  assert.equal(g.measured.avgSentence, 17.7);
  assert.equal(g.measured.maxSentence, 44);
  // 要点全部命中，分值折算成 18 分，条理格式 2 分另算
  const hits = g.rubric.filter((p) => p.status === "hit");
  assert.equal(hits.length, 6);
  assert.equal(g.rubric.find((p) => p.point === "技术支撑不足").status, "miss");
  assert.equal(g.score.confirmed, 18);
  assert.equal(g.score.pending, 0);
  assert.equal(g.score.structure, 2);
  assert.equal(g.score.high, 20);
  assert.equal(g.rubric[0].para, 1);
  // 只有一段：提示分条
  assert.ok(g.findings.some((f) => /写在一行里|只有一段/.test(f.text)));
  assert.equal(g.warnings.length, 0);
});

test("grade：要点换了说法时脚本判不了，留给人工；match: all 要全部含", () => {
  const a = write("a2.txt", ANSWER_A);
  const rubric = write("rubric-a2.json", JSON.stringify({ points: [{ point: "基础设施", keywords: ["基础设施", "道路"], match: "all" }, { point: "物流体系不健全", weight: 4, keywords: ["物流"] }] }));
  const g = grade(a, ["--type", "归纳概括", "--limit", "200", "--rubric", rubric]);
  assert.equal(g.rubric[0].status, "hit");
  assert.equal(g.rubric[0].hit, "基础设施＋道路");
  assert.equal(g.rubric[1].status, "miss");
  assert.ok(g.score.low < g.score.high);
  // 第一个要点没给分值：按第二个的平均分值 4 计，再一起折算到满分 20，各 10 分
  assert.equal(g.rubric[0].weight, 10);
  assert.equal(g.rubric[1].weight, 10);
  assert.equal(g.score.pending, 10);
  assert.ok(g.warnings.some((w) => /没给分值/.test(w)));

  // 分值合计和满分对不上时按比例折算并提醒
  const off = write("rubric-off.json", JSON.stringify({ points: [{ point: "甲", weight: 6, keywords: ["基础设施"] }, { point: "乙", weight: 6, keywords: ["人才"] }] }));
  const o = grade(a, ["--type", "归纳概括", "--limit", "200", "--rubric", off]);
  assert.equal(o.rubric[0].weight, 10);
  assert.equal(o.rubric[1].weight, 10);
  assert.deepEqual(o.warnings, ["量表的要点分值合计 12 分，满分去掉条理格式分后是 20 分；已按比例折算。"]);
  assert.equal(o.score.high, 20);
});

test("grade：贯彻执行的格式要素按文种判断", () => {
  const b = write("b.txt", LETTER);
  const full = grade(b, ["--type", "贯彻执行", "--score", "25", "--limit", "450", "--genre", "倡议书"]);
  assert.equal(full.genre.group, "书信倡议类");
  assert.deepEqual(full.measured.format, { title: true, salutation: true, signature: true, date: true });
  assert.equal(full.measured.paragraphs, 9);
  assert.equal(full.measured.pointMarks, 3);
  assert.ok(!full.findings.some((f) => f.level === "high"));

  // 同一篇答案当短评写：称谓、落款、日期都是多余的
  const asComment = grade(b, ["--type", "贯彻执行", "--score", "25", "--limit", "450", "--genre", "短评"]);
  assert.equal(asComment.genre.expect.salutation, "无");
  const low = asComment.findings.filter((f) => f.level === "low").map((f) => f.text).join("\n");
  assert.match(low, /写了称谓/);
  assert.match(low, /写了落款/);
  assert.match(low, /写了日期/);

  // 缺称谓和日期的倡议书
  const cut = write("cut.txt", LETTER.replace("各位居民朋友们：", "各位居民朋友们，").replace("XX社区居委会\n2026年12月13日", "").trimEnd());
  const c = grade(cut, ["--type", "贯彻执行", "--score", "25", "--limit", "450", "--genre", "倡议书"]);
  assert.equal(c.measured.format.salutation, false);
  assert.equal(c.measured.format.date, false);
  const high = c.findings.filter((f) => f.level === "high").map((f) => f.text).join("\n");
  assert.match(high, /缺称谓/);
  assert.match(high, /缺日期/);
  // 题干说不要求格式时不查
  const nf = grade(cut, ["--type", "贯彻执行", "--limit", "450", "--genre", "倡议书", "--no-format"]);
  assert.ok(!nf.findings.some((f) => /缺称谓|缺日期/.test(f.text)));
});

test("grade：命令行直接给要点（--points 后跟多个，或写成位置参数）", () => {
  const b = write("b2.txt", LETTER);
  const g = grade(b, ["--type", "贯彻执行", "--score", "25", "--limit", "450", "--points", "学习分类知识|分类标准", "养成分类习惯", "带动身边人|宣传"]);
  assert.equal(g.rubric.length, 3);
  assert.ok(g.rubric.every((p) => p.weight === 8.3));
  assert.equal(g.rubric[0].hit, "学习分类知识");
  assert.equal(g.rubric[0].para, 4); // 正文第一条倡议所在的自然段
  assert.ok(g.rubric.every((p) => p.status === "hit"));
  const h = grade(b, ["--type", "贯彻执行", "--limit", "450", "学习分类知识", "不存在的要点"]);
  assert.equal(h.rubric.length, 2);
  assert.equal(h.rubric[1].status, "miss");
  assert.ok(h.score.low < h.score.high);
  // 分出条理格式分：满分 20 减去 5，两个要点各 7.5
  const s = grade(b, ["--type", "贯彻执行", "--limit", "450", "--structure", "5", "学习分类知识", "养成分类习惯"]);
  assert.equal(s.score.structure, 5);
  assert.equal(s.rubric[0].weight, 7.5);
  // 开关 --no-format 放在要点前面，不吞要点
  const nf = grade(b, ["--type", "贯彻执行", "--limit", "450", "--no-format", "学习分类知识", "养成分类习惯"]);
  assert.equal(nf.rubric.length, 2);
});

test("grade：文章写作看标题、分段、各段字数和字数下限", () => {
  const c = write("c.txt", ESSAY);
  const rubric = write(
    "rubric-c.json",
    JSON.stringify({
      points: [
        { point: "立意紧扣主题", weight: 16, keywords: ["基层治理"] },
        { point: "论证充分", weight: 12 },
        { point: "结构完整", weight: 6 },
        { point: "语言规范", weight: 6 },
      ],
    })
  );
  const g = grade(c, ["--type", "文章写作", "--score", "40", "--min", "1000", "--limit", "1200", "--rubric", rubric]);
  assert.equal(g.measured.format.title, true);
  assert.equal(g.measured.paragraphs, 6);
  assert.deepEqual(g.measured.paraWidths, [11, 110, 66, 55, 48, 49]);
  assert.equal(g.measured.chars, count(ESSAY));
  assert.equal(g.rubric[0].status, "hit");
  assert.equal(g.rubric[1].status, "manual");
  assert.equal(g.score.confirmed, 16);
  assert.equal(g.score.pending, 24);
  const texts = g.findings.map((f) => f.text).join("\n");
  assert.match(texts, /字数不足/);
  assert.match(texts, /3 个中间段不足 150 字/);
  assert.ok(!g.findings.some((f) => /没有检测到标题/.test(f.text)));

  // 去掉标题行：检测不到标题；正文五段够数，不提示段落数
  const lines = ESSAY.split("\n");
  const t = write("t.txt", lines.slice(2).join("\n"));
  const n = grade(t, ["--type", "作文", "--score", "40", "--limit", "1200"]);
  assert.equal(n.type, "文章写作");
  assert.equal(n.measured.format.title, false);
  assert.equal(n.measured.paragraphs, 5);
  const nt = n.findings.map((f) => f.text).join("\n");
  assert.match(nt, /没有检测到标题/);
  assert.ok(!nt.includes("正文只有"));
  assert.equal(n.rubric.length, 0);

  // 有标题但正文只有三段
  const t3 = write("t3.txt", [lines[0], "", lines[2], "", lines[4], "", lines[6]].join("\n"));
  const n3 = grade(t3, ["--type", "文章写作", "--limit", "1200"]);
  assert.equal(n3.measured.format.title, true);
  assert.match(n3.findings.map((f) => f.text).join("\n"), /正文只有 3 段/);

  // 提出对策：数出以对策动词开头的句子
  const d = write("d.txt", "一是加强基础设施建设，改善通行条件。\n二是完善人才政策，吸引年轻人返乡。\n产业模式比较单一。");
  const dg = grade(d, ["--type", "提出对策", "--limit", "200"]);
  assert.equal(dg.measured.counterVerbs, 2);
  assert.equal(dg.measured.pointMarks, 2);
  const none = write("d2.txt", "基础设施不完善，人才缺乏，产业模式单一，资金投入不足，品牌意识不强。");
  assert.match(grade(none, ["--type", "提出对策", "--limit", "200"]).findings.map((f) => f.text).join("\n"), /没有识别到以/);
});

test("grade：Markdown 输出", () => {
  const a = write("a3.txt", ANSWER_A);
  const r = run(S, ["grade", "--answer", a, "--type", "归纳概括", "--limit", "200", "--points", "基础设施|道路", "人才短缺"]);
  assert.equal(r.code, 0, r.text);
  assert.ok(r.stdout.startsWith("# 申论批改测量：归纳概括（20 分）"));
  for (const part of ["## 一、客观测量", "字数（按答题卡格数，含标点）", "## 二、要点比对", "## 三、分数区间", "## 四、脚本发现的问题", "| 1 | 基础设施 | 10 | 基础设施 | 命中（第 1 段） |", "| 2 | 人才短缺 | 10 | 人才短缺 | 命中（第 1 段） |"]) {
    assert.ok(r.stdout.includes(part), `缺少：${part}`);
  }
  const none = run(S, ["grade", "--answer", a, "--type", "归纳概括", "--limit", "200"]);
  assert.ok(none.stdout.includes("没有给评分量表"));
  assert.ok(none.stdout.includes("## 二、脚本发现的问题"));
});

test("rubric：生成量表模板", () => {
  const r = runJson(S, ["rubric", "--type", "贯彻执行", "--score", "25", "--limit", "400", "--genre", "倡议书", "--points", "完善基础设施|道路", "加强宣传"]);
  assert.equal(r.type, "贯彻执行");
  assert.equal(r.genre, "倡议书");
  assert.equal(r.structureScore, 5);
  assert.deepEqual(
    r.points.map((p) => [p.point, p.weight, p.keywords]),
    [
      ["完善基础设施", 10, ["完善基础设施", "道路"]],
      ["加强宣传", 10, ["加强宣传"]],
    ]
  );
  const blank = runJson(S, ["rubric", "--type", "归纳概括", "--score", "20", "--limit", "200"]);
  assert.equal(blank.structureScore, 0);
  assert.equal(blank.points.length, 1);
  const out = join(tmp, "rubric-out.json");
  const w = run(S, ["rubric", "--type", "归纳概括", "--limit", "200", "--points", "甲", "乙", "--out", out]);
  assert.equal(w.code, 0, w.text);
  assert.ok(w.stdout.includes("量表模板已写入"));
  assert.equal(JSON.parse(readFileSync(out, "utf8")).points.length, 2);
});

test("grade：输入有问题时报错并说清原因", () => {
  const a = write("a4.txt", ANSWER_A);
  const bad = (args, re) => {
    const r = run(S, ["grade", "--answer", a, ...args]);
    assert.equal(r.code, 1, `应当报错：${args.join(" ")}`);
    assert.match(r.text, re);
  };
  bad(["--type", "归纳概括"], /必须给字数上限/);
  bad(["--type", "随便", "--limit", "200"], /--type 要填题型/);
  bad(["--type", "归纳概括", "--limit", "200", "--score", "abc"], /--score|满分/);
  const missing = run(S, ["grade", "--answer", join(tmp, "missing.txt"), "--type", "归纳概括", "--limit", "200"]);
  assert.equal(missing.code, 1);
  assert.match(missing.text, /找不到文件/);
  const empty = write("empty.txt", "  \n\n");
  assert.match(run(S, ["grade", "--answer", empty, "--type", "归纳概括", "--limit", "200"]).text, /答案文件是空的/);
  const noAnswer = run(S, ["grade", "--type", "归纳概括", "--limit", "200"]);
  assert.equal(noAnswer.code, 1);
  assert.match(noAnswer.text, /必须给答案文件/);
  const noRubric = write("no-points.json", JSON.stringify({ foo: 1 }));
  assert.match(run(S, ["grade", "--answer", a, "--type", "归纳概括", "--limit", "200", "--rubric", noRubric]).text, /量表里没有要点/);
  const noGenre = run(S, ["rubric", "--type", "贯彻执行", "--limit", "400"]);
  assert.equal(noGenre.code, 1);
  assert.match(noGenre.text, /请用 --genre 给文种/);
  const help = run(S, ["--help"]);
  assert.equal(help.code, 0);
  assert.ok(help.stdout.includes("申论批改的客观测量"));
});
