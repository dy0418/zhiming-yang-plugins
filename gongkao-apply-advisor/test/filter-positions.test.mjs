// 资格体检与筛选的自测：判定函数的边界 + CLI 端到端。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkAge, checkEdu, checkMajor, checkPoliceAge, checkPolitics, checkRedLines, evaluatePosition, requiredBaseYears } from "../skills/gongkao-apply-advisor/scripts/filter-positions.mjs";
import { GUOKAO_2027 } from "../skills/gongkao-apply-advisor/scripts/lib/presets.mjs";
import { mapColumns, readPositionTable } from "../skills/gongkao-apply-advisor/scripts/lib/sheet-io.mjs";
import { readZip, run, runJson, wellFormed, write } from "./helpers.mjs";

const baseProfile = {
  称呼: "测试考生",
  exam: "guokao2027",
  birthDate: "1999-06",
  gender: "女",
  degree: "本科",
  hasDegree: true,
  majors: ["法学"],
  politics: "中共党员",
  isFresh: true,
  freshMasterDegree: false,
  baseWorkYears: 0,
  serviceProjectOk: false,
  veteran5y: false,
  civilServantStatus: "无",
  disqualified: [],
  acceptPolice: true,
  acceptRemote: true,
  homeCity: "杭州",
  preferredProvinces: ["浙江"],
  healthNotes: [],
};

// ---------- 判定函数 ----------

test("checkEdu：仅限/及以上/多选/未知口径", () => {
  assert.equal(checkEdu("本科及以上", 2).ok, true);
  assert.equal(checkEdu("本科及以上", 1).ok, false);
  assert.equal(checkEdu("本科及以上", 3).ok, true); // 硕士可以报本科及以上
  assert.equal(checkEdu("仅限本科", 2).ok, true);
  assert.equal(checkEdu("仅限本科", 3).ok, false); // 硕士不能以本科报
  assert.equal(checkEdu("仅限本科及以上", 2).ok, true);
  assert.equal(checkEdu("仅限本科及以上", 3).ok, false); // "仅限+及以上"仍按精确档位
  assert.equal(checkEdu("仅限硕士研究生", 3).ok, true);
  assert.equal(checkEdu("仅限硕士研究生", 2).ok, false);
  assert.equal(checkEdu("大专或本科", 1).ok, true);
  assert.equal(checkEdu("大专或本科", 2).ok, true);
  assert.equal(checkEdu("大专或本科", 3).ok, false);
  assert.equal(checkEdu("硕士研究生及以上", 3).ok, true);
  assert.equal(checkEdu("硕士研究生及以上", 4).ok, true);
  assert.equal(checkEdu("不限", 1).ok, true);
  assert.equal(checkEdu("", 1).ok, true);
  assert.equal(checkEdu("大学本科", 2).ok, true); // 含匹配"本科"
  const unknown = checkEdu("技工院校高级班", 2);
  assert.equal(unknown.mode, "unknown");
  assert.ok(unknown.note.includes("人工核对"));
});

test("checkEdu：基层经历与学历组合（学历合格时基层年限是唯一拦点）", () => {
  // 硕士档案报"仅限硕士研究生、基层二年"的岗：学历过，基层年限不过
  const r = checkEdu("仅限硕士研究生", 3);
  assert.equal(r.ok, true);
  assert.equal(requiredBaseYears("二年"), 2);
});

test("checkMajor：不限/命中/子串/大类待核对/未命中", () => {
  assert.equal(checkMajor("不限", ["法学"]).status, "pass");
  assert.equal(checkMajor("", ["法学"]).status, "pass");
  assert.equal(checkMajor("法学", ["法学"]).status, "pass");
  assert.equal(checkMajor("法学类", ["法学"]).status, "pass"); // 法学 ⊂ 法学类
  assert.equal(checkMajor("法学", ["法学（国际经济法方向）"]).status, "pass");
  assert.equal(checkMajor("法学、侦查学", ["侦查学"]).status, "pass");
  assert.equal(checkMajor("中国语言文学类", ["新闻学"]).status, "verify"); // 大类没直接命中 → 待核对
  assert.equal(checkMajor("会计学", ["法学"]).status, "fail");
  assert.equal(checkMajor("法学", []).status, "verify");
  assert.equal(checkMajor("经济学类、法学类", ["法学"]).status, "pass");
});

