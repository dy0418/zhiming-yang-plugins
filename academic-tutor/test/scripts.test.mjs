// 三个脚本的回归测试。在插件目录下运行：
//   node --test "test/*.test.mjs"
// 每个测试用独立的临时工作区（--dir 和 CLAUDE_PROJECT_DIR 都指向临时目录），不会写到真实工作区。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(here, "..", "skills", "academic-tutor", "scripts");
const temps = [];
after(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "academic-tutor-test-"));
  temps.push(dir);
  return dir;
}

/**
 * 跑一个脚本。CLAUDE_PROJECT_DIR 指向临时工作区，而当前目录故意换成工作区里另一个空文件夹，
 * 这样默认路径必须靠 CLAUDE_PROJECT_DIR 才能找对——只按当前目录写的脚本会被测出来。
 */
function run(script, argv, ws) {
  const cwd = join(ws, "_cwd");
  mkdirSync(cwd, { recursive: true });
  const r = spawnSync(process.execPath, [join(SCRIPTS, script), ...argv], { encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: ws }, cwd });
  return { code: r.status, out: r.stdout, err: r.stderr, text: r.stdout + r.stderr };
}

/** 在临时目录里写一个 JSON 文件，返回路径。 */
function jsonFile(ws, name, data) {
  const p = join(ws, name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(data, null, 2));
  return p;
}

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
function tree(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? tree(p) : [p.slice(dir.length + 1)];
    });
}

// ---------- 样例数据（都是编的） ----------

const ON = "2026-12-13";
const ITEMS = [
  {
    date: "2026-12-08", subject: "数学", topic: "一元二次方程·判别式", type: "概念不清", evidence: "self", difficulty: 3, source: "月考第 14 题",
    question: "关于 x 的方程 (m-1)x²-2x+1=0 有实数根，求 m 的取值范围", myAnswer: "m≤2", answer: "m≤2 且 m≠1",
    cause: "把“有实数根”一律当成二次方程，漏了二次项系数为 0 的情况", fix: "先判断二次项系数是否为 0，再分情况",
  },
  { date: "2026-12-08", subject: "数学", topic: "一元二次方程·根与系数关系", question: "已知方程两根之和与积，求方程", type: "M", evidence: "draft", cause: "不知道可以用根与系数的关系" },
  { date: "2026-12-09", subject: "math", topic: "有理数/绝对值", question: "化简 |a-2|+|a+3|", type: "C", evidence: "compare", cause: "去绝对值符号时漏了一种情况" },
  { date: "2026-12-10", subject: "英语", topic: "时态·现在完成时", question: "I ___ (live) here since 2020.", type: "K", evidence: "unknown", cause: "现在完成时的结构没掌握" },
  { date: "2026-12-10", subject: "道法", topic: "法律常识", question: "未成年人为什么需要特殊保护", type: "F", evidence: "self", cause: "答题没写教材上的规范表述" },
  { date: "2026-12-11", subject: "语文", topic: "文言文·实词", question: "“之”字用法辨析", type: "R", evidence: "self", cause: "没看懂“之”在句中指代什么" },
];

const EXAM1 = {
  date: "2026-11-20", name: "期中考试", term: "初二上", gradeRank: 120, gradeSize: 500, classRank: 18, classSize: 48,
  subjects: [
    { subject: "语文", score: 102, full: 120 },
    { subject: "数学", score: 88, full: 120, modules: { 有理数: [8, 10], 方程: [6, 12], 几何: [9, 10] } },
    { subject: "英语", score: 95, full: 120 },
  ],
  note: "数学最后两道大题没做完",
};

const SLOT = (start, end, subject, kind, task) => ({ start, end, subject, kind, task });
const PLAN = {
  title: "初二上期末冲刺计划", student: "xiaoming", stage: "junior", start: "2026-12-14", end: "2026-12-27",
  goal: "期末数学从 88 提到 100（满分 120）",
  subjects: [{ subject: "数学", weeklyMin: 250, priority: "主攻" }, { subject: "英语", weeklyMin: 180 }, { subject: "语文", weeklyMin: 100 }],
  week: {
    周一: [SLOT("19:00", "19:40", "数学", "review", "重做到期错题"), SLOT("19:50", "20:30", "数学", "practice", "一元一次方程专项")],
    周二: [SLOT("19:00", "19:40", "英语", "recite", "Unit 6 单词, 课文朗读"), SLOT("19:50", "20:30", "英语", "practice", "阅读理解两篇")],
    周三: [SLOT("19:00", "19:40", "数学", "review", "重做到期错题"), SLOT("19:50", "20:30", "语文", "recite", "古诗文默写")],
    周四: [SLOT("19:00", "19:40", "英语", "recite", "Unit 7 单词"), SLOT("19:50", "20:30", "数学", "practice", "几何证明专项")],
    周五: [SLOT("19:00", "19:30", "语文", "recite", "字词与文学常识")],
    周六: [SLOT("09:00", "10:30", "数学", "mock", "期末模拟卷（限时 90 分钟，按考试时间做完，不对答案）"), SLOT("10:40", "11:40", "英语", "practice", "完形与语法"), SLOT("15:00", "15:30", "语文", "recite", "名著阅读")],
    周日: [],
  },
  phases: [
    { name: "补基础", from: "2026-12-14", to: "2026-12-20", goal: "方程专题正确率到 80%" },
    { name: "整卷训练", from: "2026-12-21", to: "2026-12-27", goal: "一套整卷 100 分以上" },
  ],
  milestones: [{ date: "2026-12-20", goal: "方程专题 20 题对 16 题以上" }],
  offDays: ["2026-12-25"],
  notes: { profile: "期中数学 88/120，方程模块 6/12。", principles: ["先复习后新学", "每天先做最难的那一科"], fallback: "每天至少重做 3 道到期错题", parentTips: ["每周日晚上一起复盘 15 分钟"] },
};

function planWs(overrides = {}, base = PLAN) {
  const ws = workspace();
  const file = jsonFile(ws, "plan.json", { ...base, ...overrides });
  return { ws, file, out: join(ws, "out", "plan.md") };
}

function seedErrors(ws) {
  const file = jsonFile(ws, "items.json", ITEMS);
  const r = run("errors.mjs", ["add", "--student", "xiaoming", "--file", file, "--on", ON], ws);
  assert.equal(r.code, 0, r.text);
  return join(ws, "study-tutor", "xiaoming", "errors.json");
}

// ================= errors.mjs =================

