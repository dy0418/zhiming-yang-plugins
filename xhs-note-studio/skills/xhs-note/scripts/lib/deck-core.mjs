// deck-core.mjs — 读 deck.json 的通用小工具：风格、标题行、页面类型、一篇笔记的「特征」。
// plan 用它认出上一篇长什么样，lint 用它比较两篇像不像。纯函数，不碰网络，不读环境。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSETS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets');
export const DEFAULT_LAYOUTS = join(ASSETS, 'layouts.json');
export const DEFAULT_RULES = join(ASSETS, 'lint-rules.json');
export const DEFAULT_STYLES = join(ASSETS, 'styles.json');

const arr = (v) => (v == null || v === '' ? [] : Array.isArray(v) ? v : [v]);

export const loadLayouts = (path = DEFAULT_LAYOUTS) => JSON.parse(readFileSync(path, 'utf8'));
export const loadRules = (path = DEFAULT_RULES) => JSON.parse(readFileSync(path, 'utf8'));
export const loadStyles = (path = DEFAULT_STYLES) => JSON.parse(readFileSync(path, 'utf8'));

/** 某套内置风格的定义（styles.json 里的一项），找不到返回 null。 */
export function styleDef(styles, id) {
  const list = styles && Array.isArray(styles.styles) ? styles.styles : [];
  return list.find((s) => s && s.id === id) || null;
}

/** meta.style 是风格 id 或 { base, …覆盖项 }；返回基础风格的 id，不写按 cream。 */
export function styleIdOf(deck) {
  const s = deck && deck.meta && deck.meta.style;
  if (typeof s === 'string' && s.trim()) return s.trim();
  if (s && typeof s === 'object') return typeof s.base === 'string' && s.base.trim() ? s.base.trim() : 'cream';
  return 'cream';
}

/** 覆盖项里改了底色就记下来（大字报常换底色），否则是 null。 */
export function swatchOf(deck) {
  const s = deck && deck.meta && deck.meta.style;
  const bg = s && typeof s === 'object' && s.palette && s.palette.bg;
  return typeof bg === 'string' && /^#[0-9a-f]{6}$/i.test(bg) ? bg.toLowerCase() : null;
}

/** 标题行：和渲染器 card.js 的 titleSpecs 同一个规则。返回 [{ t, mark }]。 */
export function titleLines(v) {
  const out = [];
  arr(v).forEach((item) => {
    if (item && typeof item === 'object') {
      const t = String(item.t != null ? item.t : item.text == null ? '' : item.text).trim();
      if (t) out.push({ t, mark: !(item.mark === undefined || item.mark === false || item.mark === 'none') });
    } else {
      String(item == null ? '' : item).split('\n').forEach((s) => { s = s.trim(); if (s) out.push({ t: s, mark: false }); });
    }
  });
  return out;
}

/** 既能在封面用、也能在内页用的版式：这种页面必须写 type，不写就不知道算哪类。 */
export function sharedLayouts(layouts) {
  return layouts.cover.filter((l) => layouts.content.includes(l) || layouts.end.includes(l)).concat(layouts.content.filter((l) => layouts.end.includes(l)));
}

/** 这一页是封面、内页还是结尾。写了 type 就按 type；没写时，版式只属于一类才算得出来，两可的返回 null。 */
export function pageKind(page, layouts) {
  const t = page && page.type, l = page && page.layout;
  if (t && layouts[t]) return t;
  const hits = ['cover', 'content', 'end'].filter((k) => layouts[k].includes(l));
  return hits.length === 1 ? hits[0] : null;
}

/** 正文按空行分段，去掉空段。 */
export function paragraphsOf(body) {
  return String(body == null ? '' : body).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
}

/** 第一句话是哪种开头：日期加「某公司发布了」是新闻导语，正是最像机器写的那种。 */
export function classifyOpening(line) {
  const s = String(line == null ? '' : line).trim();
  if (!s) return 'none';
  const head = s.slice(0, 36);
  // 时间词后面紧跟的是「刷到、看到、点开」这类动作，是在讲一个场景，不算新闻导语
  const sceneVerb = /^(我|上周|昨天|昨晚|今早|早上|刚才|下午|今天|前两天|那天|朋友|同事|群友|室友)\S{0,6}(刷到|看到|收到|点开|翻到|打开|点进|试了|用了|问到|遇到|碰)|^(刷到|看到|收到|点开|翻到|打开)/.test(s);
  if (!sceneVerb && /^\d{4}\s*年|^\d{1,2}\s*月\s*\d{1,2}\s*日|^(今天|昨天|今晚|昨晚|今早|凌晨|刚刚|日前|今日)/.test(s) && /(发布|宣布|上线|推出|更新|公测|开售|升级|开放|首发|官宣|开测)/.test(head)) return 'date-lead';
  if (/[？?]\s*$/.test(s)) return 'question';
  if (/^\d/.test(s)) return 'number';
  if (/^(我|上周|昨天|昨晚|今早|早上|刚才|下午|前两天|那天|朋友|同事|群友|室友|刷到|看到|收到|点开)/.test(s)) return 'scene';
  if (/^(说结论|结论|先说|一句话|简单说|直接说|其实|说白了|真的|别|讲真|说实话)/.test(s)) return 'conclusion';
  return 'other';
}

