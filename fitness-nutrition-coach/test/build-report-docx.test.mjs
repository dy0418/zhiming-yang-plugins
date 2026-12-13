import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run, write, readZip, paragraphs, wellFormed, tmp } from "./helpers.mjs";

const sample = [
  "# 私教训练计划",
  "",
  "**目标：** 减脂",
  "**每周：** 3 次",
  "",
  "## 一周安排",
  "",
  "| 周几 | 课 | 时长 | 动作 |",
  "| --- | --- | --- | --- |",
  "| 周一 | 全身 A | 约 43 分钟 | 高脚杯深蹲、哑铃地板卧推 |",
  "| 周三 | 全身 B | 约 43 分钟 | 哑铃地板臀推 |",
  "",
  "> 参考区间是教练圈的经验口径，不是哪份文件的推荐值。",
  "",
  "- 新手期留 3~4 次余力",
  "- 每练 4~6 周安排 1 周减载",
  "",
  "---",
  "",
  "## 怎么用力",
  "",
  "正文一段，带 **粗体** 和 `等宽`，还有 [出处](https://example.org/a)。",
  "",
  "### 三级小标题",
  "",
  "1. 先加次数",
  "2. 再加重量",
  "",
].join("\n");

const wide = [
  "# 动作表",
  "",
  "| 序号 | 动作 | 组数 | 次数 | 组间休息 | 替换动作 | 要点 | 备注 | 进阶 |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  "| 1a | 高脚杯深蹲 | 3 | 8~12 次 | 75 秒 | 徒手深蹲 | 背挺直 | 无 | 单腿箱式深蹲 |",
  "| 1b | 哑铃地板卧推 | 3 | 8~12 次 | 75 秒 | 俯卧撑 | 肘别打太开 | 无 | 下斜俯卧撑 |",
].join("\n");

test("Markdown 排成 Word：文件结构完整，XML 闭合，内容都在", () => {
  const md = write("plan.md", sample);
  const out = join(tmp, "plan.docx");
  const r = run("build-report-docx.mjs", [md, out]);
  assert.equal(r.code, 0, r.text);
  assert.ok(existsSync(out));
  assert.ok(r.stdout.includes("已生成") && r.stdout.includes("标题：私教训练计划"));
  const zip = readZip(out);
  for (const part of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/header1.xml", "word/footer1.xml", "docProps/core.xml"]) assert.ok(zip[part], part);
  for (const [name, xml] of Object.entries(zip)) assert.ok(wellFormed(xml), `${name} 的标签没有闭合`);
  assert.ok(zip["word/document.xml"].includes('<w:pgSz w:w="11906" w:h="16838"'));
  assert.ok(zip["docProps/core.xml"].includes("fitness-nutrition-coach"));
  assert.ok(!readFileSync(out).includes("gongkao"));
  const ps = paragraphs(zip["word/document.xml"]);
  for (const s of ["私教训练计划", "目标：", "一周安排", "全身 A", "参考区间是教练圈的经验口径", "新手期留 3~4 次余力", "怎么用力", "粗体", "等宽", "出处", "先加次数"]) assert.ok(ps.some((p) => p.includes(s)), s);
  // 一级小标题（##）排在正文里，文档大标题（#）只排一次
  assert.equal(ps.filter((p) => p === "私教训练计划").length, 1);
  assert.ok(zip["word/document.xml"].includes('<w:br w:type="page"/>'), "--- 另起一页");
  assert.ok((zip["word/document.xml"].match(/<w:tbl>/g) || []).length === 1);
});

test("横向版式、不盖页眉、指定标题、不覆盖已有文件", () => {
  const md = write("wide.md", wide);
  const out = join(tmp, "wide.docx");
  const r = run("build-report-docx.mjs", [md, out, "--landscape", "--no-header", "--title", "训练动作表"]);
  assert.equal(r.code, 0, r.text);
  const zip = readZip(out);
  assert.ok(zip["word/document.xml"].includes('w:orient="landscape"') && zip["word/document.xml"].includes('w:w="16838"'));
  assert.equal(zip["word/header1.xml"], undefined);
  assert.ok(zip["docProps/core.xml"].includes("训练动作表"));
  assert.ok(paragraphs(zip["word/document.xml"]).some((p) => p === "训练动作表"));
  const portrait = run("build-report-docx.mjs", [md, join(tmp, "wide2.docx")]);
  assert.ok(portrait.stdout.includes("--landscape"), "9 列的表在纵向版式里要提醒改横向");
  assert.equal(run("build-report-docx.mjs", [md, out]).code, 1, "不覆盖已有文件");
  assert.equal(run("build-report-docx.mjs", [join(tmp, "missing.md"), join(tmp, "x.docx")]).code, 1);
  const usage = run("build-report-docx.mjs", [md]);
  assert.equal(usage.code, 0, "只给输入文件时打印用法");
  assert.ok(usage.stdout.includes("用法"));
});

test("脚本输出能直接排成 Word：训练计划、营养目标、周复盘", () => {
  const plan = run("training-plan.mjs", ["plan", "--goal", "fatloss", "--level", "novice", "--venue", "home", "--days", "3", "--minutes", "45"]);
  const targets = run("nutrition-calc.mjs", ["targets", "--sex", "male", "--age", "40", "--height", "172", "--weight", "82", "--goal", "fatloss"]);
  const body = run("body-assess.mjs", ["assess", "--sex", "male", "--age", "40", "--height", "172", "--weight", "82", "--waist", "94"]);
  assert.equal(plan.code + targets.code + body.code, 0);
  for (const [name, text] of [["训练计划.md", "# 私教训练计划\n\n" + plan.stdout], ["营养目标.md", "# 营养目标\n\n" + targets.stdout], ["身体评估.md", "# 身体评估\n\n" + body.stdout]]) {
    const md = write(name, text);
    const out = join(tmp, name.replace(".md", ".docx"));
    const r = run("build-report-docx.mjs", [md, out, "--landscape"]);
    assert.equal(r.code, 0, r.text);
    const zip = readZip(out);
    assert.ok(wellFormed(zip["word/document.xml"]), name);
    assert.ok((zip["word/document.xml"].match(/<w:tbl>/g) || []).length >= 2, `${name} 的表格`);
  }
});
