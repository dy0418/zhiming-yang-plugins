// PPT 生成器的测试：能生成、每一页的 XML 闭合、文字内容、图形的标记、校验规则。
// 没装 pptxgenjs 的环境下跳过（生成器会明确报告找不到依赖）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { run, write, refs, slides, slideText, xmlClosed, tmp, near } from "./helpers.mjs";

const spec = join(refs, "deck-example.json");
const base = JSON.parse(readFileSync(spec, "utf8"));
const built = new Map();

/** 生成一次并缓存；没装 pptxgenjs 时返回 null，由调用方跳过。 */
function deck(t, file = spec) {
  if (built.has(file)) return built.get(file);
  const out = join(tmp, `deck-${built.size}.pptx`);
  const r = run("build-deck.mjs", [file, "-o", out]);
  if (/找不到 pptxgenjs/.test(r.stderr)) {
    built.set(file, null);
    return null;
  }
  const result = { ...r, out };
  built.set(file, result);
  return result;
}
const skip = (t) => t.skip("未安装 pptxgenjs，跳过 PPT 生成测试");

/** 紧挨在某段文字前面的那个文本 run（从 <a:r> 到文字开始），用来断言它的字体属性。 */
const runBefore = (xml, text) => {
  const at = xml.indexOf(`<a:t>${text}</a:t>`);
  assert.ok(at >= 0, `找不到文字：${text}`);
  return xml.slice(xml.lastIndexOf("<a:r>", at), at);
};

test("build-deck：示例生成 15 页，没有放不下的提示，每一页的 XML 闭合", (t) => {
  const r = deck(t);
  if (!r) return skip(t);
  assert.equal(r.code, 0, r.text);
  assert.match(r.stdout, /已生成：.*deck-0\.pptx（15 页）\n$/);
  assert.ok(!r.stdout.includes("提示："), r.stdout);
  const pages = slides(r.out);
  assert.equal(pages.length, 15);
  pages.forEach((xml, i) => assert.equal(xmlClosed(xml), "", `第 ${i + 1} 页`));
  for (const xml of pages) assert.match(xml, /<a:ea typeface="微软雅黑"/, "每一页都写入中文字体");
});

test("build-deck：各页的文字内容", (t) => {
  const r = deck(t);
  if (!r) return skip(t);
  const pages = slides(r.out).map(slideText);
  assert.ok(pages[0].includes("首选西原科技大学计算机学硕") && pages[0].includes("再改报东川大学"));
  assert.match(pages[0], /86%/);
  assert.match(pages[0], /保守分对应 74%/);
  assert.match(pages[0], /乐观分对应 97%/);
  assert.match(pages[0], /2028 年度/);
  for (const text of ["首选的理由", "现在做一件事", "档位稳妥，数据置信度高", "备选与切换条件", "不建议", "南岭大学 软件工程：学费每年 7.9 万元"]) assert.ok(pages[1].includes(text), text);
  assert.match(pages[2], /合计\|500\|329\|345\|352/);
  for (const text of ["081200", "085404", "超过 99%", "300 / 312 / 305", "稳妥", "均衡", "冲刺", "低"]) assert.ok(pages[3].includes(text), text);
  assert.match(pages[4], /复试线 306\.1　稳妥分 341\.9/);
  assert.match(pages[4], /复试线 328\.5　稳妥分 356\.3/);
  for (const text of ["横轴：初试总分", "复试线（颜色是档位）", "稳妥分", "两者之间的录取区间", "你的估分范围", "正常估分"]) assert.ok(pages[4].includes(text), text);
  assert.ok(pages[5].includes("价值分|72|74，方向更对口"), pages[5]);
  assert.match(pages[6], /合计\|500\|345\|307\|342\|-3/);
  for (const text of ["预案", "调剂预案", "四个要盯的风险"]) assert.ok(pages[7].includes(text), text);
  assert.match(pages[8], /招生章程发布后/);
  for (const text of ["没有拿到的数据", "待核实", "模型假设"]) assert.ok(pages[9].includes(text), text);
  assert.match(pages[10], /年份\|统考录取\|推免\|报考\|进入复试\|复试线\|国家线\|录取最低\|录取均分\|来源\|2024\|60\|20\|350\|74\|300\|273\|305\|338\|虚构示例数据\|2025\|58\|24\|410\|70\|312\|260\|316\|346\|虚构示例数据\|2026\|55\|28\|440\|68\|305\|264\|309\|341\|虚构示例数据/);
  assert.ok(pages[10].includes("历年数据：西原科技大学 计算机"));
  assert.match(pages[14], /历年数据：南岭大学 软件工程/);
});

