// 从 PDF 里尽力提取文字，用来核对引语。只处理最常见的情形：FlateDecode 压缩的流、
// 单字节编码的字体、带 ToUnicode 映射表的两字节字体。遇到扫描件、加密或不认识的编码，
// 提取不出内容，由调用方如实报告。提取结果的换行和空格不保证准确，所以核对时按忽略标点的方式比对。

import { constants as zlibConstants, inflateSync } from "node:zlib";

// Windows-1252 里 0x80 到 0x9F 的字符；没有映射表的字体按这个解释高位字节。
const WINANSI = {
  0x80: "€", 0x82: "‚", 0x83: "ƒ", 0x84: "„", 0x85: "…", 0x86: "†", 0x87: "‡", 0x88: "ˆ", 0x89: "‰", 0x8a: "Š",
  0x8b: "‹", 0x8c: "Œ", 0x8e: "Ž", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—",
  0x98: "˜", 0x99: "™", 0x9a: "š", 0x9b: "›", 0x9c: "œ", 0x9e: "ž", 0x9f: "Ÿ",
};

// 字体的 Differences 里常见的字形名。
const GLYPHS = {
  space: " ", ampersand: "&", hyphen: "-", periodcentered: "·", bullet: "•", ellipsis: "…", emdash: "—", endash: "–",
  quoteleft: "‘", quoteright: "’", quotesingle: "'", quotedblleft: "“", quotedblright: "”", quotedbl: '"', quotesinglbase: "‚", quotedblbase: "„",
  fi: "fi", fl: "fl", ff: "ff", ffi: "ffi", ffl: "ffl", dagger: "†", daggerdbl: "‡", perthousand: "‰", trademark: "™",
  copyright: "©", registered: "®", deg: "°", plusminus: "±", multiply: "×", divide: "÷", fraction: "⁄", minute: "′", second: "″",
  guillemotleft: "«", guillemotright: "»", OE: "Œ", oe: "œ", Scaron: "Š", scaron: "š", Ydieresis: "Ÿ", Yacute: "Ý", ydieresis: "ÿ",
  Euro: "€",
};

const glyph = (name) => GLYPHS[name] ?? (name && name.length === 1 ? name : "");

function* lex(source) {
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === "%") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (c === "(") {
      // 括号字符串：括号可以嵌套，反斜杠转义。
      let depth = 1;
      let out = "";
      i++;
      while (i < source.length && depth) {
        const ch = source[i];
        if (ch === "\\") {
          const next = source[i + 1];
          i += 2;
          if (next === "n") out += "\n";
          else if (next === "r") out += "\r";
          else if (next === "t") out += "\t";
          else if (next === "b") out += "\b";
          else if (next === "f") out += "\f";
          else if (next === "\r") {
            if (source[i] === "\n") i++;
          } else if (next !== "\n") {
            if (/[0-7]/.test(next)) {
              let octal = next;
              for (let k = 0; k < 2 && /[0-7]/.test(source[i] ?? ""); k++) octal += source[i++];
              out += String.fromCharCode(parseInt(octal, 8) & 0xff);
            } else out += next;
          }
        } else if (ch === "(") {
          depth++;
          out += ch;
          i++;
        } else if (ch === ")") {
          depth--;
          if (depth) out += ch;
          i++;
        } else {
          out += ch;
          i++;
        }
      }
      yield { str: out };
    } else if (c === "<" && source[i + 1] !== "<") {
      const end = source.indexOf(">", i);
      const hex = end < 0 ? "" : source.slice(i + 1, end).replace(/\s+/g, "");
      yield { hex };
      i = end < 0 ? source.length : end + 1;
    } else if (c === "<" || c === ">") {
      yield { op: c + c };
      i += 2;
    } else if (c === "[" || c === "]") {
      yield { op: c };
      i++;
    } else if (c === "/") {
      let j = i + 1;
      while (j < source.length && /[^\s/[\]{}<>()%]/.test(source[j])) j++;
      yield { name: source.slice(i + 1, j) };
      i = Math.max(j, i + 1);
    } else {
      let j = i;
      while (j < source.length && /[^\s/[\]{}<>()%]/.test(source[j])) j++;
      const word = source.slice(i, j);
      i = Math.max(j, i + 1);
      if (/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(word)) yield { num: Number(word) };
      else yield { op: word };
    }
  }
}

// 十六进制字符串按两字节一组还原成字符。
const hexToString = (hex) => {
  let out = "";
  for (let k = 0; k + 4 <= hex.length; k += 4) out += String.fromCharCode(parseInt(hex.slice(k, k + 4), 16));
  return out;
};

/** 解析 ToUnicode 的映射表，得到「字符编码到文字」的对照。 */
function parseCMap(text) {
  const map = new Map();
  let codeBytes = 1;
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      codeBytes = Math.max(codeBytes, pair[1].length / 2);
      map.set(parseInt(pair[1], 16), hexToString(pair[2]));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(range[1], 16);
      const hi = parseInt(range[2], 16);
      codeBytes = Math.max(codeBytes, range[1].length / 2);
      if (range[3] !== undefined) {
        const base = parseInt(range[3].slice(0, 4), 16);
        for (let code = lo; code <= hi && code - lo < 65536; code++) map.set(code, String.fromCharCode(base + code - lo));
      } else {
        const items = [...range[4].matchAll(/<([0-9A-Fa-f]+)>/g)];
        items.forEach((item, k) => map.set(lo + k, hexToString(item[1])));
      }
    }
  }
  return { map, codeBytes, empty: map.size === 0 };
}

