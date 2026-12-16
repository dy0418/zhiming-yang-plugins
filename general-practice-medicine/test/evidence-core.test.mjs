// 引文核验的纯函数的测试：题名相似度、三家接口返回结果的解析与合并、全文取句。不联网；样例数据是构造的。
import test from "node:test";
import assert from "node:assert/strict";
import {
  authorsBrief,
  clean,
  concernNotes,
  decodeEntities,
  formatCitation,
  grepWindows,
  levenshtein,
  matchLevel,
  mergeRecords,
  normalizeDoi,
  normalizeTitle,
  parseCrossrefWork,
  parseEpmc,
  parsePubmedSummary,
  parsePubmedXml,
  similarity,
  titleContains,
  xmlToText,
} from "../skills/general-practice-medicine/scripts/lib/evidence-core.mjs";

// ---------- 文本 ----------

test("实体解码、去标签、压空白", () => {
  assert.equal(decodeEntities("R &lt; 0.0001 &amp; A &amp;amp; B"), "R < 0.0001 & A &amp; B");
  assert.equal(decodeEntities("&#20013;&#x56FD; &#233;"), "中国 é");
  assert.equal(decodeEntities("&nbsp;"), " ");
  assert.equal(clean("Estimate <i>GFR</i>  without&#160;Race."), "Estimate GFR without Race.");
  assert.equal(clean(undefined), "");
});

test("题名规范化：不分大小写、标点、全角半角、空格", () => {
  assert.equal(normalizeTitle("GFR&nbsp;without&nbsp;Race"), "gfrwithoutrace");
  assert.equal(normalizeTitle("中国高血压防治指南（2024年修订版）"), normalizeTitle("中国高血压防治指南(2024年修订版)"));
  assert.equal(normalizeTitle("Ａ１Ｃ assay"), normalizeTitle("A1C ASSAY"));
});

// ---------- 相似度 ----------

test("编辑距离", () => {
  assert.equal(levenshtein("", ""), 0);
  assert.equal(levenshtein("abc", ""), 3);
  assert.equal(levenshtein("kitten", "sitting"), 3);
  assert.equal(levenshtein("abc", "abc"), 0);
});

test("相似度：只差大小写和标点是 1；差一个词的题名在 0.9 上下", () => {
  assert.equal(similarity("A simple tool to identify Asian women at increased risk of osteoporosis", "A Simple Tool to Identify Asian Women at Increased Risk of Osteoporosis."), 1);
  assert.equal(similarity("Translating the A1C assay into estimated mean glucose values", "Translating the A1C assay into estimated average glucose values."), 0.909);
  assert.ok(similarity("Guideline for hypertension", "Insomnia in children") < 0.5);
  assert.equal(similarity("", "abc"), 0);
});

test("相似度：数据库的题名后面挂着副标题或协作组名时，不能按不相符处理", () => {
  const mine = "The AUDIT alcohol consumption questions (AUDIT-C): an effective brief screening test for problem drinking";
  const theirs = `${mine}. Ambulatory Care Quality Improvement Project (ACQUIP). Alcohol Use Disorders Identification Test.`;
  assert.equal(titleContains(theirs, mine), true);
  assert.ok(similarity(mine, theirs) >= 0.9, `实际是 ${similarity(mine, theirs)}`);
  // 只是开头相同但短得多的，不能算高度相近
  assert.ok(similarity("The AUDIT", theirs) < 0.9);
  assert.equal(titleContains("abc", "abc"), false);
  assert.equal(titleContains("", "abc"), false);
});

test("DOI 的规范化：去网址前缀、去 doi: 前缀、小写、去结尾标点", () => {
  assert.equal(normalizeDoi(" 10.1056/NEJMoa2102953 "), "10.1056/nejmoa2102953");
  assert.equal(normalizeDoi("https://doi.org/10.1056/NEJMoa2102953"), "10.1056/nejmoa2102953");
  assert.equal(normalizeDoi("http://dx.doi.org/10.1002/hbm.10086."), "10.1002/hbm.10086");
  assert.equal(normalizeDoi("doi:10.2337/dc08-0545"), "10.2337/dc08-0545");
  assert.equal(normalizeDoi("10.9999/ABC,X"), "10.9999/abc,x"); // 只去结尾的标点，中间的保留
  assert.equal(normalizeDoi(""), "");
  assert.equal(normalizeDoi(null), "");
});

