// 渲染冒烟测试：真的启动浏览器出图。要设 XHS_RENDER_SMOKE=1 才跑（需要本机的 Chrome 或 Edge，约一分钟）：
//   XHS_RENDER_SMOKE=1 node --test "test/render.test.mjs"        （Windows 命令行用 set XHS_RENDER_SMOKE=1&&）
// 证明三件事：新版式都能出图且没有告警；真的溢出时告警会响；两类页面都能用的版式不写 type 会被拦下。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = fileURLToPath(new URL("../skills/xhs-note/scripts/", import.meta.url));
const PY = process.env.XHS_PYTHON || "zcode-python";
const SKIP = process.env.XHS_RENDER_SMOKE ? false : "设了 XHS_RENDER_SMOKE=1 才跑（要启动浏览器）";
const temps = [];
after(() => { for (const t of temps) rmSync(t, { recursive: true, force: true, maxRetries: 5 }); });

/** 一张最小的纯色 PNG（宽 w 高 h），给需要图片的版式当占位图。 */
function png(w, h, rgb) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2]; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}

/** 写一份 deck 到临时目录并渲染，返回 { report, status, stdout, stderr }。files 是要一并写进目录的附加文件。 */
function render(deck, extra = [], files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "xhs-render-test-"));
  temps.push(dir);
  const deckPath = join(dir, "deck.json");
  writeFileSync(deckPath, JSON.stringify(deck), "utf8");
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
  const r = spawnSync(PY, [join(SCRIPTS, "render.py"), deckPath, "--out", dir, ...extra], { encoding: "utf8", timeout: 240000 });
  let report = null;
  try { report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8")); } catch { report = null; }
  return { report, status: r.status, stdout: r.stdout, stderr: r.stderr, dir };
}
const points = (n, pad) => ({ type: "content", layout: "points", heading: "要点", items: Array.from({ length: n }, (_, i) => ({ t: "第 " + (i + 1) + " 条", d: "说明文字".repeat(pad) })) });
const BASE = { meta: { title: "冒烟", style: "clean" }, copy: { titles: ["冒烟测试标题"], body: "正文。", tags: ["测试"] } };