test("checkPolitics：党员/团员/群众/其他", () => {
  assert.equal(checkPolitics("不限", baseProfile).status, "pass");
  assert.equal(checkPolitics("中共党员", baseProfile).status, "pass");
  assert.equal(checkPolitics("中共党员", { politics: "群众" }).status, "fail");
  const league = checkPolitics("共青团员", { politics: "中共党员" });
  assert.equal(league.status, "pass");
  assert.ok(league.note.includes("通行做法"));
  assert.equal(checkPolitics("共青团员", { politics: "群众" }).status, "fail");
  assert.equal(checkPolitics("群众", { politics: "群众" }).status, "pass");
  assert.equal(checkPolitics("民革会员", baseProfile).status, "verify");
});

test("requiredBaseYears：中文数字与阿拉伯数字", () => {
  assert.equal(requiredBaseYears("无限制"), 0);
  assert.equal(requiredBaseYears(""), 0);
  assert.equal(requiredBaseYears("二年"), 2);
  assert.equal(requiredBaseYears("3年"), 3);
  assert.equal(requiredBaseYears("一年"), 1);
});

test("checkRedLines：在职公务员与勾选的禁报情形", () => {
  assert.equal(checkRedLines(baseProfile).length, 0);
  const hits = checkRedLines({ ...baseProfile, disqualified: ["刑事处罚", "舞弊"], civilServantStatus: "在职公务员或参公" });
  assert.equal(hits.length, 3);
  assert.ok(hits.some((h) => h.key === "刑事处罚"));
  assert.ok(hits.some((h) => h.key === "在职公务员"));
  assert.ok(hits[0].text.includes("第二十六条"));
});

test("checkAge：预设窗口边界、应届硕博放宽、自定义口径", () => {
  assert.equal(checkAge({ ...baseProfile, birthDate: "1999-06" }, GUOKAO_2027).status, "pass");
  assert.equal(checkAge({ ...baseProfile, birthDate: "1987-10" }, GUOKAO_2027).status, "pass");
  assert.equal(checkAge({ ...baseProfile, birthDate: "1987-09" }, GUOKAO_2027).status, "fail"); // 差一个月
  assert.equal(checkAge({ ...baseProfile, birthDate: "2008-10" }, GUOKAO_2027).status, "pass");
  assert.equal(checkAge({ ...baseProfile, birthDate: "2008-11" }, GUOKAO_2027).status, "fail");
  assert.equal(checkAge({ ...baseProfile, birthDate: "1990-01" }, GUOKAO_2027).status, "pass"); // 36 岁，在 18-38 窗口内
  const relaxed = checkAge({ ...baseProfile, birthDate: "1985-03", freshMasterDegree: true }, GUOKAO_2027); // 41 岁，普通窗口外
  assert.equal(relaxed.status, "pass");
  assert.ok(relaxed.window.includes("放宽"));
  assert.equal(checkAge({ ...baseProfile, birthDate: "1985-03" }, GUOKAO_2027).status, "fail"); // 非应届硕博不放宽
  assert.equal(checkAge({ ...baseProfile, birthDate: "" }, GUOKAO_2027).status, "unknown");
  const custom = checkAge({ ...baseProfile, birthDate: "1992-05", ageMax: 35, ageAnchor: "2027-03-01" }, null);
  assert.equal(custom.status, "pass");
  const customOver = checkAge({ ...baseProfile, birthDate: "1991-01", ageMax: 35, ageAnchor: "2027-03-01" }, null);
  assert.equal(customOver.status, "fail");
  assert.equal(checkAge({ ...baseProfile, ageMax: 35 }, null).status, "unknown"); // 缺 anchor
});

test("checkPoliceAge：特警 25、市地级 30、监狱 30、省级用普通窗口", () => {
  const young = { ...baseProfile, birthDate: "2001-03" };
  assert.deepEqual(checkPoliceAge(young, GUOKAO_2027, "公安特警职位"), []); // 2001-03 ≥ 2000-10 → 通过
  assert.equal(checkPoliceAge({ ...baseProfile, birthDate: "2000-09" }, GUOKAO_2027, "公安特警职位").length, 1); // 差一个月
  assert.deepEqual(checkPoliceAge({ ...baseProfile, birthDate: "1999-06" }, GUOKAO_2027, "市（地）级公安机关人民警察"), []);
  assert.equal(checkPoliceAge({ ...baseProfile, birthDate: "1994-01" }, GUOKAO_2027, "市（地）级公安机关人民警察").length, 1);
  assert.equal(checkPoliceAge({ ...baseProfile, birthDate: "1994-01" }, GUOKAO_2027, "省级公安机关人民警察职位").length, 0); // 省级走 38 窗口
  assert.equal(checkPoliceAge({ ...baseProfile, birthDate: "1994-01" }, GUOKAO_2027, "监狱一线干警职位").length, 1);
  assert.equal(checkPoliceAge({ ...baseProfile, birthDate: "1994-01" }, GUOKAO_2027, "狱医职位（监狱）").length, 0); // 狱医放宽 35
  assert.deepEqual(checkPoliceAge({ ...baseProfile, birthDate: "1999-06" }, GUOKAO_2027, "普通综合管理岗"), []); // 非警察不触发
});