test("相似度换成人话", () => {
  assert.equal(matchLevel(1), "题名一致");
  assert.equal(matchLevel(0.98), "题名一致");
  assert.equal(matchLevel(0.95), "高度相近");
  assert.equal(matchLevel(0.9), "高度相近");
  assert.equal(matchLevel(0.8), "部分相符");
  assert.equal(matchLevel(0.2), "不相符");
});

// ---------- 解析 ----------

const DOCUM = {
  uid: "34554658",
  title: "New Creatinine- and Cystatin C-Based Equations to Estimate <i>GFR</i> without Race.",
  source: "N Engl J Med",
  pubdate: "2021 Sep 30",
  epubdate: "2021 Sep 23",
  volume: "385",
  issue: "19",
  pages: "1737-1749",
  authors: [
    { authtype: "Author", name: "Inker LA" },
    { authtype: "Author", name: "Eneanya ND" },
    { authtype: "Author", name: "Coresh J" },
    { authtype: "Collector", name: "Somebody Else" },
  ],
  articleids: [
    { idtype: "doi", value: "10.1056/NEJMoa2102953" },
    { idtype: "pmc", value: "PMC8822996" },
  ],
  pubtype: ["Journal Article", "Research Support, N.I.H., Extramural"],
};

test("解析 PubMed 的题录（esummary）", () => {
  const r = parsePubmedSummary(DOCUM);
  assert.equal(r.pmid, "34554658");
  assert.equal(r.doi, "10.1056/nejmoa2102953");
  assert.equal(r.pmcid, "PMC8822996");
  assert.equal(r.title, "New Creatinine- and Cystatin C-Based Equations to Estimate GFR without Race.");
  assert.equal(r.journal, "N Engl J Med");
  assert.equal(r.year, "2021");
  assert.equal(r.volume, "385");
  assert.deepEqual(r.authors, ["Inker LA", "Eneanya ND", "Coresh J"]); // 资料收集者不算作者
  assert.equal(r.url, "https://pubmed.ncbi.nlm.nih.gov/34554658/");
  assert.equal(r.provider, "PubMed");
  // 年份只在电子出版日期里时也能取到
  assert.equal(parsePubmedSummary({ ...DOCUM, pubdate: "", epubdate: "2022 Jan 5" }).year, "2022");
  // 无效编号返回的条目没有题名
  assert.equal(parsePubmedSummary({ uid: "1", error: "cannot get document summary" }).title, "");
  assert.equal(parsePubmedSummary(null), null);
});

const XML = `<?xml version="1.0" ?>
<!DOCTYPE PubmedArticleSet PUBLIC "-//NLM//DTD PubMedArticle, 1st January 2024//EN" "https://example.invalid/dtd.dtd">
<PubmedArticleSet>
<PubmedArticle>
<MedlineCitation Status="MEDLINE" Owner="NLM">
<PMID Version="1">18540046</PMID>
<Article PubModel="Print-Electronic">
<Journal><ISOAbbreviation>Diabetes Care</ISOAbbreviation><Title>Diabetes care</Title><JournalIssue><PubDate><Year>2008</Year><Month>Aug</Month></PubDate></JournalIssue></Journal>
<ArticleTitle>Translating the A1C assay into estimated average glucose values.</ArticleTitle>
<ELocationID EIdType="doi" ValidYN="Y">10.2337/dc08-0545</ELocationID>
<AuthorList><Author><LastName>Nathan</LastName><ForeName>David M</ForeName></Author><Author><LastName>Kuenen</LastName><ForeName>J</ForeName></Author></AuthorList>
<Abstract><AbstractText Label="OBJECTIVE" NlmCategory="OBJECTIVE">The A1C-derived &amp; average glucose.</AbstractText><AbstractText Label="RESULTS">ADAG = 28.7 × A1C − 46.7 (R &lt; 0.0001).</AbstractText></Abstract>
<PublicationTypeList><PublicationType>Journal Article</PublicationType><PublicationType>Multicenter Study</PublicationType></PublicationTypeList>
</Article>
<CommentsCorrectionsList><CommentsCorrections RefType="ErratumIn"><PMID Version="1">99999999</PMID><RefSource>Diabetes Care. 2009</RefSource></CommentsCorrections></CommentsCorrectionsList>
</MedlineCitation>
<PubmedData>
<ArticleIdList><ArticleId IdType="pubmed">18540046</ArticleId><ArticleId IdType="doi">10.2337/dc08-0545</ArticleId><ArticleId IdType="pmc">PMC2742903</ArticleId></ArticleIdList>
<ReferenceList><Reference><ArticleIdList><ArticleId IdType="pmc">PMC0000001</ArticleId><ArticleId IdType="doi">10.1000/not-this-article</ArticleId></ArticleIdList></Reference></ReferenceList>
</PubmedData>
</PubmedArticle>
</PubmedArticleSet>`;

