#!/usr/bin/env node
/**
 * 冒烟测试：node test/smoke.mjs [--keep]
 *
 * 1. 给每个脚本做语法检查；
 * 2. 用 references/examples 里的示例，把四个计算脚本和 PPT 生成器各跑一遍，并核对输出里必须出现的已知数值；
 * 3. 检查生成的文件里每个 XML 部件都标签闭合：Excel 对不合法的 XML 会报「文件已损坏」；
 * 4. 找得到 LibreOffice 时，去掉工作簿里的缓存值让它从头计算每一个公式，再和脚本算出的值比对
 *    （直接转换会沿用缓存值，那样的比对等于没做）；
 * 5. 核对 PPT 的页数，以及每一页的标题和关键数值确实写进了文件；
 * 6. 扫描插件里的文本文件，看有没有混入草稿标记、看不见的字符或被替换掉的引号；
 * 7. 命令行的各种输入方式（文件、标准输入、内联）和出错时的表现。
 *
 * 找不到 LibreOffice 或 pptxgenjs 时，对应的检查会跳过并说明原因，不算失败。
 * 带 --keep 运行可以保留生成的文件，方便打开查看；有检查失败时也会保留。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { zip } from "../skills/overseas-ecommerce-expert/scripts/lib/zip.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = join(ROOT, "skills", "overseas-ecommerce-expert");
const SCRIPTS = join(SKILL, "scripts");
const EXAMPLES = join(SKILL, "references", "examples");
const DECK_EXAMPLE = join(SKILL, "references", "deck-example.json");
const WORK = join(tmpdir(), "overseas-ecommerce-smoke");
const SOFFICE_CANDIDATES = [process.env.ZCODE_SOFFICE, "C:\\Users\\Jimmy\\.zcode\\preinstalled-tools\\production\\bin\\zcode-soffice.exe", "/usr/bin/soffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice"].filter(Boolean);
// 脚本、示例（或测试专用的内联输入）、输出文件名、输出里必须出现的文字（数值是手工核对过的）
const CASES = [
  {
    script: "profit-calc.mjs", example: "profit-example.json", output: "profit.xlsx",
    expect: ["每件净利润 **4.59 USD**", "盈亏平衡售价 **23.29 USD**", "可承受的最高广告费率（TACOS）27.3%", "月净利润 2,754.96 USD", "| 海外仓自发 | 29.99 | 5.95 | 8.45 | 4.20 | 1.14 | **5.26** | 17.5% |"],
  },
  {
    // 含税售价加优惠码：净销售额要扣税，与售价成比例的费用都按实收价算
    script: "profit-calc.mjs", example: "profit-example-eu.json", output: "profit-eu.xlsx",
    expect: ["每件净利润 **0.85 EUR**", "盈亏平衡售价 **33.03 EUR**", "净利率 3.2%", "可承受的最高广告费率（TACOS）17.7%，对应 ACOS 上限 29.5%", "| 净销售额（扣除含税部分） | 26.46 | 84.0% | VAT 模式 inclusive，税率 19.0%"],
  },
  {
    // 关税按售价计：关税随售价变，盈亏平衡公式里必须把它算进「随售价变」的那一部分
    script: "profit-calc.mjs", example: "duty-on-price.json", output: "profit-duty-on-price.xlsx",
    fixture: { name: "关税按售价计（测试用）", price: 29.99, promoDiscount: 0.1, costs: { purchase: 28 }, duty: { rate: 0.1, basis: "price" }, vat: { mode: "inclusive", rate: 0.2 } },
    expect: ["每件净利润 **12.17 USD**", "盈亏平衡售价 **7.39 USD**", "目标净利率 15.0% 对应售价 **9.34 USD**", "可承受的最高广告费率（TACOS）55.1%", "| 23.99 USD | 57% | 53% | 50% | 46% | 42% |"],
  },
  {
    script: "kpi-diagnose.mjs", example: "kpi-example.json", output: "kpi.xlsx",
    expect: ["| 转化率（件数 ÷ 会话） | 11.1% | 10.3% | 9.2% | -1.9 pt |", "| ACOS（广告费 ÷ 广告销售额） | 31.3% | 44.4% | 46.6% | +15.3 pt |", "| 单次点击成本（CPC） | 1.72 | 1.94 | 1.82 |", "【高】**转化率偏低**", "【中】**此前断货**", "广告比目标多花了约 2,100.00"],
  },
  {
    script: "inventory-plan.mjs", example: "inventory-example.json", output: "inventory.xlsx",
    expect: ["| 白色 750ml | 12.0 | 45 | 145 | 685 | 853 | 380 | 300 | 680 | 57 | **300** |", "| 绿色 1L 大促备货 | 10.0 | 45 | 185 | 860 | 1,070 | 300 | 0 | 300 | 20 | **792** |", "建议补货合计 **1,092 件**", "缺口约 375 件", "立即补货 2 个，接近补货点 0 个，库存偏高 2 个，状态合理 1 个，无销量 1 个"],
  },
  {
    script: "selection-score.mjs", example: "selection-example.json", output: "selection.xlsx",
    expect: ["| 1 | 宠物慢食碗 | **7.6** | — | 进入测款 |", "| 折叠电热水壶 | 7 | 6 | 8 | 8 | 7 | 4 | 6 | 5估 | **6.5** |", "1 个可以进入测款，0 个有希望但要先补证据，3 个观察，0 个放弃，1 个被否决", "| 否决 | 先处理否决项：带锂电池，运输与认证成本未核实"],
  },
];
const LEAK = /(^|\n)\s*(Hmm+|Wait[,.]|Okay[,.]|Let me |I need to |I'll |Now let me |So the (?:script|code|formula))/i;

const results = [];
const check = (name, run) => {
  try {
    const detail = run();
    results.push({ name, state: detail && detail.skipped ? "skip" : "pass", detail: detail && detail.message });
  } catch (error) {
    results.push({ name, state: "fail", detail: error.message });
  }
};
const skip = (message) => ({ skipped: true, message });
const must = (condition, message) => {
  if (!condition) throw new Error(message);
};

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git"].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const runNode = (args) => spawnSync(process.execPath, args, { encoding: "utf8" });

/** 读出 ZIP 里的全部条目：名称 → Buffer */
function readZip(file) {
  const buf = readFileSync(file);
  let end = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  must(end >= 0, "找不到 ZIP 的中央目录");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const entries = new Map();
  for (let i = 0; i < count; i += 1) {
    must(buf.readUInt32LE(at) === 0x02014b50, "ZIP 中央目录条目损坏");
    const method = buf.readUInt16LE(at + 10);
    const packed = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const extraLength = buf.readUInt16LE(at + 30);
    const commentLength = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + packed);
    entries.set(name, method === 8 ? inflateRawSync(data) : data);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** 标签是否都正确闭合。只检查我们自己写出来的文件，所以不需要完整的 XML 解析器。 */
function unclosedTag(xml) {
  const stack = [];
  const pattern = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/([^\s>]+)|<([^\s/>]+)([^>]*?)(\/?)>/g;
  let match;
  while ((match = pattern.exec(xml))) {
    if (match[1]) {
      const top = stack.pop();
      if (top !== match[1]) return `期望 </${top}>，遇到 </${match[1]}>`;
    } else if (match[2] && !match[4]) stack.push(match[2]);
  }
  return stack.length ? `<${stack[stack.length - 1]}> 没有闭合` : "";
}

function checkXmlParts(file) {
  const parts = readZip(file);
  must(parts.size > 0, "文件是空的");
  for (const [name, data] of parts) {
    if (!/\.(xml|rels)$/.test(name)) continue;
    const problem = unclosedTag(data.toString("utf8"));
    must(!problem, `${name} 不是合法的 XML：${problem}`);
  }
  return parts.size;
}

/** 一张工作表里的公式单元格：地址 → { formula, value, type } */
function formulas(xml) {
  const out = new Map();
  const pattern = /<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let match;
  while ((match = pattern.exec(xml.toString("utf8")))) {
    const body = match[3] || "";
    const formula = /<f[^>]*>([\s\S]*?)<\/f>/.exec(body);
    if (!formula) continue;
    const value = /<v>([\s\S]*?)<\/v>/.exec(body);
    out.set(match[1], { formula: formula[1], value: value ? value[1] : "", type: /t="([^"]+)"/.exec(match[2])?.[1] || "n" });
  }
  return out;
}

/** 逐个公式单元格比对：脚本算出的缓存值 vs LibreOffice 重算值。返回不一致的描述 */
function diffFormulas(original, recalculated) {
  const a = readZip(original);
  const b = readZip(recalculated);
  const lines = [];
  let compared = 0;
  for (const name of [...a.keys()].filter((key) => /^xl\/worksheets\/sheet\d+\.xml$/.test(key)).sort()) {
    const mine = formulas(a.get(name));
    const theirs = b.has(name) ? formulas(b.get(name)) : new Map();
    for (const [ref, cell] of mine) {
      compared += 1;
      const other = theirs.get(ref);
      if (!other) {
        lines.push(`${name}!${ref} 重算后不见了`);
        continue;
      }
      const text = cell.type === "str" || other.type === "str";
      const same = cell.type === "e" || other.type === "e" ? cell.type === other.type : text ? cell.value === other.value : Math.abs(Number(cell.value) - Number(other.value)) <= 1e-6 * Math.max(1, Math.abs(Number(cell.value)));
      if (!same) lines.push(`${name}!${ref} 脚本算得 ${cell.value}，重算得 ${other.value}；公式 ${cell.formula}`);
    }
  }
  return { compared, lines };
}

/** 复制一份工作簿，去掉所有公式单元格的缓存值。返回去掉的数量 */
function stripCache(file, target) {
  let removed = 0;
  const entries = [...readZip(file)].map(([name, data]) => {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) return { name, data };
    const xml = data.toString("utf8").replace(/<c ([^>]*?)><f>([\s\S]*?)<\/f><v>[\s\S]*?<\/v><\/c>/g, (m, attrs, formula) => {
      removed += 1;
      return `<c ${attrs.replace(/ t="[^"]*"/, "")}><f>${formula}</f></c>`;
    });
    return { name, data: xml };
  });
  writeFileSync(target, zip(entries));
  return removed;
}

