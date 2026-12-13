// 来源复核的纯函数部分：网页转文本、国标检索结果解析、各类型来源的比对。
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

/**
 * 把国标清单的每一组变成一条待复核的来源。来源 id 带 std- 前缀；基线按检索组 id 存，不带前缀。
 * 两边的键名必须对上，否则基线永远不会生效（曾经出过这个错）。
 */
export function openstdSourcesOf(groups, baseline = {}) {
  return groups.map((group) => ({
    id: `std-${group.id}`,
    group: group.id,
    type: "openstd",
    title: `国标检索：${group.title}`,
    keyword: group.keyword,
    expect: group.expect,
    known: baseline[group.id] ?? {},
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

/** arXiv 摘要页：题名或摘要里要有期望的字符串，并报告最新版本号 */
export function checkArxiv(html, expect) {
  const title = htmlToText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "");
  const text = htmlToText(html);
  const versions = [...text.matchAll(/\[v(\d+)\]/g)].map((match) => Number(match[1]));
  const latest = versions.length ? Math.max(...versions) : null;
  const detail = latest ? [`当前最新版本 v${latest}`] : [];
  const missing = missingOf(`${title} ${text}`, expect);
  if (missing.length) return { state: "missing", detail: [...detail, ...missing.map((needle) => `题名或摘要里找不到「${needle}」`)] };
  return { state: "ok", detail: [...detail, `题名：${title}`] };
}

/** GitHub 最新 release：和登记时的标签比对 */
export function checkRelease(json, expectTag) {
  const tag = json?.tag_name ?? "";
  const published = (json?.published_at ?? "").slice(0, 10);
  if (expectTag && tag !== expectTag) return { state: "changed", detail: [`最新 release 是 ${tag}（${published}），登记时是 ${expectTag}`] };
  return { state: "ok", detail: [`最新 release ${tag}（${published}）`] };
}

/**
 * 国标检索结果：期望的标准都要查得到、状态不变；真正新出现的标准也报出来。
 * known 是基线：检索结果里一直都有、但不属于重点关注对象的其他标准（同号的别的部分、已废止的旧版）及其状态。
 * 不在期望清单里、也不在基线里的标准号才算「新出现」；基线里的标准状态变了同样报出来。
 * 「即将实施」变成「现行」是标准按计划生效，也会报出来，提醒把文档里的状态改过来。
 */
export function checkOpenstd(html, expect, known = {}) {
  const rows = parseStandardRows(htmlToText(html));
  const problems = [];
  for (const expected of expect ?? []) {
    const found = rows.find((row) => row.no === expected.no);
    if (!found) problems.push(`没有查到 ${expected.no}（${expected.name}）`);
    else if (found.status !== expected.status) {
      problems.push(`${expected.no} 的状态从「${expected.status}」变成「${found.status}」（发布 ${found.published}${found.effective ? `，实施 ${found.effective}` : ""}）`);
    }
  }
  const fresh = rows.filter((row) => !(expect ?? []).some((expected) => expected.no === row.no) && !(row.no in known));
  for (const row of fresh) problems.push(`新出现 ${row.no} ${row.name}（${row.status}，发布 ${row.published}${row.effective ? `，实施 ${row.effective}` : ""}）`);
  for (const row of rows) {
    if (row.no in known && known[row.no] !== row.status) problems.push(`${row.no} ${row.name} 的状态从「${known[row.no]}」变成「${row.status}」（发布 ${row.published}${row.effective ? `，实施 ${row.effective}` : ""}）`);
  }
  if (!rows.length) problems.push("检索结果是空的");
  return problems.length ? { state: "changed", detail: problems } : { state: "ok", detail: [`${rows.length} 条标准的编号和状态都没变`] };
}