const BOOK = `<PubmedArticleSet><PubmedBookArticle><BookDocument><PMID Version="1">34495610</PMID>
<ArticleIdList><ArticleId IdType="bookaccession">NBK573631</ArticleId></ArticleIdList>
<Book><Publisher><PublisherName>World Health Organization</PublisherName><PublisherLocation>Geneva</PublisherLocation></Publisher>
<BookTitle book="x">Guideline for the pharmacological treatment of hypertension in adults</BookTitle><PubDate><Year>2021</Year></PubDate></Book>
<AuthorList><Author><CollectiveName>World Health Organization</CollectiveName></Author></AuthorList><Language>eng</Language>
<PublicationType UI="D016454">Review</PublicationType><PublicationType UI="D017065">Practice Guideline</PublicationType>
<Abstract><AbstractText>The 2021 WHO hypertension guideline aims to provide guidance.</AbstractText></Abstract>
</BookDocument></PubmedBookArticle></PubmedArticleSet>`;

test("解析 PubMed 的图书和文档记录：机构的指南常按这一类收录，不能报成“没有找到”", () => {
  const [r] = parsePubmedXml(BOOK);
  assert.equal(r.kind, "book");
  assert.equal(r.pmid, "34495610");
  assert.equal(r.title, "Guideline for the pharmacological treatment of hypertension in adults");
  assert.equal(r.book, "Guideline for the pharmacological treatment of hypertension in adults");
  assert.equal(r.publisher, "World Health Organization");
  assert.equal(r.location, "Geneva");
  assert.equal(r.journal, "World Health Organization");
  assert.equal(r.year, "2021");
  assert.deepEqual(r.authors, ["World Health Organization"]);
  assert.deepEqual(r.types, ["Review", "Practice Guideline"]);
  assert.deepEqual(r.abstract, [{ label: "", text: "The 2021 WHO hypertension guideline aims to provide guidance." }]);
  assert.equal(r.url, "https://pubmed.ncbi.nlm.nih.gov/34495610/");
  // 引用格式：题名后接出版方、出版地和年份，不写成期刊的卷期页
  assert.equal(formatCitation(r), "World Health Organization. Guideline for the pharmacological treatment of hypertension in adults. World Health Organization, Geneva; 2021. PMID 34495610");
  // 论文和图书混在同一次返回里，各解析各的
  const both = parsePubmedXml(BOOK + XML);
  assert.equal(both.length, 2);
  assert.equal(both[0].kind, "book");
  assert.equal(both[1].pmid, "18540046");
  assert.equal(both[1].kind, undefined);
});

