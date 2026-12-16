// 来源复核的纯函数部分：网页转文本、国标检索结果解析、各类型来源的比对、条例 Word 原文的条文切分与锚点检查。
// 不联网，verify.mjs 负责抓取后把内容交给这里比对；测试直接拿保存下来的页面片段调用。

/** 网页转纯文本：去掉脚本、样式和标签，还原常见实体，压掉多余空白 */
export function htmlToText(html) {
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", times: "×", minus: "−", deg: "°", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "—", ndash: "–", ensp: " ", emsp: " " };
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&([a-z]+|#x?[0-9a-f]+);/gi, (whole, name) => {
      if (name[0] === "#") {
        const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      return name in entities ? entities[name] : whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** 解码响应体：按响应头里的字符集，没有就按 UTF-8 */
export function decodeBody(buffer, contentType) {
  const charset = /charset=([\w-]+)/i.exec(contentType ?? "")?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(buffer);
  } catch {
    return buffer.toString("utf8");
  }
}

/** 国标检索页里的每一行标准 */
const ROW_RE = /(\d+)\s+(GB(?:\/[TZ])?\s*[\d.]+(?:[-—–]\d{4})?)\s+(采\s+)?(.+?)\s+(强标|推标|指导)\s+(现行|即将实施|废止|被代替)\s+(\d{4}-\d{2}-\d{2})(?:\s+(\d{4}-\d{2}-\d{2}))?\s+查看详细/g;
export function parseStandardRows(text) {
  const rows = [];
  for (const match of text.matchAll(ROW_RE)) {
    rows.push({ index: Number(match[1]), no: match[2].replace(/\s+/g, " "), adopted: Boolean(match[3]), name: match[4].trim(), kind: match[5], status: match[6], published: match[7], effective: match[8] ?? "" });
  }
  return rows;
}

const includes = (text, needle) => text.toLowerCase().includes(String(needle).toLowerCase());
const missingOf = (text, expect) => (expect ?? []).filter((needle) => !includes(text, needle));

export function openstdSourcesOf(groups) {
  return groups.map((group) => ({
    id: group.id ?? `std-${group.keyword}`,
    type: "openstd",
    title: `国标检索：${group.title ?? group.keyword}`,
    keyword: group.keyword,
    expect: group.expect,
    url: `https://openstd.samr.gov.cn/bzgk/gb/std_list?p.p2=${encodeURIComponent(group.keyword)}`,
  }));
}

/** 普通网页：期望的字符串都要在正文里 */
export function checkPage(html, expect) {
  const text = htmlToText(html);
  if (!text.length) return { state: "missing", detail: ["页面抓到了但正文是空的（可能是脚本渲染的页面）"] };
  const missing = missingOf(text, expect);
  return missing.length ? { state: "missing", detail: missing.map((needle) => `页面上找不到「${needle}」`) } : { state: "ok", detail: [] };
}

/** GitHub 最新 release：和登记时的标签比对（不填 expectTag 就只报告当前标签） */
export function checkRelease(json, expectTag) {
  const tag = json?.tag_name ?? "";
  const published = (json?.published_at ?? "").slice(0, 10);
  if (expectTag && tag !== expectTag) return { state: "changed", detail: [`最新 release 是 ${tag}（${published}），登记时是 ${expectTag}`] };
  return { state: "ok", detail: [`最新 release ${tag}（${published}）`] };
}

/** 国标检索结果：期望的标准都要查得到、状态不变；真正新出现的标准也报出来。 */
export function checkOpenstd(html, expect) {
  const rows = parseStandardRows(htmlToText(html));
  const problems = [];
  for (const expected of expect ?? []) {
    const found = rows.find((row) => row.no === expected.no);
    if (!found) problems.push(`没有查到 ${expected.no}（${expected.name}）`);
    else if (found.status !== expected.status) problems.push(`${expected.no} 的状态从「${expected.status}」变成「${found.status}」（发布 ${found.published}${found.effective ? `，实施 ${found.effective}` : ""}）`);
    else if (found.effective && found.effective !== "2024-06-01") problems.push(`${expected.no} 的实施日期变成了 ${found.effective}（登记时是 2024-06-01）`);
  }
  const fresh = rows.filter((row) => !(expect ?? []).some((expected) => expected.no === row.no));
  for (const row of fresh) problems.push(`新出现 ${row.no} ${row.name}（${row.status}，发布 ${row.published}${row.effective ? `，实施 ${row.effective}` : ""}）`);
  if (!rows.length) problems.push("检索结果是空的");
  return problems.length ? { state: "changed", detail: problems } : { state: "ok", detail: [`${rows.length} 条标准的编号和状态都没变`] };
}

// ---------- 条例 Word 原文：解出条文并核对锚点 ----------

const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
export function cnNum(s) {
  let total = 0;
  let d = 0;
  for (const ch of s) {
    if (ch in CN_DIGITS) d = CN_DIGITS[ch];
    else if (ch === "十") {
      total += (d || 1) * 10;
      d = 0;
    } else if (ch === "百" || ch === "千") {
      total += d * (ch === "百" ? 100 : 1000);
      d = 0;
    }
  }
  return total + d;
}

const decodeEntities = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");

/** 从 docx（zip 缓冲）里抽出 word/document.xml 的段落文本 */
export function docxParagraphs(buffer, zipEntryOf) {
  const xml = zipEntryOf(buffer, "word/document.xml").toString("utf8");
  const paras = [];
  for (const m of xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>|<w:p\/>/g)) {
    let s = "";
    for (const t of m[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)) {
      s += t[0].startsWith("<w:t") ? t[1] : " ";
    }
    s = decodeEntities(s).replace(/\s+/g, " ").trim();
    if (s) paras.push(s);
  }
  return paras;
}

const RE_ARTICLE = /^第([一二三四五六七八九十百千零〇]+)条(?:之([一二三四五六七八九十]+))?/;
const RE_HEADING = /^(?:第[一二三四五六七八九十]+([编章节])\s*\S.*|[附总]\s*则)$/;

/** 把段落切成条文数组 [{ n, label, text }]。只在条号递增时认定为新的一条。 */
export function segmentArticles(paragraphs) {
  const articles = [];
  let last = 0;
  let cur = null;
  for (const text of paragraphs) {
    if (text.length <= 60 && RE_HEADING.exec(text)) {
      cur = null;
      continue;
    }
    const m = RE_ARTICLE.exec(text);
    if (m) {
      const n = cnNum(m[1]) + (m[2] ? cnNum(m[2]) / 10 : 0);
      if (n > last && n < Math.floor(last + 1e-6) + 3) {
        cur = { n, label: `第${m[1]}条${m[2] ? "之" + m[2] : ""}`, text: text.slice(m[0].length).trim() };
        articles.push(cur);
        last = n;
        continue;
      }
    }
    if (cur) cur.text = `${cur.text} ${text}`.trim();
  }
  return articles;
}

/** 条文锚点核对：每条锚点指定条号和应出现的短语，缺一个就报出来。返回 [{article, state, detail}] */
export function checkFlkAnchors(law, anchors) {
  const byN = new Map(law.articles.map((a) => [a.n, a]));
  const results = [];
  for (const anchor of anchors ?? []) {
    const art = byN.get(anchor.article);
    if (!art) {
      results.push({ article: anchor.article, state: "missing", detail: [`原文里没有第${anchor.article}条（全文只有 ${law.articles.length} 条）`] });
      continue;
    }
    const missing = missingOf(art.text, anchor.expect);
    results.push(missing.length ? { article: anchor.article, state: "changed", detail: missing.map((needle) => `第${anchor.article}条里找不到「${needle}」`) } : { article: anchor.article, state: "ok", detail: [] });
  }
  return results;
}

/** 版本提示：下载到的法条文本上有没有时效性红旗 */
export function flkStatusNotes(law) {
  const notes = [];
  if (law.sxx === 2) notes.push("该文本标注「已修改」，引用条文前先看有没有被修改决定改动。");
  if (law.sxx === 1) notes.push("该文本已废止，不能再作为现行依据。");
  if (law.sxx === 4) notes.push("该文本尚未生效。");
  if (law.sxx == null) notes.push("数据库未标注该文本的时效性，人工确认后引用。");
  return notes;
}