test("errors add：入账后按间隔排好首次复习，学科名和错因写法被规范，--dir 指定时不写默认目录", () => {
  const ws = workspace();
  const file = jsonFile(ws, "items.json", ITEMS);
  const r = run("errors.mjs", ["add", "--dir", join(ws, "data"), "--student", "xiaoming", "--file", file, "--on", ON], ws);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /已入账 6 条（第 1–6 号）/);
  const book = readJson(join(ws, "data", "xiaoming", "errors.json"));
  assert.equal(book.entries.length, 6);
  assert.deepEqual(book.intervals, [1, 3, 7, 15, 30]);
  assert.deepEqual(book.entries.map((e) => e.id), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(book.entries.map((e) => e.due), Array(6).fill("2026-12-14"));
  assert.deepEqual(book.entries.map((e) => e.subject), ["数学", "数学", "数学", "英语", "政治", "语文"]);
  assert.deepEqual(book.entries.map((e) => e.type), ["K", "M", "C", "K", "F", "R"]);
  assert.deepEqual(book.entries.map((e) => e.evidence), ["self", "draft", "compare", "unknown", "self", "self"]);
  assert.equal(book.entries[3].confidence, "low", "依据不明时把握应记为低");
  assert.deepEqual(tree(ws).filter((f) => f.startsWith("study-tutor")), [], "给了 --dir 就不应再写默认目录");
});

test("errors add：默认写到 工作区/study-tutor/<学生代号>/，自定义间隔生效", () => {
  const ws = workspace();
  const file = jsonFile(ws, "items.json", { intervals: [2, 5], entries: [ITEMS[0]] });
  const r = run("errors.mjs", ["add", "--student", "kid-a", "--file", file, "--on", ON], ws);
  assert.equal(r.code, 0, r.text);
  const book = readJson(join(ws, "study-tutor", "kid-a", "errors.json"));
  assert.deepEqual(book.intervals, [2, 5]);
  assert.equal(book.entries[0].due, "2026-12-15");
});

test("errors add：粗心、未知错因、缺字段、真实姓名式的学生代号、晚于入账日的日期都会被拦下", () => {
  const ws = workspace();
  const cases = [
    [{ ...ITEMS[0], type: "粗心" }, /粗心不是归因结论/],
    [{ ...ITEMS[0], type: "X" }, /不在口径里/],
    [{ ...ITEMS[0], cause: "" }, /缺 cause/],
    [{ ...ITEMS[0], topic: "" }, /缺 topic/],
    [{ ...ITEMS[0], difficulty: 9 }, /difficulty 要在 1 到 5 之间/],
    [{ ...ITEMS[0], date: "2026-12-14" }, /晚于入账日/],
    [{ ...ITEMS[0], date: "2026-13-40" }, /不是有效日期/],
  ];
  for (const [item, re] of cases) {
    const file = jsonFile(ws, "bad.json", [item]);
    const r = run("errors.mjs", ["add", "--student", "xiaoming", "--file", file, "--on", ON], ws);
    assert.equal(r.code, 1, `应当拒绝：${JSON.stringify(item)}\n${r.text}`);
    assert.match(r.text, re);
  }
  for (const slug of ["小明", "../kid", "a/b", "", "x".repeat(40)]) {
    const file = jsonFile(ws, "ok.json", [ITEMS[0]]);
    const r = run("errors.mjs", ["add", "--student", slug, "--file", file, "--on", ON], ws);
    if (slug === "") {
      assert.equal(r.code, 0, r.text); // 不给 --student 时用 default
      continue;
    }
    assert.equal(r.code, 1, `应当拒绝学生代号「${slug}」`);
    assert.match(r.text, /ASCII/);
  }
  assert.deepEqual(tree(ws).filter((f) => f.startsWith("study-tutor") && !f.includes("default")), [], "被拒绝的条目不应落盘");
});

test("errors due / review：通过进下一档，失败退回第一档，全部通过记为已掌握", () => {
  const ws = workspace();
  const path = seedErrors(ws);
  const s = ["--student", "xiaoming"];
  assert.match(run("errors.mjs", ["due", ...s, "--on", ON], ws).out, /共 0 道，其中逾期 0 道/);
  assert.match(run("errors.mjs", ["due", ...s, "--on", "2026-12-14"], ws).out, /共 6 道，其中逾期 0 道/);
  const late = run("errors.mjs", ["due", ...s, "--on", "2026-12-16"], ws);
  assert.match(late.out, /共 6 道，其中逾期 6 道/);
  assert.match(late.out, /\| 1 \| 2026-12-14 \| 2 \| 1 \|/);

  const passes = [
    ["2026-12-14", "2026-12-17"],
    ["2026-12-17", "2026-12-24"],
    ["2026-12-24", "2027-01-08"],
    ["2027-01-08", "2027-02-07"],
  ];
  for (const [on, due] of passes) {
    const r = run("errors.mjs", ["review", ...s, "--id", "1", "--result", "pass", "--on", on], ws);
    assert.equal(r.code, 0, r.text);
    assert.match(r.out, new RegExp(`通过，第 \\d 次复习在 ${due}`));
  }
  const done = run("errors.mjs", ["review", ...s, "--id", "1", "--result", "pass", "--on", "2027-02-07"], ws);
  assert.match(done.out, /5 档都过了，记为已掌握/);

  run("errors.mjs", ["review", ...s, "--id", "2", "--result", "pass", "--on", "2026-12-14"], ws);
  const fail = run("errors.mjs", ["review", ...s, "--id", "2", "--result", "fail", "--on", "2026-12-17"], ws);
  assert.match(fail.out, /退回第一档，下次复习 2026-12-18/);

  const book = readJson(path);
  const [e1, e2] = book.entries;
  assert.equal(e1.status, "mastered");
  assert.equal(e1.due, null);
  assert.equal(e1.stage, 5);
  assert.equal(e1.reviews.length, 5);
  assert.equal(e2.stage, 0);
  assert.equal(e2.fails, 1);
  assert.equal(e2.due, "2026-12-18");
  assert.match(run("errors.mjs", ["review", ...s, "--id", "1", "--result", "pass", "--on", "2027-03-01"], ws).out, /已经是「已掌握」/);
  assert.match(run("errors.mjs", ["review", ...s, "--id", "99", "--result", "pass", "--on", "2027-03-01"], ws).out, /账本里没有这一条/);
  assert.equal(run("errors.mjs", ["review", ...s, "--id", "3", "--result", "ok"], ws).code, 1, "--result 只能是 pass 或 fail");
  // 已掌握的不再出现在到期清单里
  assert.match(run("errors.mjs", ["due", ...s, "--on", "2027-03-01"], ws).out, /共 5 道/);
  // 错题本里的复习记录
  const rendered = run("errors.mjs", ["render", ...s, "--on", "2027-03-01", "--status", "all"], ws).out;
  assert.match(rendered, /- 复习记录：2026-12-14 通过；2026-12-17 通过；2026-12-24 通过；2027-01-08 通过；2027-02-07 通过；已掌握/);
  assert.match(rendered, /- 复习记录：2026-12-14 通过；2026-12-17 失败；下一次复习应在 2026-12-18 前/);
  assert.doesNotMatch(run("errors.mjs", ["render", ...s, "--on", "2027-03-01"], ws).out, /\[1\]/, "默认只列复习中的，已掌握的不出现");
});

