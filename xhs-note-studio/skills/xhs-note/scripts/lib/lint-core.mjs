// lint-core.mjs — 检查一套笔记：合规、AI 味、同质化、钩子，再按检查结果打分。
// 纯函数，不碰网络，不读环境。lint.mjs 调用它。规则在 assets/lint-rules.json，和 plan、渲染器共用。

import { deckSignature, paragraphsOf, titleLines, pageKind, pageText, titleHooks, isClickbait, styleDef } from './deck-core.mjs';

/** 三档：high 是必须改（合规硬伤、标题承诺没兑现、和上一篇一个模子），mid 建议改，low 可以改。 */
export const WEIGHT = { high: 12, mid: 5, low: 2 };
export const LEVEL_LABEL = { high: '必须改', mid: '建议改', low: '可以改' };
export const PASS_SCORE = 75;
const HARD_KINDS = new Set(['极限词', '绝对化', '功效承诺', '站外引流']);
const CN_NUM = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const count = (text, word) => String(text).split(word).length - 1;
const bigrams = (s) => { const out = []; for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2)); return out; };
const cjk = (s) => String(s).replace(/[^\u4e00-\u9fff]/g, '');
const latinTokens = (s) => String(s).match(/[A-Za-z][A-Za-z0-9.]+/g) || [];

function dice(a, b) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.length || !B.length) return 0;
  const pool = B.slice();
  let hit = 0;
  for (const g of A) { const i = pool.indexOf(g); if (i >= 0) { hit += 1; pool.splice(i, 1); } }
  return (2 * hit) / (A.length + B.length);
}

/** 按检查结果打分：必须改一项扣 12，建议改扣 5，可以改扣 2，最低 0 分。没有必须改的项、且不低于 75 分才算通过。 */
export function tally(findings) {
  const n = { high: 0, mid: 0, low: 0 };
  for (const f of findings) n[f.level] = (n[f.level] || 0) + 1;
  const score = Math.max(0, 100 - n.high * WEIGHT.high - n.mid * WEIGHT.mid - n.low * WEIGHT.low);
  return { score, pass: n.high === 0 && score >= PASS_SCORE, high: n.high, mid: n.mid, low: n.low };
}

