// 规则查询的测试：学科目录、国家线、专业代码解释、调剂资格预检。期望值来自官方原文。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MGMT7, RULE_SOURCE, NOTICE_SOURCE, QUOTES, normalizePlan, parseCode, disciplines, disciplineOf, fieldOf,
  lineYears, clinicalCodes, workCareCodes, explainCode, nationalLine, lineText, subjectLine, adjustCheck,
} from "../skills/kaoyan-baokao-advisor/scripts/lib/rules.mjs";
import { data, readRef } from "./helpers.mjs";

test("学科目录：14 个门类、181 项，代码的规律成立", () => {
  const ds = disciplines();
  assert.deepEqual(ds.map((d) => d.code), Array.from({ length: 14 }, (_, i) => String(i + 1).padStart(2, "0")));
  assert.deepEqual(ds.map((d) => d.name), ["哲学", "经济学", "法学", "教育学", "文学", "历史学", "理学", "工学", "农学", "医学", "军事学", "管理学", "艺术学", "交叉学科"]);
  const fields = ds.flatMap((d) => d.fields);
  assert.equal(fields.length, 181);
  for (const d of ds) {
    for (const f of d.fields) {
      assert.ok(f.code.startsWith(d.code), `${f.code} 应在 ${d.code} 下`);
      assert.equal(f.professional, f.code[2] >= "5", `${f.code} 的第三位与专业学位标记不一致`);
      assert.ok(f.name.length > 0, `${f.code} 没有名称`);
    }
  }
  assert.equal(new Set(fields.map((f) => f.code)).size, 181);
  assert.equal(fields.filter((f) => f.professional).length, 64);
  assert.equal(fields.filter((f) => f.masterOnly).length, 31);
  // 抽查几个容易记错的
  assert.equal(fieldOf("1057").name, "中医");
  assert.equal(fieldOf("1057").professional, true);
  assert.equal(fieldOf("1151"), null); // 中医不是 1151
  assert.equal(fieldOf("0862").name, "风景园林");
  assert.equal(fieldOf("0862").discipline.name, "工学");
  assert.equal(fieldOf("0953"), null);
  assert.equal(fieldOf("0453").name, "国际中文教育");
  assert.equal(fieldOf("0812").name, "计算机科学与技术");
  assert.deepEqual(fieldOf("0812").also, ["工学", "理学"]);
  assert.equal(fieldOf("1002").pairedProfessional, "1051");
  assert.equal(fieldOf("1007").pairedProfessional, "1055");
  assert.equal(disciplineOf("14").name, "交叉学科");
  assert.equal(disciplineOf("15"), null);
  assert.deepEqual(MGMT7.map((c) => fieldOf(c).name), ["工商管理", "公共管理", "会计", "旅游管理", "图书情报", "工程管理", "审计"]);
});

