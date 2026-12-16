// web-core.mjs — 查证用的网页工具的纯逻辑：抓页面、转文本、提链接、读搜索结果、读图表数据、按正则找上下文。
// 网络抓取通过参数注入，测试不联网。

import { decodeEntities, stripHtml, cleanText } from './pipeline-core.mjs';

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function absoluteUrl(href, base) {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

/** 发起请求。返回原始响应，由调用方判断状态和读取正文。 */
export async function fetchPage(fetchImpl, url, { timeoutMs = 15000, headers = {} } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/json,*/*', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8', ...headers },
      signal: ac.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export function errorText(e) {
  if (!e) return String(e);
  if (e.name === 'AbortError') return '超时';
  return String((e.cause && (e.cause.code || e.cause.message)) || e.message || e);
}

/** 网页转纯文本：去掉脚本和样式，块级标签处换行，表格单元格用竖线隔开。 */
export function htmlToText(html) {
  let h = String(html)
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, '');
  h = h.replace(/<h[1-6]\b[^>]*>/gi, '\n\n### ').replace(/<t[dh]\b[^>]*>/gi, ' | ');
  h = h.replace(/<(?:p|div|li|tr|br|section|article|ul|ol|figure|figcaption|blockquote|pre|header|footer|nav|main|summary|details)\b[^>]*>/gi, '\n');
  h = h.replace(/<[^>]+>/g, '');
  return decodeEntities(h)
    .split('\n')
    .map((s) => s.replace(/[ \t\f\v]+/g, ' ').trim())
    .filter((s, i, a) => s || (a[i - 1] && a[i + 1]))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

export function pageTitle(html) {
  const m = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? cleanText(decodeEntities(stripHtml(m[1]))) : '';
}

/** 是不是被拦下了：验证码页、访问被拒、防爬验证页。短时间里请求太多就会出现这种页面。 */
export function looksBlocked(html) {
  const s = String(html);
  return /安全验证|验证码-|Just a moment|Access Denied|Attention Required|Forbidden|Too Many Requests|滑动验证/i.test(pageTitle(s)) || /百度安全验证|wappass\.baidu\.com|cf-chl|geetest/i.test(s);
}

/** 页面里的链接，地址补全成绝对地址，重复的只留一个。 */
export function extractLinks(html, baseUrl) {
  const seen = new Set();
  const out = [];
  for (const m of String(html).matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = cleanText(decodeEntities(stripHtml(m[2]))).slice(0, 160);
    if (!text) continue;
    const href = absoluteUrl(decodeEntities(m[1]), baseUrl);
    const key = href + '|' + text;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ href, text });
  }
  return out;
}

/**
 * 读百度搜索结果页：每个结果一个标题、一段摘要。百度结果里的真实网址藏在结果块开头的 mu 属性里，
 * 链接本身是百度的中转地址。
 */
export function parseBaiduSearch(html) {
  const s = String(html);
  const heads = [...s.matchAll(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi)];
  const out = [];
  heads.forEach((m, i) => {
    const title = cleanText(decodeEntities(stripHtml(m[1])));
    if (!title) return;
    const before = s.slice(Math.max(0, m.index - 2500), m.index);
    const rest = s.slice(m.index + m[0].length, heads[i + 1] ? heads[i + 1].index : Math.min(s.length, m.index + 6000));
    const mu = (before.match(/mu=["']([^"']+)["']/g) || []).pop();
    const href = (m[1].match(/href=["']([^"']+)["']/) || [])[1] || '';
    out.push({
      title,
      url: mu ? mu.slice(4, -1) : href,
      snippet: cleanText(decodeEntities(stripHtml(rest))).slice(0, 260),
    });
  });
  return out;
}

const BAIDU = 'https://www.baidu.com/s?wd=';

/** 用百度搜中文资料，返回结果页的 HTML。百度是普通请求能稳定读到的中文搜索入口。 */
export async function searchWeb(fetchImpl, query, { timeoutMs = 15000, rn = 20 } = {}) {
  const res = await fetchPage(fetchImpl, BAIDU + encodeURIComponent(query) + '&rn=' + rn, { timeoutMs });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return await res.text();
}

/** 读出页面数据里嵌着的图表数值（React 页面把数据以转义 JSON 的形式写在 HTML 里）。 */
export function chartValues(html) {
  const s = String(html).replace(/\\"/g, '"');
  const hits = [];
  const seen = new Set();
  for (const m of s.matchAll(/"title":"([^"]{2,80})"/g)) {
    const around = s.slice(Math.max(0, m.index - 3500), m.index + 600);
    const values = [...around.matchAll(/"values":\[([^\]]{0,900})\]/g)].map((x) => x[1]).filter((v) => /"value"|"conditionLabel"/.test(v));
    if (!values.length) continue;
    const key = m[1] + '|' + values.join('');
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ title: m[1], values });
  }
  return hits;
}

/** 在文本里找正则，连同下面几行一起返回。 */
export function grepContext(text, pattern, { after = 2, before = 0, max = 30 } = {}) {
  const re = new RegExp(pattern, 'i');
  const lines = String(text).split('\n');
  const out = [];
  for (let i = 0; i < lines.length && out.length < max; i++) {
    if (!re.test(lines[i])) continue;
    const block = [];
    for (let j = Math.max(0, i - before); j <= Math.min(lines.length - 1, i + after); j++) {
      if (lines[j].trim()) block.push((j === i ? '>' : ' ') + ' ' + lines[j].trim().slice(0, 420));
    }
    out.push({ line: i + 1, text: block.join('\n') });
  }
  return out;
}
