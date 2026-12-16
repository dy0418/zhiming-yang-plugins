// pipeline-core.mjs — 自动选题的纯逻辑：抓取、解析、领域打标、倾向判断、聚类、排序、发布历史。
// 网络抓取通过参数注入，测试和离线演练不碰网络。

import { readFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const DEFAULT_LEXICON = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'topics-lexicon.json');

// 打分权重。改这里就是改排序口味，测试会盯着这几个数。
export const W = { heat: 10, domain: 1.2, hint: 0.4, positive: 0.6, extraSource: 0.8 };
export const MERGE_DICE = 0.6;
export const HISTORY_DICE = 0.5;
export const GENERAL_MIN_RANK = 15;
const DIGEST_RE = /^(派早报|早报|晚报|夜读|8点1氪|新闻早知道|今日要闻|要闻)/;

/** 多条消息拼在一起的摘要标题，不是一个话题，整条丢掉。 */
export function isDigest(title) {
  const t = String(title);
  return (t.includes('丨') && /[；;]/.test(t)) || DIGEST_RE.test(t);
}

// ---------------------------------------------------------------- 文本

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '\u2026', mdash: '\u2014',
  ndash: '\u2013', ldquo: '\u201C', rdquo: '\u201D', lsquo: '\u2018', rsquo: '\u2019', middot: '\u00B7',
  ensp: ' ', emsp: ' ', zwnj: '', zwj: '', lrm: '', rlm: '', copy: '\u00A9', times: '\u00D7',
};

export function decodeEntities(s) {
  return String(s).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, body) => {
    if (body[0] === '#') {
      const cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return Object.hasOwn(NAMED, body) ? NAMED[body] : m;
  });
}

export function stripHtml(s) {
  return String(s)
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
}

