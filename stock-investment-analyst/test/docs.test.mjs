// 文档与实现的一致性：技能里引用的文件都存在、提到的工具都已注册、写进文档的规则和阈值与代码一致、示例 PPT 能生成。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DIMENSIONS } from "../mcp/lib/quant/scorecard.mjs";
import { TOOL_NAMES } from "../mcp/lib/tools/index.mjs";

const PLUGIN = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = join(PLUGIN, "skills", "stock-investment-analyst");
const REFERENCES = join(SKILL, "references");
const LIB = join(PLUGIN, "mcp", "lib");
const read = (file) => readFileSync(file, "utf8");
const markdown = (name) => read(join(REFERENCES, name));
const source = (...path) => read(join(LIB, ...path));
const tempDirs = [];
process.on("exit", () => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("技能主文件：名称与目录一致，引用的参考文件都存在，也没有漏掉哪个", () => {
  const skill = read(join(SKILL, "SKILL.md"));
  assert.match(skill, /^name: stock-investment-analyst$/m);
  // 文件名示例（带日期和代码）不是参考文件
  const referenced = [...new Set([...skill.matchAll(/`([\w-]+\.md)`/g)].map((match) => match[1]))].filter((name) => !/\d/.test(name));
  assert.ok(referenced.length >= 6, `只找到 ${referenced.length} 个参考文件`);
  for (const name of referenced) assert.ok(existsSync(join(REFERENCES, name)), `SKILL.md 引用的 ${name} 不存在`);
  for (const name of readdirSync(REFERENCES).filter((item) => item.endsWith(".md"))) assert.ok(referenced.includes(name), `${name} 存在但 SKILL.md 没有提到它`);
  assert.ok(existsSync(join(SKILL, "scripts", "build-deck.mjs")));
  assert.ok(existsSync(join(REFERENCES, "deck-example.json")));
});

test("十五个工具都写进了工具手册，各份文档里提到的工具都已注册", () => {
  const manual = markdown("data-sources.md");
  const documented = new Set([...manual.matchAll(/`(stock_[a-z_]+)`/g)].map((match) => match[1]));
  for (const name of TOOL_NAMES) assert.ok(documented.has(name), `工具手册没有写 ${name}`);
  for (const file of readdirSync(REFERENCES).filter((item) => item.endsWith(".md"))) {
    for (const [, name] of markdown(file).matchAll(/`(stock_[a-z_]+)`/g)) assert.ok(TOOL_NAMES.includes(name), `${file} 提到的 ${name} 没有注册`);
  }
  for (const model of ["dcf", "ddm", "implied_return", "reverse_dcf", "multiple", "pb_roe", "scenarios"]) assert.ok(manual.includes(`\`${model}\``), `工具手册缺少模型 ${model}`);
});

// 文档里的每条阈值都必须能在代码里找到：改了一边，另一边会在这里失败
const foundIn = (pattern, label) => assert.ok(["quant/scorecard.mjs", "quant/quality.mjs", "quant/sizing.mjs", "tools/financials.mjs", "tools/valuation.mjs", "identity.mjs"].some((path) => pattern.test(source(...path.split("/")))), `代码里找不到与文档对应的 ${label}`);

test("决策规则：十个维度的名称、权重与代码一致，评分阈值写对了", () => {
  const rules = markdown("decision-rules.md");
  for (const item of DIMENSIONS) {
    assert.ok(new RegExp(`\\| ${item.name} \\| ${item.weight} \\|`).test(rules), `决策规则里「${item.name}」的权重不是 ${item.weight}`);
  }
  assert.equal(DIMENSIONS.reduce((sum, item) => sum + item.weight, 0), 100);
  foundIn(/isFinancial \? \[14, 11, 8, 4, 0\] : \[20, 15, 10, 5, 0\]/, "盈利能力的阈值");
  foundIn(/rate\(average, \[30, 15, 5, 0, -10\]\)/, "成长性的阈值");
  foundIn(/latest < average - 20/, "增速放慢的门槛");
  foundIn(/rate\(conversion, \[1, 0\.8, 0\.6, 0\.4, 0\]\)/, "现金流质量的阈值");
  foundIn(/rateLow\(debtToOcf, \[1, 2, 3\.5\]\)/, "有息负债对现金流的阈值");
  foundIn(/debtRatio > 80 \? 2 : 5/, "资产负债率的封顶");
  foundIn(/rateLow\(percentile, \[10, 30, 50, 75\]\)/, "估值分位的阈值");
  foundIn(/pe > 100/, "市盈率过高的封顶");
  foundIn(/holderChange <= -5/, "股东户数减少的门槛");
  foundIn(/holderChange >= 5/, "股东户数增加的门槛");
  foundIn(/pledge > 30/, "质押比例的扣分");
  foundIn(/unlock > 10/, "解禁比例的扣分");
  foundIn(/rate\(consensus, \[25, 15, 8, 0, -10\]\)/, "一致预期的阈值");
  foundIn(/total >= 75/, "A 档的分数线");
  foundIn(/Math\.abs\(mine\.score - system\.score\) >= 3/, "改分提示的门槛");
  for (const text of ["七十五分以上是 A 档", "百分之三十以上五分", "零点六到零点八三分", "一倍以内五分", "相差三分以上", "高信心用一半，中信心用四分之一，低信心用八分之一", "日波动率一点五倍", "科创板二百股起"]) assert.ok(rules.includes(text), `决策规则缺少「${text}」`);
  foundIn(/maxRiskPct = 1, maxPositionPct = 20/, "仓位与风险预算的默认值");
  foundIn(/KELLY_FRACTION = \{ 3: 0\.5, 2: 0\.25, 1: 0\.125 \}/, "凯利信心系数");
  foundIn(/lot: 200, step: 1/, "科创板的交易单位");
  foundIn(/stopDistancePct < 1\.5 \* num\(dailyVolPct\)/, "证伪价位过窄的判断");
});

test("红旗手册：每一条检查都在文档里有对应条目，阈值一致", () => {
  const manual = markdown("financial-red-flags.md");
  const pairs = [
    [/cash \/ profit < 0\.6/, "低于 0.6", "现金含量"],
    [/accrualRatio > 0\.15/, "超过 15%", "应计利润"],
    [/fastest - revenueGrowth > 20/, "高出 20 个百分点", "应收账款增速"],
    [/inventoryGrowth - revenueGrowth > 20/, "高出 20 个百分点", "存货增速"],
    [/nonRecurringShare > 0\.3/, "超过 30%", "非经常性损益"],
    [/nonRecurringShare > 0\.15/, "超过 15% 给提示", "非经常性损益的提示"],
    [/goodwillToEquity > 0\.3/, "超过归母净资产的 30%", "商誉"],
    [/goodwillToEquity > 0\.1/, "超过 10% 给提示", "商誉的提示"],
    [/metrics\.interestCover < 3/, "低于 3", "利息保障倍数"],
    [/ttmOcf < 0 && ttmProfit > 0/, "最近十二个月经营净流出", "现金流为负"],
    [/capex \/ cash > 1/, "超过经营现金流", "扩张投入期"],
    [/contractGrowth < -30/, "同比下降超过 30%", "合同负债"],
    [/liquid \/ assets > 0\.2 && debt \/ assets > 0\.2/, "都超过总资产的两成", "存贷双高"],
  ];
  for (const [pattern, words, name] of pairs) {
    foundIn(pattern, `「${name}」的阈值`);
    assert.ok(manual.includes(words), `红旗手册缺少「${words}」`);
  }
  // 不良率取的是比率字段；余额字段的数值大得离谱，取错了会把一家好银行判成坏银行
  const financials = source("tools", "financials.mjs");
  assert.ok(financials.includes('["NONPERLOAN", "不良贷款率"]') && financials.includes('["BLDKBBL", "拨备覆盖率"]') && financials.includes('["HXYJBCZL", "核心一级资本充足率"]'));
  assert.ok(!financials.includes('["NON_PERFORMING_LOAN",'));
});

test("估值指南和港股滞后：模型名是工具支持的，滞后天数与代码一致", () => {
  const guide = markdown("valuation-guide.md");
  const models = source("tools", "models.mjs");
  for (const [, name] of guide.matchAll(/`model` (?:为|填) ?`([a-z_]+)`/g)) assert.ok(models.includes(`${name}: (`), `估值指南用到的模型 ${name} 不存在`);
  for (const name of ["dcf", "reverse_dcf"]) assert.ok(guide.includes(name), `估值指南应当讲到 ${name}`);
  const manual = markdown("data-sources.md");
  assert.ok(manual.includes("延后四十六到九十一天"), "工具手册要写明港股财报的延后范围");
  const valuation = source("tools", "valuation.mjs");
  assert.ok(valuation.includes('"03-31": 46') && valuation.includes('"12-31": 91') && valuation.includes("?? 60"));
  // 汇率折算：人民币用离岸价，其余币种按币种代码拼出美元汇率；方向是一美元的交易币种价除以一美元的报表币种价
  const fx = source("fx.mjs");
  assert.ok(fx.includes('"133.USDCNH"'), "代码里找不到美元兑离岸人民币的汇率代码");
  assert.ok(fx.includes("119.USD${code}"), "汇率代码要按币种代码拼出来");
  assert.ok(fx.includes("rateTo(date) / rateFrom(date)"), "折算方向变了");
  assert.ok(manual.includes("按当日汇率折算"), "工具手册要写明报表币种按当日汇率折算");
  assert.ok(manual.includes("已停用的旧标签"), "工具手册要写明早期数据可能取自旧标签");
});

test("示例 PPT 能按文档里的命令生成：十页，没有放不下的提示", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "stock-deck-test-"));
  tempDirs.push(dir);
  const output = join(dir, "example.pptx");
  const run = spawnSync(process.execPath, [join(SKILL, "scripts", "build-deck.mjs"), join(REFERENCES, "deck-example.json"), "-o", output, "--no-font-patch"], { encoding: "utf8" });
  if (run.status !== 0 && /找不到 pptxgenjs/.test(run.stderr)) {
    t.diagnostic("没有安装 pptxgenjs，跳过生成");
    t.skip("需要 pptxgenjs");
    return;
  }
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /（10 页）/);
  assert.doesNotMatch(run.stdout, /提示：/);
  assert.ok(existsSync(output));
  // 压缩包里每个页面各有一个 XML，直接数文件名出现的次数
  assert.equal(new Set(readFileSync(output).toString("latin1").match(/ppt\/slides\/slide\d+\.xml/g)).size, 10);
});
