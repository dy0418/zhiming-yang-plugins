#!/usr/bin/env node
// web.mjs — 查证用的网页工具。在插件任意位置运行：
//   node skills/xhs-note/scripts/web.mjs fetch <网址> [--out 目录]     抓网页，存成 page.html、text.txt、links.txt
//   node skills/xhs-note/scripts/web.mjs grep <文本文件> <正则> [--after 2]  在文本里找正则，带上下文
//   node skills/xhs-note/scripts/web.mjs search <关键词> [--out 目录]        用百度搜中文资料
//   node skills/xhs-note/scripts/web.mjs charts <html文件>                  读出页面里嵌着的图表数据
// 退出码：0 正常；2 参数错误；3 抓取失败。

import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import * as core from './lib/web-core.mjs';
import { workspaceRoot, stamp } from './lib/pipeline-core.mjs';

const HELP = `用法：
  web.mjs fetch <网址> [--out 目录] [--timeout 15000]      抓网页，存 page.html、text.txt、links.txt
  web.mjs grep <文本文件> <正则> [--after 2] [--before 0] [--max 30]   在文本里找正则并带上下文
  web.mjs search <关键词> [--out 目录] [--max 20] [--fixture 文件]      用百度搜中文资料，列出标题和摘要
  web.mjs charts <html文件>                                    读出页面里嵌着的图表数据

fetch 和 search 默认存到 工作区/xhs-notes/_research/<网站名>/<时间>/。search 的 --fixture 不联网，直接解析存好的搜索结果页。
退出码：0 正常；2 参数错误；3 抓取失败。`;

function parse(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: 'string' }, timeout: { type: 'string' }, after: { type: 'string' }, before: { type: 'string' },
      max: { type: 'string' }, fixture: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0];
  if (values.help || values.h) { console.log(HELP); process.exit(0); }
  if (!command) { console.error(HELP); process.exit(2); }
  if (!['fetch', 'grep', 'search', 'charts'].includes(command)) throw new Error('不认识的命令：' + command);
  return { command, target: positionals[1], rest: positionals.slice(2), values };
}

const intOf = (s, name, fallback, min, max) => {
  if (s === undefined) return fallback;
  const n = Number(s);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(name + ' 要是 ' + min + ' 到 ' + max + ' 之间的整数');
  return n;
};

/** 结果存放目录：指定了就用指定的，否则放在工作区的 xhs-notes/_research 下。 */
function outDirFor(values, label) {
  const dir = resolve(values.out || join(workspaceRoot(), 'xhs-notes', '_research', label.replace(/[^a-z0-9.-]+/gi, '_'), stamp()));
  mkdirSync(dir, { recursive: true });
  return dir;
}

function savePage(dir, html, url) {
  const text = core.htmlToText(html);
  const links = core.extractLinks(html, url);
  writeFileSync(join(dir, 'page.html'), html, 'utf8');
  writeFileSync(join(dir, 'text.txt'), text, 'utf8');
  writeFileSync(join(dir, 'links.txt'), links.map((l) => l.href + '\t' + l.text).join('\n') + '\n', 'utf8');
  return { text, links };
}

async function fetchCmd({ target, values }) {
  let url;
  try { url = new URL(target); } catch { throw new Error('网址写得不对：' + target); }
  if (!/^https?:$/.test(url.protocol)) throw new Error('只支持 http 和 https 地址');
  const timeoutMs = intOf(values.timeout, '--timeout', 15000, 1000, 60000);
  let html;
  try {
    const res = await core.fetchPage(fetch, url.href, { timeoutMs });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    html = await res.text();
  } catch (e) {
    console.error('抓取失败：' + core.errorText(e));
    process.exitCode = 3;
    return;
  }
  const dir = outDirFor(values, url.hostname);
  const { text, links } = savePage(dir, html, url.href);
  const blocked = core.looksBlocked(html);
  if (blocked) console.error('注意：这个页面是验证码或拒绝访问页，内容不能用。换一个入口，或者过一会儿再试。');
  console.log(JSON.stringify({ dir, status: 200, blocked, title: core.pageTitle(html), chars: text.length, links: links.length, head: text.slice(0, 300) }, null, 2));
}

function grepCmd({ target, rest, values }) {
  const pattern = rest[0];
  if (!pattern) throw new Error('grep 需要一个正则');
  const after = intOf(values.after, '--after', 2, 0, 40);
  const before = intOf(values.before, '--before', 0, 0, 40);
  const max = intOf(values.max, '--max', 30, 1, 500);
  const text = readFileSync(resolve(target), 'utf8');
  let blocks;
  try { blocks = core.grepContext(text, pattern, { after, before, max }); } catch (e) { throw new Error('正则写得不对：' + e.message); }
  if (!blocks.length) { console.log('没有匹配：' + pattern); return; }
  console.log(blocks.map((b) => '--- 第 ' + b.line + ' 行\n' + b.text).join('\n'));
  console.log('\n共 ' + blocks.length + ' 处' + (blocks.length >= max ? '（已到 --max 上限）' : ''));
}

async function searchCmd({ target, values }) {
  if (!target) throw new Error('search 需要关键词');
  const max = intOf(values.max, '--max', 20, 1, 50);
  const timeoutMs = intOf(values.timeout, '--timeout', 15000, 1000, 60000);
  let html;
  if (values.fixture) {
    html = readFileSync(resolve(values.fixture), 'utf8');
  } else {
    try {
      html = await core.searchWeb(fetch, target, { timeoutMs });
    } catch (e) {
      console.error('搜索失败：' + core.errorText(e));
      process.exitCode = 3;
      return;
    }
  }
  const dir = outDirFor(values, 'baidu-search');
  writeFileSync(join(dir, 'page.html'), html, 'utf8');
  if (core.looksBlocked(html)) {
    console.error('百度弹出了安全验证页，通常是短时间内请求太多。过几分钟再试，少搜几次，或者改用 fetch 直接抓已知的来源页。原文在 ' + dir);
    process.exitCode = 3;
    return;
  }
  const results = core.parseBaiduSearch(html);
  if (!results.length) { console.error('没有解析出结果，页面可能变了，原文已存到 ' + dir); process.exitCode = 3; return; }
  const rows = results.slice(0, max);
  console.log(rows.map((r, i) => (i + 1) + '. ' + r.title + '\n   ' + (r.url ? r.url + '\n   ' : '') + r.snippet).join('\n'));
  console.log('\n共 ' + results.length + ' 条结果，原文在 ' + dir);
}

function chartsCmd({ target }) {
  if (!target) throw new Error('charts 需要 html 文件');
  const hits = core.chartValues(readFileSync(resolve(target), 'utf8'));
  if (!hits.length) { console.log('没有找到图表数据'); return; }
  for (const h of hits) console.log('### ' + h.title + '\n   ' + h.values.join('\n   '));
}

try {
  const args = parse(process.argv.slice(2));
  if (args.command === 'fetch') await fetchCmd(args);
  else if (args.command === 'grep') grepCmd(args);
  else if (args.command === 'search') await searchCmd(args);
  else chartsCmd(args);
} catch (e) {
  console.error('出错：' + (e && e.message ? e.message : e));
  console.error(HELP);
  process.exitCode = 2;
}
