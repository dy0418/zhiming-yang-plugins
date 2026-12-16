#!/usr/bin/env node
// pipeline.mjs — 自动选题、创作方案与发布历史的命令行入口。在插件任意位置运行：
//   node skills/xhs-note/scripts/pipeline.mjs topics              聚合热点，给出候选
//   node skills/xhs-note/scripts/pipeline.mjs plan --title "选题"  按发布历史轮换，给出这一篇的创作方案
//   node skills/xhs-note/scripts/pipeline.mjs sources             列出榜单来源
//   node skills/xhs-note/scripts/pipeline.mjs log --list          看发布历史
// 退出码：0 正常；2 参数错误；3 所有来源都失败。

import { mkdirSync, writeFileSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import * as core from './lib/pipeline-core.mjs';
import * as planCore from './lib/plan-core.mjs';
import * as deckCore from './lib/deck-core.mjs';

const HELP = `用法：
  pipeline.mjs topics [--n 6] [--domains ai,smart-driving] [--sources baidu,zhihu]
                      [--extra 平台话题.json] [--history 发布历史.jsonl | --no-history]
                      [--out 输出目录] [--lexicon 词典.json] [--timeout 12000] [--json]
                      [--fixture-dir 离线样本目录] [--now 2026-12-14T10:00:00Z]
  pipeline.mjs plan --title "选题标题" [--kind news|howto|list|opinion|compare] [--seed 文本] [--pick 0]
                    [--history 发布历史.jsonl] [--out 输出目录] [--json]
  pipeline.mjs sources
  pipeline.mjs log --status published --title "标题" [--dir 笔记目录] [--url 链接] [--note 备注]
                   [--style 风格] [--cover 封面版式] [--recipe 体裁] [--file 历史.jsonl]
  pipeline.mjs log --list [--last 10] [--file 历史.jsonl]

topics 会把完整结果写成 输出目录/topics-<时间>.json 和同名 .md，并把候选表打印到屏幕。
plan 读最近几篇的 deck.json，避开它们用过的体裁、风格、封面、开头和标题钩子；方案写进 输出目录/plan.json。
--json 只输出 JSON。--domains 只看这几个领域（id 见 sources 与词典）。
--extra 接 {"name":"小红书创作话题","items":[{"title":"…","stat":"1.2亿浏览"}]} 这样的文件。
--fixture-dir 不联网，直接读 <目录>/<来源id>.txt（离线演练和测试用），此时“现在”取样本文件最新的修改时间。
--now 把“现在”固定成某个时间，用来得到可复现的结果。`;

function parse(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      n: { type: 'string' }, domains: { type: 'string' }, sources: { type: 'string' }, extra: { type: 'string' },
      history: { type: 'string' }, 'no-history': { type: 'boolean' }, out: { type: 'string' }, lexicon: { type: 'string' },
      timeout: { type: 'string' }, json: { type: 'boolean' }, 'fixture-dir': { type: 'string' }, now: { type: 'string' },
      file: { type: 'string' }, status: { type: 'string' }, title: { type: 'string' }, dir: { type: 'string' }, url: { type: 'string' },
      'note-id': { type: 'string' }, list: { type: 'boolean' }, last: { type: 'string' },
      kind: { type: 'string' }, seed: { type: 'string' }, pick: { type: 'string' }, note: { type: 'string' },
      style: { type: 'string' }, cover: { type: 'string' }, recipe: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0] || 'topics';
  if (!['topics', 'sources', 'log', 'plan'].includes(command)) throw new Error('不认识的命令：' + command);
  if (positionals.length > 1) throw new Error('多余的参数：' + positionals.slice(1).join(' '));
  if (values.help || values.h) { console.log(HELP); process.exit(0); }
  return { command, values };
}

const intOf = (s, name, fallback, min, max) => {
  if (s === undefined) return fallback;
  const n = Number(s);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(name + ' 要是 ' + min + ' 到 ' + max + ' 之间的整数');
  return n;
};

const listIds = (s, allowed, name) => {
  if (!s) return [];
  const ids = s.split(',').map((x) => x.trim()).filter(Boolean);
  for (const id of ids) if (!allowed.includes(id)) throw new Error(name + ' 里没有 ' + id + '，可选：' + allowed.join(', '));
  return ids;
};

/** 离线样本模式下，“现在”取样本文件最新的修改时间，这样样本里的资讯永远算新鲜的。 */
function fixtureNow(dir) {
  let newest = 0;
  for (const f of readdirSync(dir)) {
    const st = statSync(join(dir, f));
    if (st.isFile() && st.mtimeMs > newest) newest = st.mtimeMs;
  }
  return newest || Date.now();
}

