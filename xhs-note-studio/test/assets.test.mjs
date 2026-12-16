// 资源文件之间的对账：样式表、渲染脚本、风格库、版式清单。在插件目录下运行：
//   node --test "test/*.test.mjs"
// 2026-12-15 出过一次事：新加的“大数字”版式用了 .st 这个类名，而“步骤”版式早就在用它，
// 后写的样式把步骤版式的栅格覆盖了，所有风格的步骤页都坏了，而当时的测试没有一处会发现。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ASSETS = fileURLToPath(new URL("../skills/xhs-note/assets/", import.meta.url));
const SCRIPTS = fileURLToPath(new URL("../skills/xhs-note/scripts/", import.meta.url));
const read = (dir, name) => readFileSync(join(dir, name), "utf8");
const layouts = JSON.parse(read(ASSETS, "layouts.json"));
const styles = JSON.parse(read(ASSETS, "styles.json"));

/** 把 CSS 拆成一条条规则：[{ selectors, decls: { 属性: 值 } }]。这份样式表里没有嵌套的 @ 规则。 */
function parseCss(css) {
  const rules = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) {
    const decls = {};
    for (const d of m[2].split(";")) {
      const at = d.indexOf(":");
      if (at > 0) decls[d.slice(0, at).trim()] = d.slice(at + 1).trim().replace(/\s+/g, " ");
    }
    rules.push({ selectors: m[1].split(",").map((s) => s.trim()).filter(Boolean), decls });
  }
  return rules;
}

test("样式表：同一个类名不能被两条规则定义成不同的布局", () => {
  const rules = parseCss(read(ASSETS, "card.css"));
  assert.ok(rules.length > 80, "规则应该拆得出来，实际 " + rules.length);
  const LAYOUT_PROPS = ["display", "grid-template-columns", "grid-template-rows", "position", "flex-direction", "float"];
  const seen = new Map();                                           // 类名 → 属性 → Set(值)
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      const hit = /^\.([A-Za-z0-9_-]+)$/.exec(sel);                  // 只看只含一个类名的选择器
      if (!hit) continue;
      const bag = seen.get(hit[1]) || {};
      for (const prop of LAYOUT_PROPS) {
        if (!(prop in rule.decls)) continue;
        (bag[prop] = bag[prop] || new Set()).add(rule.decls[prop]);
      }
      seen.set(hit[1], bag);
    }
  }
  const clashes = [];
  for (const [cls, bag] of seen) for (const [prop, values] of Object.entries(bag)) {
    if (values.size > 1) clashes.push("." + cls + " 的 " + prop + " 有 " + values.size + " 种定义：" + [...values].join(" / "));
  }
  assert.deepEqual(clashes, [], "同一个类名被定义成了不同的布局，后写的会悄悄覆盖先写的");
  // 曾经出事的那个类名：步骤版式的行
  const stepRow = seen.get("st");
  assert.ok(stepRow && stepRow["grid-template-columns"], "步骤版式的行还该叫 .st，并带着自己的栅格");
  assert.deepEqual([...stepRow["grid-template-columns"]], ["8.6rem 1fr"]);
});