test("build-deck：分数定位图的形状、颜色与刻度（断言生成出来的标记）", (t) => {
  const r = deck(t);
  if (!r) return skip(t);
  const xml = slides(r.out)[4];
  const count = (re) => (xml.match(re) || []).length;
  assert.equal(count(/val="DBE3EC"/g), 5 + 1); // 每个候选一条录取区间，图例一条
  assert.equal(count(/val="2A9D8F"/g), 2 + 2); // 稳妥的两个候选：两根复试线竖线、两个右侧标签
  assert.equal(count(/val="D4A017"/g), 2 + 2); // 均衡的两个候选
  assert.equal(count(/val="C44536"/g), 1 + 1 + 1); // 冲刺的一个候选：竖线、标签，加图例里的红块
  assert.equal(count(/prst="ellipse"/g), 5 + 1); // 每个候选一个正常估分的圆点，图例一个
  const ticks = [...new Set([...xml.matchAll(/<a:t>(\d{3})<\/a:t>/g)].map((m) => Number(m[1])).filter((n) => n % 10 === 0 && n >= 260))].sort((a, b) => a - b);
  assert.deepEqual(ticks, Array.from({ length: 14 }, (_, i) => 260 + i * 10)); // 260 到 390，每 10 分一格
  assert.equal(count(/prst="line"/g), ticks.length); // 每个刻度一条竖向网格线
  // 实心且无边框线的矩形：每个候选 4 个（录取区间、估分范围、两条竖线），图例 4 个；文字框是无填充的，不算
  assert.equal(count(/<\/a:solidFill><a:ln><\/a:ln>/g), 5 * 4 + 4);
  assert.equal(count(/val="16202E"\/><\/a:solidFill><a:ln><\/a:ln>/g), 5 + 1); // 估分范围条是深色
  assert.equal(count(/val="DBE3EC"\/><\/a:solidFill><a:ln><\/a:ln>/g), 5 + 1); // 录取区间是浅色
  // 结论页的首选名称加粗
  assert.match(slides(r.out)[1], /<a:rPr[^>]*b="1"[^>]*>(?:(?!<\/a:p>)[\s\S])*西原科技大学 计算机科学与技术学院/);
});

test("build-deck：把握不说满，档位颜色跟着把握走", (t) => {
  const r = deck(t);
  if (!r) return skip(t);
  const mini = {
    meta: { student: "测试", asOf: "2026-12-13", headline: "标题" },
    verdict: { first: { id: "x", name: "甲大学 计算机", p: 0.4, pLow: 0, pHigh: 90, band: "冲刺" } },
    compare: { items: [{ id: "x", name: "甲大学 计算机", code: "081200", p: 0.4, band: "冲刺" }] },
    position: { items: [{ id: "x", name: "甲大学 计算机", line: 300, avg: 340, low: 280, exp: 300, high: 320, p: 0.4, band: "冲刺" }] },
    sources: { missing: "全部" },
  };
  const m = deck(t, write("mini.json", JSON.stringify(mini)));
  const pages = slides(m.out).map(slideText);
  assert.equal(pages.length, 4); // 封面、候选一览、分数定位、数据来源；没有内容的章节不出页
  assert.match(pages[0], /不到 1%/); // 0.4% 不显示成 0%，也不四舍五入成 0%
  assert.ok(pages[0].includes("保守分对应 不到 1%"), pages[0]);
  assert.match(pages[0], /乐观分对应 90%/);
});

