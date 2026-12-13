// 插件的冒烟测试：node --test "插件目录/test/"
// 覆盖五个脚本的基准结果和边界情况、Word 文件的结构、参考文件的互相引用和残留标记。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { inflateRawSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = join(ROOT, "skills", "global-parenting-expert");
const SCRIPTS = join(SKILL, "scripts");
const REFS = join(SKILL, "references");
const TMP = join(tmpdir(), `global-parenting-expert-test-${process.pid}`);

before(() => mkdirSync(TMP, { recursive: true }));
after(() => rmSync(TMP, { recursive: true, force: true }));

const run = (script, args = []) =>
  spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { encoding: "utf8", cwd: TMP, timeout: 90000 });
const tmp = (name) => {
  const p = join(TMP, name);
  rmSync(p, { force: true });
  return p;
};
const zOf = (json, key) => json.runs.at(-1).results[key].z;

// ---------- growth-check.mjs ----------

test("生长评估：出生当天的中位数算出的 Z 评分为 0", () => {
  const boy = JSON.parse(run("growth-check.mjs", ["--sex", "男", "--age", "0d", "--weight", "3.3464", "--height", "49.8842", "--hc", "34.4618", "--json"]).stdout);
  assert.ok(Math.abs(zOf(boy, "wfa")) < 0.01);
  assert.ok(Math.abs(zOf(boy, "lhfa")) < 0.01);
  assert.ok(Math.abs(zOf(boy, "hcfa")) < 0.01);
  const girl = JSON.parse(run("growth-check.mjs", ["--sex", "女", "--age", "0d", "--weight", "3.2322", "--height", "49.1477", "--hc", "33.8787", "--json"]).stdout);
  assert.ok(Math.abs(zOf(girl, "wfa")) < 0.01);
  assert.ok(Math.abs(zOf(girl, "lhfa")) < 0.01);
  assert.ok(Math.abs(zOf(girl, "hcfa")) < 0.01);
});

test("生长评估：24 月龄站立量的身高会加 0.7 厘米后比对", () => {
  const out = run("growth-check.mjs", ["--sex", "女", "--age", "24m", "--weight", "11.5", "--height", "85.7", "--mode", "站立", "--json"]);
  const json = JSON.parse(out.stdout);
  assert.ok(Math.abs(zOf(json, "lhfa")) < 0.05, `身高 Z 评分应为 0 左右，实际 ${zOf(json, "lhfa")}`);
  assert.ok(Math.abs(zOf(json, "wfa")) < 0.05);
  assert.equal(json.runs[0].results.lhfa.converted, true);
});

test("生长评估：5 岁以上用 2007 年参照，10 岁体重的中位数 Z 评分为 0，15 岁不再给体重结果", () => {
  const y10 = JSON.parse(run("growth-check.mjs", ["--sex", "男", "--age", "10y", "--weight", "31.16", "--height", "138.6", "--json"]).stdout);
  assert.ok(Math.abs(zOf(y10, "wfa")) < 0.02, `10 岁体重 Z 评分应为 0 左右，实际 ${zOf(y10, "wfa")}`);
  assert.equal(y10.runs[0].results.wfh, undefined, "5 岁以上不应再给身高别体重");
  const y15 = JSON.parse(run("growth-check.mjs", ["--sex", "女", "--age", "15y", "--weight", "52", "--height", "163.2", "--json"]).stdout);
  assert.equal(y15.runs[0].results.wfa, undefined);
  assert.ok(y15.runs[0].results.bfa);
});

test("生长评估：早产儿按矫正年龄评估，矫正胎龄不足 40 周时不给结果", () => {
  const preterm = JSON.parse(run("growth-check.mjs", ["--sex", "男", "--age", "60d", "--weight", "4.6", "--gestation", "32", "--json"]).stdout);
  assert.equal(preterm.runs[0].chronoDays, 60);
  assert.equal(preterm.runs[0].usedDays, 4);
  const tooYoung = run("growth-check.mjs", ["--sex", "男", "--age", "30d", "--weight", "3.4", "--gestation", "32"]);
  assert.match(tooYoung.stdout, /早产儿生长曲线/);
  assert.doesNotMatch(tooYoung.stdout, /NaN/);
});

test("生长评估：超过参照年龄时按成人口径给说明，不出现 NaN", () => {
  const adult = run("growth-check.mjs", ["--sex", "男", "--age", "20y", "--weight", "70", "--height", "175"]);
  assert.match(adult.stdout, /成人体重判定/);
  assert.doesNotMatch(adult.stdout, /NaN/);
});