async function topics(values) {
  const pl = values.lexicon ? core.loadLexicon(resolve(values.lexicon)) : core.loadLexicon();
  const n = intOf(values.n, '--n', 6, 3, 12);
  const timeoutMs = intOf(values.timeout, '--timeout', 12000, 1000, 60000);
  const domainIds = listIds(values.domains, pl.domains.map((d) => d.id), '--domains');
  const only = listIds(values.sources, core.SOURCE_DEFS.map((s) => s.id), '--sources');
  const extra = values.extra ? JSON.parse(readFileSync(resolve(values.extra), 'utf8')) : null;
  const historyFile = values.history ? resolve(values.history) : core.defaultLogPath();
  const history = values['no-history'] ? [] : core.historyTitles(core.readLog(historyFile));
  const fixtureDir = values['fixture-dir'] ? resolve(values['fixture-dir']) : undefined;
  let now = Date.now();
  if (fixtureDir) now = fixtureNow(fixtureDir);
  if (values.now) {
    now = Date.parse(values.now);
    if (!Number.isFinite(now)) throw new Error('--now 要是能识别的时间，例如 2026-12-14T10:00:00Z');
  }
  const results = await core.collectTopics({ pl, only, extra, timeoutMs, fixtureDir, now });
  const report = core.buildReport(results, pl, { n, domainIds, historyTitles: history, generatedAt: new Date(now) });
  const outDir = resolve(values.out || join(core.workspaceRoot(), 'xhs-notes', '_topics'));
  mkdirSync(outDir, { recursive: true });
  const base = join(outDir, 'topics-' + core.stamp(new Date(now)));
  writeFileSync(base + '.json', JSON.stringify({ ...report, historyFile: values['no-history'] ? null : historyFile }, null, 2) + '\n', 'utf8');
  writeFileSync(base + '.md', core.renderMarkdown(report, { top: n }) + '\n', 'utf8');
  if (values.json) console.log(JSON.stringify({ ...report, file: base + '.json' }));
  else {
    console.log(core.renderMarkdown(report, { top: n }));
    console.log('已保存：' + base + '.md');
  }
  if (!results.some((r) => r.ok)) {
    console.error('所有来源都失败了，请检查网络后重试。');
    process.exitCode = 3;
  }
}

function sources() {
  console.log('| id | 来源 | 类型 | 权重 | 天然覆盖 | 地址 |');
  console.log('|---|---|---|---|---|---|');
  for (const s of core.SOURCE_DEFS) {
    console.log('| ' + [s.id, s.name, s.kind === 'rank' ? '热度榜' : '最新资讯', s.weight, s.hints.join('、') || '-', typeof s.url === 'function' ? s.url() : s.url].join(' | ') + ' |');
  }
}

/** 读笔记目录里的 deck.json；没有或坏了返回 null，不让一条坏记录拖垮轮换。 */
function readDeck(dir) {
  try {
    const deck = JSON.parse(readFileSync(join(dir, 'deck.json'), 'utf8'));
    return deck && typeof deck === 'object' && Array.isArray(deck.pages) ? deck : null;
  } catch {
    return null;
  }
}

/** 本地时间，形如 2026-12-15 01:09。历史里存的是 UTC，直接截字符串会差 8 小时。 */
function localTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso == null ? '' : iso);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function plan(values) {
  if (!values.title || !values.title.trim()) throw new Error('plan 需要 --title，也就是选题的标题');
  const pick = intOf(values.pick, '--pick', 0, 0, 20);
  const historyFile = resolve(values.history || core.defaultLogPath());
  const layouts = deckCore.loadLayouts();
  const rules = deckCore.loadRules();
  const history = planCore.signaturesFromLog(core.readLog(historyFile), readDeck, layouts, rules);
  const made = planCore.makePlan({
    title: values.title, kind: values.kind, rules, history, pick,
    recipes: planCore.loadRecipes(), seed: values.seed,
  });
  const outDir = resolve(values.out || join(core.workspaceRoot(), 'xhs-notes', '_topics'));
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, 'plan.json');
  writeFileSync(file, JSON.stringify({ ...made, historyFile }, null, 2) + '\n', 'utf8');
  if (values.json) console.log(JSON.stringify({ ...made, file, history }));
  else {
    console.log(planCore.renderPlanMarkdown(made, rules));
    console.log('已保存：' + file);
    if (!history.length) console.log('（发布历史是空的，这是第一篇，没有要避开的）');
  }
}

function log(values) {
  const file = values.file ? resolve(values.file) : core.defaultLogPath();
  if (values.list) {
    const last = intOf(values.last, '--last', 10, 1, 1000);
    const rows = core.readLog(file).slice(-last);
    if (!rows.length) { console.log('还没有记录：' + file); return; }
    console.log('| 时间 | 状态 | 标题 | 风格 / 封面 / 体裁 | 链接 |');
    console.log('|---|---|---|---|---|');
    for (const r of rows) {
      const look = [r.style, r.cover, r.recipe].filter(Boolean).join(' / ');
      console.log('| ' + [localTime(r.time), r.status, String(r.title || '').replace(/\|/g, '／'), look || '—', r.url || ''].join(' | ') + ' |');
    }
    return;
  }
  if (!values.status || !values.title) throw new Error('log 需要 --status 和 --title，看 --help');
  const extra = {};
  for (const key of ['note', 'style', 'cover', 'recipe', 'end']) if (values[key]) extra[key] = values[key];
  if (values.dir) {
    extra.dir = resolve(values.dir);
    const deck = readDeck(extra.dir);
    if (deck) {                                     // 记下这一篇长什么样，下次 plan 才避得开
      const sig = deckCore.deckSignature(deck, deckCore.loadLayouts(), deckCore.loadRules());
      for (const key of ['style', 'cover', 'end']) if (!extra[key] && sig[key === 'end' ? 'endLayout' : key]) extra[key] = sig[key === 'end' ? 'endLayout' : key];
      if (!extra.recipe && sig.recipe) extra.recipe = sig.recipe;
    }
  }
  const entry = core.appendLog(file, {
    status: values.status, title: values.title, ...extra,
    ...(values.url ? { url: values.url } : {}),
    ...(values['note-id'] ? { noteId: values['note-id'] } : {}),
  });
  console.log('已记录：' + JSON.stringify(entry));
}

try {
  const { command, values } = parse(process.argv.slice(2));
  if (command === 'topics') await topics(values);
  else if (command === 'plan') plan(values);
  else if (command === 'sources') sources();
  else log(values);
} catch (e) {
  console.error('出错：' + (e && e.message ? e.message : e));
  console.error(HELP);
  process.exitCode = 2;
}