// ---- 1. 语法 ----
for (const file of walk(SCRIPTS).filter((name) => name.endsWith(".mjs"))) {
  check(`语法：${relative(SCRIPTS, file)}`, () => {
    const out = runNode(["--check", file]);
    must(out.status === 0, (out.stderr || "").trim());
  });
}

// ---- 2、3. 跑示例，核对输出，检查 XML ----
rmSync(WORK, { recursive: true, force: true, maxRetries: 3 });
mkdirSync(join(WORK, "recalc"), { recursive: true });
for (const item of CASES) {
  check(`运行：${item.output}`, () => {
    // 测试专用的内联输入先写到临时目录，和示例走同一条路；不往插件的示例目录里写东西
    const input = item.fixture ? join(WORK, item.example) : join(EXAMPLES, item.example);
    if (item.fixture) writeFileSync(input, JSON.stringify(item.fixture));
    const out = runNode([join(SCRIPTS, item.script), input, "--xlsx", join(WORK, item.output)]);
    must(out.status === 0, (out.stderr || out.stdout).trim());
    for (const text of item.expect) must(out.stdout.includes(text), `输出里没有「${text}」`);
    return `${item.expect.length} 处已知数值核对通过`;
  });
  check(`XML：${item.output}`, () => `${checkXmlParts(join(WORK, item.output))} 个部件都合法`);
}