test("国家线表：三年、一区二区、每一行的数字关系", () => {
  assert.deepEqual(lineYears(), ["2024", "2025", "2026"]);
  const raw = JSON.parse(readFileSync(join(data, "national-lines.json"), "utf8"));
  assert.deepEqual(raw.zones.A, ["北京", "天津", "河北", "山西", "辽宁", "吉林", "黑龙江", "上海", "江苏", "浙江", "安徽", "福建", "江西", "山东", "河南", "湖北", "湖南", "广东", "重庆", "四川", "陕西"]);
  assert.deepEqual(raw.zones.B, ["内蒙古", "广西", "海南", "贵州", "云南", "西藏", "甘肃", "青海", "宁夏", "新疆"]);
  const counts = { 2024: 23, 2025: 22, 2026: 22 };
  assert.deepEqual(Object.keys(raw.years), Object.keys(counts));
  for (const [year, block] of Object.entries(raw.years)) {
    assert.equal(block.rows.length, counts[year], year);
    assert.match(block.url, /^http:\/\/www\.moe\.gov\.cn\/.*\.pdf$/);
    for (const row of block.rows) {
      assert.equal(row.a[0] - row.b[0], 10, `${year} ${row.disc} A类与B类总分差`);
      // 单科（满分=100 分）的差：管理类 7 个专业学位是 5 分，其余是 3 分
      assert.equal(row.a[1] - row.b[1], row.group === "codes" && row.disc === "12" ? 5 : 3, `${year} ${row.disc} A类与B类单科差`);
      assert.ok(row.a[2] > row.b[2]);
      assert.ok(row.b[1] < 100 && row.b[2] < row.b[0]);
    }
    const all = block.rows.filter((r) => r.group === "all").map((r) => r.disc);
    for (const d of ["01", "02", "03", "05", "06", "07", "09", "11", "13", "14"]) assert.ok(all.includes(d), `${year} 缺 ${d}`);
  }
  assert.deepEqual(workCareCodes(), ["0801", "0806", "0807", "0815", "0818", "0819", "0824", "0825", "0826", "0827", "0828"]);
  // 每个门类在每一年都查得到
  for (const year of lineYears()) {
    for (const d of disciplines()) {
      const academic = d.fields.find((f) => !f.professional) || d.fields[0];
      assert.equal(nationalLine(academic.code + "01", year, "A").ok, true, `${year} ${d.name}`);
    }
  }
});

test("查国家线：按代码落到正确的行", () => {
  const cases = [
    ["081200", "2026", "A", 264, 35, 53, "其他学科专业"],
    ["081200", "2026", "B", 254, 32, 48, "其他学科专业"],
    ["085404", "2026", "A", 264, 35, 53, "其他学科专业"],
    ["081200", "2025", "A", 260, 34, 51, "其他学科专业"],
    ["081200", "2024", "A", 273, 37, 56, "其他学科专业"],
    ["080100", "2026", "A", 251, 33, 50, "工学照顾专业"],
    ["080100", "2024", "B", 250, 32, 48, "工学照顾专业"],
    ["125300", "2025", "A", 194, 48, 96, "1253、1257"],
    ["125300", "2026", "A", 199, 51, 102, "1253、1255、1257"],
    ["125400", "2026", "A", 151, 35, 70, "1254"],
    ["125100", "2025", "A", 151, 35, 70, "1251、1254"],
    ["045100", "2024", "A", 350, 51, 77, "0451、0453"],
    ["040100", "2026", "A", 347, 48, 144, "其他学科专业"],
    ["045201", "2025", "B", 294, 33, 99, "0403、0452"],
    ["100500", "2024", "A", 303, 42, 126, "1005、1006、1057"],
    ["100500", "2026", "A", 294, 36, 108, "各学科专业"],
    ["140100", "2026", "B", 256, 32, 48, "各学科专业"],
  ];
  for (const [code, year, zone, total, sub100, subOver100, label] of cases) {
    const r = nationalLine(code, year, zone);
    assert.equal(r.ok, true, `${code} ${year} ${zone}：${r.message || ""}`);
    assert.deepEqual([r.total, r.sub100, r.subOver100, r.label], [total, sub100, subOver100, label], `${code} ${year} ${zone}`);
  }
  const line = nationalLine("081200", "2026", "A");
  assert.equal(line.url, "http://www.moe.gov.cn/jyb_xwfb/gzdt_gzdt/s5987/202602/W020260228373276320816.pdf");
  assert.equal(line.published, "2026-02-28");
  assert.equal(line.discipline.name, "工学");
  assert.equal(line.field.name, "计算机科学与技术");
  assert.equal(line.minority, 211);
});