// ---------- evaluatePosition（对 CSV 装载的职位逐条判定） ----------

const POSITIONS_CSV = `部门名称,用人司局,招考职位,职位代码,机构层级,考试类别,招考人数,专业,学历,学位,政治面貌,基层工作最低年限,服务基层项目工作经历,面试人选比例,工作地点,备注
杭州市税务局,稽查一局,一级行政执法员,300110001,县（区）级及以下,行政执法类,2,法学类,本科及以上,学士,不限,无限制,无,3:1,杭州市,面向2027年应届高校毕业生；最低服务年限5年
杭州市税务局,稽查二局,一级行政执法员,300110002,县（区）级及以下,行政执法类,1,会计学,仅限本科,学士,中共党员,二年,无,3:1,杭州市,
市公安局,治安支队,人民警察岗位,300220001,市（地）级,行政执法类,3,法学、侦查学,本科及以上,学士,不限,无限制,无,4:1,杭州市,男性；需体能测评
某县税务局,税源管理股,一级行政执法员,300330001,县（区）级及以下,行政执法类,1,经济学类、法学类,大专及以上,无要求,不限,无限制,无,3:1,某艰苦边远县,艰苦边远地区职位；最低服务年限5年
某定向岗,办公室,一级科员,300440001,县（区）级及以下,综合管理类,1,法学,本科及以上,学士,不限,无限制,大学生村官、三支一扶,3:1,某县,定向招考服务基层项目人员
某仅限硕士岗,政策研究室,二级主任科员,300550001,省（副省）级,综合管理类,1,法学,仅限硕士研究生,硕士,中共党员,二年,无,5:1,某省,`;

function loadFixture() {
  const path = write("fixture-positions.csv", POSITIONS_CSV);
  const table = readPositionTable(path);
  return { table, profile: baseProfile };
}

test("evaluatePosition：六个样例岗位逐条判定", () => {
  const { table, profile } = loadFixture();
  const byCode = {};
  for (const record of table.records) byCode[record["职位代码"]] = evaluatePosition(record, table.mapping, profile, GUOKAO_2027);
  assert.equal(byCode["300110001"].status, "pass");
  assert.ok(byCode["300110001"].hidden.some((h) => h.includes("最低服务年限")));
  assert.equal(byCode["300110002"].status, "fail");
  assert.equal(byCode["300110002"].fails[0].rule, "专业");
  assert.equal(byCode["300220001"].status, "fail"); // 备注限男性而档案是女
  assert.ok(byCode["300220001"].fails.some((f) => f.rule === "性别"));
  assert.ok(byCode["300220001"].hidden.some((h) => h.includes("体能")));
  assert.equal(byCode["300330001"].status, "pass");
  assert.ok(byCode["300330001"].hidden.some((h) => h.includes("最低服务年限")));
  assert.equal(byCode["300440001"].status, "fail"); // 定向岗
  assert.equal(byCode["300440001"].fails[0].rule, "定向岗");
  assert.equal(byCode["300550001"].status, "fail"); // 仅限硕士
  assert.equal(byCode["300550001"].fails[0].rule, "学历");
});

test("evaluatePosition：应届岗与基层年限的组合", () => {
  const { table } = loadFixture();
  const first = table.records[0];
  // 有两年基层经历的往届生：应届条款拦不住（岗位要求应届）
  const notFresh = { ...baseProfile, isFresh: false, baseWorkYears: 2 };
  const r1 = evaluatePosition(first, table.mapping, notFresh, GUOKAO_2027);
  assert.equal(r1.status, "fail");
  assert.ok(r1.fails.some((f) => f.rule === "应届"));
  // 有基层经历的应届生可以报要基层经历的岗（指南第 5 问）
  const note = table.records[1]; // 基层二年、中共党员
  const freshWithYears = { ...baseProfile, baseWorkYears: 2 };
  const r2 = evaluatePosition(note, table.mapping, freshWithYears, GUOKAO_2027);
  assert.ok(r2.fails.every((f) => f.rule !== "基层经历"), "有经历的应届生不应被基层经历卡住");
  assert.ok(r2.fails.some((f) => f.rule === "专业")); // 会计学还是要卡的
  // 硕士档案报 300550001（仅限硕士、基层二年）：学历过了，基层年限是唯一拦点
  const masters = { ...baseProfile, degree: "硕士", hasDegree: true, majors: ["法学"], baseWorkYears: 0 };
  const r2b = evaluatePosition(table.records[5], table.mapping, masters, GUOKAO_2027);
  assert.equal(r2b.status, "fail");
  assert.deepEqual(r2b.fails.map((f) => f.rule), ["基层经历"]);
  // 在职公务员：全部红线
  const serving = { ...baseProfile, civilServantStatus: "在职公务员或参公" };
  const r3 = evaluatePosition(first, table.mapping, serving, GUOKAO_2027);
  assert.equal(r3.status, "fail");
  assert.ok(r3.fails.some((f) => f.rule === "红线"));
});

