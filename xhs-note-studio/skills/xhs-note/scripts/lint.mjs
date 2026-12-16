#!/usr/bin/env node
// lint.mjs — 写完 deck.json 跑一遍：合规、AI 味、同质化、标题钩子，不通过就改到通过。
// 在插件任意位置运行：
//   node skills/xhs-note/scripts/lint.mjs <deck.json> [--plan plan.json] [--history 发布历史.jsonl | --no-history] [--json]
// 不给 --plan 时自动读 deck.json 旁边的 plan.json；不给 --history 时读工作区的发布历史，拿之前几篇来比像不像。
// 退出码：0 通过；1 不通过（有必须改的项，或得分低于 75）；2 参数错误。

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import * as core from './lib/pipeline-core.mjs';
import * as deckCore from './lib/deck-core.mjs';
import * as planCore from './lib/plan-core.mjs';
import { lintDeck, renderLintMarkdown, PASS_SCORE } from './lib/lint-core.mjs';

const HELP = `用法：
  lint.mjs <deck.json> [--plan plan.json] [--history 发布历史.jsonl | --no-history] [--json]

检查四组：合规（广告法和平台常挑的词）、AI 味（套话、emoji 小标题、新闻导语开头、段落太整齐）、
同质化（和之前几篇比风格、封面、内页骨架、结尾、标题）、标题钩子（钩子够不够、标题承诺的数字有没有兑现）。
通过 = 没有必须改的项，且得分不低于 ${PASS_SCORE}。退出码：0 通过；1 不通过；2 参数错误。`;

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { plan: { type: 'string' }, 'no-plan': { type: 'boolean' }, history: { type: 'string' }, 'no-history': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
});

function fail(message) {
  console.error('出错：' + message);
  console.error(HELP);
  process.exit(2);
}

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    fail((e.code === 'ENOENT' ? '找不到' : '读不了') + what + '：' + file);
  }
}

function readDeck(dir) {
  try {
    const deck = JSON.parse(readFileSync(join(dir, 'deck.json'), 'utf8'));
    return deck && typeof deck === 'object' && Array.isArray(deck.pages) ? deck : null;
  } catch {
    return null;
  }
}

try {
  if (values.help || values.h) { console.log(HELP); process.exit(0); }
  if (!positionals.length) fail('要给 deck.json 的路径');
  if (positionals.length > 1) fail('多余的参数：' + positionals.slice(1).join(' '));
  const deckPath = resolve(positionals[0]);
  const deck = readJson(deckPath, 'deck');
  const layouts = deckCore.loadLayouts();
  const rules = deckCore.loadRules();

  let plan = null;
  if (!values['no-plan']) {
    const planFile = values.plan ? resolve(values.plan) : join(dirname(deckPath), 'plan.json');
    if (values.plan || existsSync(planFile)) plan = readJson(planFile, '方案');
  }
  let history = [];
  if (!values['no-history']) {
    const historyFile = resolve(values.history || core.defaultLogPath());
    history = planCore.signaturesFromLog(core.readLog(historyFile), readDeck, layouts, rules);
  }

  const report = lintDeck(deck, { plan, history, rules, layouts, styles: deckCore.loadStyles() });
  if (values.json) console.log(JSON.stringify(report));
  else {
    console.log(renderLintMarkdown(report, { title: (deck.meta && deck.meta.title) || deckPath }));
    console.log(report.pass ? '可以渲染。' : '先改上面的问题，再跑一遍。');
  }
  process.exit(report.pass ? 0 : 1);
} catch (e) {
  fail(e && e.message ? e.message : String(e));
}