test("errors list：按学科、错因、状态筛选，--json 可被解析", () => {
  const ws = workspace();
  seedErrors(ws);
  const s = ["list", "--student", "xiaoming"];
  assert.match(run("errors.mjs", [...s, "--subject", "数学"], ws).out, /共 3 道/);
  assert.match(run("errors.mjs", [...s, "--type", "审题偏差"], ws).out, /共 1 道/);
  assert.match(run("errors.mjs", [...s, "--topic", "方程"], ws).out, /共 2 道/);
  assert.match(run("errors.mjs", [...s, "--status", "mastered"], ws).out, /共 0 道/);
  assert.equal(run("errors.mjs", [...s, "--type", "X"], ws).code, 1);
  assert.equal(run("errors.mjs", [...s, "--limit", "0"], ws).code, 1);
  const rows = JSON.parse(run("errors.mjs", [...s, "--subject", "英语", "--json"], ws).out);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, "K");
});

test("errors stats：学科和错因占比、矩阵、知识点排行、归因依据、提示", () => {
  const ws = workspace();
  seedErrors(ws);
  const s = ["stats", "--student", "xiaoming", "--on", ON];
  const r = run("errors.mjs", s, ws);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /共 6 道；复习中 6 道，已掌握 0 道，逾期未复习 0 道（截至 2026-12-13）/);
  assert.match(r.out, /\| 数学 \| 3 \| 50% \| 0 \| 0 \|/);
  assert.match(r.out, /\| K 概念不清 \| 2 \| 33% \|/);
  assert.match(r.out, /\| 数学 \| 1 \| 0 \| 1 \| 1 \| 0 \| 3 \|/);
  assert.match(r.out, /\| 学科 \| K \| R \| M \| C \| F \| 合计 \|/, "矩阵只列出现过的错因");
  assert.match(r.out, /\| 一元二次方程 \| 数学 \| 2 \| 0 \| K 概念不清 \|/);
  assert.match(r.out, /\| 只有答案，对照正确答案推断 \| 1 \| 17% \|/);
  assert.match(r.out, /「概念不清」占 33%（2 道）/);
  assert.match(r.out, /样本只有 6 道/);
  assert.doesNotMatch(r.out, /一半以上/, "推断归因没过半时不应出这条提示");

  const only = run("errors.mjs", [...s, "--subject", "英语"], ws);
  assert.match(only.out, /共 1 道/);
  const j = JSON.parse(run("errors.mjs", [...s, "--json"], ws).out);
  assert.deepEqual(j.bySubject.map((x) => x.key), ["数学", "英语", "语文", "政治"], "先按道数降序，同样多的按学科名排");
  assert.equal(j.byType[0].key, "K");
  assert.equal(j.topics[0].topic, "一元二次方程");
  assert.deepEqual(j.types, ["K", "R", "M", "C", "F"], "矩阵的列按口径里的固定顺序排");
  assert.equal(j.matrix[0].subject, "数学");
  assert.deepEqual(j.matrix[0].cells, [1, 0, 1, 1, 0, 0, 0, 0], "数学：概念不清 1、方法缺失 1、运算失误 1");
  // 开关写在子命令前面时，子命令不能被当成 --json 的值吃掉
  const flagFirst = run("errors.mjs", ["--json", "stats", "--student", "xiaoming", "--on", ON], ws);
  assert.equal(flagFirst.code, 0, flagFirst.text);
  assert.equal(JSON.parse(flagFirst.out).range.count, 6);
});

test("errors stats：推断归因过半、有“待定”、逾期时各给一条提示", () => {
  const ws = workspace();
  const rows = [
    { ...ITEMS[2], type: "U", evidence: "unknown" },
    { ...ITEMS[2], type: "C", evidence: "compare" },
  ];
  const file = jsonFile(ws, "items.json", rows);
  run("errors.mjs", ["add", "--student", "kid-b", "--file", file, "--on", "2026-12-10"], ws);
  const r = run("errors.mjs", ["stats", "--student", "kid-b", "--on", "2026-12-20"], ws);
  assert.match(r.out, /有 2 道（100%）的归因只凭答案对照或依据不明/);
  assert.match(r.out, /有 1 道还是「待定」/);
  assert.match(r.out, /有 2 道到了复习时间还没重做/);
});

test("errors render：错题本分“题目”和“答案与归因”两部分，到期清单在前，可写到文件", () => {
  const ws = workspace();
  seedErrors(ws);
  const target = join(ws, "out", "book.md");
  const r = run("errors.mjs", ["render", "--student", "xiaoming", "--on", "2026-12-16", "--out", target], ws);
  assert.equal(r.code, 0, r.text);
  const md = readFileSync(target, "utf8");
  const i1 = md.indexOf("## 一、复习清单");
  const i2 = md.indexOf("## 二、题目（先自己做）");
  const i3 = md.indexOf("## 三、答案与归因");
  assert.ok(i1 > 0 && i1 < i2 && i2 < i3, "三部分的顺序不对");
  assert.match(md.slice(i1, i2), /该重做的有 6 道/);
  assert.match(md.slice(i2, i3), /关于 x 的方程 \(m-1\)x²-2x\+1=0 有实数根/);
  assert.doesNotMatch(md.slice(i2, i3), /m≤2 且 m≠1/, "答案不应出现在“题目”部分");
  assert.match(md.slice(i3), /- 正确答案：m≤2 且 m≠1/);
  assert.match(md.slice(i3), /- 错因：K 概念不清——/);
  assert.match(md.slice(i3), /- 归因依据：学生讲过当时的思路/);
  assert.match(md.slice(i3), /- 复习记录：还没复习过；下一次复习应在 2026-12-14 前/);
  assert.match(md.slice(i3), /归因依据：只有答案，对照正确答案推断（把握不大，是推断）/);
  assert.doesNotMatch(md, /\n\n\n/, "不出现连续的空行");
  const noFile = run("errors.mjs", ["render", "--student", "xiaoming", "--subject", "数学", "--on", ON], ws);
  assert.match(noFile.out, /共 3 道/);
  assert.doesNotMatch(noFile.out, /英语/);
});