test("解析 PubMed 的 XML（efetch）：摘要带小标题，编号只认这篇文献自己的", () => {
  const records = parsePubmedXml(XML);
  assert.equal(records.length, 1);
  const r = records[0];
  assert.equal(r.pmid, "18540046");
  assert.equal(r.doi, "10.2337/dc08-0545");
  assert.equal(r.pmcid, "PMC2742903"); // 参考文献列表里的 PMC0000001 不能混进来
  assert.equal(r.journal, "Diabetes Care"); // 用标准缩写
  assert.equal(r.year, "2008");
  assert.equal(r.title, "Translating the A1C assay into estimated average glucose values.");
  assert.deepEqual(r.authors, ["Nathan DM", "Kuenen J"]);
  assert.deepEqual(r.abstract, [
    { label: "OBJECTIVE", text: "The A1C-derived & average glucose." },
    { label: "RESULTS", text: "ADAG = 28.7 × A1C − 46.7 (R < 0.0001)." },
  ]);
  assert.deepEqual(r.types, ["Journal Article", "Multicenter Study"]);
  assert.deepEqual(r.comments, ["ErratumIn"]);
  // 勘误发表在哪里也要带上，否则“有勘误”的提醒没法跟进
  assert.deepEqual(r.corrections, [{ type: "ErratumIn", pmid: "99999999", source: "Diabetes Care. 2009" }]);
  assert.deepEqual(parsePubmedXml("<PubmedArticleSet></PubmedArticleSet>"), []);
  assert.deepEqual(parsePubmedXml(""), []);
});

test("解析 Crossref 的记录：中文期刊只给整条引文，作者可能是机构名", () => {
  const r = parseCrossrefWork({
    DOI: "10.9999/EXAMPLE.2024.07.002",
    title: ["示例指南（<i>测试数据</i>）"],
    "container-title": ["示例杂志"],
    issued: { "date-parts": [[2024, 7]] },
    author: [{ name: "示例修订委员会" }],
    type: "journal-article",
    volume: "32",
    issue: "7",
    page: "603-700",
    citation: "示例杂志, 2024,32(7):603-700.",
    URL: "https://doi.org/10.9999/example.2024.07.002",
  });
  assert.equal(r.doi, "10.9999/example.2024.07.002");
  assert.equal(r.title, "示例指南（测试数据）");
  assert.equal(r.journal, "示例杂志");
  assert.equal(r.year, "2024");
  assert.equal(r.date, "2024-07");
  assert.equal(r.pages, "603-700");
  assert.deepEqual(r.authors, ["示例修订委员会"]);
  assert.equal(r.citation, "示例杂志, 2024,32(7):603-700.");
  assert.equal(r.provider, "Crossref");
  assert.equal(parseCrossrefWork(null), null);
});

test("解析 Europe PMC 的记录：作者串拆开，去掉“et al.”", () => {
  const r = parseEpmc({
    id: "11580084",
    source: "MED",
    pmid: "11580084",
    doi: "10.1007/S001980170070",
    title: "A simple tool to identify asian women at increased risk of osteoporosis.",
    authorString: "Koh LK, Sedrine WB, Torralba TP, et al.",
    journalTitle: "Osteoporos Int",
    pubYear: "2001",
    firstPublicationDate: "2001-01-01",
    pageInfo: "699-705",
  });
  assert.equal(r.doi, "10.1007/s001980170070"); // 统一成小写
  assert.deepEqual(r.authors, ["Koh LK", "Sedrine WB", "Torralba TP"]);
  assert.equal(r.url, "https://europepmc.org/article/MED/11580084");
  assert.equal(r.year, "2001");
  assert.equal(parseEpmc(null), null);
});

// ---------- 合并 ----------

test("合并：同一篇文献按 DOI 或 PMID 认成一条，缺的字段互相补", () => {
  const a = { provider: "PubMed", pmid: "1", doi: "10.1/a", title: "Title A", authors: ["One A"], types: ["Journal Article"], comments: ["ErratumIn"] };
  const b = { provider: "Crossref", doi: "10.1/a", title: "Title A", journal: "Journal", volume: "9", pages: "1-2", authors: [], types: [] }; // 解析器给出的 DOI 是小写
  const c = { provider: "Europe PMC", pmid: "1", pmcid: "PMC1", comments: ["RetractionIn"] };
  const merged = mergeRecords([parsePubmedSummary({ ...DOCUM }), a, b, c, null, { provider: "Crossref" }]);
  assert.equal(merged.length, 2);
  const [hit] = merged.slice(1);
  assert.equal(hit.providers.join("+"), "PubMed+Crossref+Europe PMC");
  assert.equal(hit.journal, "Journal");
  assert.equal(hit.volume, "9");
  assert.equal(hit.pmcid, "PMC1");
  assert.deepEqual(hit.authors, ["One A"]); // 空数组不能挡住别人补上来的作者
  assert.deepEqual(hit.comments.sort(), ["ErratumIn", "RetractionIn"]);
  assert.deepEqual(hit.types, ["Journal Article"]);
  // 先到的来源定字段：题录齐的那家先入队，后家只补缺、不覆盖（PubMed 的缩写期刊名不被 Crossref 的全称顶掉）
  const pm = parsePubmedSummary(DOCUM); // 期刊 N Engl J Med
  const cr = parseCrossrefWork({ DOI: "10.1056/NEJMoa2102953", title: [pm.title], "container-title": ["New England Journal of Medicine"], issued: { "date-parts": [[2021]] } });
  const pair = mergeRecords([pm, cr]);
  assert.equal(pair.length, 1);
  assert.equal(pair[0].journal, "N Engl J Med");
  assert.equal(pair[0].providers.join("+"), "PubMed+Crossref");
  assert.equal(mergeRecords([]).length, 0);
});

