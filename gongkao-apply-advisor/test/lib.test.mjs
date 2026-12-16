// 共用库的自测：列识别、xlsx 往返、csv 解码、日期窗口边界。
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { colIndex, mapColumns, parseCount, parseRatio, readCsv, readPositionTable, readXlsx } from "../skills/gongkao-apply-advisor/scripts/lib/sheet-io.mjs";
import { bornBetween, bornFrom } from "../skills/gongkao-apply-advisor/scripts/lib/presets.mjs";
import { normCdf } from "../skills/gongkao-apply-advisor/scripts/lib/stats.mjs";
import { Workbook } from "../skills/gongkao-apply-advisor/scripts/lib/xlsx.mjs";
import { write, wellFormed, readZip, near } from "./helpers.mjs";

test("colIndex：列字母转序号", () => {
  assert.equal(colIndex("A1"), 0);
  assert.equal(colIndex("Z9"), 25);
  assert.equal(colIndex("AA1"), 26);
  assert.equal(colIndex(""), -1);
});

test("parseCount：从杂乱文本取第一个整数", () => {
  assert.equal(parseCount("2"), 2);
  assert.equal(parseCount("3人"), 3);
  assert.equal(parseCount("1（面向残疾人）"), 1);
  assert.equal(parseCount("10,000"), 10);
  assert.equal(parseCount(""), 0);
  assert.equal(parseCount("不限"), 0);
});

test("parseRatio：面试比例", () => {
  assert.equal(parseRatio("3:1"), 3);
  assert.equal(parseRatio("4比1"), 4);
  assert.equal(parseRatio("5：1"), 5);
  assert.equal(parseRatio("3%"), null);
  assert.equal(parseRatio(""), null);
});

test("mapColumns：精确匹配优先，包含匹配兜底", () => {
  const headers = ["部门名称", "用人司局", "招考职位", "职位代码", "机构层级", "考试类别", "招考人数", "专业", "学历", "学位", "政治面貌", "基层工作最低年限", "服务基层项目工作经历", "面试人选比例", "工作地点", "备注"];
  const { mapping, unmatched } = mapColumns(headers);
  assert.equal(mapping.dept, "部门名称");
  assert.equal(mapping.post, "招考职位");
  assert.equal(mapping.code, "职位代码");
  assert.equal(mapping.major, "专业");
  assert.equal(mapping.baseYears, "基层工作最低年限");
  assert.equal(mapping.serviceProject, "服务基层项目工作经历");
  assert.equal(mapping.interviewRatio, "面试人选比例");
  assert.equal(mapping.note, "备注");
  assert.deepEqual(unmatched, []);
});

test("mapColumns：变体表头（省考风格）与冲突列", () => {
  const { mapping } = mapColumns(["招聘单位", "岗位名称", "岗位代码", "招聘人数", "所学专业", "学历要求", "其他条件", "报名人数"]);
  assert.equal(mapping.dept, "招聘单位");
  assert.equal(mapping.post, "岗位名称");
  assert.equal(mapping.code, "岗位代码");
  assert.equal(mapping.count, "招聘人数");
  assert.equal(mapping.major, "所学专业");
  assert.equal(mapping.edu, "学历要求");
  assert.equal(mapping.note, "其他条件");
  assert.equal(mapping.applied, "报名人数");
});

test("mapColumns：报名人数不能抢成招考人数", () => {
  const { mapping } = mapColumns(["招考人数", "报名人数", "审查通过人数"]);
  assert.equal(mapping.count, "招考人数");
  assert.equal(mapping.applied, "报名人数");
});