test("查不到的时候说清楚为什么", () => {
  const missing = nationalLine("081200", "2023", "A");
  assert.equal(missing.ok, false);
  assert.match(missing.message, /内置表只有 2024、2025、2026 三个年度/);
  assert.match(missing.message, /没有 2023 年/);
  assert.deepEqual(missing.years, ["2024", "2025", "2026"]);
  assert.equal(nationalLine("081200", "2026", "C").ok, false);
  assert.equal(nationalLine("081200", "2026", "b").total, 254); // 小写也认
  assert.equal(nationalLine("081200", "2026").total, 264); // 不给地区按一区
  assert.equal(nationalLine("12AB", "2026").ok, false);
  assert.equal(nationalLine("991200", "2026").ok, false);
  assert.equal(nationalLine("0812", "2026").total, 264); // 4 位也可以
  assert.equal(nationalLine("", "2026").ok, false);
  assert.deepEqual(parseCode("12345"), { ok: false, message: "专业代码应是 4 位或 6 位数字，收到的是：12345" });
});

test("临床医学类专业学位：有标注，年份不同范围不同", () => {
  const clinical = nationalLine("105100", "2026", "A");
  assert.equal(clinical.clinical, true);
  assert.match(clinical.clinicalNote, /由招生单位自主确定/);
  assert.equal(clinical.total, 294);
  assert.equal(nationalLine("105900", "2026", "A").clinical, true); // 针灸 2026 年才列入
  assert.equal(nationalLine("105900", "2025", "A").clinical, false);
  assert.equal(nationalLine("100200", "2026", "A").clinical, false); // 临床医学的学术学位不算
  assert.equal(nationalLine("081200", "2026", "A").clinical, false);
  assert.deepEqual(clinicalCodes("2026"), ["1051", "1052", "1057", "1059"]);
  assert.deepEqual(clinicalCodes("2024"), ["1051", "1052", "1057"]);
});

test("照顾专业与非照顾专业之间调剂要看的线", () => {
  const plain = nationalLine("080100", "2026", "A", { need: "nonCare" });
  assert.equal(plain.total, 264);
  assert.equal(plain.group, "该门类非照顾专业");
  assert.equal(nationalLine("080100", "2026", "A").total, 251);
  const sport = nationalLine("045201", "2025", "A", { need: "nonCare" });
  assert.equal(sport.total, 341);
  assert.equal(sport.subOver100, 135);
  assert.equal(nationalLine("081200", "2026", "A", { need: "nonCare" }).total, 264); // 本来就是非照顾专业
});

test("单科线：满分 100 的看一条，满分超过 100 的看另一条", () => {
  const line = nationalLine("081200", "2026", "A");
  assert.equal(subjectLine(line, 100), 35);
  assert.equal(subjectLine(line, 150), 53);
  assert.equal(subjectLine(line, 300), 53);
  assert.equal(subjectLine(nationalLine("125300", "2026", "A"), 200), 102);
});

test("国家线一句话", () => {
  assert.match(lineText(nationalLine("081200", "2026", "A")), /2026 年一区（A类）工学\[08\]其他学科专业：总分 264，单科（满分=100 分）35，单科（满分>100 分）53/);
  assert.match(lineText(nationalLine("125300", "2026", "B")), /2026 年二区（B类）管理学\[12\]1253、1255、1257：总分 189/);
  assert.match(lineText(nationalLine("081200", "2023")), /没有 2023 年/);
});

test("解释专业代码", () => {
  const a = explainCode("081200");
  assert.equal(a.ok, true);
  assert.deepEqual(a.discipline, { code: "08", name: "工学" });
  assert.equal(a.field.name, "计算机科学与技术");
  assert.equal(a.type, "学术学位");
  assert.deepEqual(a.flags, []);
  assert.equal(a.code, "081200");
  const p = explainCode("085404");
  assert.equal(p.type, "专业学位");
  assert.equal(p.field.name, "电子信息");
  assert.ok(p.notes.some((n) => n.includes("末两位 04")));
  assert.ok(explainCode("125300").flags[0].includes("管理类 7 个专业学位"));
  assert.ok(explainCode("105702").flags[0].includes("临床医学类专业学位"));
  assert.ok(explainCode("080100").flags[0].includes("工学照顾专业"));
  assert.ok(explainCode("045201").flags[0].includes("单列一行"));
  assert.ok(explainCode("015100").notes.some((n) => n.includes("仅可授硕士专业学位")));
  assert.ok(explainCode("081200").notes.some((n) => n.includes("可授工学、理学学位")));
  const unknown = explainCode("123456");
  assert.equal(unknown.ok, true);
  assert.equal(unknown.field, null);
  assert.equal(unknown.type, "未知");
  assert.ok(unknown.notes[0].includes("1234"));
  assert.equal(explainCode("991200").ok, false);
  assert.equal(explainCode("0812").field.code, "0812");
  assert.equal(explainCode("abc").ok, false);
});