function parseDifferences(text) {
  const block = /Differences\s*\[([^\]]*)\]/.exec(text);
  if (!block) return null;
  const map = new Map();
  let code = 0;
  for (const token of block[1].matchAll(/(\d+)|\/([^\s/\[\]<>()]+)/g)) {
    if (token[1] !== undefined) code = Number(token[1]);
    else map.set(code++, token[2]);
  }
  return map;
}

// 把一段内容流里的文字操作符翻译成文字。
function contentToText(content, fonts) {
  let out = "";
  let font = null;
  const operands = [];
  const decode = (str) => {
    if (!font) return str;
    if (font.map) {
      let text = "";
      for (let i = 0; i + font.codeBytes <= str.length; i += font.codeBytes) {
        const code = font.codeBytes === 1 ? str.charCodeAt(i) : (str.charCodeAt(i) << 8) | str.charCodeAt(i + 1);
        text += font.map.get(code) ?? "";
      }
      return text;
    }
    if (font.codeBytes === 2) return "";
    let text = "";
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (font.differences?.has(code)) text += glyph(font.differences.get(code));
      else if (code < 0x80) text += String.fromCharCode(code);
      else text += WINANSI[code] ?? "";
    }
    return text;
  };
  const bytesOf = (token) => {
    if (token.str !== undefined) return token.str;
    let bytes = "";
    for (let k = 0; k + 2 <= token.hex.length; k += 2) bytes += String.fromCharCode(parseInt(token.hex.slice(k, k + 2), 16));
    return bytes;
  };
  for (const token of lex(content)) {
    if (token.op === undefined) {
      operands.push(token);
    } else if (token.op === "[" || token.op === "]") {
      operands.push(token);
    } else {
      const args = operands.splice(0);
      const last = args[args.length - 1];
      switch (token.op) {
        case "Tf":
          if (args[0]?.name !== undefined) font = fonts.get(args[0].name) ?? null;
          break;
        case "Tj":
          if (last && last.op === undefined) out += decode(bytesOf(last));
          break;
        case "'":
          out += "\n";
          if (last && last.op === undefined) out += decode(bytesOf(last));
          break;
        case '"':
          out += "\n";
          if (args.length >= 3) out += decode(bytesOf(args[args.length - 1]));
          break;
        case "TJ": {
          const open = args.findIndex((a) => a.op === "[");
          const items = open >= 0 ? args.slice(open + 1, args.length - (last?.op === "]" ? 1 : 0)) : args;
          for (const item of items) {
            if (item.num !== undefined && item.num < -150) out += " ";
            else if (item.op === undefined && item.num === undefined) out += decode(bytesOf(item));
          }
          break;
        }
        case "Td":
        case "TD": {
          // 同一行里小幅横移（逐词定位的 PDF 常这样排）是空格，纵向移动才是换行。
          const ty = [...args].reverse().find((a) => a.num !== undefined)?.num;
          out += ty !== undefined && Math.abs(ty) < 0.5 ? " " : "\n";
          break;
        }
        case "T*":
        case "Tm":
          out += "\n";
          break;
      }
    }
  }
  return out;
}

// 有些流在压缩前按行做了「预测」（PNG 或 TIFF 的做法），解压后要还原。
function unpredict(data, params) {
  const predictor = Number(/\/Predictor\s+(\d+)/.exec(params)?.[1] ?? 1);
  if (predictor < 2) return data;
  const columns = Number(/\/Columns\s+(\d+)/.exec(params)?.[1] ?? 1);
  const bytesPerPixel = Math.max(1, Math.ceil((Number(/\/Colors\s+(\d+)/.exec(params)?.[1] ?? 1) * Number(/\/BitsPerComponent\s+(\d+)/.exec(params)?.[1] ?? 8)) / 8));
  const rowLen = columns * bytesPerPixel;
  if (predictor === 2) {
    const rows = Math.floor(data.length / rowLen);
    for (let r = 1; r < rows; r++) for (let i = 0; i < rowLen; i++) data[r * rowLen + i] = (data[r * rowLen + i] + data[(r - 1) * rowLen + i]) & 0xff;
    return data;
  }
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = Buffer.alloc(rows * rowLen);
  for (let r = 0; r < rows; r++) {
    const filter = data[r * (rowLen + 1)];
    const src = r * (rowLen + 1) + 1;
    const dst = r * rowLen;
    for (let i = 0; i < rowLen; i++) {
      const x = data[src + i];
      const left = i >= bytesPerPixel ? out[dst + i - bytesPerPixel] : 0;
      const up = r > 0 ? out[dst - rowLen + i] : 0;
      const upLeft = r > 0 && i >= bytesPerPixel ? out[dst - rowLen + i - bytesPerPixel] : 0;
      let value = x;
      if (filter === 1) value = x + left;
      else if (filter === 2) value = x + up;
      else if (filter === 3) value = x + ((left + up) >> 1);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value = x + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
      }
      out[dst + i] = value & 0xff;
    }
  }
  return out;
}