// ---------- 需要提醒的情况 ----------

test("撤稿、勘误、关注声明：文献类型和“相关评论”两套措辞分别匹配", () => {
  assert.match(concernNotes(["Retracted Publication"], [])[0], /已被撤稿（RetractionIn）/);
  assert.match(concernNotes(["Retraction of Publication"], [])[0], /撤稿声明/);
  assert.match(concernNotes([], ["RetractionIn"])[0], /已被撤稿/);
  assert.match(concernNotes([], ["PartialRetractionIn"])[0], /部分撤稿/);
  // 文献类型和“相关评论”同时标了同一件事时，只提醒一次
  assert.equal(concernNotes(["Expression of Concern"], ["ExpressionOfConcernIn"]).length, 1);
  assert.match(concernNotes([], ["ExpressionOfConcernIn"])[0], /关注声明/);
  assert.match(concernNotes(["Journal Article"], ["ErratumIn"])[0], /勘误/);
  assert.match(concernNotes([], ["UpdateIn"])[0], /后续更新/);
  assert.deepEqual(concernNotes(["Journal Article", "Review"], ["CommentIn"]), []);
  // 类型里只是名字相近的（综述、评论）不能被当成撤稿
  assert.deepEqual(concernNotes(["Review", "Comment"], ["RetractionIn", "ErratumIn"]).length, 2);
  // 带上“相关评论”的明细时，提醒里写明去哪里看更正的内容
  const withDetail = concernNotes([], ["ErratumIn"], [
    { type: "ErratumIn", pmid: "99999999", source: "Diabetes Care. 2009" },
    { type: "CommentIn", pmid: "1", source: "别的评论" },
  ]);
  assert.equal(withDetail.length, 1);
  assert.match(withDetail[0], /^该文献有勘误（ErratumIn：Diabetes Care\. 2009（PMID 99999999））。引用前必须查清/);
  assert.match(concernNotes([], ["ErratumIn"], [{ type: "ErratumIn", pmid: "", source: "" }])[0], /（ErratumIn）。引用前/);
});

// ---------- 成句 ----------

test("参考文献格式的一条", () => {
  assert.equal(
    formatCitation(parsePubmedSummary(DOCUM)),
    "Inker LA, Eneanya ND, Coresh J. New Creatinine- and Cystatin C-Based Equations to Estimate GFR without Race. N Engl J Med. 2021;385(19):1737-1749. doi:10.1056/nejmoa2102953",
  );
  assert.equal(
    formatCitation({ authors: ["Bastien CH", "Vallières A", "Morin CM"], title: "An outcome measure.", journal: "Sleep Med", year: "2001", date: "2001-07-01", volume: "", pages: "297-307" }),
    "Bastien CH, Vallières A, Morin CM. An outcome measure. Sleep Med. 2001:297-307",
  );
  assert.equal(formatCitation({}), "");
  assert.equal(authorsBrief(["A", "B", "C", "D"]), "A, B, C，等");
  assert.equal(authorsBrief(["A", "B", "C"]), "A, B, C");
  assert.equal(authorsBrief([]), "");
});

// ---------- 全文取句 ----------

