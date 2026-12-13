import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { run, write, readZip, paragraphs, near, tmp } from "./helpers.mjs";

const S = "build-report-docx.mjs";
const TITLE = "行测诊断：国考行测·市地级以下综合管理类（130 题，120 分钟）";
const MD = [
  `# ${TITLE}`,
  "",
  "**日期**：2026-12-13",
  "**估分**：67.4 / 100（经验权重）",
  "",
  "## 一、阶段",
  "",
  "**基础**",
  "- 行测：按模块学方法",
  "- 申论：小题逐个过",
  "**冲刺**",
  "- 行测：整卷模考",
  "",
  "> 这是引用的题干原文。",
  "",
  "| 模块 | 正确率 | 估分 |",
  "| --- | --- | --- |",
  "| 资料分析 | 80%（16/20） | 15.9 |",
  "| 数量关系 | 40%（4/10） | 3.2 |",
  "",
  "正文里有一个竖线：甲 | 乙。还有 **粗体** 和 `等宽`。",
  "",
  "1. 第一条",
  "2. 第二条",
  "",
  "---",
  "",
  "另起一页。",
].join("\n");

const NEED = ["[Content_Types].xml", "_rels/.rels", "docProps/core.xml", "word/document.xml", "word/_rels/document.xml.rels", "word/styles.xml", "word/header1.xml", "word/footer1.xml"];

/** 轻量检查 XML：标签成对、没有未转义的 & */
function wellFormed(xml) {
  const stack = [];
  for (const t of xml.match(/<\/?[\w:.-]+(?:\s[^<>]*)?>/g) || []) {
    if (t.startsWith("</")) {
      if (stack.pop() !== t.slice(2, -1)) return false;
    } else if (!t.endsWith("/>")) stack.push(t.slice(1, -1).replace(/[\s/].*$/, ""));
  }
  return stack.length === 0 && !/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(xml.replace(/<\?[\s\S]*?\?>/g, ""));
}

const gridWidths = (doc) => [...doc.matchAll(/<w:tblGrid>([\s\S]*?)<\/w:tblGrid>/g)].map((g) => [...g[1].matchAll(/w:w="(\d+)"/g)].map((m) => Number(m[1])));

test("docx：包结构完整、XML 成对、内容都在", () => {
  const md = write("r.md", MD);
  const out = join(tmp, "r.docx");
  const r = run(S, [md, out]);
  assert.equal(r.code, 0, r.text);
  assert.ok(r.stdout.includes("已生成"));
  assert.ok(existsSync(out));
  const zip = readZip(out);
  for (const n of NEED) assert.ok(zip[n], `缺少 ${n}`);
  for (const [name, xml] of Object.entries(zip)) if (/\.xml$|\.rels$/.test(name)) assert.ok(wellFormed(xml), `${name} 不是良构的 XML`);

  const doc = zip["word/document.xml"];
  const paras = paragraphs(doc);
  // 长标题在括号前断成两行，不把括号单独挤到一行
  assert.equal(paras[0], "行测诊断：国考行测·市地级以下综合管理类");
  assert.equal(paras[1], "（130 题，120 分钟）");
  // 信息块、引用、列表、表格、分页都在
  const text = paras.join("\n");
  for (const part of ["日期：2026-12-13", "估分：67.4 / 100（经验权重）", "一、阶段", "基础", "• 行测：按模块学方法", "• 申论：小题逐个过", "冲刺", "• 行测：整卷模考", "这是引用的题干原文。", "资料分析", "80%（16/20）", "正文里有一个竖线：甲 | 乙。还有 粗体 和 等宽。", "1. 第一条", "2. 第二条", "另起一页。"]) {
    assert.ok(text.includes(part), `缺少：${part}`);
  }
  // 列表后面的加粗小标签是独立的一段，没有并进上一条
  assert.equal(paras.filter((p) => p === "冲刺").length, 1);
  assert.equal(paras.filter((p) => p.endsWith("冲刺")).length, 1);
  // 表格：三列，宽度加起来正好是版心宽（A4 纵向 11906 − 2×1588 = 8730）
  assert.equal((doc.match(/<w:tbl>/g) || []).length, 1);
  const grid = gridWidths(doc)[0];
  assert.equal(grid.length, 3);
  assert.ok(near(grid.reduce((a, b) => a + b, 0), 8730, 3), `列宽合计 ${grid.reduce((a, b) => a + b, 0)}`);
  assert.ok(doc.includes('<w:br w:type="page"/>'));
  assert.ok(doc.includes('<w:creator>gongkao-coach</w:creator>') || zip["docProps/core.xml"].includes("<dc:creator>gongkao-coach</dc:creator>"));
  assert.ok(zip["word/footer1.xml"].includes("NUMPAGES"));
});