export function cleanText(s) {
  if (s == null) return '';
  return String(s)
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/[\u00A0\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const WRAP_RE = /^[\u201C\u2018"'](.+)[\u201D\u2019"']$/;
const PREFIX_RE = /^(如何评价|怎么评价|如何看待|怎么看待|怎样看待|你如何看待|你如何评价|大家如何看待|如何评|怎么评)[：:，,]?\s*/;

/** 去掉话题符号、问答式前缀和“全文”尾巴，得到能当关键词用的短语。 */
export function normalizeTitle(raw) {
  let t = cleanText(decodeEntities(stripHtml(raw)));
  t = t.replace(/^[#＃]+/, '').replace(/[#＃]+$/, '').replace(/[…。]{1,}\s*(全文|展开|详情|点击查看)$/, '');
  t = t.replace(PREFIX_RE, '').replace(/[？?！!]+$/, '').replace(/…+$/, '');
  const wrapped = t.match(WRAP_RE);
  if (wrapped) t = wrapped[1];
  return cleanText(t);
}

export function formatCount(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return '';
  if (x >= 1e8) return (x / 1e8).toFixed(2).replace(/\.?0+$/, '') + '亿';
  if (x >= 1e4) return (x / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
  return String(x);
}

export function parseDate(s) {
  if (!s) return NaN;
  let t = Date.parse(s);
  if (Number.isNaN(t)) t = Date.parse(String(s).replace(/-/g, '/').replace(' ', 'T'));
  return t;
}

// ---------------------------------------------------------------- 词典

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const isAsciiKeyword = (k) => /^[\x20-\x7E]+$/.test(k);

/** 纯 ASCII 关键词前后不能紧贴字母数字，其余按子串匹配。 */
export function compileKeywords(keywords) {
  return keywords.map((k) => ({
    k,
    re: isAsciiKeyword(k)
      ? new RegExp('(?<![A-Za-z0-9])' + escapeRe(k) + '(?![A-Za-z0-9])', 'i')
      : new RegExp(escapeRe(k), 'i'),
  }));
}

export function matchKeywords(compiled, text) {
  const t = String(text);
  return compiled.filter((c) => c.re.test(t)).map((c) => c.k);
}

const prepared = new WeakMap();

/** 把词典预编译成正则，同一个词典对象只编译一次。 */
export function prepareLexicon(lex) {
  if (prepared.has(lex)) return prepared.get(lex);
  const out = {
    raw: lex,
    domains: lex.domainOrder
      .map((id) => lex.domains.find((d) => d.id === id))
      .filter(Boolean)
      .map((d) => ({ id: d.id, name: d.name, kw: compileKeywords(d.keywords) })),
    positive: compileKeywords(lex.positive),
    negative: compileKeywords(lex.negative),
    political: compileKeywords(lex.political),
    cluster: compileKeywords(lex.clusterKeys),
    stop: new Set((lex.stopTokens || []).map((s) => s.toLowerCase())),
    angles: lex.angles,
  };
  prepared.set(lex, out);
  return out;
}

export function loadLexicon(path = DEFAULT_LEXICON) {
  return prepareLexicon(JSON.parse(readFileSync(path, 'utf8')));
}

/**
 * 领域只看标题（摘要里什么词都有，拿来判领域会串台）；倾向看标题加摘要。
 * 命中负面词一律剔除，其次看时政词，最后才看正面词。
 */
export function classify(pl, title, desc = '') {
  const hits = {};
  for (const d of pl.domains) {
    const k = matchKeywords(d.kw, title);
    if (k.length) hits[d.id] = k;
  }
  const text = title + ' ' + desc;
  let tone = 'neutral';
  let toneWord = '';
  const hitOf = (list) => list.find((c) => c.re.test(text));
  const neg = hitOf(pl.negative);
  const pol = hitOf(pl.political);
  const pos = hitOf(pl.positive);
  if (neg) { tone = 'negative'; toneWord = neg.k; }
  else if (pol) { tone = 'political'; toneWord = pol.k; }
  else if (pos) { tone = 'positive'; toneWord = pos.k; }
  return { domains: Object.keys(hits), hits, tone, toneWord };
}

// ---------------------------------------------------------------- 解析各榜单

export function parseBaidu(html) {
  const m = String(html).match(/<!--s-data:([\s\S]*?)-->/);
  if (!m) throw new Error('页面结构变了：找不到 s-data');
  const data = JSON.parse(m[1]);
  const content = ((data.data || {}).cards || []).flatMap((c) => c.content || []);
  return content.filter((c) => c && c.word).map((c) => ({
    title: c.word,
    desc: Array.isArray(c.show) && c.show.length ? c.show.join(' / ') : c.desc,
    url: c.url,
    heat: Number(c.hotScore) || undefined,
    heatText: c.hotScore ? formatCount(c.hotScore) : '',
  }));
}

export function parseDouyin(body) {
  const j = JSON.parse(body);
  if (!Array.isArray(j.word_list)) throw new Error('接口结构变了：没有 word_list');
  return j.word_list.map((w) => ({ title: w.word, heat: Number(w.hot_value) || undefined, heatText: w.hot_value ? formatCount(w.hot_value) : '' }));
}

export function parseZhihu(body) {
  const j = JSON.parse(body);
  if (!Array.isArray(j.data)) throw new Error('接口结构变了：data 不是数组');
  return j.data.map((x) => ({
    title: x && x.target ? x.target.title : '',
    desc: x && x.target ? x.target.excerpt : '',
    url: x && x.target ? x.target.url : '',
    heatText: cleanText((x && x.detail_text) || '').replace(/热度$/, ''),
  })).filter((x) => x.title);
}

export function parseToutiao(body) {
  const j = JSON.parse(body);
  if (!Array.isArray(j.data)) throw new Error('接口结构变了：data 不是数组');
  return j.data.map((x) => ({
    title: x.Title,
    url: x.Url,
    heat: Number(x.HotValue) || undefined,
    heatText: x.HotValue ? formatCount(x.HotValue) : '',
  })).filter((x) => x.title);
}

export function parseBilibili(body) {
  const j = JSON.parse(body);
  const list = j.data && j.data.list;
  if (!Array.isArray(list)) throw new Error('接口结构变了：data.list 不是数组');
  return list.map((x) => ({
    title: x.title,
    desc: x.tname ? '分区：' + x.tname : '',
    url: x.bvid ? 'https://www.bilibili.com/video/' + x.bvid : '',
    heat: x.stat ? Number(x.stat.view) || undefined : undefined,
    heatText: x.stat && x.stat.view ? formatCount(x.stat.view) + '播放' : '',
  }));
}

export function parseKr36(body) {
  const j = JSON.parse(body);
  const list = j.data && j.data.hotRankList;
  if (!Array.isArray(list)) throw new Error('接口结构变了：没有 hotRankList');
  return list.map((x) => {
    const m = x.templateMaterial || {};
    return { title: m.widgetTitle, url: '', heatText: '' };
  }).filter((x) => x.title);
}

export function parseDoubanTv(body) {
  const j = JSON.parse(body);
  if (!Array.isArray(j.subjects)) throw new Error('接口结构变了：没有 subjects');
  return j.subjects.map((s) => ({ title: s.title, desc: s.rate ? '豆瓣 ' + s.rate : '', url: s.url, heatText: s.rate ? s.rate + '分' : '' }));
}

export function parseEastmoney(body) {
  const j = JSON.parse(body);
  const list = j.data && j.data.list;
  if (!Array.isArray(list)) throw new Error('接口结构变了：没有 data.list');
  return list.map((x) => ({ title: x.title, desc: x.summary, url: x.uniqueUrl || x.url, publishedAt: parseDate(x.showTime) })).filter((x) => x.title);
}

export function parseRss(xml) {
  const items = String(xml).match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/g) || [];
  const field = (it, tag) => {
    const m = it.match(new RegExp('<' + tag + '[^>]*>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))\\s*</' + tag + '>'));
    return m ? cleanText(decodeEntities(stripHtml(m[1] != null ? m[1] : m[2]))) : '';
  };
  return items.map((it) => {
    const pub = field(it, 'pubDate') || field(it, 'published') || field(it, 'date');
    return { title: field(it, 'title'), desc: field(it, 'description').slice(0, 80), url: field(it, 'link'), publishedAt: pub ? parseDate(pub) : NaN };
  }).filter((x) => x.title);
}

const BAIDU = 'https://top.baidu.com/board?tab=';
const DOUYIN = 'https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/';
const ZHIHU = 'https://api.zhihu.com/topstory/hot-lists/total?limit=50&desktop=true';
const TOUTIAO = 'https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc';
const BILI = 'https://api.bilibili.com/x/web-interface/popular?ps=50&pn=1';
const KR36 = 'https://gateway.36kr.com/api/mis/nav/home/nav/rank/hot';
const DOUBAN = 'https://movie.douban.com/j/search_subjects?type=tv&tag=%E7%83%AD%E9%97%A8&page_limit=20&page_start=0';
const EASTMONEY =
  'https://np-listapi.eastmoney.com/comm/web/getNewsByColumns?client=web&biz=web_news_col&column=350&order=1&needInteractData=0&page_index=1&page_size=20';

/**
 * 榜单清单。kind 为 rank 的是热度榜，按名次折算热度；latest 的是最新资讯流，按发布时间折算。
 * hints 是这个来源天然覆盖的领域，只作弱提示，不等于关键词命中。
 */
export const SOURCE_DEFS = [
  { id: 'baidu', name: '百度热搜', kind: 'rank', weight: 1, hints: [], url: BAIDU + 'realtime', parse: parseBaidu },
  { id: 'douyin', name: '抖音热榜', kind: 'rank', weight: 1, hints: [], url: DOUYIN, parse: parseDouyin },
  { id: 'zhihu', name: '知乎热榜', kind: 'rank', weight: 0.9, hints: [], url: ZHIHU, parse: parseZhihu },
  { id: 'toutiao', name: '头条热榜', kind: 'rank', weight: 0.9, hints: [], url: TOUTIAO, parse: parseToutiao },
  { id: 'bili', name: 'B站热门', kind: 'rank', weight: 0.8, hints: ['internet'], url: BILI, parse: parseBilibili },
  { id: 'kr36', name: '36氪热榜', kind: 'rank', weight: 0.8, hints: ['internet', 'finance'], url: KR36, parse: parseKr36,
    init: () => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ partner_id: 'web', param: { siteId: 1, platformId: 2 }, timestamp: Date.now() }) }) },
  { id: 'douban-tv', name: '豆瓣热门剧集', kind: 'rank', weight: 0.6, hints: ['entertainment'], url: DOUBAN, parse: parseDoubanTv },
  { id: 'baidu-tv', name: '百度电视剧榜', kind: 'rank', weight: 0.6, hints: ['entertainment'], url: BAIDU + 'teleplay', parse: parseBaidu },
  { id: 'baidu-movie', name: '百度电影榜', kind: 'rank', weight: 0.6, hints: ['entertainment'], url: BAIDU + 'movie', parse: parseBaidu },
  { id: 'eastmoney', name: '东方财富要闻', kind: 'latest', weight: 0.5, hints: ['finance'], url: () => EASTMONEY + '&req_trace=' + Date.now(), parse: parseEastmoney },
  { id: 'ithome', name: 'IT之家', kind: 'latest', weight: 0.5, hints: ['tech'], url: 'https://www.ithome.com/rss/', parse: parseRss },
  { id: 'ifanr', name: '爱范儿', kind: 'latest', weight: 0.4, hints: ['tech'], url: 'https://www.ifanr.com/feed', parse: parseRss },
  { id: 'qbitai', name: '量子位', kind: 'latest', weight: 0.4, hints: ['ai'], url: 'https://www.qbitai.com/feed', parse: parseRss },
  { id: 'sspai', name: '少数派', kind: 'latest', weight: 0.3, hints: ['tech'], url: 'https://sspai.com/feed', parse: parseRss },
];

export function errorText(e) {
  if (!e) return String(e);
  if (e.name === 'AbortError') return '超时';
  return String((e.cause && e.cause.code) || e.message || e);
}

async function fetchText(fetchImpl, url, init, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      ...init,
      headers: { 'user-agent': UA, accept: 'application/json,text/html,application/rss+xml,application/xml,*/*', 'accept-language': 'zh-CN,zh;q=0.9', ...(init && init.headers) },
      signal: ac.signal,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/** 抓一个来源。给了 fixtureDir 就读 `<fixtureDir>/<id>.txt`，不碰网络。 */
export async function fetchSource(def, { fetchImpl = fetch, timeoutMs = 12000, fixtureDir } = {}) {
  let body;
  if (fixtureDir) {
    const file = join(fixtureDir, def.id + '.txt');
    if (!existsSync(file)) throw new Error('离线样本不存在：' + file);
    body = readFileSync(file, 'utf8');
  } else {
    const url = typeof def.url === 'function' ? def.url() : def.url;
    body = await fetchText(fetchImpl, url, def.init ? def.init() : {}, timeoutMs);
  }
  const items = def.parse(body);
  if (!items.length) throw new Error('解析到 0 条');
  return items;
}

// ---------------------------------------------------------------- 归一化与聚类

export function recencyWeight(ageMs) {
  if (!Number.isFinite(ageMs)) return 0.15;
  const h = ageMs / 36e5;
  if (h <= 6) return 0.6;
  if (h <= 24) return 0.35;
  if (h <= 48) return 0.15;
  return 0;
}

export function rankWeight(rank, count) {
  return 1 - (0.85 * rank) / Math.max(count - 1, 1);
}

/** 把一个来源的原始条目变成带热度、领域、倾向的条目。 */
export function buildItems(def, rawItems, pl, now = Date.now()) {
  return rawItems.map((raw, i) => {
    const title = normalizeTitle(raw.title);
    if (!title) return null;
    let rel;
    if (def.kind === 'rank') rel = rankWeight(i, rawItems.length);
    else {
      rel = recencyWeight(now - (Number(raw.publishedAt) || 0));
      if (rel === 0) return null;
    }
    if (isDigest(title)) return null;
    const { domains, hits, tone, toneWord } = classify(pl, title, raw.desc || '');
    return {
      hits, toneWord,
      title, raw: cleanText(decodeEntities(stripHtml(raw.title || ''))), desc: cleanText(raw.desc || '').slice(0, 120),
      url: raw.url || '', sourceId: def.id, sourceName: def.name, sourceKind: def.kind,
      rank: i + 1, heat: def.weight * rel, heatText: raw.heatText || '',
      domains, tone,
    };
  }).filter(Boolean);
}

export function bigrams(s) {
  const cps = [...String(s).replace(/[\s\p{P}\p{S}]/gu, '')];
  const map = new Map();
  for (let i = 0; i + 1 < cps.length; i++) {
    const g = cps[i] + cps[i + 1];
    map.set(g, (map.get(g) || 0) + 1);
  }
  return map;
}

/** 多重集 Dice 系数：两个标题共有多少相邻字对。 */
export function dice(a, b) {
  let la = 0;
  let lb = 0;
  let inter = 0;
  for (const n of a.values()) la += n;
  for (const n of b.values()) lb += n;
  if (!la || !lb) return 0;
  for (const [g, n] of a) inter += Math.min(n, b.get(g) || 0);
  return (2 * inter) / (la + lb);
}

/** 标题里的英文词（去掉停用词）加上命中的作品级关键词。 */
export function titleTokens(title, pl) {
  const t = String(title);
  const ascii = [...t.matchAll(/[A-Za-z][A-Za-z0-9.\-]*[A-Za-z0-9]/g)]
    .map((m) => m[0].toLowerCase())
    .filter((x) => x.length >= 3 && !pl.stop.has(x));
  return new Set([...ascii, ...matchKeywords(pl.cluster, t)]);
}

/**
 * 两条是不是同一个话题：标题高度相似；或共有一个作品级关键词；或（至少一条来自热度榜且）共有两个以上的词。
 * 品牌名（小米、华为）不在作品级关键词里，所以“小米 SU7 交付”和“小米新机发布”不会被并成一条。
 */
export function sameTopic(a, b) {
  if (dice(a.bg, b.bg) >= MERGE_DICE) return true;
  let shared = 0;
  for (const t of b.tokens) if (a.tokens.has(t)) shared++;
  if (shared >= 2 && (a.kind === 'rank' || b.kind === 'rank')) return true;
  for (const t of b.cluster) if (a.cluster.has(t)) return true;
  return false;
}

/** 并查集聚类，返回若干组条目。 */
export function clusterItems(items, pl) {
  const nodes = items.map((it) => ({
    it,
    bg: bigrams(it.title),
    kind: it.sourceKind,
    tokens: titleTokens(it.title, pl),
    cluster: new Set(matchKeywords(pl.cluster, it.title)),
  }));
  const parent = nodes.map((_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = find(i);
      const b = find(j);
      if (a !== b && sameTopic(nodes[i], nodes[j])) parent[b] = a;
    }
  }
  const groups = new Map();
  nodes.forEach((n, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(n.it);
  });
  return [...groups.values()];
}

// ---------------------------------------------------------------- 打分与挑选

/** 一个话题组的分数。hintsOf 是各来源天然覆盖的领域，只给没有命中关键词的条目加一点分。 */
export function scoreCluster(members, { hintsOf = {} } = {}) {
  const keywordDomains = new Set();
  const hints = new Set();
  const sourceIds = new Set();
  let tone = 'neutral';
  for (const m of members) {
    m.domains.forEach((d) => keywordDomains.add(d));
    (hintsOf[m.sourceId] || []).forEach((d) => hints.add(d));
    sourceIds.add(m.sourceId);
    if (m.tone === 'negative') tone = 'negative';
    else if (m.tone === 'political' && tone !== 'negative') tone = 'political';
    else if (m.tone === 'positive' && tone === 'neutral') tone = 'positive';
  }
  const heat = members.reduce((s, m) => s + m.heat, 0);
  const score =
    W.heat * heat +
    W.domain * Math.min(keywordDomains.size, 3) +
    W.hint * (keywordDomains.size ? 0 : Math.min(hints.size, 1)) +
    W.positive * (tone === 'positive' ? 1 : 0) +
    W.extraSource * (sourceIds.size - 1);
  return { members, keywordDomains, hints, sourceIds, tone, heat, score };
}

const primaryOf = (c, pl) => pl.domains.find((d) => c.keywordDomains.has(d.id));

/** 话题组里谁来当代表：上过热度榜的按名次；全是资讯的，选和其他成员标题最像、且最短的那条。 */
export function orderMembers(members) {
  const hot = members.filter((m) => m.sourceKind === 'rank').sort((a, b) => a.rank - b.rank || b.heat - a.heat);
  const rest = members.filter((m) => m.sourceKind !== 'rank');
  if (hot.length) return [...hot, ...rest.sort((a, b) => b.heat - a.heat)];
  const bg = rest.map((m) => bigrams(m.title));
  const centre = rest.map((_, i) => bg.reduce((sum, b, j) => sum + (i === j ? 0 : dice(bg[i], b)), 0));
  return rest.map((m, i) => ({ m, c: centre[i] })).sort((x, y) => y.c - x.c || x.m.title.length - y.m.title.length).map((x) => x.m);
}

/**
 * 挑候选。领域组：关键词命中关注的领域，正面或中性，按分数取，同一领域最多占 maxPerDomain 个名额；
 * 泛热点组：不限领域，但必须正面且上过热度榜。名额没填满就从另一组补。
 */
export function selectCandidates(clusters, pl, { n = 6, domainFilter, historyTitles = [], hintsOf } = {}) {
  const scored = clusters.map((c) => scoreCluster(c, { hintsOf })).filter((c) => c.tone === 'positive' || c.tone === 'neutral');
  if (domainFilter && domainFilter.size) for (const c of scored) for (const d of [...c.keywordDomains]) if (!domainFilter.has(d)) c.keywordDomains.delete(d);
  const stats = { history: 0, domainCap: 0 };
  const fresh = scored.filter((c) => {
    const repeat = c.members.some((m) => isSimilarToAny(m.title, historyTitles));
    if (repeat) stats.history++;
    return !repeat;
  });
  const generalCount = Math.min(Math.max(1, Math.round(n / 3)), Math.max(n - 1, 0));
  const maxPerDomain = Math.max(2, Math.ceil(n / 3));
  const domainPool = fresh.filter((c) => c.keywordDomains.size > 0).sort((a, b) => b.score - a.score);
  const generalPool = fresh.filter((c) => c.keywordDomains.size === 0 && c.tone === 'positive' && c.members.some((m) => m.sourceKind === 'rank' && m.rank <= GENERAL_MIN_RANK)).sort((a, b) => b.score - a.score);
  const picked = [];
  const used = new Set();
  const perDomain = new Map();
  const add = (c, group) => {
    used.add(c);
    const key = group === 'general' ? 'general' : primaryOf(c, pl).id;
    perDomain.set(key, (perDomain.get(key) || 0) + 1);
    picked.push({ c, group });
  };
  for (const c of domainPool) {
    if (picked.length >= n - generalCount) break;
    const key = primaryOf(c, pl).id;
    if ((perDomain.get(key) || 0) >= maxPerDomain) { stats.domainCap++; continue; }
    add(c, 'domain');
  }
  for (const c of generalPool) {
    if (picked.filter((p) => p.group === 'general').length >= generalCount) break;
    add(c, 'general');
  }
  // 名额没填满就从另一组补，先补泛热点，保证不全是同一个领域
  for (const pool of [generalPool, domainPool]) {
    for (const c of pool) {
      if (picked.length >= n) break;
      if (used.has(c)) continue;
      add(c, pool === generalPool ? 'general' : 'domain');
    }
  }
  const list = picked.map(({ c, group }) => {
    const ordered = orderMembers(c.members);
    const rep = ordered[0];
    const primary = c.keywordDomains.size ? primaryOf(c, pl) : null;
    return {
      group,
      title: rep.title,
      raw: rep.raw,
      primaryDomain: primary ? primary.id : 'general',
      domainNames: pl.domains.filter((d) => c.keywordDomains.has(d.id)).map((d) => d.name),
      angle: pl.angles[primary ? primary.id : 'general'] || '',
      tone: c.tone,
      score: Math.round(c.score * 10) / 10,
      members: c.members.length,
      onHotList: ordered.some((m) => m.sourceKind === 'rank'),
      why: [...new Set(c.members.flatMap((m) => [...Object.entries(m.hits).map(([d, k]) => d + '：' + k.join('、')), ...(m.toneWord && m.tone === 'positive' ? ['正面词：' + m.toneWord] : [])]))],
      sources: ordered.map((m) => ({ id: m.sourceId, name: m.sourceName, rank: m.rank, heatText: m.heatText, title: m.title, url: m.url })),
      desc: rep.desc,
      url: rep.url,
    };
  }).sort((a, b) => b.score - a.score);
  return { list, stats };
}

export function isSimilarToAny(title, titles) {
  const bg = bigrams(title);
  for (const t of titles) if (dice(bg, bigrams(t)) >= HISTORY_DICE) return true;
  return false;
}

// ---------------------------------------------------------------- 发布历史

export const DEFAULT_LOG_REL = join('xhs-notes', 'publish-log.jsonl');
export const workspaceRoot = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();
export const defaultLogPath = () => join(workspaceRoot(), DEFAULT_LOG_REL);

export function appendLog(file, entry) {
  const allowed = new Set(['published', 'draft', 'failed', 'skipped']);
  if (!allowed.has(entry.status)) throw new Error('status 只能是 ' + [...allowed].join(' / '));
  if (!entry.title || !String(entry.title).trim()) throw new Error('缺少 title');
  const line = { time: new Date().toISOString(), ...entry };
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(line) + '\n', 'utf8');
  return line;
}

export function readLog(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).flatMap((l) => {
    try { return [JSON.parse(l)]; } catch { return []; }
  });
}