test("Workbook 写出的 xlsx 能被自己的读回器解析（往返）", () => {
  const wb = new Workbook({ title: "往返测试", creator: "test" });
  const head = wb.style({ bold: true, fill: "dbeafe", border: true, align: "center" });
  const plain = wb.style({ border: true, wrap: true });
  wb.addSheet("短名单", {
    cols: [{ width: 20 }, { width: 10 }, { width: 40 }],
    rows: [
      { cells: [{ v: "部门", s: head }, { v: "人数", s: head }, { v: "备注", s: head }] },
      { cells: [{ v: "杭州市税务局", s: plain }, { v: 2 }, { v: "最低服务年限5年\n体能测评" }] },
      { cells: [{ v: "市公安局" }, { v: 3 }, { v: "限男性" }] },
    ],
    freeze: { rows: 1, cols: 1 },
    landscape: true,
  });
  const path = write("roundtrip.xlsx", Buffer.from(wb.toBuffer()));
  const parsed = readXlsx(path);
  assert.equal(parsed.sheetName, "短名单");
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0][0], "部门");
  assert.equal(parsed.rows[1][0], "杭州市税务局");
  assert.equal(parsed.rows[1][1], 2);
  assert.equal(parsed.rows[2][2], "限男性");
  // 样式 XML 良构（曾经有未闭合 <fill> 让 LibreOffice 丢掉全部格式的事故）
  const zip = readZip(path);
  assert.equal(wellFormed(zip["xl/styles.xml"].toString("utf8")), null, "styles.xml 应该是良构的 XML");
  for (const name of Object.keys(zip)) {
    if (name.startsWith("xl/worksheets/") || name === "xl/workbook.xml") assert.equal(wellFormed(zip[name].toString("utf8")), null, `${name} 良构`);
  }
});

test("readCsv：UTF-8 与分隔符嗅探，坏字节不崩", () => {
  const utf = write("utf.csv", "部门名称,招考人数\n杭州市税务局,2\n市公安局,3\n");
  const parsed = readCsv(utf);
  assert.equal(parsed.rows[0][0], "部门名称");
  assert.equal(parsed.rows[2][1], "3");
  // 制表符分隔
  const tsv = write("tab.csv", "部门\t人数\n税务局\t2\n");
  assert.equal(readCsv(tsv).rows[1][1], "2");
  // 非法 UTF-8 字节走 GBK 回退，最后不崩即可
  const junk = write("junk.csv", Buffer.from([0xd2, 0xb5, 0x2c, 0x32, 0x0a]));
  const parsedJunk = readCsv(junk);
  assert.ok(Array.isArray(parsedJunk.rows));
});

test("readPositionTable：跳过标题行找表头（空行被 readCsv 过滤）", () => {
  const csv = write("with-title.csv", "某某机关2027年度职位表\n\n部门名称,招考人数,专业\n税务局,2,法学\n");
  const t = readPositionTable(csv);
  assert.equal(t.headerRowNo, 2); // 标题行之后就是表头；空行不入 rows
  assert.equal(t.mapping.dept, "部门名称");
  assert.equal(t.records.length, 1);
  assert.equal(t.records[0]["专业"], "法学");
});

test("bornFrom/bornBetween：年龄窗口边界", () => {
  const from = "1987-10";
  const to = "2008-10";
  assert.equal(bornBetween("1987-09", from, to), false); // 窗口外一个月
  assert.equal(bornBetween("1987-10", from, to), true); // 起点当月含
  assert.equal(bornBetween("1999-06-15", from, to), true); // 带日
  assert.equal(bornBetween("2008-10", from, to), true); // 终点当月含
  assert.equal(bornBetween("2008-11", from, to), false);
  assert.equal(bornBetween("", from, to), null);
  assert.equal(bornFrom("1999-06", "1995-10"), true);
  assert.equal(bornFrom("1995-09", "1995-10"), false);
});

test("normCdf：已知值", () => {
  assert.ok(near(normCdf(0), 0.5));
  assert.ok(near(normCdf(1.96), 0.975, 0.001));
  assert.ok(near(normCdf(-1), 0.1587, 0.001));
  assert.ok(near(normCdf(2.23), 0.9871, 0.002));
  assert.equal(normCdf(9), 1);
  assert.equal(normCdf(-9), 0);
});