test("生长评估：各段年龄的输出里都没有 NaN，表格每行的竖线数一致", () => {
  for (const age of ["0d", "7d", "6m", "24m", "25m", "60m", "61m", "120m", "121m", "180m", "228m", "229m"]) {
    const out = run("growth-check.mjs", ["--sex", "男", "--age", age, "--weight", "20", "--height", "110", "--hc", "50", "--range"]).stdout;
    assert.doesNotMatch(out, /NaN|undefined|Infinity/, `月龄 ${age} 的输出里有异常值`);
    let pipes = null;
    for (const line of out.split("\n")) {
      if (!line.startsWith("|")) {
        pipes = null;
        continue;
      }
      const n = [...line].filter((c) => c === "|").length;
      if (pipes === null) pipes = n;
      assert.equal(n, pipes, `月龄 ${age} 的表格里有一行的竖线数不一致：${line}`);
    }
  }
});

test("生长评估：多次测量会给出对比表并标出跨越百分位线的变化", () => {
  const series = tmp("series.json");
  writeFileSync(
    series,
    JSON.stringify([
      { date: "2025-06-01", weight: 3.5, height: 50.0, hc: 34.0 },
      { date: "2025-09-01", weight: 5.0, height: 58.2, hc: 39.0 },
    ])
  );
  const out = run("growth-check.mjs", ["--sex", "男", "--birth", "2025-05-20", "--series", series]).stdout;
  assert.match(out, /多次测量对比/);
  assert.match(out, /跨越了主要百分位线/);
  assert.doesNotMatch(out, /NaN/);
});

test("生长评估：参数不对时给出中文说明并以非零状态退出", () => {
  const noUnit = run("growth-check.mjs", ["--sex", "男", "--age", "18", "--weight", "10"]);
  assert.notEqual(noUnit.status, 0);
  assert.match(noUnit.stderr, /单位/);
  assert.notEqual(run("growth-check.mjs", ["--sex", "中", "--age", "18m", "--weight", "10"]).status, 0);
  assert.notEqual(run("growth-check.mjs", ["--sex", "男", "--age", "18m", "--weight", "abc"]).status, 0);
  assert.notEqual(run("growth-check.mjs", ["--sex", "男", "--age", "18m"]).status, 0, "没有测量值时应提示");
  assert.notEqual(run("growth-check.mjs", ["--sex", "男", "--birth", "2026-05-01", "--date", "2026-04-01", "--weight", "4"]).status, 0, "测量日期早于出生日期应报错");
});

test("生长数据文件完整，基准中位数与世卫组织源表一致", () => {
  const out = run("refresh-who-lms.mjs", ["--check"]);
  assert.equal(out.status, 0, out.stderr + out.stdout);
  assert.match(out.stdout, /18 张表/);
});

// ---------- milestones.mjs ----------

test("里程碑：12 档清单齐全，月龄递增，四个领域都有条目", () => {
  const list = run("milestones.mjs", ["--list"]).stdout.trim().split("\n");
  assert.equal(list.length, 12);
  assert.match(list[0], /2 月龄/);
  assert.match(list.at(-1), /60 月龄/);
});

test("里程碑：20 月龄用 18 月龄清单，编号连续，标出没出现的项目并给出结论", () => {
  const plain = run("milestones.mjs", ["20"]).stdout;
  assert.match(plain, /18 个月（18 月龄）清单/);
  assert.match(plain, /15\. 不用帮忙，能自己爬上爬下沙发或椅子/);
  const marked = run("milestones.mjs", ["20", "--missing", "3,11"]).stdout;
  assert.match(marked, /第 3 项（社交与情感）/);
  assert.match(marked, /第 11 项（运动与身体发育）/);
  assert.match(marked, /不要等/);
  assert.match(run("milestones.mjs", ["20", "--lost", "5"]).stdout, /任何年龄出现技能丢失都要尽快让医生评估/);
  assert.match(run("milestones.mjs", ["20", "--next"]).stdout, /接下来的一档：2 岁（24 月龄）清单/);
  assert.match(run("milestones.mjs", ["1", "--next"]).stdout, /孩子还没到这个月龄/);
});

test("里程碑：按日期算月龄并做早产矫正，JSON 可解析", () => {
  const json = JSON.parse(run("milestones.mjs", ["--birth", "2025-03-01", "--date", "2026-12-10", "--gestation", "34", "--json"]).stdout);
  assert.equal(json.checklistMonths, 18);
  assert.equal(json.items.length, 15);
  assert.equal(json.items[0].n, 1);
  assert.ok(json.items.every((it) => it.zh && it.en));
  assert.ok(json.redFlagsPassed.length > 0);
});