/** 已经写过的标题。只看最近 limit 条、days 天内的，太久以前的同一个话题可以再写。 */
export function historyTitles(log, { days = 30, limit = 200, now = Date.now() } = {}) {
  return log.slice(-limit).filter((e) => now - parseDate(e.time) <= days * 864e5).map((e) => e.title).filter(Boolean);
}

// ---------------------------------------------------------------- 汇总

export async function collectTopics({ pl, sourceDefs = SOURCE_DEFS, only, extra, fetchImpl = fetch, timeoutMs = 12000, fixtureDir, now = Date.now() } = {}) {
  const defs = sourceDefs.filter((s) => !only || only.length === 0 || only.includes(s.id));
  const once = async (def) => {
    try {
      const raw = await fetchSource(def, { fetchImpl, timeoutMs, fixtureDir });
      return { def, ok: true, count: raw.length, items: buildItems(def, raw, pl, now), error: '' };
    } catch (e) {
      return { def, ok: false, count: 0, items: [], error: errorText(e) };
    }
  };
  const results = await Promise.all(defs.map(async (def) => {
    const first = await once(def);
    if (first.ok || fixtureDir) return first;
    await new Promise((r) => setTimeout(r, 1500));
    return once(def);
  }));
  if (extra && Array.isArray(extra.items) && extra.items.length) {
    const def = { id: 'extra', name: extra.name || '平台话题', kind: 'rank', weight: extra.weight ?? 1, hints: extra.hints || [] };
    const raw = extra.items.map((x) => ({ title: x.title || x.name, desc: x.desc || x.stat || '', url: x.url || '', heatText: x.stat || x.heatText || '' }));
    results.push({ def, ok: true, count: raw.length, items: buildItems(def, raw, pl, now), error: '' });
  }
  return results;
}

