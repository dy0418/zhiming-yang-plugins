// 来源复核的纯函数部分：网页转文本、各类型来源的比对。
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

const includes = (text, needle) => text.toLowerCase().includes(String(needle).toLowerCase());
const missingOf = (text, expect) => (expect ?? []).filter((needle) => !includes(text, needle));

/** 普通网页：期望的字符串都要在正文里 */
export function checkPage(html, expect) {
  const text = htmlToText(html);
  if (!text.length) return { state: "missing", detail: ["页面抓到了但正文是空的（可能是脚本渲染的页面）"] };
  const missing = missingOf(text, expect);
  return missing.length ? { state: "missing", detail: missing.map((needle) => `页面上找不到「${needle}」`) } : { state: "ok", detail: [] };
}

/**
 * GitHub 最新 release：给了 expectTag 就要求和登记时一致（用于规范版本这类少变的标签），
 * 没给就只报告当前标签——框架的版本号每周都在动，比对交给读报告的人。
 */
export function checkRelease(json, expectTag) {
  const tag = json?.tag_name ?? "";
  const published = (json?.published_at ?? "").slice(0, 10);
  if (expectTag && tag !== expectTag) return { state: "changed", detail: [`最新 release 是 ${tag}（${published}），登记时是 ${expectTag}`] };
  return { state: "ok", detail: expectTag ? [`最新 release ${tag}（${published}），与登记一致`] : [`最新 release ${tag}（${published}）`] };
}