/**
 * 提取一个 PDF 文件的文字。返回 { text, pages }；读不出时 text 为空字符串。
 */
export function pdfToText(buffer) {
  const raw = buffer.toString("latin1");
  const objects = new Map();
  const inflate = (bytes) => {
    try {
      return inflateSync(bytes);
    } catch {
      try {
        return inflateSync(bytes, { finishFlush: zlibConstants.Z_SYNC_FLUSH });
      } catch {
        return null;
      }
    }
  };
  for (const m of raw.matchAll(/(\d+)\s+(\d+)\s+obj\b/g)) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endobj", start);
    if (end < 0) continue;
    const streamAt = raw.indexOf("stream", start);
    if (streamAt < 0 || streamAt > end) {
      objects.set(Number(m[1]), { dict: raw.slice(start, end), body: null });
      continue;
    }
    const dict = raw.slice(start, streamAt);
    const bodyStart = streamAt + 6 + (raw[streamAt + 6] === "\r" ? 2 : 1);
    const bodyEnd = raw.lastIndexOf("endstream", end);
    objects.set(Number(m[1]), { dict, body: buffer.subarray(bodyStart, Math.max(bodyStart, bodyEnd)) });
  }

  const streamText = (obj) => {
    if (!obj?.body) return "";
    let data = /\/FlateDecode/.test(obj.dict) ? inflate(obj.body) : obj.body;
    if (!data) return "";
    const params = /\/DecodeParms\s*<<([^>]*)>>/.exec(obj.dict)?.[1] ?? "";
    if (params) data = unpredict(data, params);
    return data.toString("latin1");
  };

  // 装在对象流里的对象（PDF 1.5 以后常见），解压后拆出来。
  for (const obj of objects.values()) {
    if (!/\/Type\s*\/ObjStm/.test(obj.dict)) continue;
    const text = streamText(obj);
    const count = Number(/\/N\s+(\d+)/.exec(obj.dict)?.[1] ?? 0);
    const first = Number(/\/First\s+(\d+)/.exec(obj.dict)?.[1] ?? 0);
    const header = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let k = 0; k + 1 < header.length && k / 2 < count; k += 2) {
      const from = first + header[k + 1];
      const to = k + 3 < header.length ? first + header[k + 3] : text.length;
      objects.set(header[k], { dict: text.slice(from, to), body: null, inStream: true });
    }
  }

  // 字体：名字 → 编码信息。
  const fontObjects = new Map();
  for (const [num, obj] of objects) {
    if (!/\/Type\s*\/Font\b/.test(obj.dict)) continue;
    const codeBytes = /\/Subtype\s*\/Type0/.test(obj.dict) ? 2 : 1;
    const toUnicode = /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(obj.dict);
    let cmap = null;
    if (toUnicode && objects.get(Number(toUnicode[1]))) {
      const parsed = parseCMap(streamText(objects.get(Number(toUnicode[1]))));
      if (!parsed.empty) cmap = parsed;
    }
    let encodingDict = obj.dict;
    const encodingRef = /\/Encoding\s+(\d+)\s+0\s+R/.exec(obj.dict);
    if (encodingRef && objects.get(Number(encodingRef[1]))) encodingDict += objects.get(Number(encodingRef[1])).dict;
    const differences = codeBytes === 1 ? parseDifferences(encodingDict) : null;
    fontObjects.set(num, { codeBytes: cmap ? cmap.codeBytes : codeBytes, map: cmap?.map ?? null, differences });
  }

  // 页面：按对象出现的顺序，把内容流翻成文字。
  const chunks = [];
  let pages = 0;
  for (const obj of objects.values()) {
    if (!/\/Type\s*\/Page\b/.test(obj.dict) || /\/Type\s*\/Pages/.test(obj.dict)) continue;
    let resources = obj.dict;
    const resourcesRef = /\/Resources\s+(\d+)\s+0\s+R/.exec(obj.dict);
    if (resourcesRef && objects.get(Number(resourcesRef[1]))) resources = objects.get(Number(resourcesRef[1])).dict;
    const fonts = new Map();
    const fontDict = /\/Font\s*<<([^>]*)>>/.exec(resources);
    if (fontDict) {
      for (const pair of fontDict[1].matchAll(/\/([^\s/]+)\s+(\d+)\s+0\s+R/g)) fonts.set(pair[1], fontObjects.get(Number(pair[2])) ?? null);
    }
    const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+0\s+R)/.exec(obj.dict);
    if (!contents) continue;
    pages++;
    for (const ref of contents[1].matchAll(/(\d+)\s+0\s+R/g)) {
      const text = contentToText(streamText(objects.get(Number(ref[1]))), fonts);
      if (text) chunks.push(text);
    }
    chunks.push("\n");
  }
  return { text: chunks.join(""), pages };
}
