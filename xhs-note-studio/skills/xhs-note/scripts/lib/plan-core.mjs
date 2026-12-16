// plan-core.mjs — 创作方案：按发布历史轮换体裁、风格、封面、内页骨架和写法，上一篇用过的这次不再用。
// 纯函数，不碰网络，不读环境。pipeline.mjs plan 调用它。

import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { deckSignature } from './deck-core.mjs';

const ASSETS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets');
export const DEFAULT_RECIPES = join(ASSETS, 'recipes.json');
export const KINDS = ['news', 'howto', 'list', 'opinion', 'compare'];
/** 轮换时回看最近几篇：这几篇用过的体裁、风格、封面都避开。 */
export const LOOKBACK = 3;

export const loadRecipes = (path = DEFAULT_RECIPES) => JSON.parse(readFileSync(path, 'utf8'));

/** 从选题标题猜类型：猜不出按 news（热点流水线里绝大多数是新消息）。 */
export function inferKind(title) {
  const s = String(title == null ? '' : title);
  if (/(怎么|如何|教程|配置|安装|用法|步骤|上手|怎么做|怎样)/.test(s)) return 'howto';
  if (/(对比|区别|差别|差异|相比|比一比|测评|哪个好|哪个更|vs|VS|还是)/.test(s)) return 'compare';
  if (/(清单|合集|盘点|推荐|避坑|有哪些)/.test(s)) return 'list';
  if (/(怎么看|为什么|我的看法|别再|误区|其实|根本)/.test(s)) return 'opinion';
  return 'news';
}