// ---- 4. LibreOffice 重算 ----
const soffice = SOFFICE_CANDIDATES.find((path) => existsSync(path));
for (const { output } of CASES) {
  check(`公式重算：${output}`, () => {
    if (!soffice) return skip("找不到 LibreOffice（可用环境变量 ZCODE_SOFFICE 指定），跳过");
    // LibreOffice 转换时默认沿用文件里的缓存值，直接比对等于没做；去掉缓存值，它才不得不从头计算
    // 去掉缓存值的副本和转换结果要放在不同目录，否则 LibreOffice 会试图覆盖它正在读的文件
    const original = join(WORK, output);
    const stripped = join(WORK, "stripped", `computed-${output}`);
    const computed = join(WORK, "recalc", `computed-${output}`);
    mkdirSync(join(WORK, "stripped"), { recursive: true });
    const removed = stripCache(original, stripped);
    must(removed > 0, "文件里没有公式单元格");
    const out = spawnSync(soffice, ["--headless", "--convert-to", "xlsx", "--outdir", join(WORK, "recalc"), stripped], { encoding: "utf8", timeout: 180000 });
    must(existsSync(computed) && out.status === 0, `LibreOffice 没有完成计算：${(out.stderr || "").trim()}`);
    const { compared, lines } = diffFormulas(original, computed);
    must(compared === removed, `应比对 ${removed} 个公式单元格，实际 ${compared} 个`);
    must(!lines.length, lines.join("\n"));
    return `${compared} 个公式单元格由 LibreOffice 从头计算，与脚本结果一致`;
  });
}