/** 检查一套笔记。history 是之前几篇的特征（旧在前），plan 是 plan.json 的内容，都可以不给。 */
export function lintDeck(deck, { plan = null, history = [], rules, layouts, styles } = {}) {
  const findings = [];
  const add = (level, rule, where, message, fix) => findings.push({ level, rule, where, message, fix });
  const meta = deck.meta || {};
  const copy = deck.copy || {};
  const sig = deckSignature(deck, layouts, rules);
  const body = String(copy.body == null ? '' : copy.body);
  const paras = paragraphsOf(body);
  const pages = Array.isArray(deck.pages) ? deck.pages : [];
  const pageTexts = pages.map(pageText);
  const cover = pages.find((p) => pageKind(p, layouts) === 'cover' && !p.alt) || {};
  const coverTitle = titleLines(cover.title).map((l) => l.t).join('');
  const coverText = [coverTitle, String(cover.subtitle || ''), String(cover.figure || ''), JSON.stringify(cover.chat ? cover.chat.lines.map((l) => (typeof l === 'string' ? l : l.text || l.t)) : ''), pageText(cover).join(' ')].join(' ');
  const all = [sig.title, body, pageTexts.join('\n'), String(copy.pin || '')].join('\n');

  // ---------- 合规 ----------
  const zones = [
    ['标题', [sig.title].join('\n')], ['正文', body], ['话题标签', (copy.tags || []).join(' ')], ['置顶评论', String(copy.pin || '')],
    ...pageTexts.map((t, i) => [(pages[i] && pages[i].alt ? '备选封面' : '配图'), t]),
  ];
  const seen = new Set();
  for (const [kind, word] of rules.banned) {
    for (const [where, text] of zones) {
      const key = where + '|' + word;
      if (seen.has(key) || !String(text).toLowerCase().includes(word.toLowerCase())) continue;
      seen.add(key);
      add(HARD_KINDS.has(kind) ? 'high' : 'mid', 'compliance', where, '「' + word + '」（' + kind + '）',
        kind === '未经证实' ? '是传闻就在标题和封面写明「网传」「尚未证实」；官方原文里有的就不算' : '换个具体的说法，或删掉这个词');
    }
  }

  // ---------- AI 味：文案 ----------
  const aiHits = [];
  for (const phrase of rules.aiPhrases) {
    const n = count(body, phrase) + (phrase.length >= 3 ? count(pageTexts.join('\n'), phrase) : 0);
    if (n) aiHits.push(phrase + '×' + n);
  }
  if (aiHits.length) {
    const total = aiHits.reduce((s, h) => s + Number(h.split('×')[1]), 0);
    add(total >= 3 ? 'mid' : 'low', 'ai-phrase', '文案和配图', 'AI 腔或书面套话：' + aiHits.slice(0, 6).join('、'),
      '换成平时说话的说法，或者把这句过渡直接删掉');
  }
  for (const pattern of rules.metaPatterns) {
    if (new RegExp(pattern).test(body)) { add('mid', 'meta', '正文', '在介绍这篇笔记自己的结构（「这篇讲…」「下面分几点」）', '删掉这句，直接进入内容'); break; }
  }
  const emojiHead = new RegExp(rules.emojiHeading, 'u');
  const emojiLines = body.split('\n').filter((l) => emojiHead.test(l.trim())).length;
  if (emojiLines >= 2) add('mid', 'emoji-heading', '正文', '用 emoji 当小标题（' + emojiLines + ' 处）', '小标题写成一句能单独读懂的短句，或者不要小标题');
  if (sig.opening === 'date-lead') add('mid', 'opening', '正文第一句', '开头是「日期 + 谁发布了什么」的新闻导语', '第一句先给结论、替读者提问，或者写一个场景；日期放到后面');
  for (const pattern of rules.enumPatterns) {
    if (new RegExp(pattern).test(body)) { add('mid', 'enum', '正文', '「一，…二，…三，…」这种列举腔', '该合并的合并，剩下的用话说出来，不用编号'); break; }
  }
  for (const pattern of rules.hedgePatterns) {
    if (new RegExp(pattern).test(body)) { add('low', 'hedge', '正文', '两头都占的平衡句式（既…又…、不是…而是…、两面看）', '挑一个立场说清楚，另一面用一句带过'); break; }
  }
  const lengths = paras.filter((p) => p.length > 12).map((p) => [...p.replace(/\s/g, '')].length);
  if (lengths.length >= 4) {
    const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    const sd = Math.sqrt(lengths.reduce((a, b) => a + (b - mean) ** 2, 0) / lengths.length);
    if (mean && sd / mean < 0.3) add('low', 'uniform', '正文', '各段长度太整齐（都在 ' + Math.round(mean) + ' 字上下），像按模板填的', '有的段一两句就完，有的段多写两句');
  }
  const sentences = body.split(/[。！？；\n]+/).map((s) => s.trim()).filter(Boolean);
  const longOnes = sentences.filter((s) => [...s].length > 60).length;
  if (longOnes >= 2) add('low', 'long-sentence', '正文', '有 ' + longOnes + ' 句话超过 60 字', '在「，」和「；」处断成短句');
  const colloquial = rules.colloquial.reduce((n, w) => n + count(body, w), 0);
  if (paras.length && !colloquial) add('mid', 'no-colloquial', '正文', '全文没有一个口语词，读起来像新闻稿', '加一点说话的语气：其实、结果、没想到、说实话、呢、吧');
  const numbers = (body.match(/\d+(\.\d+)?/g) || []).length;
  if (paras.length >= 3 && numbers < 2) add('low', 'vague', '正文', '正文里几乎没有具体数字，显得空', '把查到的数字放进来：多少、几天、几块钱、涨了多少');
  if (paras.length) {
    const firstSentence = paras[0].split(/[。！？!?]/)[0];
    if ([...firstSentence].length > 45) add('mid', 'first-line', '正文第一句', '第一句 ' + [...firstSentence].length + ' 字，太长', '压到 30 字以内，先抛结论或问题');
    if ([...paras[0].replace(/\s/g, '')].length > 110) add('low', 'first-line', '正文第一段', '第一段 ' + [...paras[0].replace(/\s/g, '')].length + ' 字，一大块', '拆成两段，或者把细节挪到后面');
    // 结尾常跟着一行来源说明（「数字来自官方公告，12 月 15 日查的」），看互动时跳过它
    const isSourceNote = (p) => /(信息|数字|数据|内容|演示)[^。\n]{0,12}(来自|来源|核对)|^(来源|信息来源|数据来自)|查的[。.]?$|为准[。?]?$/.test(p);
    const closing = [...paras].reverse().find((p) => !isSourceNote(p)) || '';
    const canned = (rules.cannedEndings || []).some((p) => new RegExp(p).test(closing));
    if (canned) add('low', 'canned-ending', '正文结尾', '结尾的提问是客套话（你怎么看、评论区聊聊）', '问一个读者答得上来的具体问题，或者让人二选一');
    else if (!/[？?]/.test(closing) && !/(扣|评论|留言|告诉我|选|投|你们|你有没有|你遇过|你会)/.test(closing)) add('mid', 'no-ending', '正文结尾', '结尾没请读者做任何事', '用一个问题或二选一收尾，读者才好接话');
  }

  // ---------- 钩子：标题、首句、承诺 ----------
  const titleLen = [...sig.title].length;
  if (titleLen > 20) add('high', 'title-length', '标题', '标题 ' + titleLen + ' 字，超过 20 字会被截断', '删到 20 字以内');
  else if (titleLen && titleLen < 8) add('low', 'title-length', '标题', '标题只有 ' + titleLen + ' 字，信息量不够', '把最关键的那个词或数字放进标题');
  if (!titleLen) add('high', 'title-missing', '标题', '文案里没有标题', 'copy.titles 的第一项是发布用的标题');
  const hooks = sig.titleHooks;
  if (titleLen && hooks.length < rules.titleHookMinimum) {
    add('mid', 'title-hook', '标题', '标题只有 ' + hooks.length + ' 类钩子' + (hooks.length ? '（' + hooks.map((h) => rules.hooks[h].name).join('、') + '）' : ''),
      '至少两类：' + Object.values(rules.hooks).map((h) => h.name).join('、') + '。比如：' + Object.values(rules.hooks).slice(0, 2).map((h) => h.tip).join(' '));
  }
  if (titleLen && isClickbait(sig.title, rules)) add('mid', 'clickbait', '标题', '标题里有容易被判标题党的词', rules.clickbait.tip);
  // 标题里的数字要在正文或配图里兑现。只看正文、配图和置顶评论，不看标题自己，否则标题里的数字永远“找得到”。
  const content = [body, pageTexts.join('\n'), String(copy.pin || '')].join('\n');
  for (const raw of sig.title.match(/\d+(\.\d+)?/g) || []) {
    const n = Number(raw);
    const forms = [raw, n <= 10 && Number.isInteger(n) ? CN_NUM[n] : '', n === 2 ? '两' : ''].filter(Boolean);
    const hit = forms.some((f) => /^\d/.test(f) ? new RegExp('(?<![\\d.])' + f + '(?![\\d.])').test(content) : count(cjk(content), f) > 0);
    if (!hit) add('high', 'title-promise', '标题', '标题里的「' + raw + '」在正文和配图里找不到', '标题承诺的数字要在正文或配图里兑现，兑现不了就改标题');
  }
  // 标题里的实词在正文里出现得够不够：先按标点和数字切段再取字对（不然「电脑干4件事」会拼出「脑干」），虚词组成的字对不算
  const STOP = '的了这和与跟它是在有来去把被给就都也还又个们我他她着么什呢吧啊呀把从到对';
  const titleGrams = String(sig.title).split(/[，。！？、,.!?；;：:\s–—·\d]+/).flatMap((seg) => bigrams(cjk(seg)))
    .filter((g) => ![...g].some((ch) => STOP.includes(ch)));
  const bodyGrams = new Set(bigrams(cjk(body)));
  const covered = titleGrams.length ? titleGrams.filter((g) => bodyGrams.has(g)).length / titleGrams.length : 1;
  if (titleGrams.length >= 2 && covered < 0.5) add('low', 'title-body', '标题和正文', '标题里的关键词在正文里很少出现', '正文第一段就用标题里的那个词');
  const coverGrams = new Set(bigrams(cjk(coverText)));
  const shared = titleGrams.filter((g) => coverGrams.has(g)).length;
  const latinShared = latinTokens(sig.title).filter((t) => coverText.includes(t)).length;
  const anyTitleGrams = bigrams(cjk(sig.title));
  if (anyTitleGrams.length && !shared && !latinShared && !anyTitleGrams.some((g) => coverGrams.has(g))) {
    add('mid', 'cover-title', '封面和标题', '封面上的字和标题说的不是一回事', '封面至少带上标题里最关键的那个词');
  }

  // ---------- 同质化：这一篇自己 ----------
  const inner = sig.inner;
  // 认不出是封面、内页还是结尾的页面，渲染器会直接报错
  pages.forEach((p, i) => {
    if (!p.alt && pageKind(p, layouts) === null) {
      add('high', 'page-kind', '第 ' + (i + 1) + ' 个页面', '认不出是封面、内页还是结尾（版式 ' + (p.layout || '（没写）') + '）',
        layouts.cover.includes(p.layout) && layouts.content.includes(p.layout) ? '这个版式两类页面都能用，写上 type：cover 或 content' : '写上 type 和有效的 layout');
    }
  });
  if (inner.length >= 3 && inner.every((l) => l === inner[0])) add('high', 'layout-monotony', '内页', '内页全是同一种版式（' + inner[0] + ' × ' + inner.length + '）', '按方案换两三种版式：表格、清单、对话、摘录卡轮着来');
  else if (inner.length >= 3 && inner.some((l, i) => i >= 2 && l === inner[i - 1] && l === inner[i - 2])) add('mid', 'layout-monotony', '内页', '连续三页用了同一种版式', '中间换一种版式');
  if (inner.length >= 3 && sig.innerCounts.every((n) => n && n === sig.innerCounts[0]) && sig.innerCounts[0] <= 4) {
    add('low', 'count-monotony', '内页', '每页都是 ' + sig.innerCounts[0] + ' 条，太整齐', '条数不必一样，有一页放 2 条、有一页放 6 条');
  }
  if (sig.cover === 'big-title' && sig.coverLines === 3 && sig.markAt === 1 && sig.hasKicker && sig.hasTagPills) {
    add('low', 'cover-template', '封面', '封面是模板的默认样子（三行标题、中间强调、小标签加胶囊标签）', '换一种封面版式，或者去掉胶囊标签、改变断行');
  }
  if (Array.isArray(cover.stickers) && cover.stickers.length > 2) add('low', 'stickers', '封面', '封面放了 ' + cover.stickers.length + ' 个 emoji 贴纸', '最多 2 个，或者不放');

  // ---------- 同质化：和之前几篇比 ----------
  const before = (Array.isArray(history) ? history : []).filter((h) => h && h.pages && h.title !== sig.title);
  const prev = before[before.length - 1];
  if (prev) {
    const lastTitle = '《' + prev.title + '》';
    if (prev.style === sig.style) add('high', 'same-style', '风格', '和上一篇' + lastTitle + '用了同一套风格（' + sig.style + '）', '用 plan 给的风格；上一篇用过的这次不用');
    if (prev.cover === sig.cover) add('high', 'same-cover', '封面', '和上一篇' + lastTitle + '用了同一种封面版式（' + sig.cover + '）', '换一种封面版式：大字报、备忘录、对话、便利贴、大数字');
    if (prev.recipe && sig.recipe && prev.recipe === sig.recipe) add('mid', 'same-recipe', '体裁', '和上一篇' + lastTitle + '是同一种体裁（' + sig.recipe + '）', '换 plan 里的另一种体裁');
    if (prev.inner.slice(0, 3).join(',') === inner.slice(0, 3).join(',') && inner.length >= 3) add('high', 'same-inner', '内页', '内页前三页的版式和上一篇' + lastTitle + '一样', '按方案给的内页顺序排');
    if (prev.pages === sig.pages) add('low', 'same-pages', '页数', '页数和上一篇一样（' + sig.pages + ' 张）', '这次多一点或少一点');
    if (prev.endLayout === sig.endLayout && prev.endTitle && prev.endTitle === sig.endTitle) add('mid', 'same-end', '结尾页', '结尾页的标题和上一篇一字不差', '换一句和这篇内容有关的行动召唤');
    if (prev.endText && prev.endText === sig.endText && sig.endText.length >= 6) add('mid', 'same-end', '结尾页', '结尾页的说明和上一篇一字不差', '换一句');
    if (prev.opening === sig.opening && ['date-lead', 'number'].includes(sig.opening)) add('mid', 'same-opening', '正文第一句', '开头的写法和上一篇一样（' + (sig.opening === 'date-lead' ? '日期导语' : '数字打头') + '）', '换一种开头：结论、提问、场景');
    for (const old of before.slice(-3)) if (dice(cjk(old.title), cjk(sig.title)) >= 0.6) { add('mid', 'same-title', '标题', '标题和《' + old.title + '》太像', '换一个角度起标题'); break; }
  }

  // ---------- 和方案对不对 ----------
  if (plan && plan.inner) {
    const meta2 = meta.recipe || null;
    if (plan.style && sig.style !== plan.style) add('mid', 'plan-style', '风格', '没按方案的风格（方案 ' + plan.style + '，实际 ' + sig.style + '）', 'meta.style 写成方案给的风格');
    if (plan.cover && sig.cover !== plan.cover) add('mid', 'plan-cover', '封面', '没按方案的封面版式（方案 ' + plan.cover + '，实际 ' + sig.cover + '）', '封面页的 layout 写成方案给的版式');
    if (plan.recipe && meta2 !== plan.recipe) add('low', 'plan-recipe', 'meta.recipe', 'meta.recipe 没写方案的体裁（' + plan.recipe + '）', '写上，下一篇 plan 才避得开这个体裁');
    if (plan.pages && sig.pages !== plan.pages) add('low', 'plan-pages', '页数', '页数和方案不同（方案 ' + plan.pages + '，实际 ' + sig.pages + '）', '按方案加减内页');
    if (plan.inner.join(',') !== inner.join(',')) add('low', 'plan-inner', '内页', '内页版式和方案不同', '方案：' + plan.inner.join(' → ') + '；实际：' + inner.join(' → '));
    if (plan.stickers === false && Array.isArray(cover.stickers) && cover.stickers.length) add('low', 'plan-stickers', '封面', '方案说不放贴纸，封面放了', '去掉 stickers 或写成 []');
    // 风格自带的贴纸不写在 deck 里也会出现：方案说不放，就得在封面页明确关掉
    if (plan.stickers === false && !Array.isArray(cover.stickers)) {
      const def = styleDef(styles, sig.style);
      if (def && Array.isArray(def.stickers) && def.stickers.length) {
        add('low', 'plan-stickers', '封面', '方案说不放贴纸，但「' + sig.style + '」风格默认带 ' + def.stickers.join('') , '封面页写 "stickers": []，结尾页也写上');
      }
    }
  }

  return {
    ...tally(findings), findings,
    metrics: {
      titleLength: titleLen, hooks, opening: sig.opening, paragraphs: paras.length, colloquial, numbers,
      style: sig.style, cover: sig.cover, inner, pages: sig.pages, comparedWith: before.length, plan: plan ? plan.recipe : null,
    },
    signature: sig,
  };
}