test("计划类型的各种写法归一", () => {
  assert.deepEqual(normalizePlan(""), { plan: "普通", known: true });
  assert.deepEqual(normalizePlan(undefined), { plan: "普通", known: true });
  assert.equal(normalizePlan("退役").plan, "退役大学生士兵计划");
  assert.equal(normalizePlan("士兵计划").plan, "退役大学生士兵计划");
  assert.equal(normalizePlan("骨干").plan, "少数民族高层次骨干人才计划");
  assert.equal(normalizePlan("强军计划").plan, "单独考试");
  assert.equal(normalizePlan("援藏计划").plan, "单独考试");
  assert.equal(normalizePlan("统考").plan, "普通");
  assert.deepEqual(normalizePlan("别的"), { plan: "别的", known: false });
});

const firstCS = {
  code: "081200", plan: "普通", total: 318,
  subjects: [
    { name: "思想政治理论", full: 100, score: 61 }, { name: "英语（一）", full: 100, score: 52 },
    { name: "数学（一）", full: 150, score: 95 }, { name: "专业课", full: 150, score: 110 },
  ],
};
const only = (input) => adjustCheck(input).results[0];
const has = (result, level, re) => result.items.some((i) => i.level === level && re.test(i.text));

test("调剂预检的示例文件：五个去向的结论", () => {
  const r = adjustCheck(JSON.parse(readRef("adjust-example.json")));
  assert.equal(r.ok, true);
  assert.deepEqual(r.results.map((x) => x.verdict), ["初步符合", "初步符合", "不符合", "不符合", "需核对"]);
  assert.match(r.results[2].items[0].text, /第六十条第二项/); // 会计：管理类专硕进不去
  assert.ok(has(r.results[3], "不符合", /不在其中/)); // 接收范围不含本专业
  assert.equal(r.first.mgmt, false);
  assert.equal(r.first.care, false);
  assert.equal(r.first.clinical, false);
  assert.equal(r.first.plan, "普通");
  assert.equal(r.reminders.length, 4);
  assert.match(r.reminders[0], /yztj/);
  assert.equal(r.rule.document, "教学〔2026〕2号");
  assert.equal(r.results[0].field, "计算机科学与技术");
});

test("单独考试不得调剂", () => {
  const r = only({ year: "2026", first: { ...firstCS, plan: "强军计划" }, options: [{ code: "081200", zone: "A" }] });
  assert.equal(r.verdict, "不符合");
  assert.match(r.items[0].text, /单独考试/);
});

test("管理类 7 个专业学位只能在内部调剂，分数要同时过两条线", () => {
  const base = { year: "2026", first: { code: "125300", plan: "普通", total: 200, subjects: [{ name: "管理类综合能力", full: 200, score: 140 }, { name: "英语（二）", full: 100, score: 60 }] } };
  const toMba = only({ ...base, options: [{ code: "125100", zone: "A" }] });
  assert.equal(toMba.verdict, "需核对"); // 分数过线，但还要查调剂办法
  assert.ok(has(toMba, "初步符合", /调入专业在调入地区的国家分数线（第六十条第二项）：.*总分 146/));
  const low = only({ ...base, first: { ...base.first, total: 190 }, options: [{ code: "125100", zone: "A", acceptsFirst: ["1253"] }] });
  assert.equal(low.verdict, "不符合");
  assert.ok(has(low, "不符合", /总分 190 低于 199/)); // 会计自己的线是 199
  const out = only({ ...base, options: [{ code: "081200", zone: "A" }] });
  assert.equal(out.verdict, "不符合");
  assert.match(out.items[0].text, /不得调入其他专业/);
  const inTo = only({ year: "2026", first: firstCS, options: [{ code: "125100", zone: "A" }] });
  assert.equal(inTo.verdict, "不符合");
  assert.match(inTo.items[0].text, /报考其他专业的考生不得调入（第六十条第二项）/);
});

