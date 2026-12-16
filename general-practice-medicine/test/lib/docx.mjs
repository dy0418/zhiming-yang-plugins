// 测试用的小工具：读 .docx（它是个 zip）里的条目，检查 XML 的标签是否配对。不依赖第三方包。
import { inflateRawSync } from "node:zlib";

/** 读 zip 的中央目录，返回“条目名 → 解压后的内容”。生成器不用 ZIP64，这里也不处理。 */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是 zip：找不到中央目录结束记录");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("zip 的中央目录损坏");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const data = buf.subarray(start, start + csize);
    entries.set(name, method === 0 ? data : inflateRawSync(data));
    p += 46 + nlen + elen + clen;
  }
  return entries;
}

/** 标签是否都配对。返回空串表示没问题，否则返回第一处问题的说明。 */
export function wellFormed(xml) {
  const stack = [];
  const text = String(xml).replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^>[]*(\[[\s\S]*?\]\s*)?>/g, "");
  const re = /<(\/?)([A-Za-z_][\w.:-]*)\b[^>]*?>/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[0].endsWith("/>")) continue;
    if (m[1]) {
      const top = stack.pop();
      if (top !== m[2]) return `标签不配对：</${m[2]}> 对应的是 <${top}>`;
    } else stack.push(m[2]);
  }
  return stack.length ? `有标签没有闭合：<${stack[stack.length - 1]}>` : "";
}

const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

/** 把 document.xml 里的文字按段落取出来（实体已还原），方便断言“某句话在不在”。 */
export function paragraphs(xml) {
  return [...String(xml).matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)].map((m) =>
    [...m[1].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((t) => decode(t[1])).join(""),
  );
}
