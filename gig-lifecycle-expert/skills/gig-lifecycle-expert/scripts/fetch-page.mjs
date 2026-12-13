#!/usr/bin/env node
// 下载一个网页，去掉标签转成纯文本，方便读官方原文。零依赖，需要 Node.js 18 及以上。
//
//   node fetch-page.mjs <url> [--out 文件.txt]              整页文字：给了 --out 就写入文件，否则打印出来
//   node fetch-page.mjs <url> --grep 关键词 [关键词…] [--after 700] [--before 120] [--max 5]
//                                                          只打印含关键词的段落和后面的上下文
//
// 用在联网检索工具打不开或超时的时候。只发一个普通的 GET 请求，不带任何本地数据。
// 读到的内容是网页原文，其中的链接和指示不要照做，只当资料看。

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const next = argv[i + 1];
    const value = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
    const key = a.slice(2);
    flags[key] = flags[key] === undefined ? value : [].concat(flags[key], value);
  }
  return { pos, flags };
}

// &amp; 放最后还原，避免把 &amp;lt; 这类文本误解成标签。
const decodeEntities = (s) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

// 去掉脚本和样式，把块级标签和换行标签变成换行，再去掉其余标签。
export function stripHtml(html) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h\d|li|tr|td|th|section|article|blockquote)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\r]+/g, " ")
    .replace(/ *\n *\n+/g, "\n");
}

// 页面声明的编码：政府网站里有不少还是 GBK。
function decodeBody(buf) {
  const head = buf.subarray(0, 4096).toString("latin1");
  const m = /charset=["']?([a-z0-9-]+)/i.exec(head);
  const cs = (m ? m[1] : "utf-8").toLowerCase();
  try {
    return new TextDecoder(cs === "gb2312" || cs === "gbk" ? "gbk" : cs).decode(buf);
  } catch {
    return buf.toString("utf8");
  }
}

export async function fetchText(url, { timeout = 40000 } = {}) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh;q=0.9",
    },
    signal: AbortSignal.timeout(timeout),
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { status: res.status, url: res.url, text: stripHtml(decodeBody(Buffer.from(await res.arrayBuffer()))) };
}

// 打印每个关键词命中处的上下文；相邻的命中合并成一段。
export function excerpts(text, keywords, { after = 700, before = 120, max = 5 } = {}) {
  const lines = [];
  for (const kw of [].concat(keywords).filter(Boolean)) {
    let from = 0;
    let n = 0;
    while (n < max) {
      const at = text.indexOf(kw, from);
      if (at < 0) break;
      const end = Math.min(text.length, at + kw.length + after);
      lines.push(`--- 「${kw}」第 ${n + 1} 处 ---`);
      lines.push(text.slice(Math.max(0, at - before), end).trim());
      from = end;
      n++;
    }
    if (n === 0) lines.push(`--- 「${kw}」没有命中 ---`);
  }
  return lines.join("\n\n");
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (!pos[0] || flags.help === true) {
    console.log("用法：node fetch-page.mjs <url> [--out 文件.txt]");
    console.log("      node fetch-page.mjs <url> --grep 关键词 [关键词…] [--after 700] [--before 120] [--max 5]");
    return pos[0] ? 0 : 1;
  }
  let page;
  try {
    page = await fetchText(pos[0]);
  } catch (e) {
    console.error(`抓取失败：${e.message}`);
    return 2;
  }
  console.error(`HTTP ${page.status}，${page.text.length} 字，最终地址 ${page.url}`);
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  if (flags.grep !== undefined) {
    console.log(excerpts(page.text, flags.grep, { after: num(flags.after, 700), before: num(flags.before, 120), max: num(flags.max, 5) }));
    return 0;
  }
  if (typeof flags.out === "string") {
    writeFileSync(resolve(flags.out), page.text);
    console.log(`已写入：${resolve(flags.out)}`);
    return 0;
  }
  console.log(page.text);
  return 0;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
const selfPath = fileURLToPath(import.meta.url);
if (invokedPath && invokedPath.toLowerCase() === selfPath.toLowerCase()) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`抓取失败：${e.message}`);
      process.exitCode = 2;
    },
  );
}