// ================= scores.mjs =================

test("scores add / list：两种录入方式，模块得分被保留，重名考试要 --replace 才覆盖", () => {
  const ws = workspace();
  const s = ["--student", "xiaoming"];
  const f = jsonFile(ws, "exam.json", EXAM1);
  const a = run("scores.mjs", ["add", ...s, "--file", f], ws);
  assert.equal(a.code, 0, a.text);
  assert.match(a.out, /总分 285\/360，得分率 79\.2%（3 科）/);
  const b = run(
    "scores.mjs",
    ["add", ...s, "--date", "2026-12-18", "--name", "月考", "--scores", "语文:105/120,数学:80/100(方程:7/12),英语:100/120", "--grade-rank", "90", "--grade-size", "500"],
    ws,
  );
  assert.equal(b.code, 0, b.text);
  const book = readJson(join(ws, "study-tutor", "xiaoming", "scores.json"));
  assert.deepEqual(book.exams.map((x) => x.date), ["2026-11-20", "2026-12-18"]);
  assert.deepEqual(book.exams[0].subjects[1].modules, { 有理数: [8, 10], 方程: [6, 12], 几何: [9, 10] });
  assert.deepEqual(book.exams[1].subjects[1].modules, { 方程: [7, 12] });
  assert.deepEqual([book.exams[1].gradeRank, book.exams[1].gradeSize], [90, 500]);
  const dup = run("scores.mjs", ["add", ...s, "--date", "2026-12-18", "--name", "月考", "--scores", "语文:110/120"], ws);
  assert.equal(dup.code, 1);
  assert.match(dup.text, /已经有 2026-12-18 的「月考」/);
  const list = run("scores.mjs", ["list", ...s], ws);
  assert.match(list.out, /共 2 次考试/);
  assert.match(list.out, /\| 2026-11-20 \| 期中考试 \| 285\/360 \| 79\.2% \| 120\/500 \| 18\/48 \|/);
  assert.match(list.out, /\| 2026-12-18 \| 月考 \| 285\/340 \| 83\.8% \| 90\/500 \| — \|/);
  run("scores.mjs", ["add", ...s, "--date", "2026-12-18", "--name", "月考", "--scores", "语文:110/120,数学:80/100,英语:100/120", "--replace"], ws);
  assert.equal(readJson(join(ws, "study-tutor", "xiaoming", "scores.json")).exams.length, 2);
  assert.match(run("scores.mjs", ["list", ...s], ws).out, /\| 2026-12-18 \| 月考 \| 290\/340 \| 85\.3% \| — \| — \|/, "覆盖后以新记录为准");
});

test("scores add：得分大于满分、负分、重复学科、排名大于人数都被拦下", () => {
  const ws = workspace();
  const bad = [
    { ...EXAM1, subjects: [{ subject: "数学", score: 130, full: 120 }] },
    { ...EXAM1, subjects: [{ subject: "数学", score: -1, full: 120 }] },
    { ...EXAM1, subjects: [{ subject: "数学", score: 90, full: 100 }, { subject: "math", score: 1, full: 1 }] },
    { ...EXAM1, gradeRank: 600, gradeSize: 500 },
    { ...EXAM1, subjects: [{ subject: "数学", score: 90, full: 100, modules: { 方程: [15, 12] } }] },
    { ...EXAM1, date: "2026-02-30" },
  ];
  for (const exam of bad) {
    const f = jsonFile(ws, "bad-exam.json", exam);
    const r = run("scores.mjs", ["add", "--student", "xiaoming", "--file", f], ws);
    assert.equal(r.code, 1, `应当拒绝：${JSON.stringify(exam)}\n${r.text}`);
  }
  assert.equal(run("scores.mjs", ["add", "--student", "xiaoming", "--scores", "数学:88"], ws).code, 1);
  assert.deepEqual(tree(ws), ["bad-exam.json"], "被拒绝的考试不应落盘");
});

