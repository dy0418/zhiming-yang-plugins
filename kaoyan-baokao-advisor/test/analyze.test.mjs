// 命令行的测试：五个子命令的输出、参数、报错。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { run, runJson, write, refs, tmp, near } from "./helpers.mjs";

const pool = join(refs, "pool-example.json");
const adjust = join(refs, "adjust-example.json");
const base = JSON.parse(readFileSync(pool, "utf8"));
const poolWith = (name, patch) => write(name, JSON.stringify(typeof patch === "function" ? patch(base) : { ...base, ...patch }));
const byId = (r) => Object.fromEntries(r.results.map((c) => [c.id, c]));

test("help 列出五个子命令；不认识的子命令退出码是 2", () => {
  const h = run("analyze.mjs", ["help"]);
  assert.equal(h.code, 0);
  for (const cmd of ["line", "code", "assess", "bands", "adjust"]) assert.match(h.stdout, new RegExp(`node analyze\\.mjs ${cmd} `));
  assert.match(h.stdout, /考研报考分析的五个子命令/);
  assert.equal(run("analyze.mjs", ["--help"]).code, 0);
  const bad = run("analyze.mjs", ["nope"]);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /不认识的子命令：nope/);
  assert.equal(run("analyze.mjs", []).code, 2);
});