test("里程碑：编号越界和超过 5 岁时给出说明", () => {
  const bad = run("milestones.mjs", ["20", "--missing", "99"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /不在 1 到 15 之间/);
  const old = run("milestones.mjs", ["72"]);
  assert.match(old.stdout, /5 岁/);
});

// ---------- decision-matrix.mjs ----------

const DECISION = {
  title: "测试：照护安排",
  options: ["全职在家", "老人帮忙", "送托育"],
  criteria: [
    { name: "互动质量", weight: 5 },
    { name: "安全", weight: 5, must: true },
    { name: "收入", weight: 3 },
  ],
  scores: {
    全职在家: { 互动质量: 5, 安全: 5, 收入: 1 },
    老人帮忙: { 互动质量: 4, 安全: 2, 收入: 5 },
    送托育: { 互动质量: 3, 安全: 4, 收入: 5 },
  },
};

test("决策矩阵：算出排序、标出硬伤和决定性标准", () => {
  const file = tmp("decision.json");
  writeFileSync(file, JSON.stringify(DECISION));
  const out = run("decision-matrix.mjs", [file]);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /决策矩阵：测试：照护安排/);
  assert.match(out.stdout, /老人帮忙（安全只有 2 分）/);
  const json = JSON.parse(run("decision-matrix.mjs", [file, "--json"]).stdout);
  // 全职在家 3.64，送托育 3.64，老人帮忙 3.57：前两名并列，算不上分出高下。
  assert.equal(json.order[0], "全职在家");
  assert.ok(json.margin < 0.1);
  assert.equal(json.vetoed.length, 1);
  assert.ok(json.decisive.length > 0);
});

test("决策矩阵：缺打分时以非零状态退出并说明缺哪一格", () => {
  const file = tmp("decision-bad.json");
  const bad = JSON.parse(JSON.stringify(DECISION));
  delete bad.scores.送托育.收入;
  writeFileSync(file, JSON.stringify(bad));
  const out = run("decision-matrix.mjs", [file]);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /送托育.*收入/);
});

// ---------- build-docx.mjs ----------

const DQ = String.fromCharCode(34);
const SQ = String.fromCharCode(39);
const TAG = new RegExp("<(/?)([\\w:.-]+)((?:" + DQ + "[^" + DQ + "]*" + DQ + "|" + SQ + "[^" + SQ + "]*" + SQ + "|[^" + SQ + DQ + ">])*)>", "g");

// 轻量的 XML 规范性检查：标签必须正确嵌套闭合。解压用最少的 zip 读取，和插件里读 xlsx 的办法一样。
function xmlProblems(xml) {
  const stack = [];
  const problems = [];
  for (const m of xml.matchAll(TAG)) {
    const name = m[2];
    if (m[0].startsWith("<?") || m[0].startsWith("<!")) continue;
    if (m[0].endsWith("/>")) continue;
    if (m[1] === "/") {
      const top = stack.pop();
      if (top !== name) problems.push(`闭合标签 </${name}> 对应的是 <${top}>`);
    } else stack.push(name);
  }
  if (stack.length) problems.push(`没有闭合：${stack.join(", ")}`);
  return problems;
}

function readDocxParts(path) {
  const b = readFileSync(path);
  let eocd = -1;
  for (let i = b.length - 22; i >= 0; i--) {
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是 zip");
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  const parts = {};
  for (let n = 0; n < count; n++) {
    const method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20);
    const nlen = b.readUInt16LE(p + 28);
    const elen = b.readUInt16LE(p + 30);
    const clen = b.readUInt16LE(p + 32);
    const lho = b.readUInt32LE(p + 42);
    const name = b.toString("utf8", p + 46, p + 46 + nlen);
    const start = lho + 30 + b.readUInt16LE(lho + 26) + b.readUInt16LE(lho + 28);
    const raw = b.subarray(start, start + csize);
    parts[name] = method === 0 ? raw : inflateRawSync(raw);
    p += 46 + nlen + elen + clen;
  }
  return parts;
}

const SAMPLE = [
  "# 测试文档：睡前练习",
  "",
  "**孩子：**3 岁，男",
  "**日期：**2026-12-13",
  "",
  "## 每天做什么",
  "",
  "- [ ] 关屏幕",
  "- [x] 刷牙",
  "1. 第一步",
  "2. 第二步",
  "",
  "> 晚安，妈妈在隔壁。",
  "",
  "| 情况 | 怎么做 |",
  "|---|---|",
  "| 哭 | 陪着 |",
  "",
  "**什么时候要找医生：**打鼾。",
  "",
  "---",
  "",
  "## 来源",
  "",
  "- 美国儿科学会。",
].join("\n");