test("scores analyze：得分率走势、距目标差距、薄弱模块、满分不同的提示", () => {
  const ws = workspace();
  const s = ["--student", "xiaoming"];
  run("scores.mjs", ["add", ...s, "--file", jsonFile(ws, "exam.json", EXAM1)], ws);
  run("scores.mjs", ["add", ...s, "--date", "2026-12-18", "--name", "月考", "--scores", "语文:105/120,数学:80/100(方程:7/12),英语:100/120", "--grade-rank", "90", "--grade-size", "500"], ws);
  const r = run("scores.mjs", ["analyze", ...s, "--target-rate", "0.85"], ws);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /# 成绩分析：xiaoming/);
  assert.match(r.out, /\| 期中考试 11-20 \| 285\/360 \| 79\.2% \| 120\/500（前 24%） \| 18\/48 \|/);
  assert.match(r.out, /\| 学科 \| 期中考试 11-20 \| 月考 12-18 \| 首尾变化 \|/);
  assert.match(r.out, /\| 数学 \| 73\.3% \| 80\.0% \| \+6\.7 个百分点 \|/);
  assert.match(r.out, /\| 英语 \| 79\.2% \| 83\.3% \| \+4\.2 个百分点 \|/);
  assert.match(r.out, /\| 语文 \| 85\.0% \| 87\.5% \| \+2\.5 个百分点 \|/);
  assert.match(r.out, /\| 数学 \| 80\/100 \| 80\.0% \| 20 \| 85 \| 5 \|/);
  assert.match(r.out, /\| 英语 \| 100\/120 \| 83\.3% \| 20 \| 102 \| 2 \|/);
  assert.match(r.out, /\| 语文 \| 105\/120 \| 87\.5% \| 15 \| 102 \| 已达到 \|/);
  assert.match(r.out, /\| 数学 \| 方程 \| 7\/12 \| 58\.3% \| 50\.0% \| 先补 \|/);
  assert.match(r.out, /\| 月考 12-18 \| 285\/340 \| 83\.8% \| 90\/500（前 18%） \| — \|/);
  assert.match(r.out, /\| 期中考试 11-20 \| 120\/500 \| 18\/48 \|/);
  assert.match(r.out, /\| 月考 12-18 \| 90\/500 \| — \|/);
  assert.match(r.out, /最近一次里有 1 个模块得分率低于 60%：数学·方程 58\.3%/);
  assert.match(r.out, /数学 各次的满分不一样/);
  assert.match(r.out, /目标口径：各科统一按目标得分率 85%。/);
  assert.match(r.out, /见 study-plan-method\.md 第三节（排优先级）/);
  assert.doesNotMatch(r.out, /下滑超过 5 个百分点/);

  const total = run("scores.mjs", ["analyze", ...s, "--target-total", "289"], ws);
  assert.match(total.out, /按各科同一得分率 85\.0% 折算（合计满分 340）/);
  const named = run("scores.mjs", ["analyze", ...s, "--targets", "数学:90,英语:110"], ws);
  assert.match(named.out, /\| 数学 \| 80\/100 \| 80\.0% \| 20 \| 90 \| 10 \|/);
  assert.match(named.out, /\| 英语 \| 100\/120 \| 83\.3% \| 20 \| 110 \| 10 \|/);
  const none = run("scores.mjs", ["analyze", ...s], ws);
  assert.match(none.out, /\| 数学 \| 80\/100 \| 80\.0% \| 20 \| — \| — \|/);
  assert.equal(run("scores.mjs", ["analyze", ...s, "--target-rate", "85"], ws).code, 1);

  const j = JSON.parse(run("scores.mjs", ["analyze", ...s, "--json"], ws).out);
  assert.deepEqual(j.trend.map((t) => t.subject), ["数学", "英语", "语文"]);
  assert.deepEqual(j.latest.map((x) => x.subject), ["数学", "英语", "语文"]);
  assert.equal(j.modules.length, 1);
  assert.equal(j.ranks[1].grade, "90/500");
  assert.equal(j.latest.find((x) => x.subject === "语文").gap, null, "没给目标时差距为空");
  const jt = JSON.parse(run("scores.mjs", ["analyze", ...s, "--target-rate", "0.85", "--json"], ws).out);
  assert.equal(jt.latest.find((x) => x.subject === "语文").gap, 0, "已超过目标的学科，差距记为 0，不记负数");
  assert.equal(jt.latest.find((x) => x.subject === "数学").gap, 5);
});

test("scores analyze：只有一次成绩时说明看不出走势，--last 截取最近几次，下滑超过 5 个百分点会提示", () => {
  const ws = workspace();
  const s = ["--student", "kid-c"];
  run("scores.mjs", ["add", ...s, "--file", jsonFile(ws, "exam.json", EXAM1)], ws);
  assert.match(run("scores.mjs", ["analyze", ...s], ws).out, /只有一次成绩，看不出走势/);
  run("scores.mjs", ["add", ...s, "--date", "2026-12-18", "--name", "月考", "--scores", "语文:95/120,数学:60/100,英语:100/120"], ws);
  const r = run("scores.mjs", ["analyze", ...s], ws);
  assert.match(r.out, /数学（−13\.3 个百分点）、语文（−5\.8 个百分点）下滑超过 5 个百分点/);
  assert.match(r.out, /\| 语文 \| 85\.0% \| 79\.2% \| −5\.8 个百分点 \|/);
  const last = run("scores.mjs", ["analyze", ...s, "--last", "1"], ws);
  assert.match(last.out, /表中取最近 1 次/);
  assert.doesNotMatch(last.out, /期中考试 11-20/);
  assert.equal(run("scores.mjs", ["analyze", "--student", "nobody"], ws).code, 1);
});

// ================= plan.mjs =================

