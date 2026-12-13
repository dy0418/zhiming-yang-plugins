// 引文核验的纯函数：题名规范化与相似度，PubMed、Europe PMC、Crossref 返回结果的解析与合并，全文取句。
// 不联网，所以可以单独测试。联网部分在 ../lookup-evidence.mjs。

// ---------- 文本 ----------

const ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

export function decodeEntities(s) {
  return String(s ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

export const stripTags = (s) => String(s ?? "").replace(/<\/?[a-zA-Z][^>]*>/g, " ");

/** 去标签、解实体、压空白。数据库返回的题名和期刊名常带 <i>、<sup> 这类标签。 */
export const clean = (s) => decodeEntities(stripTags(s)).replace(/\s+/g, " ").trim();

// ---------- 题名 ----------

/** 题名规范化：全角转半角、去标签和实体、只留字母和数字、统一小写。用来比较题名是否一致。 */
export function normalizeTitle(s) {
  return clean(s)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** 两个题名的相似度：1 完全一致，0 毫不相干。只比较规范化后的字母和数字。 */
export function similarity(a, b) {
  const x = normalizeTitle(a);
  const y = normalizeTitle(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  return Math.round((1 - levenshtein(x, y) / Math.max(x.length, y.length)) * 1000) / 1000;
}

/** 相似度换成人话。 */
export function matchLevel(sim) {
  return sim >= 0.98 ? "题名一致" : sim >= 0.9 ? "高度相近" : sim >= 0.75 ? "部分相符" : "不相符";
}

// ---------- 三家接口的返回结果解析成同一种记录 ----------
// 记录的字段：provider, doi, pmid, pmcid, title, journal, date, year, volume, issue, pages, authors, types, comments, citation, url

const lower = (s) => (s ? String(s).trim().toLowerCase() : "");

export function parsePubmedSummary(d) {
  if (!d || typeof d !== "object") return null;
  const ids = Object.fromEntries((d.articleids || []).map((x) => [x.idtype, String(x.value)]));
  const year = /(\d{4})/.exec(d.pubdate || "")?.[1] || /(\d{4})/.exec(d.epubdate || "")?.[1] || "";
  return {
    provider: "PubMed",
    pmid: d.uid ? String(d.uid) : "",
    doi: lower(ids.doi),
    pmcid: ids.pmc || "",
    title: clean(d.title || ""),
    journal: d.source || "",
    date: d.pubdate || d.epubdate || "",
    year,
    volume: d.volume || "",
    issue: d.issue || "",
    pages: d.pages || "",
    authors: (d.authors || []).filter((a) => a.authtype === "Author" && a.name).map((a) => a.name),
    types: (d.pubtype || []).map((t) => String(t)),
    comments: [],
    citation: "",
    url: d.uid ? `https://pubmed.ncbi.nlm.nih.gov/${d.uid}/` : "",
  };
}

/** 解析 PubMed efetch 返回的 XML（retmode=xml），一篇文献一条记录，摘要带小标题。 */
export function parsePubmedXml(xml) {
  const records = [];
  for (const m of String(xml || "").matchAll(/<PubmedArticle>[\s\S]*?<\/PubmedArticle>/g)) {
    const a = m[0];
    // 只认 PubmedData 里这篇文章自己的编号。参考文献列表里每条被引文献也带 ArticleId，不能混进来。
    const idList = /<PubmedData>[\s\S]*?<\/PubmedData>/.exec(a)?.[0] || "";
    const ids = {};
    for (const x of idList.matchAll(/<ArticleId IdType="([^"]+)"[^>]*>([^<]+)<\/ArticleId>/g)) if (!(x[1] in ids)) ids[x[1]] = x[2].trim();
    const summary = {
      pmid: /<PMID[^>]*>(\d+)<\/PMID>/.exec(a)?.[1] || "",
      title: clean(/<ArticleTitle[^>]*>([\s\S]*?)<\/ArticleTitle>/.exec(a)?.[1] || ""),
      journal: clean(/<ISOAbbreviation>([\s\S]*?)<\/ISOAbbreviation>/.exec(a)?.[1] || /<Journal>[\s\S]*?<Title>([\s\S]*?)<\/Title>/.exec(a)?.[1] || ""),
      year: /<JournalIssue[^>]*>[\s\S]*?<PubDate[^>]*>[\s\S]*?<Year>(\d{4})<\/Year>/.exec(a)?.[1] || "",
      volume: /<Volume>([\s\S]*?)<\/Volume>/.exec(a)?.[1]?.trim() || "",
      issue: /<Issue>([\s\S]*?)<\/Issue>/.exec(a)?.[1]?.trim() || "",
      pages: /<MedlinePgn>([\s\S]*?)<\/MedlinePgn>/.exec(a)?.[1]?.trim() || "",
      authors: [...a.matchAll(/<Author[^>]*>\s*<LastName>([^<]+)<\/LastName>\s*<ForeName>([^<]+)<\/ForeName>/g)].map(
        (x) => `${x[1].trim()} ${x[2].trim().split(/\s+/).map((p) => p[0]).join("")}`,
      ),
    };
    const abstract = [...a.matchAll(/<AbstractText([^>]*)>([\s\S]*?)<\/AbstractText>/g)].map((x) => ({
      label: clean(decodeEntities(/Label="([^"]*)"/.exec(x[1])?.[1] || "")),
      text: clean(x[2]),
    }));
    records.push({
      provider: "PubMed",
      pmid: summary.pmid,
      doi: lower(ids.doi),
      pmcid: ids.pmc || "",
      ...summary,
      date: "",
      types: [...a.matchAll(/<PublicationType[^>]*>([^<]+)<\/PublicationType>/g)].map((x) => x[1].trim()),
      comments: [...new Set([...a.matchAll(/<CommentsCorrections RefType="([^"]+)"/g)].map((x) => x[1]))],
      citation: "",
      url: summary.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${summary.pmid}/` : "",
      abstract,
    });
  }
  return records;
}

export function parseEpmc(r) {
  if (!r || typeof r !== "object") return null;
  const info = r.journalInfo || {};
  return {
    provider: "Europe PMC",
    pmid: r.pmid || "",
    doi: lower(r.doi),
    pmcid: r.pmcid || "",
    title: clean(r.title || ""),
    journal: info.journal?.title || r.journalTitle || "",
    date: r.firstPublicationDate || "",
    year: String(r.pubYear || ""),
    volume: info.volume || "",
    issue: info.issue || "",
    pages: r.pageInfo || "",
    authors: String(r.authorString || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    types: (r.pubTypeList?.pubType || []).map(String),
    comments: [],
    citation: "",
    url: r.source && r.id ? `https://europepmc.org/article/${r.source}/${r.id}` : "",
    abstract: r.abstractText ? [{ label: "", text: clean(r.abstractText) }] : undefined,
  };
}

export function parseCrossrefWork(m) {
  if (!m || typeof m !== "object") return null;
  const parts = (m.issued && m.issued["date-parts"] && m.issued["date-parts"][0]) || [];
  return {
    provider: "Crossref",
    pmid: "",
    doi: lower(m.DOI),
    pmcid: "",
    title: clean((m.title || [])[0] || (m["original-title"] || [])[0] || ""),
    journal: clean((m["container-title"] || [])[0] || ""),
    date: parts.length ? parts.map((n, i) => (i ? String(n).padStart(2, "0") : String(n))).join("-") : "",
    year: parts.length ? String(parts[0]) : "",
    volume: m.volume || "",
    issue: m.issue || "",
    pages: m.page || m["article-number"] || "",
    authors: (m.author || []).map((a) => [a.family, a.given].filter(Boolean).join(" ") || a.name || "").filter(Boolean),
    types: m.type ? [m.type] : [],
    comments: [],
    citation: typeof m.citation === "string" ? clean(m.citation) : "",
    url: m.URL || (m.DOI ? `https://doi.org/${m.DOI}` : ""),
  };
}

/** 把几家接口查到的同一条文献合成一条：按 DOI、PMID 认同一条，缺的字段互相补上，来源列全。 */
const isBlank = (x) => x === undefined || x === "" || (Array.isArray(x) && !x.length);

export function mergeRecords(records) {
  const merged = [];
  for (const r of records) {
    if (!r || (!r.title && !r.doi && !r.pmid)) continue;
    const hit = merged.find((m) => (r.doi && m.doi === r.doi) || (r.pmid && m.pmid === r.pmid));
    if (!hit) {
      merged.push({ ...r, providers: [r.provider] });
      continue;
    }
    for (const [k, v] of Object.entries(r)) {
      if (k === "provider" || isBlank(v)) continue;
      if (k === "comments") hit.comments = [...new Set([...(hit.comments || []), ...v])];
      else if (isBlank(hit[k])) hit[k] = v;
    }
    if (!hit.providers.includes(r.provider)) hit.providers.push(r.provider);
  }
  return merged;
}

// ---------- 需要提醒的情况 ----------

const CONCERN = {
  RetractionIn: "该文献已被撤稿",
  PartialRetractionIn: "该文献被部分撤稿",
  RetractionOf: "这篇本身就是撤稿声明",
  ExpressionOfConcernIn: "对该文献发表过关注声明",
  ErratumIn: "该文献有勘误",
  UpdateIn: "该文献有后续更新",
};

/** 撤稿、勘误、关注声明。PubMed 的文献类型和“相关评论”里都会标。 */
export function concernNotes(types = [], comments = []) {
  const flatTypes = types.map((t) => t.replace(/\s+/g, "").toLowerCase());
  const notes = [];
  for (const [key, msg] of Object.entries(CONCERN)) {
    if (flatTypes.includes(key.toLowerCase()) || comments.includes(key)) {
      notes.push(`${msg}（${key}）。引用前必须查清被撤稿、更正的具体内容。`);
    }
  }
  return notes;
}

// ---------- 成句 ----------

export function authorsBrief(list) {
  const a = (list || []).filter(Boolean);
  if (!a.length) return "";
  return a.length <= 3 ? a.join(", ") : `${a.slice(0, 3).join(", ")}，等`;
}

/** 参考文献格式的一条：作者. 题名. 期刊. 年;卷(期):页. doi */
export function formatCitation(r) {
  const authors = r.authors?.length ? `${authorsBrief(r.authors)}. ` : "";
  const title = r.title ? `${r.title.replace(/[.。]\s*$/, "")}. ` : "";
  const journal = r.journal ? `${r.journal}. ` : "";
  const where = r.year ? `${r.year}${r.volume ? `;${r.volume}${r.issue ? `(${r.issue})` : ""}` : ""}${r.pages ? `:${r.pages}` : ""}` : r.date;
  return `${authors}${title}${journal}${where ? `${where}. ` : ""}${r.doi ? `doi:${r.doi}` : ""}`.trim();
}

// ---------- 全文取句 ----------

/** JATS/XML 全文转成一行一句的纯文本；表格的一行并在一行里，单元格用竖线隔开。 */
export function xmlToText(xml) {
  return decodeEntities(
    String(xml || "")
      .replace(/<\?[\s\S]*?\?>/g, "")
      .replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\]\s*)?>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<xref[^>]*>[\s\S]*?<\/xref>/g, "")
      .replace(/<\/(td|th)>/gi, " | ")
      .replace(/<\/(p|title|label|tr|caption|abstract|list-item|ref)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/**
 * 在逐句文本里找正则命中的地方，连同前后各 context 个字符一起返回。
 * 只在一行（一句或一行表格）之内取上下文，不会把不相干的两句拼在一起。
 */
export function grepWindows(lines, pattern, { context = 240, max = 12 } = {}) {
  const re = new RegExp(pattern, "gi");
  const windows = [];
  let total = 0;
  for (const line of lines) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(line))) {
      total++;
      if (windows.length < max) {
        const start = Math.max(0, m.index - context);
        const end = Math.min(line.length, m.index + m[0].length + context);
        windows.push({
          before: line.slice(start, m.index),
          match: m[0],
          after: line.slice(m.index + m[0].length, end),
          clipped: start > 0 || end < line.length,
        });
      }
      if (!m[0].length) re.lastIndex++;
    }
  }
  return { windows, total };
}