test("build-deck：缺必填项、文案和数字对不上时拒绝生成", (t) => {
  const probe = run("build-deck.mjs", [spec, "-o", join(tmp, "probe.pptx")]);
  if (/找不到 pptxgenjs/.test(probe.stderr)) return skip(t);
  const expectFail = (name, patch, re) => {
    const file = write(name, JSON.stringify(patch(base)));
    const r = run("build-deck.mjs", [file, "-o", join(tmp, name + ".pptx")]);
    assert.equal(r.code, 1, `${name}：${r.text}`);
    assert.match(r.stderr, re);
  };
  expectFail("no-p.json", (b) => ({ ...b, verdict: { ...b.verdict, first: { ...b.verdict.first, p: undefined } } }), /verdict\.first\.p 必填/);
  expectFail("no-name.json", (b) => ({ ...b, verdict: { ...b.verdict, first: { ...b.verdict.first, name: "" } } }), /verdict\.first\.name 必填/);
  expectFail("no-missing.json", (b) => ({ ...b, sources: { ...b.sources, missing: "" } }), /sources\.missing 必填/);
  expectFail("no-student.json", (b) => ({ ...b, meta: { ...b.meta, student: "" } }), /meta\.student 必填/);
  expectFail("no-date.json", (b) => ({ ...b, meta: { ...b.meta, asOf: undefined } }), /meta\.asOf 必填/);
  expectFail("no-compare.json", (b) => ({ ...b, compare: {} }), /compare\.items 必填/);
  expectFail("no-position.json", (b) => ({ ...b, position: {} }), /position\.items 必填/);
  expectFail("bad-point.json", (b) => ({ ...b, position: { items: [{ name: "甲大学", line: 300 }] } }), /position\.items 的「甲大学」缺少 avg/);
  expectFail("clash.json", (b) => ({ ...b, compare: { items: b.compare.items.map((it, i) => (i === 0 ? { ...it, p: 60 } : it)) } }), /verdict\.first\.p（86）与 compare 里同一候选（b）的把握（60）不一致/);
  assert.equal(run("build-deck.mjs", []).code, 1);
  assert.equal(run("build-deck.mjs", [write("bad.json", "{oops"), "-o", join(tmp, "x.pptx")]).code, 1);
  // 不给 -o：输出到规格文件的旁边，名字换成 .pptx
  const copy = write("baokao-report.deck.json", JSON.stringify(base));
  const plain = run("build-deck.mjs", [copy]);
  assert.equal(plain.code, 0, plain.text);
  assert.match(plain.stdout, /已生成：.*baokao-report\.pptx（15 页）/);
  assert.ok(existsSync(join(tmp, "baokao-report.pptx")));
});

test("build-deck：档位和把握对不上时照常生成，但给出提示", (t) => {
  const probe = run("build-deck.mjs", [spec, "-o", join(tmp, "probe2.pptx")]);
  if (/找不到 pptxgenjs/.test(probe.stderr)) return skip(t);
  const file = write("band.json", JSON.stringify({ ...base, compare: { items: base.compare.items.map((it, i) => (i === 1 ? { ...it, band: "稳妥" } : it)) } }));
  const r = run("build-deck.mjs", [file, "-o", join(tmp, "band.pptx")]);
  assert.equal(r.code, 0, r.text);
  assert.match(r.stdout, /提示：候选一览「东川大学 计算机科学与技术」的档位写的是「稳妥」，按把握 39% 应为「均衡」/);
});

