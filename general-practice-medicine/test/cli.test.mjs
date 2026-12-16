// 命令行入口的测试：退出码、帮助文字、报错信息、JSON 和 Markdown 输出。全部离线，不联网。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "general-practice-medicine", "scripts");
const run = (script, ...args) => {
  const r = spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const firstLine = (s) => s.split("\n")[0];

// ---------- clinical-calc.mjs ----------

test("clinical-calc：不带参数退出码 1 并打印用法；--help 退出码 0", () => {
  const none = run("clinical-calc.mjs");
  assert.equal(none.code, 1);
  assert.match(none.out, /用法：/);
  assert.equal(run("clinical-calc.mjs", "--help").code, 0);
  assert.equal(run("clinical-calc.mjs", "bmi", "--help").code, 0);
  const bad = run("clinical-calc.mjs", "no-such-command");
  assert.equal(bad.code, 1);
  assert.match(bad.out, /不认识的命令「no-such-command」/);
});

test("clinical-calc bmi：文本输出带依据和提醒", () => {
  const r = run("clinical-calc.mjs", "bmi", "--height", "172", "--weight", "78", "--waist", "92", "--sex", "m");
  assert.equal(r.code, 0);
  assert.equal(firstLine(r.out), "BMI　26.4　超重");
  assert.match(r.out, /中心性肥胖/);
  assert.match(r.out, /〔核〕.*PMID 12046553/);
  assert.match(r.out, /〔转〕.*腰围/);
  assert.match(r.out, /提醒\n\s+只适用于成人/);
});

test("clinical-calc：缺参数、参数不是数、单位不认识时退出码 1，并说明是哪个参数", () => {
  const cases = [
    [["bmi", "--weight", "70"], /身高/],
    [["bmi", "--height", "abc", "--weight", "70"], /身高/],
    [["bmi", "--height", "172", "--weight", "70", "--sex", "x"], /性别/],
    [["egfr", "--age", "58", "--creatinine", "96"], /性别/],
    [["egfr", "--age", "58", "--sex", "m", "--creatinine", "96", "--formula", "cg"], /体重/],
    [["egfr", "--age", "58", "--sex", "m", "--creatinine", "96", "--unit", "mol"], /unit/],
    [["fib4", "--age", "55", "--ast", "40", "--alt", "60"], /血小板/],
    [["bp", "--sbp", "135", "--dbp", "95", "--setting", "office"], /无法识别的测量场景（--setting）/],
    [["bp", "--sbp", "95", "--dbp", "135"], /填反/],
    [["ega", "--lmp", "2026/08/01"], /YYYY-MM-DD/],
    [["ega", "--lmp", "2026-02-30"], /YYYY-MM-DD/],
    [["ega", "--on", "2026-07-31", "--lmp", "2026-08-01"], /早于/],
    [["convert", "5.6", "血糖", "--to", "mol"], /单位/],
    [["convert", "5.6", "糖", "--to", "mg/dl"], /不认识的项目/],
    [["a1c", "30"], /2 到 25/],
  ];
  for (const [args, pattern] of cases) {
    const r = run("clinical-calc.mjs", ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.out, pattern, args.join(" "));
    assert.match(r.out, /输入有误/, args.join(" "));
  }
});

test("clinical-calc convert：不给目标单位就报错，给了才算", () => {
  const none = run("clinical-calc.mjs", "convert", "5.6", "血糖");
  assert.equal(none.code, 1);
  assert.match(none.out, /--to/);
  const r = run("clinical-calc.mjs", "convert", "5.6", "血糖", "--to", "mg/dl");
  assert.equal(r.code, 0);
  assert.equal(firstLine(r.out), "葡萄糖　100.8 mg/dL");
  assert.equal(firstLine(run("clinical-calc.mjs", "convert", "5.6", "glucose", "--to", "MG/DL").out), "葡萄糖　100.8 mg/dL");
  assert.equal(firstLine(run("clinical-calc.mjs", "convert", "100.8", "血糖", "--to", "mmol/L").out), "葡萄糖　5.59 mmol/L");
  // 帮助文字里写明了必须给 --to
  assert.match(run("clinical-calc.mjs", "--help").out, /必须指明要换算成的单位/);
});

test("clinical-calc：--json 输出能解析的 JSON，不带提示文字", () => {
  const eg = JSON.parse(run("clinical-calc.mjs", "egfr", "--age", "58", "--sex", "m", "--creatinine", "96", "--acr", "45", "--json").out);
  assert.equal(eg.value, 79);
  assert.equal(eg.gStage, "G2");
  assert.equal(eg.aStage, "A2");
  assert.match(eg.basis[0], /^〔核〕/);
  assert.match(eg.basis[1], /^〔转〕/);
  const bp = JSON.parse(run("clinical-calc.mjs", "bp", "--sbp", "185", "--dbp", "112", "--json").out);
  assert.equal(bp.level, "3 级高血压");
  assert.equal(bp.urgent, true);
  assert.match(bp.cautions[0], /120/);
  const cv = JSON.parse(run("clinical-calc.mjs", "convert", "1", "creatinine", "--to", "umol/l", "--json").out);
  assert.deepEqual([cv.value, cv.to, cv.from], [88.4, "µmol/L", "mg/dL"]);
  const ga = JSON.parse(run("clinical-calc.mjs", "ega", "--lmp", "2026-08-01", "--on", "2026-12-13", "--json").out);
  assert.deepEqual([ga.gestationalAge, ga.edd, ga.trimester], ["19 周 1 天", "2027-05-08", "孕中期"]);
});

test("clinical-calc：--md 输出以加粗的一句结论开头，并带上依据和提醒", () => {
  const a = run("clinical-calc.mjs", "a1c", "7.0", "--md");
  assert.equal(firstLine(a.out), "**糖化血红蛋白 7%，合 53 mmol/mol。**");
  assert.match(a.out, /依据：〔核〕.*〔转〕/);
  assert.match(a.out, /提醒：/);
  const b = run("clinical-calc.mjs", "bp", "--sbp", "135", "--dbp", "95", "--md");
  assert.equal(firstLine(b.out), "**血压 135/95 mmHg，1 级高血压。**");
  assert.match(b.out, /〔转〕《中国高血压防治指南（2024年修订版）》/);
});

test("clinical-calc：其余命令的首行输出", () => {
  assert.equal(firstLine(run("clinical-calc.mjs", "egfr", "--age", "58", "--sex", "m", "--creatinine", "96").out), "eGFR　79 mL/min/1.73m²　G2");
  assert.equal(firstLine(run("clinical-calc.mjs", "egfr", "--age", "70", "--sex", "m", "--creatinine", "88.4", "--formula", "cg", "--weight", "70").out), "肌酐清除率　68 mL/min");
  assert.equal(firstLine(run("clinical-calc.mjs", "fib4", "--age", "55", "--ast", "40", "--alt", "60", "--platelets", "220").out), "FIB-4　1.29　低危");
  assert.equal(firstLine(run("clinical-calc.mjs", "osta", "--age", "66", "--weight", "50").out), "OSTA 指数　−3　中等风险");
  assert.equal(firstLine(run("clinical-calc.mjs", "ega", "--lmp", "2026-08-01", "--on", "2026-12-13").out), "孕周　19 周 1 天　孕中期");
  assert.equal(firstLine(run("clinical-calc.mjs", "bp", "--sbp", "89", "--dbp", "55").out), "血压　89/55 mmHg　偏低（低于 90/60）");
  assert.equal(firstLine(run("clinical-calc.mjs", "bp", "--sbp", "134", "--dbp", "84", "--setting", "home").out), "血压　134/84 mmHg　家庭血压未达到诊断阈值");
});

// ---------- screening-score.mjs ----------

test("screening-score：不带参数退出码 1；--help 退出码 0；不认识的量表退出码 1", () => {
  assert.equal(run("screening-score.mjs").code, 1);
  assert.equal(run("screening-score.mjs", "--help").code, 0);
  const bad = run("screening-score.mjs", "mmse", "1", "2", "3");
  assert.equal(bad.code, 1);
  assert.match(bad.out, /不认识的量表「mmse」/);
});

test("screening-score --list：列出六个量表；指定一个时只列那一个", () => {
  const all = run("screening-score.mjs", "--list");
  assert.equal(all.code, 0);
  for (const name of ["PHQ-9", "GAD-7", "ISI", "AUDIT-C", "STOP-Bang", "FRAIL"]) assert.match(all.out, new RegExp(`^${name}（`, "m"), name);
  const one = run("screening-score.mjs", "--list", "frail");
  assert.equal(one.code, 0);
  assert.match(one.out, /^FRAIL（衰弱量表）/m);
  assert.match(all.out, /^PHQ-9（/m); // 全量列表里一定有 PHQ-9
  assert.equal(/^PHQ-9（/m.test(one.out), false); // 只列一个时没有别的量表
  assert.equal(one.out.split("\n\n").filter((s) => s.trim()).length, 1);
  assert.match(one.out, /1\. 疲倦/);
  assert.match(one.out, /计分：0 健壮；1–2 衰弱前期；3–5 衰弱　〔核〕/);
  assert.equal(run("screening-score.mjs", "--list", "mmse").code, 1);
});

test("screening-score：PHQ-9 计分，第 9 题阳性时单独提醒", () => {
  const r = run("screening-score.mjs", "phq9", "1", "1", "2", "1", "0", "0", "1", "0", "1");
  assert.equal(r.code, 0);
  assert.equal(firstLine(r.out), "PHQ-9　总分 7　轻度");
  assert.match(r.out, /各题得分：1 1 2 1 0 0 1 0 1/);
  assert.match(r.out, /依据\n\s+〔核〕Kroenke K/);
  assert.match(r.out, /注意\n\s+第 9 题得分大于 0/);
  assert.match(r.out, /提醒\n\s+筛查分数和严重度分级都不是诊断/);
  const quiet = run("screening-score.mjs", "phq9", "--answers", "1,1,2,1,0,0,1,0,0");
  assert.equal(firstLine(quiet.out), "PHQ-9　总分 6　轻度");
  assert.doesNotMatch(quiet.out, /注意/);
});

test("screening-score：其余五个量表", () => {
  assert.equal(firstLine(run("screening-score.mjs", "gad7", "1", "1", "1", "1", "1", "1", "1").out), "GAD-7　总分 7　轻度");
  assert.equal(firstLine(run("screening-score.mjs", "isi", "4", "4", "4", "4", "4", "4", "4").out), "ISI　总分 28　重度临床失眠");
  assert.equal(firstLine(run("screening-score.mjs", "auditc", "3", "2", "1", "--sex", "m").out), "AUDIT-C　总分 6　阳性");
  assert.equal(firstLine(run("screening-score.mjs", "auditc", "3", "0", "0", "--sex", "m").out), "AUDIT-C　总分 3　阴性");
  assert.equal(firstLine(run("screening-score.mjs", "auditc", "3", "0", "0", "--sex", "f").out), "AUDIT-C　总分 3　阳性");
  assert.equal(firstLine(run("screening-score.mjs", "stop-bang", "是", "是", "否", "是", "否", "是", "否", "是").out), "STOP-Bang　总分 5　高危");
  assert.equal(firstLine(run("screening-score.mjs", "stop", "y", "y", "y", "n", "n", "n", "n", "n").out), "STOP-Bang　总分 3　中间（需要结合其他指标）");
  assert.equal(firstLine(run("screening-score.mjs", "frail", "y", "n", "y", "y", "n").out), "FRAIL　总分 3　衰弱");
  // 分档只来自二手来源的量表，输出里必须带〔转〕
  assert.match(run("screening-score.mjs", "gad7", "1", "1", "1", "1", "1", "1", "1").out, /〔转〕Spitzer/);
  assert.match(run("screening-score.mjs", "isi", "1", "1", "1", "1", "1", "1", "1").out, /〔转〕Bastien/);
  assert.match(run("screening-score.mjs", "auditc", "3", "2", "1", "--sex", "m").out, /〔转〕Bush K/);
});

test("screening-score：答案不合法时退出码 1", () => {
  const cases = [
    [["phq9", "1", "2"], /9 题.*2 个答案/],
    [["phq9", "1", "2", "3", "4", "0", "0", "0", "0", "0"], /第 4 题的答案「4」/],
    [["phq9", "1", "2", "3", "x", "0", "0", "0", "0", "0"], /第 4 题/],
    [["auditc", "3", "2", "1"], /性别/],
    [["frail", "是", "否", "也许", "是", "否"], /第 3 题/],
  ];
  for (const [args, pattern] of cases) {
    const r = run("screening-score.mjs", ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.out, pattern, args.join(" "));
  }
});

test("screening-score：--json 和 --md", () => {
  const j = JSON.parse(run("screening-score.mjs", "stopbang", "1", "1", "1", "1", "1", "0", "0", "0", "--json").out);
  assert.equal(j.total, 5);
  assert.equal(j.band, "高危");
  assert.equal(j.scale, "STOP-Bang");
  assert.equal(j.flag, undefined);
  assert.ok(j.basis[0].startsWith("〔核〕Chung F"));
  const k = JSON.parse(run("screening-score.mjs", "auditc", "3", "2", "1", "--sex", "f", "--json").out);
  assert.equal(k.cutoff, 3);
  assert.equal(k.band, "阳性");
  const md = run("screening-score.mjs", "phq9", "1", "1", "2", "1", "0", "0", "1", "0", "1", "--md");
  assert.equal(firstLine(md.out), "**PHQ-9 总分 7，轻度。**");
  assert.match(md.out, /^注意：第 9 题得分大于 0/m);
});

// ---------- lookup-evidence.mjs（只测不联网的部分：用法检查） ----------

test("lookup-evidence：不带参数退出码 1；--help 退出码 0；不认识的命令退出码 1", () => {
  assert.equal(run("lookup-evidence.mjs").code, 1);
  const help = run("lookup-evidence.mjs", "--help");
  assert.equal(help.code, 0);
  for (const cmd of ["doi", "pmid", "title", "search", "abstract", "grep"]) assert.match(help.out, new RegExp(`^  ${cmd} `, "m"), cmd);
  assert.match(help.out, /退出码：0 成功；1 用法错误；2 网络或接口故障；3 没有找到/);
  const bad = run("lookup-evidence.mjs", "fetch");
  assert.equal(bad.code, 1);
  assert.match(bad.out, /不认识的命令「fetch」/);
});

test("lookup-evidence：参数不合法时在联网之前就报错，退出码 1", () => {
  const cases = [
    [["doi"], /用法：lookup-evidence\.mjs doi/],
    [["pmid"], /用法：lookup-evidence\.mjs pmid/],
    [["pmid", "abc"], /PMID 应该全是数字/],
    [["title"], /用法：lookup-evidence\.mjs title/],
    [["title", "abc", "--year", "20"], /四位年份/],
    [["search"], /用法：lookup-evidence\.mjs search/],
    [["search", "abc", "--source", "ncbi"], /--source 不认识「ncbi」/],
    [["search", "abc", "--sort", "wrong"], /--sort/],
    [["search", "abc", "--from", "20"], /--from/],
    [["search", "abc", "--rows", "0"], /--rows/],
    [["abstract"], /用法：lookup-evidence\.mjs abstract/],
    [["grep", "PMC123"], /用法：lookup-evidence\.mjs grep/],
    [["grep", "PMC123", "["], /正则写得不对/],
    [["grep", "P123", "x"], /既不是 PMID/],
    [["grep", "PMC123", "x", "--context", "1"], /--context/],
  ];
  for (const [args, pattern] of cases) {
    const r = run("lookup-evidence.mjs", ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.out, pattern, args.join(" "));
  }
});

test("lookup-evidence：明显不是 DOI 的输入在联网之前就拦下", () => {
  const r = run("lookup-evidence.mjs", "doi", "not-a-doi", "--no-cache");
  assert.equal(r.code, 1);
  assert.match(r.out, /不像 DOI/);
  // 机构编号超过 9 位的同样拦下（放松成只看 10. 前缀的话会放进联网查询，退出码和提示都会变）
  const long = run("lookup-evidence.mjs", "doi", "10.1234567890123/x", "--no-cache");
  assert.equal(long.code, 1);
  assert.match(long.out, /不像 DOI/);
});