const JATS = `<?xml version="1.0"?>
<!DOCTYPE article PUBLIC "-//NLM//DTD JATS Journal Publishing DTD v1.2 20190228//EN" "https://example.invalid/jats.dtd" [ <!ENTITY x "实体里有个 > 号"> ]>
<article>
<front><journal-meta><journal-title-group><journal-title>示例杂志</journal-title></journal-title-group></journal-meta>
<article-meta><article-id pub-id-type="doi">10.9999/example</article-id><title-group><article-title>示例论文的题名</article-title></title-group>
<contrib-group><contrib><name><surname>甲</surname><given>乙</given></name><email>someone@example.invalid</email></contrib></contrib-group>
<abstract><p>摘要一句：敏感度是 91%。</p></abstract></article-meta></front>
<body><sec><title>方法</title>
<p>The index is 0.2 × (weight − age)<xref ref-type="bibr" rid="ref1">[1]</xref>, truncated.</p>
<table-wrap><table><tbody><tr><td>FIB4 Index</td><td>(Age × AST)/(platelet × √ALT)</td></tr></tbody></table></table-wrap>
<p><!-- 一条注释 -->被引用 <xref ref-type="fig" rid="f1">图 1</xref> 的句子。</p>
</sec></body>
<floats-group><table-wrap><table><tbody><tr><td>Coefficient</td><td>0.9938</td></tr></tbody></table></table-wrap></floats-group>
<back><app><sec><title>附录</title><p>附录里的一句补充。</p></sec></app><ref-list><ref><mixed-citation>参考文献里的 0.2 不该出现</mixed-citation></ref></ref-list></back>
</article>`;

test("JATS 全文转成逐句文本：丢掉题录、注释和参考文献，留下摘要、正文、排在正文后面的表格和附录", () => {
  const lines = xmlToText(JATS);
  const text = lines.join("\n");
  assert.match(text, /敏感度是 91%/);
  assert.match(text, /The index is 0\.2 × \(weight − age\), truncated\./);
  assert.match(text, /FIB4 Index \| \(Age × AST\)\/\(platelet × √ALT\)/);
  assert.match(text, /Coefficient \| 0\.9938/, "正文后面的表格分组要留下");
  assert.match(text, /附录里的一句补充。/, "附录要留下");
  assert.match(text, /被引用 的句子。/); // 文内引用标记去掉了，留下一个空格
  assert.doesNotMatch(text, /someone@example|甲|示例杂志|参考文献里的|一条注释|DOCTYPE/);
  // 结构性断言：正文是纯文本，任何一行都不该残留标签碎渣（DOCTYPE 带内部子集时，
  // 通用去标签会从实体里的 > 处断开，留下“号””]>”这种渣——靠关键词断言抓不住它）
  const junk = lines.filter((l) => /[<>]/.test(l));
  assert.deepEqual(junk, [], `不应残留标签碎渣：${JSON.stringify(junk)}`);
  assert.deepEqual(xmlToText(""), []);
});

test("全文取句：前后文、上限、总数、空匹配不卡死", () => {
  const lines = ["First alpha sentence here.", "Second sentence with ALPHA again.", "Nothing to see."];
  const r = grepWindows(lines, "alpha", { context: 6, max: 1 });
  assert.equal(r.total, 2);
  assert.equal(r.windows.length, 1);
  assert.deepEqual(r.windows[0], { before: "First ", match: "alpha", after: " sente", clipped: true });
  const full = grepWindows(lines, "alpha", { context: 500, max: 12 });
  assert.equal(full.windows.length, 2);
  assert.equal(full.windows[0].clipped, false);
  assert.equal(full.windows[0].before, "First ");
  assert.equal(full.windows[1].before, "Second sentence with ");
  assert.equal(grepWindows(lines, "zzz", {}).total, 0);
  assert.equal(grepWindows(lines, "a*", { max: 5 }).windows.length, 5); // 能匹配空串的正则也不会死循环
  // 上下文不跨行
  const two = grepWindows(["Short line alpha", "Next line"], "alpha", { context: 200 });
  assert.equal(two.windows[0].before, "Short line ");
  assert.equal(two.windows[0].after, "");
});