test("plan build：合法计划生成 Markdown 和日历，休息日跳过，没有提示", () => {
  const { ws, file, out } = planWs();
  const r = run("plan.mjs", ["build", "--file", file, "--out", out], ws);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /已写入：.*plan\.md/);
  assert.match(r.out, /（23 个日程）/);
  assert.match(r.out, /共 2 周，每周 8\.8 小时/);
  assert.match(r.out, /提示：没有发现问题。/);
  const md = readFileSync(out, "utf8");
  assert.match(md, /# 初二上期末冲刺计划/);
  assert.match(md, /\n- \*\*学生代号\*\*：xiaoming（初中）　\*\*周期\*\*：2026-12-14 至 2026-12-27，共 2 周\n- \*\*目标\*\*：/, "开头的几项各占一行");
  assert.match(md, /\n## 学情与思路\n/);
  assert.doesNotMatch(md, /## [一二三四五六七八九十]、/, "标题不编号，免得和模板里的编号对不上");
  assert.match(md, /\| 数学 \| 80 \| — \| 40 \| 40 \| — \| 90 \| — \| 250 分钟 \| 250 分钟 \| 5 \|/);
  assert.match(md, /\| 英语 \| — \| 80 \| — \| 40 \| — \| 60 \| — \| 180 分钟 \| 180 分钟 \| 4 \|/);
  assert.match(md, /\| 周日 \| 休息 \| 不安排，彻底休息 \|/);
  assert.match(md, /19:00–19:40 数学·复习与错题：重做到期错题/);
  assert.match(md, /## 阶段/);
  assert.match(md, /\| 补基础 \| 12\/14–12\/20 \| 方程专题正确率到 80% \|/);
  assert.match(md, /\| 2026-12-20 \| 方程专题 20 题对 16 题以上 \|/);
  assert.match(md, /\*\*最忙的一天也至少做到\*\*：每天至少重做 3 道到期错题/);
  assert.match(md, /- 这些日期没有排任务：2026-12-25。/);
  assert.doesNotMatch(md, /## 需要留意/);
  assert.ok(existsSync(join(ws, "out", "plan.ics")));
  assert.match(md, /初中生一般不晚于 22:00，每天睡眠应达到 9 小时/, "初中的就寝时间和睡眠时长");
  assert.ok(!existsSync(join(ws, "_cwd", "study-tutor")), "默认目录应按 CLAUDE_PROJECT_DIR 解析，不是当前目录");
});

test("plan build：时间重叠、没登记的学科、截止日不晚于开始日、认不出的 kind 都不生成文件", () => {
  const cases = [
    [{ week: { 周一: [SLOT("19:00", "19:40", "数学"), SLOT("19:30", "20:00", "英语")] } }, /周一.*19:00–19:40 和 19:30–20:00 时间重叠/],
    [{ week: { 周一: [SLOT("19:00", "19:40", "化学")] } }, /排了「化学」，但 subjects 里没有这一科/],
    [{ end: "2026-12-14" }, /要晚于 start/],
    [{ end: "2026-13-01" }, /不是有效日期/],
    [{ week: { 周一: [SLOT("19:00", "19:40", "数学", "xyz")] } }, /kind「xyz」认不出/],
    [{ stage: undefined }, /需要 stage/],
    [{ week: { 周一: [SLOT("7pm", "19:40", "数学")] } }, /要写成 HH:MM/],
    [{ week: { 周一: [SLOT("19:00", "19:40", "数学"), SLOT("20:00", "20:05", "数学"), SLOT("20:00", "20:00", "英语")] } }, /时长 0 分钟，要在 5 到 300 分钟之间/],
    [{ subjects: [{ subject: "数学" }, { subject: "math" }] }, /「数学」出现了两次/],
    [{ phases: [{ name: "一", from: "2026-12-14", to: "2026-12-22" }, { name: "二", from: "2026-12-22", to: "2026-12-27" }] }, /和上一个阶段日期重叠/],
    [{ phases: [{ name: "一", from: "2026-12-14", to: "2027-01-05" }] }, /晚于计划截止日/],
    [{ milestones: [{ date: "2026-12-21" }] }, /缺 goal/],
    [{ offDays: ["圣诞"] }, /不是有效日期/],
    [{ student: "小明" }, /ASCII/],
    [{ rules: { bedtime: "晚上十点" } }, /要写成 HH:MM/],
  ];
  for (const [overrides, re] of cases) {
    const { ws, file, out } = planWs(overrides);
    const r = run("plan.mjs", ["build", "--file", file, "--out", out], ws);
    assert.equal(r.code, 1, `应当拒绝：${JSON.stringify(overrides)}\n${r.text}`);
    assert.match(r.text, re);
    assert.deepEqual(tree(ws), ["plan.json"], `被拒绝时不应写文件：${JSON.stringify(overrides)}`);
  }
  const { ws, file, out } = planWs({ week: { 周一: [SLOT("19:00", "19:40", "数学"), SLOT("19:30", "20:00", "英语")], 周二: [SLOT("19:00", "19:40", "化学")] } });
  const r = run("plan.mjs", ["check", "--file", file], ws);
  assert.equal(r.code, 1);
  assert.match(r.out, /计划有 2 处问题/);
  assert.ok(!existsSync(out));
});

test("plan build：晚于就寝时间、超过每日参考上限、连着学太久、没有休息日、没有复习安排时提示但仍生成", () => {
  const late = {
    ...PLAN, title: "晚睡计划", student: "senior-kid", stage: "senior", end: "2026-12-20", offDays: [], phases: [], milestones: [], notes: {},
    subjects: [{ subject: "数学" }, { subject: "物理" }],
    week: {
      周一: [SLOT("22:50", "23:40", "数学")],
      周二: [SLOT("22:20", "22:40", "数学")],
      周三: [SLOT("19:00", "20:00", "数学"), SLOT("20:05", "21:05", "物理"), SLOT("21:10", "22:10", "物理")],
      周四: [SLOT("16:00", "19:40", "数学")],
      周五: [SLOT("19:00", "19:30", "数学")],
      周六: [SLOT("09:00", "14:00", "物理"), SLOT("14:10", "15:20", "物理")],
      周日: [SLOT("10:00", "10:30", "数学")],
    },
  };
  const { ws, file, out } = planWs({}, late);
  const r = run("plan.mjs", ["build", "--file", file, "--out", out], ws);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /提示（9 条/);
  assert.match(r.out, /周一的「数学」22:50–23:40 晚于高中生建议就寝时间 23:00/);
  assert.match(r.out, /周二的「数学」到 22:40 才结束，距离建议就寝时间 23:00 不足 30 分钟/);
  assert.match(r.out, /周三 19:00–22:10 连着学了 180 分钟没有休息/, "时长只算学习时间，中间的 5 分钟间隔不算");
  assert.match(r.out, /周四共排了 220 分钟，超过高中生上学日的学习时长参考上限 210 分钟/);
  assert.match(r.out, /周六共排了 370 分钟，超过高中生周末的学习时长参考上限 360 分钟/);
  assert.match(r.out, /没有完全不排学习的一天/);
  assert.match(r.out, /没有安排“复习与错题”/);
  const md = readFileSync(out, "utf8");
  assert.match(md, /## 需要留意/);
  assert.match(md, /高中生一般不晚于 23:00，每天睡眠应达到 8 小时/);
  assert.match(md, /1\. 对照日历，这周每个时间段完成了几成/, "没给 notes.review 时用默认复盘清单");
});

test("plan 日历文件：CRLF、每行不超过 75 字节、事件数对得上、折行能还原、逗号被转义、休息日不出现", () => {
  const { ws, file, out } = planWs();
  run("plan.mjs", ["build", "--file", file, "--out", out], ws);
  const buf = readFileSync(join(ws, "out", "plan.ics"));
  const text = buf.toString("utf8");
  assert.equal(text.endsWith("\r\n"), true);
  assert.doesNotMatch(text, /(?<!\r)\n/, "只能用 CRLF 换行");
  assert.doesNotMatch(text, /(?<!\r)\n|\r(?!\n)/);
  const physical = text.split("\r\n");
  assert.equal(physical.pop(), "", "文件应以 CRLF 结尾");
  for (const line of physical) assert.ok(Buffer.byteLength(line, "utf8") <= 75, `这一行超过 75 字节：${line}`);
  const logical = [];
  for (const line of physical) {
    if (line.startsWith(" ")) logical[logical.length - 1] += line.slice(1);
    else logical.push(line);
  }
  assert.equal(physical.length - logical.length, 2, "两个整卷的说明超过 75 字节，应各折成两行");
  assert.ok(!logical.join("").includes("\uFFFD"), "折行不应拆开汉字");
  assert.equal(logical.filter((l) => l === "BEGIN:VCALENDAR").length, 1);
  assert.equal(logical.at(-1), "END:VCALENDAR");
  assert.equal(logical.filter((l) => l === "BEGIN:VEVENT").length, 23);
  assert.equal(logical.filter((l) => l === "END:VEVENT").length, 23);
  assert.equal(logical.filter((l) => l.startsWith("DTSTART:")).length, 23);
  assert.equal(new Set(logical.filter((l) => l.startsWith("UID:"))).size, 23, "每个日程的 UID 都不同");
  assert.ok(logical.includes("X-WR-CALNAME:初二上期末冲刺计划"));
  assert.ok(logical.includes("SUMMARY:数学·限时整卷"));
  assert.ok(logical.includes("DTSTART:20261219T090000") && logical.includes("DTEND:20261219T103000"));
  assert.ok(logical.includes("DESCRIPTION:Unit 6 单词\\, 课文朗读\\n阶段：补基础\\n第 1 周"), "逗号要转义成 \\,，换行转义成 \\n");
  assert.ok(logical.includes("DESCRIPTION:期末模拟卷（限时 90 分钟，按考试时间做完，不对答案）\\n阶段：补基础\\n第 1 周"));
  assert.ok(logical.includes("DESCRIPTION:期末模拟卷（限时 90 分钟，按考试时间做完，不对答案）\\n阶段：整卷训练\\n第 2 周"));
  assert.ok(!text.includes("2026-12-25".replace(/-/g, "")), "休息日不应出现在日历里");
  for (let i = 0; i < logical.length; i++) {
    if (!logical[i].startsWith("DTSTART:")) continue;
    assert.ok(logical[i + 1].slice(6) > logical[i].slice(8), `结束时间要晚于开始时间：${logical[i]} ${logical[i + 1]}`);
  }
  for (const l of logical) assert.match(l, /^(BEGIN|END):V(CALENDAR|EVENT)$|^[A-Z-]+:[^\r\n]*$/, `日历里的行格式不对：${l}`);
});

test("plan 日历：折行不在转义序列中间断开", () => {
  // 这条说明共 85 个字节：按 75 折行正好落在 \n 的反斜杠和 n 之间
  const { ws, file, out } = planWs({ week: { 周一: [SLOT("19:00", "19:40", "数学", "review", "重做到期错题，说清当时错在哪")] } });
  assert.equal(run("plan.mjs", ["build", "--file", file, "--out", out], ws).code, 0);
  const physical = readFileSync(join(ws, "out", "plan.ics"), "utf8").split("\r\n");
  physical.pop();
  assert.ok(physical.some((l) => l.startsWith(" ")), "超过 75 字节的行应被折行");
  for (const l of physical) {
    assert.ok(Buffer.byteLength(l, "utf8") <= 75, `这一行超过 75 字节：${l}`);
    assert.ok(!l.endsWith("\\"), `一行不能以反斜杠结尾，否则 \\n 这个转义被拆开了：${l}`);
  }
});

test("plan：--weeks 只导出前几周；阶段按日期落到每个时间段上", () => {
  const long = { ...PLAN, end: "2027-01-10", offDays: [], phases: PLAN.phases, milestones: [] };
  const { ws, file } = planWs({}, long);
  const all = JSON.parse(run("plan.mjs", ["build", "--file", file, "--json"], ws).out);
  assert.equal(all.weeks, 4);
  assert.equal(all.sessions.length, 48);
  assert.equal(all.warnings.length, 0);
  assert.deepEqual([...new Set(all.sessions.map((s) => s.phase))].sort(), ["", "整卷训练", "补基础"]);
  const sat = all.sessions.filter((s) => s.kind === "mock");
  assert.deepEqual(sat.map((s) => [s.date, s.phase, s.week]), [["2026-12-19", "补基础", 1], ["2026-12-26", "整卷训练", 2], ["2027-01-02", "", 3], ["2027-01-09", "", 4]]);
  assert.equal(all.sessions[0].date, "2026-12-14");
  assert.equal(all.sessions.at(-1).date, "2027-01-09");
  const out = join(ws, "two.md");
  const r = run("plan.mjs", ["build", "--file", file, "--out", out, "--weeks", "2"], ws);
  assert.match(r.out, /（24 个日程，全计划共 48 个，其余用 --weeks 调整）/);
  const ics = readFileSync(join(ws, "two.ics"), "utf8");
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 24);
  assert.ok(ics.includes("20261226T090000") && !ics.includes("20270102T090000"));
  assert.equal(run("plan.mjs", ["build", "--file", file, "--out", out, "--weeks", "0"], ws).code, 1);
  const milestones = JSON.parse(run("plan.mjs", ["build", "--file", jsonFile(ws, "m.json", { ...PLAN, milestones: [{ date: "2027-01-05", goal: "期末考试" }] }), "--json"], ws).out);
  assert.ok(milestones.warnings.some((w) => w.code === "milestone" && /不在计划期内/.test(w.text)));
});

test("plan：工作日、周末、每天会展开；数组写法和对象写法等价", () => {
  const a = { ...PLAN, phases: [], milestones: [], offDays: [], end: "2026-12-20", notes: {}, subjects: [{ subject: "数学" }], week: { 工作日: [SLOT("19:00", "19:30", "数学")], 周末: [SLOT("09:00", "09:30", "数学", "review")] } };
  const b = { ...a, week: Object.fromEntries(["周一", "周二", "周三", "周四", "周五"].map((d) => [d, [SLOT("19:00", "19:30", "数学")]]).concat([["周六", [SLOT("09:00", "09:30", "数学", "review")]], ["周日", [SLOT("09:00", "09:30", "数学", "review")]]])) };
  const c = { ...b, week: [...["周一", "周二", "周三", "周四", "周五"].map((day) => ({ day, slots: [SLOT("19:00", "19:30", "数学")] })), { day: 6, slots: [SLOT("09:00", "09:30", "数学", "复习")] }, { day: "sunday", slots: [SLOT("09:00", "09:30", "数学", "review")] }] };
  const wsA = workspace();
  const modelA = JSON.parse(run("plan.mjs", ["build", "--file", jsonFile(wsA, "a.json", a), "--json"], wsA).out);
  const modelB = JSON.parse(run("plan.mjs", ["build", "--file", jsonFile(wsA, "b.json", b), "--json"], wsA).out);
  const modelC = JSON.parse(run("plan.mjs", ["build", "--file", jsonFile(wsA, "c.json", c), "--json"], wsA).out);
  assert.deepEqual(modelA.days, modelB.days);
  assert.deepEqual(modelB.days, modelC.days);
  assert.deepEqual(modelA.days.map((d) => d.minutes), [30, 30, 30, 30, 30, 30, 30]);
  assert.deepEqual(modelA.subjects[0].byDay, [30, 30, 30, 30, 30, 30, 30]);
  assert.deepEqual(modelA.warnings.map((w) => w.code), ["rest"]);
  assert.match(run("plan.mjs", ["build", "--file", jsonFile(wsA, "x.json", { ...a, week: { 大后天: [] } }), "--json"], wsA).text, /星期「大后天」认不出/);
  assert.match(run("plan.mjs", ["build", "--file", jsonFile(wsA, "x.json", { ...a, week: undefined }), "--json"], wsA).text, /需要 week/);
});

test("plan：用年级推断学段，作息线随之变化；rules 可以覆盖参考上限", () => {
  const base = { ...PLAN, stage: undefined, phases: [], milestones: [], offDays: [], notes: {}, end: "2026-12-20", subjects: [{ subject: "数学" }], week: { 周一: [SLOT("20:30", "21:30", "数学", "review")] } };
  const ws = workspace();
  const kid = JSON.parse(run("plan.mjs", ["build", "--file", jsonFile(ws, "p5.json", { ...base, grade: "五年级" }), "--json"], ws).out);
  assert.equal(kid.stage, "primary");
  assert.equal(kid.rules.bedtime, "21:20");
  assert.deepEqual(kid.warnings.map((w) => w.code), ["sleep", "focus"], "小学生 21:20 就寝、连续专注上限 40 分钟");
  const teen = JSON.parse(run("plan.mjs", ["build", "--file", jsonFile(ws, "g1.json", { ...base, grade: "高一" }), "--json"], ws).out);
  assert.equal(teen.stage, "senior");
  assert.equal(teen.rules.bedtime, "23:00");
  assert.deepEqual(teen.warnings, [], "同一段时间对高中生没有任何提示");
  const custom = JSON.parse(run("plan.mjs", ["build", "--file", jsonFile(ws, "c.json", { ...base, stage: "junior", rules: { bedtime: "23:30", maxFocus: 30 } }), "--json"], ws).out);
  assert.equal(custom.rules.bedtime, "23:30");
  assert.equal(custom.rules.maxFocus, 30);
  assert.deepEqual(custom.warnings.map((w) => w.code), ["focus"]);
});

test("plan：不带 --out 时写到 工作区/study-tutor/<学生代号>/，--ics 可单独指定", () => {
  const { ws, file } = planWs();
  const r = run("plan.mjs", ["build", "--file", file], ws);
  assert.equal(r.code, 0, r.text);
  assert.ok(existsSync(join(ws, "study-tutor", "xiaoming", "2026-12-14-study-plan.md")));
  assert.ok(existsSync(join(ws, "study-tutor", "xiaoming", "2026-12-14-study-plan.ics")));
  const r2 = run("plan.mjs", ["build", "--file", file, "--dir", join(ws, "elsewhere"), "--ics", join(ws, "cal.ics")], ws);
  assert.equal(r2.code, 0, r2.text);
  assert.ok(existsSync(join(ws, "elsewhere", "xiaoming", "2026-12-14-study-plan.md")));
  assert.ok(existsSync(join(ws, "cal.ics")));
  assert.equal(run("plan.mjs", ["build"], ws).code, 1, "缺 --file 应报错");
  assert.equal(run("plan.mjs", ["frobnicate", "--file", file], ws).code, 1);
});

// ================= 文档与代码同步 =================

test("文档同步：随插件发布的 plan-example.json 合法且没有提示", () => {
  const ws = workspace();
  const file = join(SCRIPTS, "..", "references", "plan-example.json");
  const r = run("plan.mjs", ["check", "--file", file], ws);
  assert.equal(r.code, 0, r.text);
  assert.match(r.out, /提示：没有发现问题。/);
  const j = JSON.parse(run("plan.mjs", ["build", "--file", file, "--json"], ws).out);
  assert.deepEqual(
    j.subjects.map((s) => [s.subject, s.weekly]),
    [
      ["数学", 250],
      ["英语", 180],
      ["语文", 100],
    ],
    "每周实际排的分钟数",
  );
  assert.doesNotMatch(j.notes.fallback, /最忙的一天也至少做到/, "fallback 只写内容，渲染时会加上这个标签");
  for (const k of ["profile", "fallback"]) assert.ok(j.notes[k], `notes.${k} 不该为空`);
  for (const k of ["principles", "parentTips"]) assert.ok(j.notes[k].length >= 2, `notes.${k} 至少两条`);
});

test("文档同步：文档里提到的子命令都真实存在，每个子命令都有文档", () => {
  const skill = join(SCRIPTS, "..");
  const refs = join(skill, "references");
  const docs = [join(skill, "SKILL.md"), ...readdirSync(refs).filter((f) => f.endsWith(".md")).map((f) => join(refs, f))];
  const mentioned = new Set();
  for (const doc of docs) {
    for (const m of readFileSync(doc, "utf8").matchAll(/(errors|scores|plan)\.mjs ([a-z]+)/g)) mentioned.add(`${m[1]}.mjs ${m[2]}`);
  }
  const expected = {
    "errors.mjs": ["add", "list", "stats", "due", "review", "render"],
    "scores.mjs": ["add", "list", "analyze"],
    "plan.mjs": ["check", "build"],
  };
  for (const [script, subs] of Object.entries(expected)) {
    for (const sub of subs) assert.ok(mentioned.has(`${script} ${sub}`), `文档没有提到 ${script} ${sub}`);
  }
  for (const item of mentioned) {
    const [script, sub] = item.split(" ");
    assert.ok(expected[script].includes(sub), `文档提到了不存在的子命令：${item}`);
  }
  for (const [script, subs] of Object.entries(expected)) {
    const src = readFileSync(join(SCRIPTS, script), "utf8");
    for (const sub of subs) assert.ok(new RegExp(`(\\b${sub}: cmd|"${sub}")`).test(src), `${script} 里找不到 ${sub} 的分发`);
  }
  for (const f of ["tutoring-method.md", "error-analysis.md", "study-plan-method.md", "pathways.md", "templates.md", "scripts-guide.md", "plan-example.json"]) {
    assert.ok(existsSync(join(refs, f)), `references/ 缺 ${f}`);
  }
  const skillText = readFileSync(join(skill, "SKILL.md"), "utf8");
  for (const f of ["tutoring-method.md", "error-analysis.md", "study-plan-method.md", "pathways.md", "templates.md", "scripts-guide.md", "plan-example.json"]) {
    assert.ok(skillText.includes(f), `SKILL.md 没有指路到 ${f}`);
  }
});
