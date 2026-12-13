import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { candidateBrowsers } from "../skills/wechat-article-studio/scripts/lib/browser.mjs";
import {
  buildCoverHtml,
  buildCovers,
  contrastRatio,
  hexToRgb,
  listCovers,
  loadCoverLib,
  prepareCover,
  renderTitle,
  resolveStyle,
  withAlpha,
} from "../skills/wechat-article-studio/scripts/lib/cover.mjs";
import { fixture, gradientPng, workspace, write } from "./helpers.mjs";

const lib = loadCoverLib();
const options = { spec: { covers: [] }, lib, baseDir: "." };
const noBrowser = candidateBrowsers().length ? false : "没有找到 Chromium 内核浏览器";

function coverWorkspace() {
  const dir = workspace();
  write(join(dir, "cover.json"), fixture("cover.json"));
  gradientPng(join(dir, "city.png"));
  return dir;
}

test("对比度计算", () => {
  assert.equal(contrastRatio("#000000", "#FFFFFF"), 21);
  assert.equal(contrastRatio("#FFFFFF", "#000000"), 21);
  assert.equal(contrastRatio("#333333", "#333333"), 1);
  assert.deepEqual(hexToRgb("#FF8000"), [255, 128, 0]);
  assert.deepEqual(hexToRgb("#f80"), [255, 136, 0]);
  assert.equal(hexToRgb("red"), null);
});