test("临床医学类专业学位只出不进", () => {
  const into = only({ year: "2026", first: firstCS, options: [{ code: "105100", zone: "A" }] });
  assert.equal(into.verdict, "不符合");
  assert.ok(has(into, "不符合", /不可调剂到临床医学类专业学位/));
  const out = only({ year: "2026", first: { code: "105100", plan: "普通", total: 320 }, options: [{ code: "081200", zone: "A", acceptsFirst: ["1051"] }] });
  assert.equal(out.verdict, "需核对");
  assert.ok(has(out, "需核对", /可按相关政策调剂到其他学科专业/));
  assert.ok(has(out, "需核对", /基本成绩要求以教育部当年文件为准/));
});

test("少数民族高层次骨干人才计划不得进出", () => {
  const out = only({ year: "2026", first: { code: "081200", plan: "骨干", total: 300 }, options: [{ code: "081200", zone: "B" }] });
  assert.equal(out.verdict, "不符合");
  assert.match(out.items[0].text, /不得调剂到该专项计划以外/);
  const inTo = only({ year: "2026", first: { code: "081200", plan: "普通", total: 300 }, options: [{ code: "081200", zone: "B", plan: "骨干" }] });
  assert.equal(inTo.verdict, "不符合");
  assert.match(inTo.items[0].text, /未报考/);
  const stay = only({ year: "2026", first: { code: "081200", plan: "骨干", total: 300 }, options: [{ code: "081200", zone: "B", plan: "骨干", acceptsFirst: ["0812"] }] });
  assert.equal(stay.verdict, "初步符合");
});

test("退役大学生士兵计划与普通计划之间", () => {
  const toPlain = only({ year: "2026", first: { code: "081200", plan: "退役", total: 318 }, options: [{ code: "081200", zone: "B", acceptsFirst: ["0812"] }] });
  assert.equal(toPlain.verdict, "需核对");
  assert.ok(has(toPlain, "需核对", /第六十条第三项/));
  const toPlan = only({ year: "2026", first: { code: "081200", plan: "普通", total: 318 }, options: [{ code: "081200", zone: "B", plan: "士兵计划", acceptsFirst: ["0812"] }] });
  assert.equal(toPlan.verdict, "需核对");
  assert.ok(has(toPlan, "需核对", /未申请退役大学生士兵初试加分的不可参加/));
});

test("照顾专业与非照顾专业之间：按非照顾专业的线", () => {
  // 力学（照顾专业）调到计算机：分数要过工学非照顾专业的线 264，而不是照顾专业的 251
  const low = only({ year: "2026", first: { code: "080100", plan: "普通", total: 258 }, options: [{ code: "081200", zone: "A" }] });
  assert.equal(low.verdict, "不符合");
  assert.ok(has(low, "不符合", /非照顾专业国家分数线/));
  assert.ok(has(low, "不符合", /总分 258 低于 264/));
  const ok = only({ year: "2026", first: { code: "080100", plan: "普通", total: 266 }, options: [{ code: "081200", zone: "A" }] });
  assert.equal(ok.verdict, "需核对");
  // 照顾专业之间：按本类照顾专业的线
  const care = only({ year: "2026", first: { code: "080100", plan: "普通", total: 253 }, options: [{ code: "080600", zone: "A", acceptsFirst: ["0801"] }] });
  assert.equal(care.verdict, "初步符合");
  assert.ok(has(care, "初步符合", /照顾专业之间调剂/));
  assert.ok(has(care, "初步符合", /总分 253 不低于 251/));
});