// ---------- CLI ----------

test("CLI profile：生成档案模板", () => {
  const out = write("tpl-profile.json", "");
  const r = run("filter-positions.mjs", ["profile", "--out", out]);
  assert.equal(r.code, 0);
  const parsed = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(parsed.exam, "guokao2027");
  assert.ok("birthDate" in parsed && "majors" in parsed);
});

test("CLI check：红线与年龄体检的 JSON 输出", () => {
  const p = write("check-profile.json", JSON.stringify(baseProfile));
  const r = runJson("filter-positions.mjs", ["--json", "check", "--profile", p]);
  assert.equal(r.age.status, "pass");
  assert.deepEqual(r.red, []);
});

test("CLI check：在职公务员触发红线", () => {
  const p = write("check-serving.json", JSON.stringify({ ...baseProfile, civilServantStatus: "在职公务员或参公" }));
  const r = runJson("filter-positions.mjs", ["check", "--profile", p, "--json"]);
  assert.ok(r.red.some((h) => h.key === "在职公务员"));
});

test("CLI match：端到端短名单 JSON 与 xlsx", () => {
  const profilePath = write("match-profile.json", JSON.stringify(baseProfile));
  const positionsPath = write("match-positions.csv", POSITIONS_CSV);
  const outPath = join(String(positionsPath), "..", "shortlist.json");
  const xlsxPath = join(String(positionsPath), "..", "shortlist.xlsx");
  const r = run("filter-positions.mjs", ["match", "--positions", positionsPath, "--profile", profilePath, "--out", outPath, "--xlsx", xlsxPath, "--sort", "code"]);
  assert.equal(r.code, 0, r.text);
  const result = JSON.parse(readFileSync(outPath, "utf8"));
  assert.equal(result.totals.all, 6);
  assert.equal(result.totals.pass, 2);
  assert.equal(result.totals.fail, 4);
  const rules = Object.fromEntries(result.exclusions.map((e) => [e.rule, e.count]));
  assert.equal(rules["性别"], 1);
  assert.equal(rules["定向岗"], 1);
  assert.equal(rules["学历"], 1);
  assert.equal(rules["专业"], 1);
  assert.ok(result.reminders.some((t) => t.includes("改报")));
  assert.ok(result.reminders.some((t) => t.includes("最低服务年限")));
  // xlsx 三个工作表都是良构 XML
  const zip = readZip(xlsxPath);
  assert.ok(zip["xl/workbook.xml"]);
  assert.ok(zip["xl/worksheets/sheet1.xml"]);
  assert.equal(wellFormed(zip["xl/worksheets/sheet1.xml"].toString("utf8")), null);
  assert.equal(wellFormed(zip["xl/styles.xml"].toString("utf8")), null);
});

test("CLI match：关键列缺失会告警", () => {
  const profilePath = write("warn-profile.json", JSON.stringify(baseProfile));
  // 识别得到部门但缺专业/学历/人数 → 关键列告警
  const positionsPath = write("warn-positions.csv", "部门名称,乙\n税务局,1\n");
  const r = run("filter-positions.mjs", ["match", "--positions", positionsPath, "--profile", profilePath]);
  assert.ok(r.text.includes("没识别到"));
  // 一个列都识别不了 → 直接终止
  const positionsPath2 = write("warn2-positions.csv", "甲,乙\n1,2\n");
  const r2 = run("filter-positions.mjs", ["match", "--positions", positionsPath2, "--profile", profilePath]);
  assert.ok(r2.text.includes("一个都识别不了"));
});

test("CLI match：参数校验", () => {
  const profilePath = write("v-profile.json", JSON.stringify(baseProfile));
  assert.equal(run("filter-positions.mjs", ["match", "--profile", profilePath]).code, 1); // 缺 --positions
  assert.equal(run("filter-positions.mjs", ["match", "--positions", "nope.csv", "--profile", profilePath]).code, 1);
  assert.equal(run("filter-positions.mjs", []).code, 1);
});