test("新版式都能出图，没有告警", { skip: SKIP }, () => {
  const r = render({ ...BASE, pages: [
    { type: "cover", layout: "poster", badge: "12.15", title: ["别只拿它聊天", "它会用电脑了"], subtitle: "官方演示了 4 件事", note: "附怎么用" },
    { type: "content", layout: "chat", chat: { with: "答疑", lines: [{ from: "me", text: "真能用？" }, { from: "them", text: "能，官方演示了 4 件事" }] } },
    { type: "content", layout: "table", heading: "数字", table: { columns: ["a", "b"], rows: [["1", "2"]] } },
    { type: "content", layout: "stats", heading: "大数字", items: [{ value: "39.2→61.1", label: "长程任务", d: "对比上一版" }] },
    { type: "content", layout: "timeline", heading: "时间线", items: [{ t: "10.17", d: "上一版" }] },
    { type: "content", layout: "callout", text: "它只能动\n你授权过的应用", lines: ["一句说明"] },
    { type: "content", layout: "note", heading: "备忘", lines: ["第一行", "**第二行**"] },
    { type: "content", layout: "clip", heading: "原话", clip: { site: "官网", title: "公告", lines: ["原话第一句"], mark: [0] } },
    { type: "content", layout: "checklist", heading: "清单", items: [{ t: "一件事", done: true }, { t: "两件事" }] },
    { type: "content", layout: "points", heading: "要点页", items: [{ t: "第一条", d: "说明文字" }, { t: "第二条", d: "说明文字" }] },
    { type: "content", layout: "cards", heading: "卡片页", items: [{ emoji: "💡", t: "一张卡", d: "说明文字" }, { t: "两张卡", d: "说明文字" }, { t: "三张卡", d: "说明文字" }] },
    { type: "content", layout: "steps", heading: "步骤页", items: [{ t: "第一步", d: "说明文字" }, { t: "第二步", d: "说明文字" }, { t: "第三步", d: "说明文字" }] },
    { type: "content", layout: "compare", heading: "对比页", compare: { left: { title: "别这样", items: ["左边第一条", "左边第二条"] }, right: { title: "这样", items: ["右边第一条", "右边第二条"] } } },
    { type: "content", layout: "quote", text: "一句十二个字以上的金句放在这里正好。", by: "—— 写给读者" },
    { type: "content", layout: "text", heading: "长文页", paragraphs: ["第一段文字。", "第二段文字。"] },
    { type: "end", layout: "end-note", title: ["先拿小事", "练练手"], text: "评论区说一声" },
    { type: "cover", layout: "number", alt: true, label: "跑分", figure: "39.2 → 61.1", subtitle: "对比上一版" },
    { type: "cover", layout: "headline", alt: true, kicker: "快报", stamp: "刚更新", title: ["学会用电脑了"], subtitle: "官方演示了 4 件事", by: "图文整理" },
    { type: "cover", layout: "split-title", alt: true, top: { label: "以前", text: "只会聊天" }, bottom: { label: "现在", text: "会用电脑" }, vs: "→" },
    { type: "cover", layout: "sticky", alt: true, color: "pink", title: ["会用电脑了"], items: ["比价", "投简历"], note: "默认是关的" },
    { type: "cover", layout: "chat", alt: true, chat: { with: "答疑", lines: [{ from: "me", text: "真能用？" }, { from: "them", big: true, text: "官方演示了 4 件事\n付款还等你点头" }] } },
    { type: "cover", layout: "big-title", alt: true, kicker: "大标题", title: ["纯文字封面", "两行标题"], subtitle: "副标题" },
    { type: "cover", layout: "photo", alt: true, image: "photo.jpg", pos: "bottom", kicker: "照片封面", title: ["整图封面"], subtitle: "文字压在照片上" },
  ] }, [], { "photo.jpg": png(1000, 1333, [70, 110, 160]) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.report.ok, true);
  assert.deepEqual(r.report.failed, []);
  assert.deepEqual(r.report.warnings, [], "不该有告警");
  assert.deepEqual(r.report.alts.sort(), ["B", "C", "D", "E", "F", "G", "H"]);
  // 需要多张图的版式另渲染一份
  const p = render({ ...BASE, pages: [
    { type: "cover", layout: "split", image: "a.jpg", kicker: "上图下文", title: ["两行标题"], subtitle: "副标题" },
    { type: "content", layout: "photo-text", heading: "图文页", image: "b.jpg", items: [{ t: "一条", d: "说明文字" }] },
    { type: "cover", layout: "grid", alt: true, images: ["a.jpg", { src: "b.jpg", focus: "top" }], kicker: "拼图", title: ["两行标题"] },
    { type: "end", title: ["两行结尾", "标题"], text: "说明" },
  ] }, [], { "a.jpg": png(1000, 1333, [70, 110, 160]), "b.jpg": png(1000, 1333, [160, 110, 70]) });
  assert.equal(p.status, 0, p.stdout + p.stderr);
  assert.equal(p.report.ok, true);
  assert.deepEqual(p.report.warnings, [], "需要图片的版式不该有告警：" + p.report.warnings);
  // layouts.json 里的每种版式都渲染过一遍（2026-12-15 步骤页被一个重名的类名弄坏过，当时的冒烟测试里没有步骤页）
  const rendered = new Set([...r.report.pages, ...p.report.pages].map((x) => x.layout));
  const all = JSON.parse(readFileSync(new URL("../skills/xhs-note/assets/layouts.json", import.meta.url), "utf8"));
  for (const layout of [...all.cover, ...all.content, ...all.end]) assert.ok(rendered.has(layout), "冒烟测试没有渲染到版式 " + layout);
  const by = Object.fromEntries(r.report.pages.map((p) => [p.file, p]));
  for (const file of Object.keys(by)) assert.equal(by[file].overflow, false, file + " 不该溢出");
  for (const file of Object.keys(by)) assert.deepEqual(by[file].hx, [], file + " 不该有文字超出宽度");
  for (const file of Object.keys(by)) assert.ok((by[file].k || 1) >= 0.9, file + " 字号不该被缩小");
  const chatCover = r.report.pages.find((p) => p.layout === "chat" && p.alt);
  assert.ok(chatCover.title >= 60 && chatCover.title <= 108, "对话封面的大气泡要有字号：" + chatCover.title);
  const poster = r.report.pages.find((p) => p.layout === "poster" && !p.alt);
  assert.ok(poster.title >= 118, "大字报标题要够大：" + poster.title);
});

test("真的溢出时会告警：内容太多、文字超宽", { skip: SKIP }, () => {
  const tooMuch = render({ ...BASE, pages: [{ type: "cover", layout: "big-title", title: ["标题"] }, points(14, 6), { type: "end", title: ["结尾"] }] });
  assert.equal(tooMuch.status, 0, tooMuch.stdout + tooMuch.stderr);
  assert.equal(tooMuch.report.ok, true);
  assert.ok(tooMuch.report.warnings.some((w) => /第 2 页(内容超出画面|字号缩到)/.test(w)), "内容太多要告警：" + tooMuch.report.warnings);
  const tooWide = render({ ...BASE, pages: [{ type: "cover", layout: "big-title", title: ["标题"] }, { type: "content", layout: "points", heading: "要点", style: { base: "clean", css: ".pt-t{white-space:nowrap}" }, items: [{ t: "A".repeat(70), d: "说明" }] }, { type: "end", title: ["结尾"] }] });
  // 平时文字会在任意位置断行，不会超宽；这里用 css 强制不换行，制造一次真的超宽
  assert.ok(tooWide.report.warnings.some((w) => /第 2 页有文字超出宽度（pt-t）/.test(w)), "文字超宽要告警：" + tooWide.report.warnings);
  // 装饰件（气泡尾巴、斜印章、笔触、旋转的手写小字）伸出一点不算超宽
  const deco = render({ ...BASE, meta: { ...BASE.meta, style: "notes" }, pages: [
    { type: "cover", layout: "chat", chat: { with: "答疑", lines: [{ from: "me", text: "问一句" }, { from: "them", big: true, text: "答一句就够长了呀" }] } },
    { type: "end", layout: "end-note", title: ["结尾", "两行"] },
  ] });
  assert.deepEqual(deco.report.warnings, []);
});

test("两类页面都能用的版式不写 type 会被拦下，并说清怎么改", { skip: SKIP }, () => {
  const r = render({ ...BASE, pages: [{ type: "cover", layout: "big-title", title: ["标题"] }, { layout: "note", lines: ["一行"] }, { type: "end", title: ["结尾"] }] });
  assert.equal(r.status, 2);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, false);
  assert.ok(out.error.includes("第 2 页"));
  assert.ok(out.error.includes("写明 type"));
});