test("Word 生成：文件结构完整，所有 XML 片段标签闭合，不覆盖已有文件", () => {
  const md = tmp("sample.md");
  const docx = tmp("sample.docx");
  writeFileSync(md, SAMPLE);
  const out = run("build-docx.mjs", [md, docx]);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /已生成/);
  assert.doesNotMatch(out.stdout, /提示：/, "示例稿完整，不应有提示");
  const parts = readDocxParts(docx);
  for (const name of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/header1.xml", "word/footer1.xml"]) assert.ok(parts[name], `缺少 ${name}`);
  for (const [name, data] of Object.entries(parts)) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) assert.deepEqual(xmlProblems(data.toString("utf8")), [], `${name} 的标签没有正确闭合`);
  }
  const document = parts["word/document.xml"].toString("utf8");
  assert.match(document, /睡前练习/);
  assert.match(document, /□/, "待办应打印成方框");
  assert.match(document, /■/, "已完成的待办应打印成实心方块");
  assert.match(document, /w:br w:type="page"/);
  assert.equal(run("build-docx.mjs", [md, docx]).status, 1, "输出文件已存在时应拒绝覆盖");
});

test("Word 生成：--no-header 时不生成页眉；占位符和缺依据时给出提示", () => {
  const md = tmp("bare.md");
  const docx = tmp("bare.docx");
  writeFileSync(md, "# 没有依据的稿子\n\n这里还有一个 TODO。\n");
  const out = run("build-docx.mjs", [md, docx, "--no-header"]);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /占位符/);
  assert.match(out.stdout, /依据/);
  assert.match(out.stdout, /找医生/);
  assert.equal(readDocxParts(docx)["word/header1.xml"], undefined);
});

// ---------- 文件完整性 ----------

const REF_FILES = readdirSync(REFS).filter((f) => f.endsWith(".md"));

test("清单：名称与目录一致，技能目录里只有这一套文件", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, ".zcode-plugin", "plugin.json"), "utf8"));
  assert.equal(manifest.name, "global-parenting-expert");
  assert.equal(manifest.name, ROOT.split(/[\\/]/).at(-1));
  assert.equal(manifest.description, manifest.description_i18n["zh-CN"]);
  assert.ok(manifest.description_i18n.en.length > 50);
  assert.deepEqual(readdirSync(join(ROOT, "skills")), ["global-parenting-expert"]);
  const skillText = readFileSync(join(SKILL, "SKILL.md"), "utf8");
  assert.match(skillText, new RegExp("^name: " + manifest.name + "$", "m"));
  for (const f of REF_FILES) assert.ok(skillText.includes("`" + f + "`"), `SKILL.md 的索引里没有列出 ${f}`);
});

test("参考文件：互相引用的文件名都存在，没有残留的草稿标记和中英混杂", () => {
  const HAN = "\\p{Script=Han}";
  const slip = new RegExp(HAN + "[\\s ]*(?:the|and|of|to|for|with|is|are|was|were|that|this|these|outcomes|strongly|openly|spent|reduction|childhood|argue|cooperating|yearly|endorsed)[\\s ]*" + HAN, "iu");
  const files = [...REF_FILES.map((f) => join(REFS, f)), join(SKILL, "SKILL.md"), join(ROOT, "README.md")];
  const draftMark = new RegExp("TO" + "DO|" + "FIX" + "ME|" + "```js|Hmm|Wait,|Let me |I need to|待补充|XXX");
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, draftMark, `${file} 里有残留的草稿标记`);
    assert.doesNotMatch(text, slip, `${file} 里有中英混杂的句子`);
    if (!file.endsWith("SKILL.md")) continue;
    for (const m of text.matchAll(/`([a-z-]+\.md)`/g)) assert.ok(existsSync(join(REFS, m[1])), `SKILL.md 引用了不存在的 ${m[1]}`);
  }
  for (const f of REF_FILES) {
    const text = readFileSync(join(REFS, f), "utf8");
    for (const m of text.matchAll(/`([a-z-]+\.md)`/g)) assert.ok(existsSync(join(REFS, m[1])), `${f} 引用了不存在的 ${m[1]}`);
    for (const m of text.matchAll(/`scripts\/([a-z-]+\.mjs)`/g)) assert.ok(existsSync(join(SCRIPTS, m[1])), `${f} 引用了不存在的脚本 ${m[1]}`);
    for (const m of text.matchAll(/`([a-z-]+\.mjs)`/g)) assert.ok(existsSync(join(SCRIPTS, m[1])), `${f} 引用了不存在的脚本 ${m[1]}`);
  }
});

test("清单：登记在本地市场里，描述与清单一致", () => {
  const market = join(ROOT, "..", "marketplace.json");
  if (!existsSync(market)) return;
  const entry = JSON.parse(readFileSync(market, "utf8")).plugins.find((p) => p.name === "global-parenting-expert");
  if (!entry) return;
  const manifest = JSON.parse(readFileSync(join(ROOT, ".zcode-plugin", "plugin.json"), "utf8"));
  assert.equal(entry.version, manifest.version);
  assert.equal(entry.description, manifest.description);
  assert.equal(entry.description_i18n["zh-CN"], manifest.description_i18n["zh-CN"]);
  assert.equal(entry.description_i18n.en, manifest.description_i18n.en);
  assert.equal(entry.source, "./global-parenting-expert");
});