test("line：查一个学科专业的国家线", () => {
  const a = run("analyze.mjs", ["line", "--code", "081200", "--year", "2026"]);
  assert.equal(a.code, 0);
  assert.match(a.stdout, /2026 年一区（A类）工学\[08\]其他学科专业：总分 264，单科（满分=100 分）35，单科（满分>100 分）53。/);
  assert.match(a.stdout, /少数民族高层次骨干人才计划.*的总分要求：211/);
  assert.match(a.stdout, /2026-02-28 发布，http:\/\/www\.moe\.gov\.cn\//);
  assert.match(a.stdout, /自主划线院校自行划定/);
  assert.match(run("analyze.mjs", ["line", "--code", "081200", "--year", "2026", "--zone", "B"]).stdout, /二区（B类）工学\[08\]其他学科专业：总分 254，单科（满分=100 分）32，单科（满分>100 分）48。/);
  assert.match(run("analyze.mjs", ["line", "--code", "1051", "--year", "2026"]).stdout, /这是临床医学类专业学位：.*由招生单位自主确定/);
  assert.match(run("analyze.mjs", ["line", "--code", "125300", "--year", "2025"]).stdout, /管理学\[12\]1253、1257：总分 194/);
});

test("line：全表、缺年份、参数错误、--json 写在前面", () => {
  const table = run("analyze.mjs", ["line", "--year", "2024"]);
  assert.equal(table.code, 0);
  assert.match(table.stdout, /# 2024 年一区（A类考生）国家线/);
  assert.match(table.stdout, /\| 哲学\[01\] \| 各学科专业 \| 333 \| 47 \| 71 \| — \|/);
  assert.match(table.stdout, /\| 工学\[08\] \| 工学照顾专业 \| 260 \| 35 \| 53 \| — \|/);
  assert.match(table.stdout, /\| 教育学\[04\] \| 教育\[0451\]、国际中文教育\[0453\] \| 350 \| 51 \| 77 \| — \|/);
  assert.match(table.stdout, /\| 管理学\[12\] \| 工商管理\[1251\]、旅游管理\[1254\] \| 162 \| 39 \| 78 \| — \|/);
  assert.match(table.stdout, /少数民族照顾政策与骨干计划：.*满分合计为 300 分的考生总分按相应比例折算/);
  assert.equal((table.stdout.match(/^\| .+\[\d{2}\] \|/gm) || []).length, 23);
  assert.match(run("analyze.mjs", ["line", "--year", "2026"]).stdout, /\| 工学\[08\] \| 其他学科专业 \| 264 \| 35 \| 53 \| 211 \|/);
  // 二区的全表
  const zoneB = run("analyze.mjs", ["line", "--year", "2026", "--zone", "B"]);
  assert.equal(zoneB.code, 0);
  assert.match(zoneB.stdout, /# 2026 年二区（B类考生）国家线/);
  assert.match(zoneB.stdout, /\| 哲学\[01\] \| 各学科专业 \| 316 \| 38 \| 57 \| 261 \|/);
  assert.match(zoneB.stdout, /\| 工学\[08\] \| 其他学科专业 \| 254 \| 32 \| 48 \| 211 \|/);
  assert.match(zoneB.stdout, /\| 管理学\[12\] \| 会计\[1253\]、图书情报\[1255\]、审计\[1257\] \| 189 \| 46 \| 92 \| 159 \|/);
  const missing = run("analyze.mjs", ["line", "--code", "081200", "--year", "2023"]);
  assert.equal(missing.code, 0);
  assert.match(missing.stdout, /查不到：内置表只有 2024、2025、2026 三个年度的国家线，没有 2023 年。/);
  assert.match(run("analyze.mjs", ["line", "--year", "1999"]).stdout, /没有 1999 年/);
  const badZone = run("analyze.mjs", ["line", "--code", "081200", "--year", "2026", "--zone", "C"]);
  assert.equal(badZone.code, 1);
  assert.match(badZone.stderr, /--zone 只能是 A（一区）或 B（二区）/);
  const json = runJson("analyze.mjs", ["--json", "line", "--code", "081200", "--year", "2026"]);
  assert.deepEqual([json.total, json.sub100, json.subOver100, json.zone], [264, 35, 53, "A"]);
  assert.equal(runJson("analyze.mjs", ["line", "--json", "--code", "081200", "--year", "2026", "--zone", "b"]).total, 254);
});

test("code：解释专业代码", () => {
  const r = run("analyze.mjs", ["code", "--code", "080100"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /080100：工学\[08\]/);
  assert.match(r.stdout, /力学\[0801\]，学术学位/);
  assert.match(r.stdout, /命中规定：工学照顾专业/);
  assert.match(r.stdout, /研究生教育学科专业目录（2022年）/);
  assert.equal(run("analyze.mjs", ["code"]).code, 1);
  assert.match(run("analyze.mjs", ["code", "--code", "123456"]).stdout, /类型未知/);
  assert.match(run("analyze.mjs", ["code", "--code", "abc"]).stdout, /查不到：专业代码应是 4 位或 6 位数字/);
  assert.equal(runJson("analyze.mjs", ["code", "--json", "--code", "085404"]).type, "专业学位");
});

test("assess：示例报考池的测算结果", () => {
  const r = runJson("analyze.mjs", ["--json", "assess", "--pool", pool]);
  const by = byId(r);
  assert.deepEqual(r.ranked.map((c) => c.id), ["b", "c", "a"]);
  assert.deepEqual(r.lowConfidence.map((c) => c.id), ["e"]);
  assert.deepEqual(r.blocked.map((c) => c.id), ["d"]);
  assert.deepEqual(r.unusable.map((c) => c.id), ["f"]);
  assert.deepEqual(r.noScore, []);
  // 锚点是手算过的
  assert.ok(near(by.a.anchors.line, 328.5));
  assert.ok(near(by.a.anchors.min, 331.9));
  assert.ok(near(by.a.anchors.avg, 356.3));
  assert.ok(near(by.b.anchors.line, 306.1));
  assert.ok(near(by.b.anchors.min, 310.3));
  assert.ok(near(by.b.anchors.avg, 341.9));
  assert.ok(near(by.d.anchors.line, 347.2));
  assert.ok(near(by.e.anchors.line, 272));
  assert.ok(near(by.e.anchors.min, 278));
  assert.ok(near(by.e.anchors.avg, 298));
  // 今年缩招 25%：波动追加 3
  assert.ok(near(by.c.anchors.sigma, by.a.anchors.sigma + 3));
  // 国家线自动补：一区 264、260、273，二区 254
  assert.deepEqual(by.a.years.map((y) => y.national), [273, 260, 264]);
  assert.equal(by.e.years[0].national, 254);
  assert.equal(by.a.years[2].lineGap, 64);
  assert.deepEqual(by.f.years, undefined);
  // 正常估分：分科之和；只有总分三点的照原样
  assert.equal(by.a.score.exp, 62 + 58 + 110 + 108);
  assert.equal(by.b.score.exp, 345);
  assert.equal(by.e.score.exp, 330);
  assert.deepEqual([by.a.score.low, by.a.score.high], [323, 345]);
  // 置信度与档位
  assert.deepEqual([by.a, by.b, by.c, by.d, by.e].map((c) => c.confidence), ["高", "高", "高", "中", "低"]);
  assert.deepEqual([by.a, by.b, by.c, by.d, by.e].map((c) => c.band), ["均衡", "稳妥", "均衡", "冲刺", "稳妥"]);
  // 把握随难度走，并且给的是区间
  assert.ok(by.e.p.total > by.b.p.total && by.b.p.total > by.c.p.total && by.c.p.total > by.a.p.total && by.a.p.total > by.d.p.total);
  for (const c of [by.a, by.b, by.c, by.d, by.e]) assert.ok(c.p.low <= c.p.total + 1e-9 && c.p.total <= c.p.high + 1e-9 && c.p.high <= 1 && c.p.low >= 0, c.id);
  // 价值分与参考分
  assert.equal(by.a.value.score, 74);
  assert.equal(by.b.value.score, 72);
  assert.equal(by.d.value.score, 77);
  assert.equal(by.a.decision, Math.round(74 * by.a.p.total ** 1.2));
  // 目标分数拆解
  assert.equal(by.a.targets.passTotal, 329);
  assert.equal(by.a.targets.safeTotal, 357);
  assert.deepEqual(by.a.targets.rows.map((r) => r.need), [35, 35, 53, 53]); // 单科线来自内置的 2026 年一区国家线
  assert.deepEqual(by.b.targets.rows.map((r) => [r.pass, r.safe]), [[55, 61], [52, 57], [98, 109], [102, 115]]);
  assert.equal(by.a.lineNote, "单科线按 2026 年一区国家线；招生单位的单科要求可能更高");
  assert.equal(by.e.targets, null); // 没有分科估分
  assert.equal(by.f.status, "no-data");
  assert.deepEqual(by.d.blockers, ["学费每年 7.9 万元，超过考生 6 万元/年的预算上限"]);
  assert.ok(by.c.quality.some((q) => q.includes("减少 25%")));
  assert.equal(r.meta.cycle, "2028");
  assert.deepEqual([r.profile.goal, r.profile.risk, r.profile.hasEst], ["就业", "均衡", true]);
});

test("assess：Markdown 输出", () => {
  const r = run("analyze.mjs", ["assess", "--pool", pool]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /# 小林的报考定位测算（虚构示例）\n生成日期 \d{4}-\d{2}-\d{2}｜数据截至 2026-12-13｜报考年度 2028/);
  assert.match(r.stdout, /> 把握是模型估计，不是官方数据，也不是承诺/);
  for (const heading of ["## 一、一览", "## 二、排序参考", "## 三、数据不足的候选（不参与排序）", "## 四、有硬性不符合项的候选", "## 五、没法测算的候选", "## 六、口径与假设"]) assert.ok(r.stdout.includes(heading), heading);
  const lines = r.stdout.split("\n");
  assert.equal(lines[6], "| 候选专业 | 代码 | 复试线（历年） | 预计复试线 | 稳妥分 | 正常估分 | 把握估计 | 档位 | 数据置信度 | 价值分 | 参考分 | 备注 |");
  assert.equal(lines[7], "| " + Array(12).fill("---").join(" | ") + " |"); // 表头 12 列，分隔行也是 12 列
  assert.equal(lines[8].split(" | ").length, 12);
  const dongchuan = lines.find((l) => l.startsWith("| 东川大学 计算机学院 计算机科学与技术 |"));
  assert.match(dongchuan, /\| 081200 \| 320 \/ 335 \/ 328 \| 328\.5 \| 356\.3 \| 338 \| \d+% \| 均衡 \| 高 \| 74 \| \d+ \| {2}\|$/);
  const beimo = lines.find((l) => l.startsWith("| 北漠大学"));
  assert.match(beimo, /超过 99%/);
  assert.match(beimo, /数据不足，不参与排序/);
  assert.ok(!r.stdout.includes("100%"), "把握不说满");
  assert.match(lines.find((l) => l.startsWith("| 南岭大学")), /\| 4% \| 冲刺 \| 中 \|/);
  assert.match(r.stdout, /- 预计今年复试线约 328\.5 分（历年 320 到 335，按最近的权重高加权）；录取边缘分约 331\.9 分；稳妥分约 356\.3 分；数据置信度：高/);
  assert.match(r.stdout, /\| 2026 \| 38 \| 38 \| 610 \| 16\.1 : 1 \| 47 \| 1\.2 : 1 \| 328 \| 264 \| \+64 \| 331 \| 356 \| 3 \|/);
  assert.match(r.stdout, /- 你的估分：保守 323 ／ 正常 338 ／ 乐观 345（由各科估分相加得到：正常是各科正常估分之和，保守和乐观是总分分布的 10% 和 90% 分位）/);
  assert.match(r.stdout, /- 把握估计：约 \d+%（保守分对应 [\d]+%，乐观分对应 \d+%），档位：均衡/);
  assert.match(r.stdout, /- 把握估计：约 4%（保守分对应不到 1%，乐观分对应 \d+%），档位：冲刺/); // 不到 1% 前面没有多余的空格
  assert.match(r.stdout, /- 不符合：学费每年 7\.9 万元，超过考生 6 万元\/年的预算上限/);
  assert.match(r.stdout, /- 待核实：是否提供宿舍没查到/);
  assert.match(r.stdout, /\| 思想政治理论 \| 100 \| 62 \| 60 \| 65 \| \+3 \| 35 \|/);
  assert.match(r.stdout, /没法测算：没有带复试线（line）的历史年份，做不了分数定位/);
  assert.match(r.stdout, /- 复试线预测：历年复试线按 0\.5、0\.3、0\.2 的权重加权（最近的在最前）/);
});

test("assess：--json 写在子命令前面也一样；缺文件、空报考池、坏文件会报错", () => {
  assert.equal(runJson("analyze.mjs", ["--json", "assess", "--pool", pool]).results.length, 6);
  assert.equal(run("analyze.mjs", ["assess", "--pool", join(tmp, "nope.json")]).code, 1);
  assert.equal(run("analyze.mjs", ["assess"]).code, 1);
  assert.match(run("analyze.mjs", ["assess"]).stderr, /用法：node analyze\.mjs assess --pool 报考池\.json/);
  assert.equal(run("analyze.mjs", ["assess", "--pool", write("empty.json", JSON.stringify({ candidates: [] }))]).code, 1);
  assert.equal(run("analyze.mjs", ["assess", "--pool", write("noarray.json", JSON.stringify({ candidates: {} }))]).code, 1);
  assert.equal(run("analyze.mjs", ["assess", "--pool", write("bad.json", "{ not json")]).code, 1);
});

test("assess：估分不合法的候选单列，其余照常；没给估分只出锚点", () => {
  const file = poolWith("mixed.json", (b) => ({
    ...b,
    profile: { goal: b.profile.goal, risk: b.profile.risk }, // 考生不给默认估分：没有自己估分的候选就没有分数
    candidates: [
      { id: "bad", school: "青屿大学", major: "计算机", code: "081200", years: b.candidates[0].years, est: [340, 320, 300] },
      { id: "none", school: "滨州学院", major: "计算机", code: "081200", years: b.candidates[0].years },
      b.candidates[1],
    ],
  }));
  const r = runJson("analyze.mjs", ["--json", "assess", "--pool", file]);
  const by = byId(r);
  assert.equal(by.bad.status, "bad-score");
  assert.match(by.bad.reason, /青屿大学 计算机 的总分估分应满足/); // 用学校和专业指代，不用内部编号
  assert.deepEqual(r.unusable.map((c) => c.id), ["bad"]);
  assert.deepEqual(r.noScore.map((c) => c.id), ["none"]);
  assert.equal(by.none.p, null);
  assert.equal(by.none.band, null);
  assert.equal(by.none.decision, null);
  assert.ok(by.none.anchors.line > 0);
  assert.deepEqual(r.ranked.map((c) => c.id), ["b"]);
  const md = run("analyze.mjs", ["assess", "--pool", file]).stdout;
  assert.match(md, /## 二、排序参考\n/);
  assert.match(md, /## 三、没给估分的候选\n考生没有给这些候选估分，只列出锚点，不给把握估计。/);
  assert.match(md, /## 四、没法测算的候选\n### 青屿大学 计算机/);
  assert.match(md, /没法测算：青屿大学 计算机 的总分估分应满足/);
  assert.match(md, /## 五、口径与假设/);
  assert.match(md, /\| 滨州学院 计算机 \| 081200 \| 320 \/ 335 \/ 328 \| 328\.5 \| 356\.3 \| 未给估分 \| — \| — \| 高 \| 未评 \| — \| 提示 1 条 \|/);
});

test("assess：读研目的改变价值分，风险偏好改变参考分", () => {
  const ids = ["a", "b", "c"];
  const job = byId(runJson("analyze.mjs", ["--json", "assess", "--pool", poolWith("job.json", { profile: { goal: "就业", risk: "均衡" } })]));
  const phd = byId(runJson("analyze.mjs", ["--json", "assess", "--pool", poolWith("phd.json", { profile: { goal: "读博", risk: "均衡" } })]));
  const safe = byId(runJson("analyze.mjs", ["--json", "assess", "--pool", poolWith("safe.json", { profile: { goal: "就业", risk: "稳健" } })]));
  const bold = byId(runJson("analyze.mjs", ["--json", "assess", "--pool", poolWith("bold.json", { profile: { goal: "就业", risk: "进取" } })]));
  assert.deepEqual(ids.map((i) => job[i].value.score), [74, 72, 68]);
  assert.deepEqual(ids.map((i) => phd[i].value.score), [79, 70, 71]); // 读博更看重学科实力与个人匹配
  for (const id of ids) {
    assert.ok(safe[id].decision < job[id].decision, `${id} 稳健`);
    assert.ok(bold[id].decision > job[id].decision, `${id} 进取`);
    assert.equal(safe[id].p.total, job[id].p.total); // 偏好只影响排序，不影响把握
  }
  for (const r of [job, phd, safe, bold]) assert.deepEqual(Object.values(r).filter((c) => c.p).sort((x, y) => y.decision - x.decision).map((c) => c.id).slice(0, 3), ["b", "c", "a"]);
});

const csvText = "初试总分,是否录取\n368,是\n361,是\n355,是\n349,否\n342,是\n338,否\n331,否\n327,是\n322,否\n318,否\n";

test("bands：小样本不给百分比", () => {
  const csv = write("bands.csv", csvText);
  const r = run("analyze.mjs", ["bands", "--file", csv]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /# 分段录取率（10 分一段）\n\n样本 10 人，其中录取 5 人；初试分数从 318 到 368。/);
  assert.match(r.stdout, /\| 360 到 369 \| 2 \| 2 \| 样本少 \| 2 \| 2 \| 样本少 \|/);
  assert.match(r.stdout, /\| 340 到 349 \| 2 \| 1 \| 样本少 \| 5 \| 4 \| 样本少 \|/);
  assert.match(r.stdout, /\| 310 到 319 \| 1 \| 0 \| 样本少 \| 10 \| 5 \| 样本少 \|/);
  assert.ok(!/%/.test(r.stdout.split("\n").filter((l) => l.startsWith("|")).join("\n")), "小样本的表格里不应有百分比");
  assert.match(r.stdout, /样本不足 30 人：本表不给百分比，不要据此下定量结论/);
});

test("bands：样本够了给百分比；没有表头、JSON 输入、--json、步长", () => {
  const rows = [];
  for (let i = 0; i < 40; i += 1) rows.push({ score: 300 + (i % 8) * 10, admitted: i % 8 >= 4 });
  const json = run("analyze.mjs", ["bands", "--file", write("rows.json", JSON.stringify(rows))]);
  assert.equal(json.code, 0);
  assert.match(json.stdout, /\| 370 到 379 \| 5 \| 5 \| 100% \| 5 \| 5 \| 100% \|/);
  assert.match(json.stdout, /\| 330 到 339 \| 5 \| 0 \| 0% \| 25 \| 20 \| 80% \|/);
  assert.match(json.stdout, /人数少于 5 人的分数段不列百分比/);
  const plain = write("plain.txt", rows.map((r) => `${r.score}\t${r.admitted ? 1 : 0}`).join("\n") + "\n");
  const parsed = runJson("analyze.mjs", ["bands", "--file", plain, "--json"]);
  assert.equal(parsed.admittedTotal, 20);
  assert.equal(parsed.bands.length, 8);
  assert.equal(parsed.unknown, 0);
  const stepped = runJson("analyze.mjs", ["bands", "--json", "--file", plain, "--step", "20"]);
  assert.equal(stepped.bands.length, 4);
  assert.deepEqual(stepped.bands.map((b) => [b.from, b.n, b.admitted]), [[360, 10, 10], [340, 10, 10], [320, 10, 0], [300, 10, 0]]);
  assert.equal(run("analyze.mjs", ["bands", "--file", plain, "--step", "7"]).code, 1);
  assert.equal(run("analyze.mjs", ["bands", "--file", write("empty.csv", "")]).code, 1);
  assert.equal(run("analyze.mjs", ["bands"]).code, 1);
  const odd = run("analyze.mjs", ["bands", "--file", write("odd.csv", "300,待定\n310,1\n")]);
  assert.match(odd.stdout, /有 1 行的“是否录取”一栏写法认不出，已按未录取处理，请核对。/);
  assert.match(run("analyze.mjs", ["bands", "--file", write("cols.csv", "姓名,初试成绩,录取结果\n张三,350,是\n李四,340,否\n")]).stdout, /样本 2 人，其中录取 1 人/);
});

test("adjust：调剂资格预检", () => {
  const r = run("analyze.mjs", ["adjust", "--file", adjust]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /# 调剂资格预检（2026 年口径）\n\n第一志愿：工学 计算机科学与技术（081200），普通，初试总分 318/);
  assert.match(r.stdout, /## 北漠大学 计算机科学与技术（081200，二区）：初步符合/);
  assert.match(r.stdout, /- ✓ 调剂考生初试成绩须符合第一志愿报考专业在调入地区的国家分数线（第五十九条）：2026 年二区（B类）工学\[08\]其他学科专业：总分 254，单科（满分=100 分）32，单科（满分>100 分）48；总分 318 不低于 254，思想政治理论 61 不低于单科线 32，/);
  assert.match(r.stdout, /## 某财经大学 会计（125300，一区）：不符合\n- ✗ 调入专业是管理类 7 个专业学位之一/);
  assert.match(r.stdout, /## 南岭大学 计算机科学与技术（081200，一区）：不符合/);
  assert.match(r.stdout, /- ✗ 招生单位调剂办法接收的第一志愿专业范围为 0839，第一志愿 0812 不在其中（第五十九条）/);
  assert.match(r.stdout, /## 东川大学 计算机科学与技术（081200，一区）：需核对\n- ✓ /);
  assert.match(r.stdout, /- \? 查招生单位 2026 年调剂办法：第一志愿专业范围、初试科目、初试成绩要求（含加分）、进入复试的遴选规则（第五十九条）/);
  assert.match(r.stdout, /## 不要忘了\n- 所有调剂申请都必须通过教育部“全国硕士生招生复试调剂服务系统”（https:\/\/yz\.chsi\.com\.cn\/yztj）进行（第五十八条）/);
  assert.match(r.stdout, /依据：教育部《2027年全国硕士研究生招生工作管理规定》（教学〔2026〕2号），2026-12-13 核对，http:\/\/www\.moe\.gov\.cn\//);
  assert.equal(runJson("analyze.mjs", ["adjust", "--file", adjust, "--json"]).results.length, 5);
  const bad = run("analyze.mjs", ["adjust", "--file", write("y.json", JSON.stringify({ year: 2019, first: { code: "081200" }, options: [] }))]);
  assert.equal(bad.code, 0);
  assert.match(bad.stdout, /没法预检：内置表没有 2019 年的国家线/);
  assert.equal(run("analyze.mjs", ["adjust"]).code, 1);
});
