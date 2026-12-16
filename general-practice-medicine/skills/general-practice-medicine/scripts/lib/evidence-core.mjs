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

// 题名和期刊名里的 <i>、<sup> 是行内格式，去掉时不能留下空格（中文题名里会多出“（ 测试 ）”这样的空当）
export const stripTags = (s) => String(s ?? "").replace(/<\/?[a-zA-Z][^>]*>/g, "");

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

/** 一段规范化题名是否是另一段的开头。PubMed 常在题名后面挂副标题或协作组名，这种情形不能按“不相符”处理。 */
export function titleContains(a, b) {
  const x = normalizeTitle(a);
  const y = normalizeTitle(b);
  return x !== y && !!x && !!y && (x.startsWith(y) || y.startsWith(x));
}

/** 两个题名的相似度：1 完全一致，0 毫不相干。只比较规范化后的字母和数字。 */
export function similarity(a, b) {
  const x = normalizeTitle(a);
  const y = normalizeTitle(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const byEdit = 1 - levenshtein(x, y) / Math.max(x.length, y.length);
  // 一段是另一段的开头：短的越长、占长的比例越高，越接近一致
  const byContainment = titleContains(a, b) ? 0.85 + (0.13 * Math.min(x.length, y.length)) / Math.max(x.length, y.length) : 0;
  return Math.round(Math.max(byEdit, byContainment) * 1000) / 1000;
}

/** 相似度换成人话。 */
export function matchLevel(sim) {
  return sim >= 0.98 ? "题名一致" : sim >= 0.9 ? "高度相近" : sim >= 0.75 ? "部分相符" : "不相符";
}

/** DOI 统一成可比的小写形式：去掉 doi: 前缀、doi.org 网址和结尾的标点。 */
export function normalizeDoi(s) {
  return String(s ?? "")
    .trim()
    .replace(/^doi:\s*/i, "")
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .toLowerCase()
    .replace(/[.,;]+$/, "");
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

// 出版社、机构的图书和文档（WHO、ADA 这些机构的指南常常是这样收录的），记成 kind: "book"。
// 题名在 BookTitle（或章节的 ArticleTitle）里，“期刊”一栏放出版方。
function parsePubmedBook(a) {
  const doc = /<BookDocument>([\s\S]*?)<\/BookDocument>/.exec(a)?.[1] || a;
  const pmid = /<PMID[^>]*>(\d+)<\/PMID>/.exec(doc)?.[1] || "";
  const ids = {};
  for (const x of doc.matchAll(/<ArticleId IdType="([^"]+)"[^>]*>([^<]+)<\/ArticleId>/g)) if (!(x[1] in ids)) ids[x[1]] = x[2].trim();
  const book = clean(/<BookTitle[^>]*>([\s\S]*?)<\/BookTitle>/.exec(doc)?.[1] || "");
  const publisher = clean(/<PublisherName>([\s\S]*?)<\/PublisherName>/.exec(doc)?.[1] || "");
  const location = clean(/<PublisherLocation>([\s\S]*?)<\/PublisherLocation>/.exec(doc)?.[1] || "");
  const authors = [...doc.matchAll(/<Author[^>]*>\s*<(LastName|CollectiveName)>([^<]+)<\/(?:LastName|CollectiveName)>(?:\s*<ForeName>([^<]+)<\/ForeName>)?/g)].map((x) =>
    x[1] === "CollectiveName" ? x[2].trim() : `${x[2].trim()} ${x[3] ? x[3].trim().split(/\s+/).map((p) => p[0]).join("") : ""}`.trim(),
  );
  const abstract = [...doc.matchAll(/<AbstractText([^>]*)>([\s\S]*?)<\/AbstractText>/g)].map((x) => ({
    label: clean(decodeEntities(/Label="([^"]*)"/.exec(x[1])?.[1] || "")),
    text: clean(x[2]),
  }));
  return {
    provider: "PubMed",
    kind: "book",
    pmid,
    doi: lower(ids.doi),
    pmcid: ids.pmc || "",
    title: clean(/<ArticleTitle[^>]*>([\s\S]*?)<\/ArticleTitle>/.exec(doc)?.[1] || book),
    book,
    journal: publisher,
    publisher,
    location,
    date: "",
    year: /<PubDate[^>]*>[\s\S]*?<Year>(\d{4})<\/Year>/.exec(doc)?.[1] || "",
    volume: "",
    issue: "",
    pages: "",
    authors,
    types: [...doc.matchAll(/<PublicationType[^>]*>([^<]+)<\/PublicationType>/g)].map((x) => x[1].trim()),
    comments: [],
    corrections: [],
    citation: "",
    url: pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : "",
    abstract,
  };
}

/** 解析 PubMed efetch 返回的 XML（retmode=xml），一篇文献一条记录，摘要带小标题。期刊论文和图书文档都认。 */
export function parsePubmedXml(xml) {
  const records = [];
  for (const m of String(xml || "").matchAll(/<PubmedArticle>[\s\S]*?<\/PubmedArticle>|<PubmedBookArticle>[\s\S]*?<\/PubmedBookArticle>/g)) {
    if (m[0].startsWith("<PubmedBookArticle")) {
      records.push(parsePubmedBook(m[0]));
      continue;
    }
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
    // “相关评论”的明细：撤稿、勘误、关注声明各发表在哪里（出处和 PMID），提醒时带上，才知道去哪里看更正的内容。
    // 这个列表在 MedlineCitation 下面，所以要在整篇文献的范围内找；它只会说这篇文献自己的事。
    const corrections = [...a.matchAll(/<CommentsCorrections RefType="([^"]+)"[^>]*>([\s\S]*?)<\/CommentsCorrections>/g)].map((x) => ({
      type: x[1],
      pmid: /<PMID[^>]*>\s*(\d+)\s*<\/PMID>/.exec(x[2])?.[1] || "",
      source: clean(/<RefSource>([\s\S]*?)<\/RefSource>/.exec(x[2])?.[1] || ""),
    }));
    records.push({
      provider: "PubMed",
      pmid: summary.pmid,
      doi: lower(ids.doi),
      pmcid: ids.pmc || "",
      ...summary,
      date: "",
      types: [...a.matchAll(/<PublicationType[^>]*>([^<]+)<\/PublicationType>/g)].map((x) => x[1].trim()),
      comments: [...new Set(corrections.map((c) => c.type))],
      corrections,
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
      .map((s) => s.trim().replace(/\.$/, ""))
      .filter((s) => s && s !== "et al"),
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
    authors: (m.author || []).map((a) => [a.family, a.given].filter(Boolean).join(" ") || a.name || "").filter(Boolean).map((s) => s.trim().replace(/\.$/, "")),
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

// type 是 PubMed 的文献类型（去空格、小写后整串相等），ref 是“相关评论”的 RefType。两套措辞不同，不能混着比。
const CONCERN = [
  { ref: "RetractionIn", type: "retractedpublication", msg: "该文献已被撤稿" },
  { ref: "PartialRetractionIn", msg: "该文献被部分撤稿" },
  { ref: "RetractionOf", type: "retractionofpublication", msg: "这篇本身就是撤稿声明" },
  { ref: "ExpressionOfConcernIn", type: "expressionofconcern", msg: "对该文献发表过关注声明" },
  { ref: "ErratumIn", msg: "该文献有勘误" },
  { ref: "UpdateIn", msg: "该文献有后续更新" },
];

/**
 * 撤稿、勘误、关注声明。PubMed 的文献类型和“相关评论”里都会标。
 * corrections 是“相关评论”的明细（类型、出处、PMID），带上它是为了让人知道去哪里看更正的内容。
 */
export function concernNotes(types = [], comments = [], corrections = []) {
  const flatTypes = types.map((t) => t.replace(/\s+/g, "").toLowerCase());
  const notes = [];
  for (const c of CONCERN) {
    if ((c.type && flatTypes.includes(c.type)) || comments.includes(c.ref)) {
      const where = corrections
        .filter((x) => x.type === c.ref)
        .map((x) => `${x.source}${x.pmid ? `（PMID ${x.pmid}）` : ""}`.trim())
        .filter(Boolean)
        .join("；");
      notes.push(`${c.msg}（${c.ref}${where ? `：${where}` : ""}）。引用前必须查清被撤稿、更正的具体内容。`);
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
  const title = r.title?.replace(/[.。]\s*$/, "");
  // 图书和文档：题名后面接出版方、出版地和年份，不写成期刊的“年;卷(期):页”
  if (r.kind === "book") {
    const head = [authorsBrief(r.authors), title].filter(Boolean).join(". ");
    const where = [[r.publisher, r.location].filter(Boolean).join(", "), r.year].filter(Boolean).join("; ");
    return `${head ? `${head}. ` : ""}${where ? `${where}. ` : ""}${r.doi ? `doi:${r.doi}` : r.pmid ? `PMID ${r.pmid}` : ""}`.trim();
  }
  const head = [authorsBrief(r.authors), title].filter(Boolean).join(". ");
  const locator = r.year
    ? `${r.year}${r.volume ? `;${r.volume}${r.issue ? `(${r.issue})` : ""}` : ""}${r.pages ? `:${r.pages}` : ""}`
    : r.date || "";
  const tail = [r.journal, locator].filter(Boolean).join(". ");
  const body = [head, tail].filter(Boolean).join(". ");
  return body ? body + (r.doi ? `. doi:${r.doi}` : "") : "";
}

// ---------- 全文取句 ----------

/** JATS/XML 全文转成一行一句的纯文本；表格的一行并在一行里，单元格用竖线隔开。 */
export function xmlToText(xml) {
  const doc = String(xml || "");
  // 丢掉题录区和参考文献：期刊名、作者、单位、版权、邮箱、文后引用全是零碎的标签，拼成“句子”没有意义，
  // 关键词却会在那里最先命中。摘要虽然在题录区里，要单独留出来。
  // 正文之后的表格分组（floats-group）和附录要留：PMC 的作者稿常把表格排在正文后面，关键数字多半在表里。
  const abstracts = [...doc.matchAll(/<abstract[^>]*>[\s\S]*?<\/abstract>/g)].map((m) => m[0]);
  const rest = doc.replace(/<front>[\s\S]*?<\/front>/, "").replace(/<ref-list[\s\S]*?<\/ref-list>/g, "");
  return decodeEntities(
    [...abstracts, rest]
      .join("\n")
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