test("版式用错了页面类型、或根本不存在，都会报错", { skip: SKIP }, () => {
  const wrong = render({ ...BASE, pages: [{ type: "content", layout: "poster", title: ["x"] }, { type: "end", title: ["结尾"] }] });
  assert.equal(wrong.status, 2);
  assert.ok(JSON.parse(wrong.stdout).error.includes("不能用于内页"));
  const none = render({ ...BASE, pages: [{ type: "cover", layout: "zzz" }] });
  assert.equal(none.status, 2);
  assert.ok(JSON.parse(none.stdout).error.includes("zzz"));
});

test("报告里带字体情况：缺可选字体时，用到手写体的风格会提醒怎么装", { skip: SKIP }, () => {
  const r = render({ ...BASE, meta: { ...BASE.meta, style: "memo" }, pages: [
    { type: "cover", layout: "sticky", title: ["便利贴"], items: ["一件事"] }, { type: "end", layout: "end-note", title: ["结尾"] },
  ] });
  // 这里用的是本机真实的字体目录，所以两种结果都算对；字体工具本身由 fonts.test.mjs 负责
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.report.fonts && Array.isArray(r.report.fonts.missing));
  if (r.report.fonts.missing.length) assert.ok(r.report.suggestions.some((s) => s.includes("fonts.py install")), "缺字体时要提醒怎么装");
  else assert.deepEqual(r.report.suggestions.filter((s) => s.includes("字体")), [], "字体都装了就不该再提字体");
  const sans = render({ ...BASE, pages: [{ type: "cover", layout: "big-title", title: ["标题"] }, { type: "end", title: ["结尾"] }] });
  assert.deepEqual(sans.report.suggestions.filter((s) => s.includes("字体")), [], "不用手写体的笔记不提字体");
});