test("每种版式在渲染脚本里生成的容器，样式表里都有对应的规则（类名改了名不会悄悄丢样式）", () => {
  const css = read(ASSETS, "card.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const js = read(ASSETS, "card.js");
  // 版式 → 渲染脚本为它生成的、必须带样式的类名
  const CONTAINERS = {
    poster: ["po-main", "po-badge"], number: ["nu-label", "nu-line"], headline: ["hd-mast", "hd-stamp"], "split-title": ["sp-half", "sp-vs"],
    sticky: ["sk-main", "sk-item", "sk-side"], note: ["nt-bar", "nt-line", "nt-tools"], chat: ["ch-bar", "ch-body", "bubble"],
    "big-title": ["title", "subtitle"], photo: ["scrim"], split: ["media-wrap"], grid: ["collage"],
    points: ["pts", "pt", "pt-d"], cards: ["cards", "cx", "cx-d"], steps: ["st", "st-d"], compare: ["cmp-h", "cmp-c"], quote: ["q-text", "q-by"],
    "photo-text": ["media-wrap"], text: ["text", "text-lead"], table: ["tb", "tb-h", "tb-c"], stats: ["stats", "stat", "stat-val"],
    clip: ["clip", "cl-bar", "cl-line"], timeline: ["tl", "tl-item"], callout: ["co-text", "co-line"],
    checklist: ["ck", "ck-box"],
  };
  for (const [layout, classes] of Object.entries(CONTAINERS)) {
    for (const cls of classes) {
      // 脚本里以字符串字面量的形式出现这个类名（有的后面还拼了修饰类，如 'sk-item' + ' done'，或写在同一个串里，如 'sp-half a'）
      const created = new RegExp("(?:['\"]|\\s)" + cls + "(?:['\"]|\\s)").test(js);
      assert.ok(created, "card.js 生成 " + layout + " 版式时没有创建 ." + cls);
      assert.ok(css.includes("." + cls + " {") || new RegExp("\\." + cls + "[\\s,:.{]").test(css), "样式表里没有 ." + cls + " 的规则（" + layout + " 版式）");
    }
  }
});

test("版式清单、渲染脚本的回退清单、渲染脚本认得的版式，三处一致", () => {
  const py = read(SCRIPTS, "render.py");
  const fallback = py.slice(py.indexOf("fallback = {"), py.indexOf("LAYOUTS, SPARSE_LAYOUTS = load_layouts()"));
  for (const key of ["cover", "content", "end", "sparse"]) {
    const m = new RegExp('"' + key + '": \\[([^\\]]*)\\]').exec(fallback);
    assert.ok(m, "render.py 的回退清单里没有 " + key);
    const names = [...m[1].matchAll(/"([a-z-]+)"/g)].map((x) => x[1]).sort();
    assert.deepEqual(names, [...layouts[key]].sort(), "render.py 的回退清单和 layouts.json 的 " + key + " 不一致");
  }
  const js = read(ASSETS, "card.js");
  const defaults = { cover: ["big-title"], content: ["points", "text"], end: ["end"] };
  for (const key of ["cover", "content", "end"]) {
    for (const name of layouts[key]) {
      if (defaults[key].includes(name)) continue;                      // 这几个是分支里兜底的默认
      assert.ok(js.includes("'" + name + "'") || js.includes('"' + name + '"'), "card.js 里没有处理版式 " + name + "（" + key + "）");
    }
  }
  for (const name of layouts.cover) assert.ok(!layouts.end.includes(name), "结尾版式和封面版式重名：" + name);
});

test("风格库：每套风格的取值都在允许的范围内，颜色都是六位十六进制", () => {
  const ALLOWED = {
    bg: ["solid", "gradient", "blobs", "paper", "dots", "grid", "lines", "stripes", "checker", "rays"],
    titleEffect: ["marker", "box", "accent", "shadow", "stroke", "underline", "brush", "none"],
    kicker: ["pill", "tag", "underline", "stamp", "bracket", "rule", "none"],
    head: ["plain", "rule", "band", "box", "mark", "side", "underline"],
    badge: ["circle", "square", "round", "outline", "big", "hand", "none"],
    card: ["soft", "flat", "outline", "hard", "paper", "sketch", "none"],
    frame: ["none", "thin", "thick", "double"],
    align: ["center", "left"],
    scrim: ["dark", "light"],
    photoFrame: ["rounded", "square", "border", "polaroid"],
    family: ["sans", "serif", "kai", "round", "hei", "fangsong", "hand", "display"],
    latin: ["impact", "sans", "serif", "mono", "display"],
    deco: ["blob", "ring", "sparkle", "star", "tape", "cross", "dots", "scribble"],
  };
  const PALETTE_KEYS = ["bg", "bg2", "ink", "ink2", "accent", "accent2", "onAccent", "card", "line", "mark"];
  const ids = new Set();
  // 渲染时每套风格是叠在默认值上的，这里按同样的方式合并后再查
  for (const s of [styles.defaults, ...styles.styles.map((x) => ({ ...styles.defaults, ...x, font: { ...styles.defaults.font, ...x.font }, palette: { ...styles.defaults.palette, ...x.palette } }))]) {
    const where = s.id || "defaults";
    if (s.id) { assert.ok(!ids.has(s.id), "风格 id 重复：" + s.id); ids.add(s.id); }
    for (const key of PALETTE_KEYS) assert.match(s.palette[key] || "", /^#[0-9a-f]{6}$/i, where + " 的 palette." + key + " 不是六位十六进制颜色");
    for (const key of ["bg", "titleEffect", "kicker", "head", "badge", "card", "frame", "align", "scrim", "photoFrame"]) {
      assert.ok(ALLOWED[key].includes(s[key]), where + " 的 " + key + " 取值 " + s[key] + " 不在允许范围内");
    }
    for (const key of ["title", "body"]) assert.ok(ALLOWED.family.includes(s.font[key]), where + " 的 font." + key + " 取值 " + s.font[key] + " 不在允许范围内");
    assert.ok(ALLOWED.latin.includes(s.font.latin), where + " 的 font.latin 不在允许范围内");
    for (const [key, weight] of [["titleWeight", s.font.titleWeight], ["bodyWeight", s.font.bodyWeight]]) {
      assert.ok(Number.isInteger(weight) && weight >= 100 && weight <= 900, where + " 的 font." + key + " 不是字重");
    }
    for (const d of s.deco) assert.ok(ALLOWED.deco.includes(d), where + " 的装饰 " + d + " 不认识");
    assert.ok(Array.isArray(s.stickers) && s.stickers.length <= 3, where + " 的贴纸最多 3 个");
  }
  assert.equal(styles.styles.length, 17);
  for (const must of ["clean", "poster", "notes", "memo", "paper", "news", "doodle", "cyber", "cream"]) assert.ok(ids.has(must), "缺风格 " + must);
});

test("风格库：用了手写体或展示体的风格，渲染器的缺字体提醒里都有对应的字体", () => {
  const py = read(SCRIPTS, "render.py");
  const m = /OPTIONAL_FONT_FAMILIES = (\{[^}]+\})/.exec(py);
  assert.ok(m, "render.py 里找不到 OPTIONAL_FONT_FAMILIES");
  const known = [...m[1].matchAll(/"([a-z]+)":\s*"([a-z]+)"/g)].map((x) => x[1]);
  const css = read(ASSETS, "card.css");
  for (const s of styles.styles) {
    for (const fam of [s.font.title, s.font.body]) {
      if (["hand", "kai", "display"].includes(fam)) assert.ok(known.includes(fam), "字体族 " + fam + " 被 " + s.id + " 用到，渲染器却不会提醒装字体");
    }
    for (const fam of [s.font.title, s.font.body, s.font.latin]) {
      assert.ok(css.includes('[data-ft="' + fam + '"]') || css.includes('[data-fb="' + fam + '"]') || css.includes('[data-fl="' + fam + '"]'), "样式表里没有字体族 " + fam + " 的定义（" + s.id + " 用到了它）");
    }
  }
  // 这三款可选字体在样式表里都有回退链：没装字体时退到系统的楷体、黑体，不会渲染失败
  assert.ok(css.includes('--hand:"XHS Hand","XHS WenKai"') && css.includes('--kai:"XHS WenKai"') && css.includes('--disp:"XHS Display"'));
});