test("docx：短内容列按内容给足宽度，长内容列分剩下的", () => {
  const md = write(
    "wide.md",
    [
      "# 优先级",
      "",
      "| 排序 | 模块 | 现状 | 建议 |",
      "| --- | --- | --- | --- |",
      "| 1 | 资料分析 | 又慢又不准 | " + "资料分析是性价比最高的一块，先保证公式和速算，再限时成套刷。".repeat(3) + " |",
      "| 2 | 判断推理 | 正确率离目标还差约五题 | " + "判断推理先补规律体系，图形按数量、位置、样式、属性的顺序排查。".repeat(3) + " |",
    ].join("\n")
  );
  const out = join(tmp, "wide.docx");
  assert.equal(run(S, [md, out]).code, 0);
  const grid = gridWidths(readZip(out)["word/document.xml"])[0];
  // 每列至少按三个字宽算：“排序”列 3×210 缇加 6% 余量加边距 170；“资料分析”列 4 个字加余量加边距
  assert.ok(grid[0] >= 3 * 210 && grid[0] <= 3 * 210 * 1.06 + 170 + 1, `排序列宽 ${grid[0]}`);
  assert.ok(grid[1] >= 4 * 210 * 1.06 + 170 - 1 && grid[1] <= 4 * 210 * 1.06 + 170 + 1, `模块列宽 ${grid[1]}`);
  assert.ok(grid[2] > grid[0] && grid[3] > grid[2]);
  assert.ok(near(grid.reduce((a, b) => a + b, 0), 8730, 4));
});

test("docx：列太多放不下时缩小表格字号", () => {
  const cols = 11;
  const head = Array.from({ length: cols }, (_, i) => `第${i + 1}列标题`).join(" | ");
  const row = Array.from({ length: cols }, () => "某某某某数据").join(" | ");
  const md = write("many.md", `# 宽表\n\n| ${head} |\n| ${Array.from({ length: cols }, () => "---").join(" | ")} |\n| ${row} |\n`);
  const out = join(tmp, "many.docx");
  const r = run(S, [md, out]);
  assert.equal(r.code, 0, r.text);
  assert.ok(r.stdout.includes("--landscape"), "应当提示用横向版式");
  const doc = readZip(out)["word/document.xml"];
  // 五号是 21 半磅；放不下时字号降到了 18 或 19 或 20
  const sizes = [...new Set([...doc.matchAll(/<w:sz w:val="(\d+)"/g)].map((m) => Number(m[1])))];
  assert.ok(sizes.some((s) => s >= 18 && s < 21), `表格字号 ${sizes.join(",")}`);
});

test("docx：横向版式和 --no-header", () => {
  const md = write("r2.md", MD);
  const land = join(tmp, "land.docx");
  assert.equal(run(S, [md, land, "--landscape"]).code, 0);
  const z = readZip(land);
  assert.ok(z["word/document.xml"].includes('<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>'));
  // 横向版心宽 16838 − 2×1134 = 14570
  assert.ok(near(gridWidths(z["word/document.xml"])[0].reduce((a, b) => a + b, 0), 14570, 3));
  // 版心更宽，同一个标题用二号字排成一行（标题后面有一个空的间隔段）
  assert.deepEqual(paragraphs(z["word/document.xml"]).slice(0, 3), [TITLE, "", "日期：2026-12-13"]);
  // 纵向时同一个标题放不下一行，在左括号前断成两行，字号不变
  assert.deepEqual(paragraphs(readZip(join(tmp, "r.docx"))["word/document.xml"]).slice(0, 3), ["行测诊断：国考行测·市地级以下综合管理类", "（130 题，120 分钟）", ""]);

  const noHdr = join(tmp, "nohdr.docx");
  assert.equal(run(S, [md, noHdr, "--no-header", "--title", "自定义标题"]).code, 0);
  const z2 = readZip(noHdr);
  assert.equal(z2["word/header1.xml"], undefined);
  assert.ok(!z2["word/document.xml"].includes("headerReference"));
  assert.equal(paragraphs(z2["word/document.xml"])[0], "自定义标题");
});

test("docx：--blocks 只列块，不生成文件", () => {
  const md = write("r3.md", MD);
  const out = join(tmp, "blocks.docx");
  const r = run(S, [md, out, "--blocks"]);
  assert.equal(r.code, 0, r.text);
  assert.ok(!existsSync(out));
  const lines = r.stdout.trim().split("\n");
  const typeOf = (line) => (/^\{"type":"([a-z]+)"/.exec(line) || [])[1];
  assert.deepEqual(lines.slice(0, 8).map(typeOf), ["h", "meta", "meta", "h", "p", "list", "p", "list"]);
  assert.ok(lines.some((l) => l.startsWith('{"type":"list","ordered":false,"items":[{"mark":"•","text":"行测：按模块学方法"},')));
  assert.ok(lines.includes('{"type":"p","text":"**冲刺**"}'));
  assert.ok(lines.some((l) => l.startsWith('{"type":"pagebreak"}')));
});

test("docx：报错和用法", () => {
  const md = write("r4.md", "# 标题\n\n正文");
  const missing = run(S, [join(tmp, "nope.md"), join(tmp, "x.docx")]);
  assert.equal(missing.code, 1);
  assert.match(missing.text, /找不到输入文件/);
  const out = join(tmp, "exists.docx");
  assert.equal(run(S, [md, out]).code, 0);
  const again = run(S, [md, out]);
  assert.equal(again.code, 1);
  assert.match(again.text, /输出文件已存在/);
  const usage = run(S, []);
  assert.equal(usage.code, 1);
  assert.ok(usage.stdout.includes("用法：node build-report-docx.mjs"));
  const help = run(S, ["--help"]);
  assert.equal(help.code, 0);
  // 没有一级标题时用文件名当标题并提示
  const noTitle = write("没有标题.md", "只有正文。");
  const o = join(tmp, "nt.docx");
  const nt = run(S, [noTitle, o]);
  assert.equal(nt.code, 0, nt.text);
  assert.ok(nt.stdout.includes("稿子里没有一级标题"));
});
