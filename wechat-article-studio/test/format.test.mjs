import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { formatArticle, loadThemes, resolveTheme } from "../skills/wechat-article-studio/scripts/lib/format.mjs";
import { parseMarkdown } from "../skills/wechat-article-studio/scripts/lib/markdown.mjs";
import { fixture, gradientPng, workspace } from "./helpers.mjs";

const themes = loadThemes();

function render(markdown, options = {}) {
  return formatArticle(parseMarkdown(markdown), {
    theme: resolveTheme(themes, options.theme || "clean"),
    baseDir: options.baseDir,
    linkMode: options.linkMode,
    keepTitle: options.keepTitle,
  });
}

test("输出只有行内样式：没有 class、style 标签、id", () => {
  const { html } = render(fixture("article-clean.md"));
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(!/class="/u.test(html));
  assert.ok(!/<style[\s>]/u.test(html));
  assert.ok(!/\sid="/u.test(html));
  assert.ok(html.trimEnd().endsWith("</body></html>"));
});

test("一级标题是文章标题，默认不进正文；--keep-title 可以保留", () => {
  const normal = render(fixture("article-clean.md"));
  assert.equal(normal.title, "下班后的2小时，决定你5年后的样子");
  assert.ok(!normal.html.includes("决定你5年后的样子</p>"));
  assert.ok(normal.html.includes("凌晨一点，李晴还在改第五版方案。"));
  const kept = render(fixture("article-clean.md"), { keepTitle: true });
  assert.ok(kept.html.includes("决定你5年后的样子"));
});

test("没有一级标题时用 Front Matter 的 title", () => {
  const { html, title } = render("---\ntitle: 来自元数据的标题\n---\n\n正文。");
  assert.equal(title, "来自元数据的标题");
  assert.ok(html.includes("正文。"));
});

test("本地图片嵌成 base64；缺图留占位并告警；不支持的格式也告警", () => {
  const withImage = workspace();
  gradientPng(join(withImage, "city.png"));
  const good = render(fixture("article-clean.md"), { baseDir: withImage });
  assert.equal(good.stats.images, 1);
  assert.equal(good.stats.embedded, 1);
  assert.ok(good.html.includes("data:image/png;base64,"));
  assert.ok(good.html.includes('alt="城市夜景"'));
  assert.equal(good.warnings.length, 0);

  const missing = render(fixture("article-clean.md"), { baseDir: workspace() });
  assert.equal(missing.stats.embedded, 0);
  assert.ok(missing.warnings.some((warning) => warning.includes("图片读不到")));
  assert.ok(missing.html.includes("图片缺失"));

  const svg = render("# 标题\n\n![图](a.svg)\n");
  assert.ok(svg.warnings.some((warning) => warning.includes("PNG 或 JPG")));
  assert.equal(svg.stats.embedded, 0);
});

test("网络图片不嵌入，留给编辑器插入", () => {
  const { images, warnings, html } = render("# 标题\n\n![图](https://example.com/a.png)\n");
  assert.equal(images[0].external, true);
  assert.ok(warnings.some((warning) => warning.includes("网络图片")));
  assert.ok(html.includes('src="https://example.com/a.png"'));
});

test("链接的三种处理方式", () => {
  const markdown = "# 标题\n\n详见[这份说明](https://example.com/doc)。\n";
  const plain = render(markdown).html;
  assert.ok(plain.includes("详见这份说明。"));
  assert.ok(!plain.includes("example.com"));
  assert.ok(render(markdown, { linkMode: "show" }).html.includes("（https://example.com/doc）"));
  assert.ok(render(markdown, { linkMode: "keep" }).html.includes('<a href="https://example.com/doc"'));
  assert.equal(render(markdown).links.length, 1);
  assert.throws(() => render(markdown, { linkMode: "nope" }), /linkMode 只能是/u);
});

test("六套主题都能渲染，小标题样式各不相同", () => {
  const markdown = "# 标题\n\n正文**加粗**。\n\n## 小标题\n\n> 引用\n\n- 列表项\n\n1. 第一\n\n---\n\n*图：说明文字*";
  const markers = {
    clean: "border-left:4px solid",
    warm: "width:32px;height:3px",
    ink: "background:#EAF4EF",
    blue: "border-left:4px solid",
    bold: 'style="margin:2em 0 1em;"',
    serif: "color:#3B3228;text-align:center;",
  };
  for (const [id, marker] of Object.entries(markers)) {
    assert.equal(resolveTheme(themes, id).id, id);
    const { html } = render(markdown, { theme: id });
    assert.ok(html.includes("<strong"));
    assert.ok(html.includes("<blockquote"));
    assert.ok(html.includes("•"));
    assert.ok(html.includes("1."));
    assert.ok(html.includes("· · ·"));
    assert.ok(html.includes("font-size:13px"));
  }
});

test("未知主题报错并列出可用主题", () => {
  assert.throws(() => resolveTheme(themes, "nope"), /排版主题「nope」不存在.*serif（文艺宋体）/u);
  assert.equal(resolveTheme(themes, "serif").size, 16);
  assert.equal(resolveTheme(themes, "serif").lineHeight, 2);
});

test("引用块里的斜体保持原样，图注之外正常渲染斜体", () => {
  const { html } = render("# 标题\n\n> 这是*引用*里的斜体\n\n这是正文里的*斜体*。\n");
  assert.ok(html.includes("<em"));
  const quote = html.slice(html.indexOf("<blockquote"), html.indexOf("</blockquote>"));
  assert.ok(!quote.includes("<em"));
});

test("表格转成逐行文字并提示", () => {
  const { html, warnings } = render("# 标题\n\n| 项目 | 数值 |\n|---|---|\n| 甲 | 10 |\n");
  assert.ok(warnings.some((warning) => warning.includes("表格")));
  assert.ok(html.includes(" ｜ "));
  assert.ok(html.includes("甲"));
});

test("统计正文字数、图片数、链接数", () => {
  const withImage = workspace();
  gradientPng(join(withImage, "city.png"));
  const { stats } = render(fixture("article-clean.md"), { baseDir: withImage });
  assert.ok(stats.words > 1000);
  assert.equal(stats.images, 1);
  assert.equal(stats.links, 0);
  assert.ok(stats.bytes > 100);
});