test("分数正好等于线：总分和单科都不低于线就算过", () => {
  const r = only({ year: "2026", first: { code: "081200", plan: "普通", total: 264, subjects: [{ name: "英语（一）", full: 100, score: 35 }, { name: "数学（一）", full: 150, score: 53 }] }, options: [{ code: "081200", zone: "A" }] });
  assert.notEqual(r.verdict, "不符合");
  assert.ok(!r.items.some((i) => i.level === "不符合"));
  assert.ok(has(r, "初步符合", /总分 264 不低于 264.*英语（一） 35 不低于单科线 35.*数学（一） 53 不低于单科线 53/));
  const just = only({ year: "2026", first: { code: "081200", plan: "普通", total: 263 }, options: [{ code: "081200", zone: "A" }] });
  assert.ok(has(just, "不符合", /总分 263 低于 264/));
});

test("体育学调到教育学的其他专业：也按非照顾专业的线", () => {
  // 体育学在国家线表里单列一行（310 分）；调到非照顾专业要过教育学其他学科专业的线（347 分）
  const r = only({ year: "2026", first: { code: "045201", plan: "普通", total: 335 }, options: [{ code: "040100", zone: "A" }] });
  assert.equal(r.verdict, "不符合");
  assert.ok(has(r, "不符合", /非照顾专业国家分数线/));
  assert.ok(has(r, "不符合", /总分 335 低于 347/));
});

test("分数比对：总分和每一科的单科线，调入二区按二区的线", () => {
  const r = only({ year: "2026", first: { ...firstCS, total: 300, subjects: firstCS.subjects.map((s, i) => (i === 1 ? { ...s, score: 30 } : s)) }, options: [{ code: "081200", zone: "A" }] });
  assert.equal(r.verdict, "不符合");
  assert.ok(has(r, "不符合", /英语（一） 30 低于单科线 35/));
  assert.ok(has(r, "不符合", /总分 300 不低于 264/));
  const none = only({ year: "2026", first: { code: "081200" }, options: [{ code: "081200", zone: "B" }] });
  assert.equal(none.verdict, "需核对");
  assert.ok(has(none, "需核对", /没有提供初试成绩/));
  assert.ok(has(none, "需核对", /二区（B类）.*总分 254/));
  const six = only({ year: "2026", first: firstCS, options: [{ code: "081200", zone: "A", acceptsFirst: ["081200"] }] });
  assert.equal(six.verdict, "初步符合"); // 6 位代码也能对上接收范围
});

test("预检自己出问题时：年份不在内置表、代码不对", () => {
  const r = adjustCheck({ year: "2023", first: { code: "081200" }, options: [] });
  assert.equal(r.ok, false);
  assert.match(r.message, /没有 2023 年的国家线/);
  assert.equal(adjustCheck({ year: "2026", first: { code: "abc" }, options: [] }).ok, false);
  assert.equal(adjustCheck({ year: "2026", first: { code: "081200" }, options: [{ code: "abc", school: "某大学" }] }).results[0].verdict, "需核对");
  assert.equal(adjustCheck({ year: "2026", first: { code: "081200" } }).results.length, 0);
});

test("脚本里内置的条文都在规则底座里逐字出现，出处齐全", () => {
  const md = readRef("exam-rules.md");
  for (const [key, quote] of Object.entries(QUOTES)) assert.ok(md.includes(quote), `${key} 的引文和 exam-rules.md 不一致`);
  assert.ok(Object.keys(QUOTES).length >= 16);
  for (const source of [RULE_SOURCE, NOTICE_SOURCE]) {
    assert.ok(md.includes(source.url), source.title);
    assert.ok(md.includes(source.title), source.title);
  }
  assert.equal(QUOTES.oneChoice, "每名考生只能填报一个招生单位的一个专业志愿。");
});