test("build-deck：把握不说满的边界、档位的两个边界、封面字号、目标分数页的配色", (t) => {
  const r = deck(t);
  if (!r) return skip(t);
  const all = slides(r.out);
  // 封面上的把握区间用 15 磅（16 磅在渲染时会折行，留出余量后的最大字号）
  const size = /<a:rPr[^>]*sz="(\d+)"[^>]*>(?:(?!<\/a:p>)[\s\S])*?保守分对应/.exec(all[0]);
  assert.ok(size, "封面上找不到把握区间");
  assert.equal(size[1], "1500");
  // 封面上的把握数字用首选档位的颜色（稳妥是绿），整页只出现这一处
  assert.equal((all[0].match(/val="2A9D8F"/g) || []).length, 1);
  // 目标分数页：还差为负或零是绿色，不用红色
  assert.ok(all[6].includes("2A9D8F") && !all[6].includes("C44536"), "目标分数页的配色");
  // 候选一览的把握与档位按档位着色，三个档位三种颜色都在
  for (const color of ["2A9D8F", "D4A017", "C44536"]) assert.ok(all[3].includes(color), `候选一览缺 ${color}`);
  // 比较页的第一列加粗，其他列不加粗；合计行加粗（看紧挨着文字的那个 run，不看同样加粗的标题）
  assert.match(runBefore(all[5], "把握"), /<a:rPr[^>]*b="1"/);
  assert.doesNotMatch(runBefore(all[5], "300 到 312 分"), /b="1"/);
  assert.match(runBefore(all[6], "合计"), /<a:rPr[^>]*b="1"/);
  assert.match(runBefore(all[2], "合计"), /<a:rPr[^>]*b="1"/);
  assert.doesNotMatch(runBefore(all[2], "55"), /b="1"/); // 数据行不加粗
  // 99% 就是 99%，不说成「超过 99%」；35% 配「均衡」不给提示
  const edge = {
    meta: { student: "测试", asOf: "2026-12-13" },
    verdict: { first: { id: "x", name: "甲大学 计算机", p: 99, pLow: 99, pHigh: 99, band: "稳妥" } },
    compare: { items: [
      { id: "x", name: "甲大学 计算机", code: "081200", p: 99, band: "稳妥" },
      { id: "y", name: "乙大学 计算机", code: "081200", p: 99.5, band: "稳妥" },
      { id: "z", name: "丙大学 计算机", code: "081200", p: 35, band: "均衡" },
      { id: "w", name: "丁大学 计算机", code: "081200", p: 1, band: "冲刺" },
    ] },
    position: { items: [{ id: "x", name: "甲大学 计算机", line: 300, avg: 340, low: 280, exp: 300, high: 320, p: 99, band: "稳妥" }] },
    sources: { missing: "全部" },
  };
  const a = deck(t, write("edge.json", JSON.stringify(edge)));
  assert.equal(a.code, 0, a.text);
  assert.ok(!a.stdout.includes("提示："), a.stdout);
  const pages = slides(a.out).map(slideText);
  assert.equal(pages.length, 4); // 封面、候选一览、分数定位、数据来源
  assert.ok(pages[0].includes("|99%|") && !pages[0].includes("超过 99%"), pages[0]);
  assert.ok(pages[1].includes("|99%|稳妥|") && pages[1].includes("|超过 99%|稳妥|") && pages[1].includes("|35%|均衡|"), pages[1]);
  assert.ok(pages[1].includes("|1%|冲刺|") && !pages[1].includes("不到 1%"), pages[1]); // 1% 就是 1%，不说成「不到 1%」
  // 档位边界：34% 配「均衡」、65% 配「均衡」都要提示
  for (const [p, band, should] of [[34, "均衡", "冲刺"], [65, "均衡", "稳妥"]]) {
    const spec2 = { ...edge, verdict: { ...edge.verdict, first: { ...edge.verdict.first, p, band } }, compare: { items: [{ id: "x", name: "甲大学 计算机", code: "081200", p, band }] }, position: { items: [{ ...edge.position.items[0], p, band }] } };
    const b = deck(t, write(`edge-${p}.json`, JSON.stringify(spec2)));
    assert.equal(b.code, 0, b.text);
    assert.ok(b.stdout.includes(`按把握 ${p}% 应为「${should}」`), b.stdout);
  }
});