// ---- 5. PPT ----
check("运行：build-deck.mjs", () => {
  must(existsSync(DECK_EXAMPLE), "缺少 references/deck-example.json");
  const out = runNode([join(SCRIPTS, "build-deck.mjs"), DECK_EXAMPLE, "-o", join(WORK, "deck.pptx")]);
  if (/找不到 pptxgenjs/.test(out.stderr || "")) return skip("找不到 pptxgenjs（npm install -g pptxgenjs），跳过");
  must(out.status === 0, (out.stderr || out.stdout).trim());
  must(!/提示：/.test(out.stdout), `生成器给出了提示：${out.stdout.trim()}`);
  return (out.stdout.match(/\d+ 页/) || [""])[0];
});
check("XML：deck.pptx", () => {
  const file = join(WORK, "deck.pptx");
  if (!existsSync(file)) return skip("上一步没有生成 PPT，跳过");
  return `${checkXmlParts(file)} 个部件都合法`;
});
check("内容：deck.pptx", () => {
  const file = join(WORK, "deck.pptx");
  if (!existsSync(file)) return skip("上一步没有生成 PPT，跳过");
  const spec = JSON.parse(readFileSync(DECK_EXAMPLE, "utf8"));
  const parts = readZip(file);
  // 封面是第 1 页，之后按 slides 的顺序
  const texts = [0, ...spec.slides.map((_, i) => i + 1)].map((i) => {
    const xml = parts.get(`ppt/slides/slide${i + 1}.xml`);
    must(xml, `缺少第 ${i + 1} 页`);
    return [...xml.toString("utf8").matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => m[1]).join("\n");
  });
  must(!parts.has(`ppt/slides/slide${spec.slides.length + 2}.xml`), "页数比 slides 多出一页以上");
  const contains = (page, text, what) => must(texts[page].includes(text), `第 ${page + 1} 页里找不到「${text}」（${what}）`);
  contains(0, spec.meta.subject, "封面对象");
  contains(0, spec.meta.verdict, "封面结论");
  spec.slides.forEach((slide, i) => {
    if (slide.title) contains(i + 1, slide.title, "页面标题");
  });
  const at = (type) => spec.slides.findIndex((slide) => slide.type === type) + 1;
  const waterfall = spec.slides[at("waterfall") - 1];
  contains(at("waterfall"), waterfall.start.value.toFixed(2), "瀑布图的售价");
  contains(at("waterfall"), waterfall.end.value.toFixed(2), "瀑布图的净利润");
  contains(at("funnel"), "0.37%", "漏斗的点击率");
  contains(at("kpi"), "$4.59", "指标卡的数值");
  return `${texts.length} 页，标题和关键数值都在`;
});

// ---- 6. 草稿标记和看不见的字符 ----
check("文本里没有草稿标记和看不见的字符", () => {
  const hits = [];
  for (const file of walk(ROOT)) {
    if (!/\.(mjs|md|json|cmd)$/i.test(file) || /(^|[\\/])test[\\/]/.test(file)) continue;
    const text = readFileSync(file, "utf8");
    const shown = relative(ROOT, file);
    const match = LEAK.exec(text);
    if (match) hits.push(`${shown}：${text.slice(Math.max(0, match.index - 10), match.index + 50).replace(/\n/g, " ")}`);
    // 零宽字符、软连字符、字节序标记：编辑器里看不见，却会进到用户的文件里
    const invisible = /[\u200B-\u200F\u2060\u00AD\uFEFF]/.exec(text);
    if (invisible) hits.push(`${shown} 第 ${text.slice(0, invisible.index).split("\n").length} 行有看不见的字符 U+${invisible[0].codePointAt(0).toString(16).toUpperCase()}`);
    // 代码里的弯引号：多半是写入时被替换掉的 ASCII 引号
    if (file.endsWith(".mjs") && /[\u201C\u201D\u2018\u2019]/.test(text)) hits.push(`${shown} 里有弯引号`);
  }
  must(!hits.length, hits.join("\n"));
});