/** 字符串 → 32 位整数（FNV-1a 变体），给随机数当种子。 */
export function hashText(text) {
  let h = 2166136261 >>> 0;
  for (const ch of String(text)) {
    const c = ch.codePointAt(0);
    h ^= c + (c << 8);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32：同一个种子得到同一串数，所以同一天同一个选题重跑 plan 结果不变。 */
export function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 从 list 里去掉 used 里出现过的，去光了就是空数组。used 里是 key 的值，key 把 list 的元素换成同一个值来比。 */
const without = (list, used, key = (x) => x) => {
  const bad = new Set(used.filter((x) => x != null && x !== false));
  return list.filter((x) => !bad.has(key(x)));
};
/** 同 without，但去光了就原样返回：宁可重复，也不至于没得选。 */
const away = (list, used, key = (x) => x) => {
  const rest = without(list, used, key);
  return rest.length ? rest : list.slice();
};

/**
 * 生成方案。history 是最近几篇的特征（deckSignature 的结果，旧的在前），只要最近 LOOKBACK 篇。
 * 同样的参数一定得到同样的方案；想换一个就调 pick。
 */
export function makePlan({ title, kind, recipes, rules, history = [], seed, pick = 0, generatedAt = new Date() } = {}) {
  const name = String(title == null ? '' : title).trim();
  if (!name) throw new Error('plan 需要选题标题（--title）');
  const book = recipes || loadRecipes();
  const k = KINDS.includes(kind) ? kind : inferKind(name);
  const recent = (Array.isArray(history) ? history : []).filter((h) => h && typeof h === 'object').slice(-LOOKBACK).reverse();
  const prev = recent[0] || null;
  const last2 = recent.slice(0, 2);
  const seedText = String(seed == null || seed === '' ? dayStamp(generatedAt) : seed);
  const rng = makeRng(hashText(seedText + '|' + k + '|' + pick + '|' + name));
  const choose = (list) => list[Math.floor(rng() * list.length)];

  const byKind = book.recipes.filter((r) => Array.isArray(r.kinds) && r.kinds.includes(k));
  if (!byKind.length) throw new Error('体裁库里没有适合 ' + k + ' 的体裁');
  const recentStyles = last2.map((h) => h.style).filter(Boolean);
  const recentCovers = last2.map((h) => h.cover).filter(Boolean);
  const recentEnds = prev && prev.endLayout ? [prev.endLayout] : [];
  // 挑体裁时就要保证它拿得出最近没用过的风格、封面和结尾：只有一种可选的体裁，用过了就先放一放
  const unusedRecipes = away(byKind, recent.map((h) => h.recipe), (r) => r.id);
  const canRotate = unusedRecipes.filter((r) => without(r.looks, recentStyles).length && without(r.covers, recentCovers).length && without(r.end, recentEnds).length);
  const recipe = choose(canRotate.length ? canRotate : unusedRecipes);
  const style = choose(away(recipe.looks, last2.map((h) => h.style)));
  const cover = choose(away(recipe.covers, last2.map((h) => h.cover)));

  const low = Math.min(recipe.innerCount[0], recipe.inner.length);
  const high = Math.min(recipe.innerCount[1], recipe.inner.length);
  const span = [];
  for (let n = low; n <= high; n++) span.push(n);
  const count = choose(away(span, prev ? [prev.inner.length] : []));
  const inner = [];
  for (let i = 0; i < count; i++) {
    const slot = recipe.inner[i % recipe.inner.length];
    inner.push(choose(away(slot, [inner[i - 1], prev ? prev.inner[i] : null])));
  }

  const hookPool = away(recipe.hooks, prev ? prev.titleHooks : []);
  const hooks = [];
  for (let i = 0; i < Math.min(3, hookPool.length); i++) hooks.push(choose(away(hookPool, hooks)));

  return {
    version: 1,
    title: name,
    kind: k,
    recipe: recipe.id,
    recipeName: recipe.name,
    style,
    styleOverride: style === 'poster'
      ? choose(away(book.posterSwatches, prev && prev.swatch ? [prev.swatch] : []))
      : null,
    cover,
    inner,
    count,
    pages: count + 2,
    end: choose(away(recipe.end, prev ? [prev.endLayout] : [])),
    opening: choose(away(recipe.openings, prev ? [prev.opening] : [])),
    ending: choose(recipe.endings),
    hooks,
    stickers: ['cream', 'journal'].includes(style),
    voice: recipe.voice,
    tips: recipe.tips,
    roles: inner.map((_, i) => recipe.roles[i % recipe.roles.length]),
    seed: seedText + '-' + pick,
    previous: prev ? {
      title: prev.title, recipe: prev.recipe, style: prev.style, cover: prev.cover, inner: prev.inner,
      pages: prev.pages, endLayout: prev.endLayout, opening: prev.opening, titleHooks: prev.titleHooks, swatch: prev.swatch,
    } : null,
    generatedAt: generatedAt.toISOString(),
  };
}

function dayStamp(d) {
  try {
    return new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  } catch {
    return 'seed';
  }
}

/**
 * 发布历史 → 最近几篇的特征。记了笔记目录的条目去读那份 deck.json（旧版插件记的条目只有目录），
 * 没有目录但有 style / cover 字段的，用字段拼一个够轮换用的特征。readDeck 由调用方提供，方便测试。
 */
export function signaturesFromLog(log, readDeck, layouts, rules) {
  const out = [];
  for (const entry of Array.isArray(log) ? log : []) {
    if (!entry || typeof entry !== 'object') continue;
    const deck = entry.dir ? readDeck(entry.dir) : null;
    // 只有 pages 非空的 deck 才算读到了；结构不对的退到用记录里的字段
    if (deck && typeof deck === 'object' && Array.isArray(deck.pages) && deck.pages.length) {
      // 这里不兜异常：读文件的错 readDeck 已经处理了，走到这儿再抛就是程序错，应该直接报出来。
      const sig = deckSignature(deck, layouts, rules);
      out.push({ ...sig, recipe: entry.recipe || sig.recipe, status: entry.status, time: entry.time, dir: entry.dir });
      continue;
    }
    if (entry.style || entry.cover || entry.recipe) {
      out.push({
        title: entry.title, style: entry.style || null, swatch: null, recipe: entry.recipe || null, cover: entry.cover || null,
        inner: [], pages: null, endLayout: entry.end || null, opening: null, titleHooks: [], status: entry.status, time: entry.time, partial: true,
      });
    }
  }
  return out;
}

const STYLE_NAMES = {
  cream: '奶油风', minimal: '极简留白', knowledge: '干货卡', editorial: '杂志编辑', retro: '复古胶片', journal: '手账贴纸',
  morandi: '莫兰迪', cyber: '赛博潮酷', guofeng: '新中式', noir: '黑金质感', clean: '清爽白底', poster: '大字报',
  notes: '备忘录', memo: '手写便签', paper: '横线手账', news: '报纸头条', doodle: '手绘批注',
};
const COVER_NAMES = {
  'big-title': '大标题', photo: '整图照片', split: '上图下文', grid: '拼图', poster: '大字报', number: '大数字',
  headline: '报纸头条', 'split-title': '上下对比', sticky: '便利贴', note: '备忘录', chat: '对话',
};
const LAYOUT_NAMES = {
  points: '要点', cards: '卡片', steps: '步骤', compare: '左右对比', quote: '金句', 'photo-text': '图文', text: '长文',
  table: '表格', stats: '大数字', checklist: '打勾清单', clip: '网页摘录', timeline: '时间线', callout: '大字提醒',
  note: '备忘录', chat: '对话', end: '按钮结尾', 'end-note': '手写字条结尾',
};

export const layoutName = (id) => LAYOUT_NAMES[id] || COVER_NAMES[id] || id || '';
export const styleName = (id) => STYLE_NAMES[id] || id || '';

/** 方案的 Markdown：一张对照表加写作提示，直接贴给写 deck 的人看。 */
export function renderPlanMarkdown(plan, rules) {
  const hooks = (rules && rules.hooks) || {};
  const prev = plan.previous;
  const row = (label, now, before) => '| ' + label + ' | ' + now + ' | ' + (before == null ? '—' : before) + ' |';
  const lines = [];
  lines.push('## 创作方案：' + plan.title);
  lines.push('');
  lines.push('选题类型：' + plan.kind + '（' + { news: '新消息', howto: '教程', list: '清单', opinion: '观点', compare: '对比' }[plan.kind] + '）' + '　种子：' + plan.seed);
  lines.push('');
  lines.push('| 项 | 这一篇 | 上一篇用过的（已避开） |');
  lines.push('|---|---|---|');
  lines.push(row('体裁', plan.recipeName + '（' + plan.recipe + '）', prev && prev.recipe ? prev.recipe : prev ? '（旧版，未记录）' : null));
  lines.push(row('风格', styleName(plan.style) + (plan.styleOverride ? '，底色 ' + plan.styleOverride : ''), prev ? styleName(prev.style) : null));
  lines.push(row('封面', layoutName(plan.cover), prev ? layoutName(prev.cover) : null));
  lines.push(row('内页', plan.inner.map(layoutName).join(' → '), prev ? prev.inner.map(layoutName).join(' → ') : null));
  lines.push(row('页数', plan.pages + '（封面 + ' + plan.count + ' 内页 + 结尾）', prev ? String(prev.pages) : null));
  lines.push(row('结尾', layoutName(plan.end), prev ? layoutName(prev.endLayout) : null));
  lines.push(row('开头', plan.opening, prev ? prev.opening : null));
  lines.push(row('结尾互动', plan.ending, null));
  lines.push(row('标题钩子', plan.hooks.map((h) => hooks[h] ? hooks[h].name : h).join(' + '), prev && prev.titleHooks.length ? prev.titleHooks.map((h) => hooks[h] ? hooks[h].name : h).join(' + ') : null));
  lines.push('');
  lines.push('### 每一页写什么');
  plan.inner.forEach((layout, i) => lines.push('- 内页 ' + (i + 1) + '（' + layoutName(layout) + '）：' + plan.roles[i]));
  lines.push('');
  lines.push('### 语气和要点');
  lines.push('- ' + plan.voice);
  lines.push('- ' + plan.tips);
  lines.push(plan.stickers ? '- 这套风格可以放 emoji 贴纸，最多 2 个' : '- 封面不放 emoji 贴纸，不放「一次讲清」这类胶囊标签');
  lines.push('');
  lines.push('### 标题怎么起');
  plan.hooks.forEach((h) => lines.push('- ' + (hooks[h] ? hooks[h].name + '：' + hooks[h].tip : h)));
  lines.push('');
  lines.push('把这份方案存成笔记目录里的 plan.json，lint 会照它核对。');
  return lines.join('\n');
}