/** 检查结果的 Markdown：先给结论，再列要改的地方。 */
export function renderLintMarkdown(report, { title = '' } = {}) {
  const m = report.metrics;
  const lines = [];
  lines.push('## 检查结果' + (title ? '：' + title : ''));
  lines.push('');
  lines.push(report.pass ? '**通过**，得分 ' + report.score + '。' : '**不通过**，得分 ' + report.score + '：' +
    (report.high ? report.high + ' 项必须改；' : '') + (report.mid ? report.mid + ' 项建议改；' : '') + (report.low ? report.low + ' 项可以改' : '') +
    (report.high ? '' : '（没有必须改的项，但分数低于 ' + PASS_SCORE + '）'));
  lines.push('');
  lines.push('标题 ' + m.titleLength + ' 字，钩子：' + (m.hooks.length ? m.hooks.join('、') : '无') + '；开头：' + m.opening +
    '；正文 ' + m.paragraphs + ' 段，口语词 ' + m.colloquial + ' 处，数字 ' + m.numbers + ' 个；风格 ' + m.style + '，封面 ' + m.cover +
    '，内页 ' + m.inner.join(' → ') + '，共 ' + m.pages + ' 张' + (m.comparedWith ? '；和之前 ' + m.comparedWith + ' 篇比过' : '') + '。');
  if (report.findings.length) {
    lines.push('');
    lines.push('| 级别 | 位置 | 问题 | 怎么改 |');
    lines.push('|---|---|---|---|');
    for (const f of [...report.findings].sort((a, b) => WEIGHT[b.level] - WEIGHT[a.level])) {
      lines.push('| ' + [LEVEL_LABEL[f.level], f.where, f.message, f.fix].map((s) => String(s).replace(/\|/g, '／')).join(' | ') + ' |');
    }
  }
  lines.push('');
  return lines.join('\n');
}

export { dice };