export function buildReport(results, pl, { n = 6, domainIds, historyTitles = [], generatedAt = new Date() } = {}) {
  const items = results.flatMap((r) => r.items);
  const clusters = clusterItems(items, pl);
  const hintsOf = Object.fromEntries(results.map((r) => [r.def.id, r.def.hints || []]));
  const domainFilter = domainIds && domainIds.length ? new Set(domainIds) : null;
  const { list, stats: pickStats } = selectCandidates(clusters, pl, { n, domainFilter, historyTitles, hintsOf });
  const excluded = { negative: 0, political: 0 };
  for (const c of clusters) {
    const tone = scoreCluster(c, { hintsOf }).tone;
    if (tone === 'negative') excluded.negative++;
    else if (tone === 'political') excluded.political++;
  }
  return {
    generatedAt: generatedAt.toISOString(),
    sources: results.map((r) => ({ id: r.def.id, name: r.def.name, ok: r.ok, count: r.count, kept: r.items.length, error: r.error })),
    candidates: list,
    stats: { items: items.length, clusters: clusters.length, excluded, ...pickStats },
  };
}

const cell = (s) => String(s == null ? '' : s).replace(/\|/g, '／').replace(/\n/g, ' ');
const pad2 = (n) => String(n).padStart(2, '0');