/** 标题用了哪几类钩子（lint-rules.json 的 hooks）。 */
export function titleHooks(title, rules) {
  const s = String(title == null ? '' : title);
  const hooks = (rules && rules.hooks) || {};
  return Object.keys(hooks).filter((id) => new RegExp(hooks[id].test, 'u').test(s));
}

export function isClickbait(title, rules) {
  const cb = rules && rules.clickbait;
  return !!(cb && cb.test && new RegExp(cb.test, 'u').test(String(title == null ? '' : title)));
}

/** 一篇笔记的特征：plan 拿它当「上一篇用过的」，lint 拿它比像不像。 */
export function deckSignature(deck, layouts = loadLayouts(), rules = loadRules()) {
  const meta = (deck && deck.meta) || {};
  const copy = (deck && deck.copy) || {};
  const pages = Array.isArray(deck && deck.pages) ? deck.pages : [];
  const typed = pages.map((p) => ({ p, k: pageKind(p, layouts) }));
  const cover = (typed.find(({ p, k }) => k === 'cover' && !p.alt) || {}).p || {};
  const content = typed.filter(({ k }) => k === 'content').map(({ p }) => p);
  const end = (typed.find(({ k }) => k === 'end') || {}).p || {};
  const lines = titleLines(cover.title);
  const body = String(copy.body == null ? '' : copy.body);
  const paras = paragraphsOf(body);
  const title = Array.isArray(copy.titles) && copy.titles.length ? copy.titles[0] : copy.title == null ? '' : copy.title;
  return {
    title: String(title),
    style: styleIdOf(deck),
    swatch: swatchOf(deck),
    recipe: typeof meta.recipe === 'string' && meta.recipe ? meta.recipe : null,
    cover: cover.layout || 'big-title',
    coverLines: lines.length,
    markAt: lines.findIndex((l) => l.mark),
    hasKicker: !!(cover.kicker && String(cover.kicker).trim()),
    hasTagPills: Array.isArray(cover.tags) && cover.tags.length > 0,
    inner: content.map((p) => p.layout || 'points'),
    innerCounts: content.map(pageItemCount),
    pages: typed.filter(({ p }) => !p.alt).length,
    endLayout: end.layout || 'end',
    endTitle: titleLines(end.title).map((l) => l.t).join(''),
    endText: String(end.text == null ? '' : end.text).trim(),
    opening: classifyOpening(paras[0]),
    firstLine: String(paras[0] == null ? '' : paras[0]).replace(/\n/g, ' '),
    titleHooks: titleHooks(title, rules),
    seed: meta.seed == null ? null : String(meta.seed),
  };
}

function pageItemCount(page) {
  const p = page || {};
  if (Array.isArray(p.items)) return p.items.length;
  if (Array.isArray(p.lines)) return p.lines.length;
  if (Array.isArray(p.paragraphs)) return p.paragraphs.length;
  if (p.chat && Array.isArray(p.chat.lines)) return p.chat.lines.length;
  if (p.table && Array.isArray(p.table.rows)) return p.table.rows.length;
  if (p.compare && p.compare.left && Array.isArray(p.compare.left.items)) return p.compare.left.items.length;
  return 0;
}

/** 取出 deck 里的一段里的所有文字（递归），给检查脚本找词用。 */
export function allText(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(allText);
  if (value && typeof value === 'object') return Object.values(value).flatMap(allText);
  return [];
}

/** 页面里读者能看到的文字，不含图片地址和风格覆盖项。 */
export function pageText(page) {
  const p = page || {};
  const clean = {};
  for (const [k, v] of Object.entries(p)) if (!['image', 'images', 'style', 'alt', 'name', 'type', 'layout', 'seed'].includes(k)) clean[k] = v;
  return allText(clean);
}