// ---- 7. 命令行的各种输入方式和出错时的表现 ----
const exampleOf = (script) => join(EXAMPLES, CASES.find((item) => item.script === script && !item.fixture).example);
const CLI_CASES = [
  ["从标准输入读 JSON", [join(SCRIPTS, "inventory-plan.mjs"), "-"], readFileSync(exampleOf("inventory-plan.mjs"), "utf8"), (o) => o.status === 0 && o.stdout.includes("立即补货 2 个")],
  ["命令行内联 JSON", [join(SCRIPTS, "selection-score.mjs"), "--inline", JSON.stringify({ name: "inline", candidates: [{ name: "A", scores: { demand: 8 } }] })], "", (o) => o.status === 0 && o.stdout.includes("没有评分，按 5 分估")],
  ["缺必填参数时报错", [join(SCRIPTS, "profit-calc.mjs"), "--inline", JSON.stringify({ costs: { purchase: 20 } })], "", (o) => o.status === 1 && o.stderr.includes("缺少必填参数")],
  ["JSON 不合法时报错", [join(SCRIPTS, "kpi-diagnose.mjs"), "--inline", "{not json"], "", (o) => o.status === 1 && o.stderr.includes("输入不是合法的 JSON")],
  ["--json 时标准输出是纯 JSON", [join(SCRIPTS, "profit-calc.mjs"), exampleOf("profit-calc.mjs"), "--json"], "", (o) => { try { return o.status === 0 && JSON.parse(o.stdout).unit.profit > 4.59; } catch { return false; } }],
  ["比例写成 15 按 15% 理解", [join(SCRIPTS, "profit-calc.mjs"), "--inline", JSON.stringify({ price: 10, costs: { purchase: 10 }, platform: { referralRate: 15 } }), "--json"], "", (o) => { try { return o.status === 0 && JSON.parse(o.stdout).unit.referral === 1.5; } catch { return false; } }],
  ["不认识的参数会提示", [join(SCRIPTS, "inventory-plan.mjs"), "--nope"], "", (o) => o.status === 1 && o.stderr.includes("不认识的参数")],
  ["多余的参数会提示", [join(SCRIPTS, "inventory-plan.mjs"), exampleOf("inventory-plan.mjs"), exampleOf("inventory-plan.mjs")], "", (o) => o.status === 1 && o.stderr.includes("多了一个参数")],
  ["选项后面漏了值会提示", [join(SCRIPTS, "inventory-plan.mjs"), exampleOf("inventory-plan.mjs"), "--xlsx"], "", (o) => o.status === 1 && o.stderr.includes("后面要跟一个值")],
  ["PPT 不给输出路径会提示", [join(SCRIPTS, "build-deck.mjs"), DECK_EXAMPLE], "", (o) => o.status === 1 && o.stderr.includes("请用 -o 指定输出文件")],
];
for (const [script, args, input, ok] of CLI_CASES) {
  check(`命令行：${script}`, () => {
    const o = spawnSync(process.execPath, args, { encoding: "utf8", input });
    must(ok(o), `退出码 ${o.status}；标准错误：${o.stderr.trim().slice(0, 200)}`);
  });
}
// PPT 的两项校验：瀑布图前后对不上、没有来源页
check("命令行：PPT 的校验与提醒", () => {
  const deck = JSON.parse(readFileSync(DECK_EXAMPLE, "utf8"));
  const waterfall = deck.slides.find((slide) => slide.type === "waterfall");
  const trueEnd = waterfall.end.value;
  waterfall.end.value = trueEnd + 1;
  const broken = join(WORK, "broken-deck.json");
  writeFileSync(broken, JSON.stringify(deck));
  const output = join(WORK, "broken-deck.pptx");
  const o = spawnSync(process.execPath, [join(SCRIPTS, "build-deck.mjs"), broken, "-o", output], { encoding: "utf8" });
  if (/找不到 pptxgenjs/.test(o.stderr || "")) return skip("找不到 pptxgenjs，跳过");
  must(o.status === 1 && o.stderr.includes("不一致"), o.stderr.trim().slice(0, 200));
  // 把数字改回去，再测「没有来源页」的提醒
  waterfall.end.value = trueEnd;
  const quiet = join(WORK, "quiet-deck.json");
  writeFileSync(quiet, JSON.stringify({ ...deck, slides: deck.slides.filter((slide) => slide.type !== "sources") }));
  const o2 = spawnSync(process.execPath, [join(SCRIPTS, "build-deck.mjs"), quiet, "-o", output], { encoding: "utf8" });
  must(o2.status === 0 && o2.stdout.includes("没有「数据来源与假设」页"), o2.stdout + o2.stderr);
});

// ---- 汇总 ----
const failed = results.filter((item) => item.state === "fail");
for (const item of results) console.log(`${item.state === "pass" ? "通过" : item.state === "skip" ? "跳过" : "失败"}  ${item.name}${item.detail ? `：${item.detail}` : ""}`);
console.log(`\n共 ${results.length} 项：通过 ${results.filter((item) => item.state === "pass").length}，跳过 ${results.filter((item) => item.state === "skip").length}，失败 ${failed.length}`);
// 全部通过时清掉临时文件；失败或带 --keep 时保留，方便打开生成的文件查看
if (!failed.length && !process.argv.includes("--keep")) rmSync(WORK, { recursive: true, force: true, maxRetries: 3 });
else console.log(`生成的文件保留在：${WORK}`);
process.exit(failed.length ? 1 : 0);