export function stamp(d = new Date()) {
  return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes());
}

export function renderMarkdown(report, { top = 8 } = {}) {
  const out = [];
  const t = new Date(report.generatedAt);
  out.push('## 热点选题候选（' + t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate()) + ' ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + '）');
  out.push('');
  out.push('| # | 关键词 | 领域 | 倾向 | 来源（名次） | 热度值 | 命中词 |');
  out.push('|---|---|---|---|---|---|---|');
  report.candidates.slice(0, top).forEach((c, i) => {
    const src = c.sources.slice(0, 2).map((s) => s.name + (s.rank ? ' #' + s.rank : '')).join('、') + (c.sources.length > 2 ? ' 等' + c.sources.length + '条' : '');
    const heat = c.sources.map((s) => s.heatText).filter(Boolean).slice(0, 2).join(' / ');
    out.push('| ' + [i + 1, (c.group === 'domain' ? '' : '（泛）') + cell(c.title), cell(c.domainNames.join('、') || '不限'), c.tone === 'positive' ? '正面' : '中性', cell(src), cell(heat), cell(c.why.join('；'))].join(' | ') + ' |');
  });
  const angles = [...new Set(report.candidates.map((c) => c.angle).filter(Boolean))];
  if (angles.length) {
    out.push('');
    out.push('建议角度：' + angles.join('；'));
  }
  out.push('');
  out.push('### 来源状态');
  out.push('');
  out.push('| 来源 | 状态 | 取到 | 采用 |');
  out.push('|---|---|---|---|');
  for (const s of report.sources) out.push('| ' + [s.name, s.ok ? '正常' : '失败：' + cell(s.error), s.count, s.kept].join(' | ') + ' |');
  out.push('');
  out.push('共 ' + report.stats.items + ' 条，聚成 ' + report.stats.clusters + ' 个话题；剔除负面 ' + report.stats.excluded.negative + ' 个、时政 ' + report.stats.excluded.political + ' 个；因写过而跳过 ' + report.stats.history + ' 个。');
  return out.join('\n');
}