test("withAlpha 与非法颜色", () => {
  assert.equal(withAlpha("#FF0000", 0.5), "rgba(255,0,0,0.5)");
  assert.throws(() => withAlpha("red", 0.5), /不是 #RRGGBB 的写法/u);
  assert.throws(() => contrastRatio("#12345", "#000000"), /不是 #RRGGBB/u);
});

test("内置风格的文字和底色对比度都达标", () => {
  for (const style of lib.styles) {
    assert.ok(contrastRatio(style.fg, style.bg) >= 4.5, `${style.id} 文字对比度`);
    assert.ok(contrastRatio(style.accent, style.bg) >= 3, `${style.id} 强调色对比度`);
  }
  assert.ok(listCovers().styles.find((style) => style.id === "warm").contrast >= 4.5);
});

test("resolveStyle：内置 id、覆盖写法、报错", () => {
  const warm = resolveStyle(lib, "warm");
  assert.equal(warm.id, "warm");
  assert.equal(warm.bg, "#F6EFE6");
  assert.ok(warm.fontFamily.includes("Microsoft YaHei"));
  const custom = resolveStyle(lib, { base: "warm", bg: "#111111", accent: "#FFEB3B" });
  assert.equal(custom.bg, "#111111");
  assert.equal(custom.accent, "#FFEB3B");
  assert.equal(custom.fg, "#2B2622");
  assert.equal(custom.name, "暖米");
  assert.equal(resolveStyle(lib, undefined).id, "ink");
  assert.throws(() => resolveStyle(lib, "nope"), /封面风格「nope」不存在/u);
  assert.throws(() => resolveStyle(lib, { font: "nope" }), /字体「nope」不存在/u);
  assert.throws(() => resolveStyle(lib, { deco: "nope" }), /装饰「nope」不存在/u);
});

test("renderTitle 高亮 **词** 和 mark，换行成 <br>，并转义", () => {
  assert.equal(renderTitle("是**2小时**"), '是<span class="mark">2小时</span>');
  assert.equal(renderTitle("a<b\n c", "b"), 'a&lt;<span class="mark">b</span><br> c');
  assert.equal(renderTitle("没有标记"), "没有标记");
  assert.equal(renderTitle("mark&special", "&"), 'mark<span class="mark">&amp;</span>special');
});

test("prepareCover 校验版式、必填字段、画幅、id", () => {
  assert.throws(() => prepareCover({ layout: "nope" }, 0, options), /版式「nope」不存在.*big-text（大字报）/u);
  assert.throws(() => prepareCover({ layout: "big-text" }, 0, options), /缺少必填字段：title/u);
  assert.throws(() => prepareCover({ layout: "quote" }, 0, options), /缺少必填字段：text/u);
  assert.throws(() => prepareCover({ layout: "dialogue" }, 0, options), /缺少必填字段：bubbles/u);
  assert.throws(() => prepareCover({ layout: "blank" }, 0, options), /缺少必填字段：html/u);
  assert.throws(() => prepareCover({ title: "甲", ratio: "3" }, 0, options), /画幅「3」不存在/u);
  assert.throws(() => prepareCover({ title: "甲", id: "A B" }, 0, options), /id 只能/u);
  assert.throws(() => prepareCover("字符串", 0, options), /不是对象/u);
  assert.equal(prepareCover({ title: "甲" }, 0, options).id, "A");
  const branded = prepareCover({ title: "甲" }, 1, { ...options, spec: { defaults: { style: "red" }, meta: { brand: "某号" } } });
  assert.equal(branded.id, "B");
  assert.equal(branded.brand, "某号");
  assert.equal(branded.style.id, "red");
});

test("画幅和安全区：2.35 默认走安全区，1 是方图", () => {
  const wide = prepareCover({ title: "甲" }, 0, options);
  assert.equal(wide.view.width, 900);
  assert.equal(wide.view.height, 383);
  assert.equal(wide.view.safe, true);
  assert.equal(wide.view.safeSize, 383);
  const square = prepareCover({ title: "甲", ratio: "1:1" }, 0, options);
  assert.equal(square.view.square, true);
  assert.equal(square.view.width, 900);
  assert.equal(square.view.height, 900);
  assert.equal(prepareCover({ title: "甲", safe: false }, 0, options).view.safe, false);
  assert.equal(prepareCover({ title: "甲" }, 0, { ...options, ratioOverride: "1" }).view.square, true);
  assert.equal(prepareCover({ layout: "photo-bar", title: "甲" }, 0, options).view.safe, false);
});

test("buildCoverHtml 写入自适应脚本和检测标记", () => {
  const prepared = prepareCover({ title: "甲\n乙", kicker: "引导", sub: "副标" }, 0, options);
  const html = buildCoverHtml(prepared, { css: "/*css*/", js: "/*js*/" });
  assert.ok(html.includes("<style>/*css*/</style>"));
  assert.ok(html.includes("<script>/*js*/</script>"));
  assert.ok(html.includes('data-fit data-name="title"'));
  assert.ok(html.includes('data-lines="2"'));
  assert.ok(html.includes('data-safe="1"'));
  assert.ok(html.includes("--bg:#FFFFFF"));
  assert.equal(prepared.brand, "");
});

test("照片找不到时不报错，改用装饰顶替并留备注", () => {
  const prepared = prepareCover({ layout: "photo-bar", title: "甲", photo: "missing.png" }, 0, options);
  assert.equal(prepared.photo.ok, false);
  assert.equal(prepared.notes.length, 1);
  assert.ok(buildCoverHtml(prepared, { css: "", js: "" }).includes("deco-glow"));
});

test("listCovers 列出画幅、版式、风格和装饰", () => {
  const listed = listCovers();
  assert.equal(listed.canvas.length, 2);
  assert.equal(listed.layouts.length, 7);
  assert.equal(listed.styles.length, 10);
  assert.ok(listed.decos.includes("grid"));
  assert.ok(listed.safeZone.includes("正中"));
});

test("真实渲染：八张封面都能出图并回传检测结果", { skip: noBrowser }, () => {
  const dir = coverWorkspace();
  const report = buildCovers({ specPath: join(dir, "cover.json"), scale: 1 });
  assert.equal(report.failed.length, 0);
  assert.equal(report.covers.length, 8);
  assert.ok(existsSync(join(dir, "preview.html")));
  assert.ok(!existsSync(join(dir, "_build")));
  for (const cover of report.covers) {
    assert.equal(cover.error, undefined, cover.id);
    assert.equal(cover.overflow, false, cover.id);
    assert.equal(cover.broken.length, 0, cover.id);
    assert.ok(existsSync(join(dir, cover.file)), cover.file);
  }
  const byId = Object.fromEntries(report.covers.map((cover) => [cover.id, cover]));
  assert.equal(byId.A.safe, true);
  assert.ok(byId.A.k >= 0.9, `A 的字号比例 ${byId.A.k}`);
  assert.equal(byId.A.lines, 3);
  assert.equal(byId.B.safe, null);
  assert.equal(byId.G.width, 900);
  assert.equal(byId.G.height, 900);
  assert.equal(byId.G.file, "G-split-square.png");
  assert.ok(byId.H.k < 0.85);
  assert.ok(report.warnings.some((warning) => warning.includes("封面 H")));
  assert.match(readFileSync(join(dir, "preview.html"), "utf8"), /显示 1:1 安全区/u);
});

test("真实渲染：--only 只渲染指定 id，--ratio 强制画幅", { skip: noBrowser }, () => {
  const dir = coverWorkspace();
  const report = buildCovers({ specPath: join(dir, "cover.json"), only: "a, d", ratio: "1", scale: 0.5, outDir: join(dir, "out") });
  assert.deepEqual(
    report.covers.map((cover) => cover.id),
    ["A", "D"],
  );
  assert.ok(report.covers.every((cover) => cover.ratio === "1" && cover.width === 450 && cover.height === 450));
  assert.ok(existsSync(join(dir, "out", "preview.html")));
  assert.throws(() => buildCovers({ specPath: join(dir, "cover.json"), only: "Z" }), /--only Z 没有对应/u);
});
