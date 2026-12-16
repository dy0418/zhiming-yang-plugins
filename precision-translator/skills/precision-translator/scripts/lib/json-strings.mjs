/**
 * JSON 字符串扫描：记下每个"字符串值"在原文里的精确位置（含引号），键名不算。
 * 回写时按位置替换，所以缩进、键顺序、数字写法、空数组空对象的写法都原样保留。
 * 只认严格 JSON（没有注释、没有尾逗号）。
 */

const WS = " \t\n\r";
const KEY_PATH = /^[A-Za-z_$][\w$]*$/u;

/** 扫描 JSON 文本，返回字符串值列表（按出现顺序），每项含 path、start、end、value。出错抛 SyntaxError。 */
export function scanJsonStrings(text) {
  const strings = [];
  let i = 0;
  const where = () => {
    let line = 1;
    let lineStart = 0;
    for (let k = 0; k < i && k < text.length; k += 1) {
      if (text.charCodeAt(k) === 10) {
        line += 1;
        lineStart = k + 1;
      }
    }
    return `第 ${line} 行第 ${i - lineStart + 1} 列`;
  };
  const fail = (message) => {
    throw new SyntaxError(`${message}（${where()}）。本工具只支持严格 JSON：不能有注释和尾逗号`);
  };
  const ws = () => {
    while (i < text.length && WS.includes(text[i])) i += 1;
  };
  const parseString = () => {
    const start = i;
    i += 1;
    let out = "";
    for (;;) {
      if (i >= text.length) fail("字符串没有结束引号");
      const c = text[i];
      if (c === '"') {
        i += 1;
        return { value: out, start, end: i };
      }
      if (c === "\\") {
        const e = text[i + 1];
        if (e === "u") {
          const hex = text.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/u.test(hex)) fail("\\u 转义不完整");
          let code = Number.parseInt(hex, 16);
          i += 6;
          // 代理对：\ud83d\ude00 合成一个码点
          if (code >= 0xd800 && code <= 0xdbff && text[i] === "\\" && text[i + 1] === "u") {
            const low = Number.parseInt(text.slice(i + 2, i + 6), 16);
            if (low >= 0xdc00 && low <= 0xdfff) {
              code = 0x10000 + (code - 0xd800) * 0x400 + (low - 0xdc00);
              i += 6;
            }
          }
          out += String.fromCodePoint(code);
          continue;
        }
        const map = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        if (!(e in map)) fail(`非法转义 \\${e ?? ""}`);
        out += map[e];
        i += 2;
        continue;
      }
      if (c.charCodeAt(0) < 0x20) fail("字符串里有未转义的控制字符");
      out += c;
      i += 1;
    }
  };
  // keys 是这个值在层级里的每一级键名（数组下标也算一级），按前缀排除键时要用
  const parseValue = (path, keys) => {
    ws();
    const c = text[i];
    if (c === undefined) fail("内容不完整");
    if (c === "{") {
      i += 1;
      ws();
      if (text[i] === "}") {
        i += 1;
        return;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') fail("对象的键必须是字符串");
        const key = parseString();
        ws();
        if (text[i] !== ":") fail("键后面缺少冒号");
        i += 1;
        parseValue(path + (KEY_PATH.test(key.value) ? `.${key.value}` : `[${JSON.stringify(key.value)}]`), [...keys, key.value]);
        ws();
        if (text[i] === ",") {
          i += 1;
          continue;
        }
        if (text[i] === "}") {
          i += 1;
          return;
        }
        fail("缺少逗号或右花括号");
      }
    }
    if (c === "[") {
      i += 1;
      ws();
      if (text[i] === "]") {
        i += 1;
        return;
      }
      for (let index = 0; ; index += 1) {
        parseValue(`${path}[${index}]`, [...keys, String(index)]);
        ws();
        if (text[i] === ",") {
          i += 1;
          continue;
        }
        if (text[i] === "]") {
          i += 1;
          return;
        }
        fail("缺少逗号或右方括号");
      }
    }
    if (c === '"') {
      const s = parseString();
      strings.push({ path, keys, start: s.start, end: s.end, value: s.value });
      return;
    }
    const literal = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/u.exec(text.slice(i, i + 80));
    if (!literal) fail("无法识别的值");
    i += literal[0].length;
  };
  parseValue("$", []);
  ws();
  if (i < text.length) fail("结尾有多余内容");
  return strings;
}

/** 把所有字符串值换成空串后的样子，用来比较两份 JSON 的结构是否完全一致。 */
export function jsonShape(text, strings) {
  let out = "";
  let cursor = 0;
  for (const s of strings) {
    out += `${text.slice(cursor, s.start)}""`;
    cursor = s.end;
  }
  return out + text.slice(cursor);
}

/** 从后往前按位置替换，偏移不会错位。edits: [{ start, end, text }] */
export function splice(text, edits) {
  let out = text;
  for (const edit of [...edits].sort((x, y) => y.start - x.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

/** 路径的最后一段，用来匹配 --keep：$.a.b[2].c → c */
export function lastKey(path) {
  const match = /\.([^.()\[\]]+)$|\[([^\]]+)\]$/u.exec(path);
  return (match?.[1] ?? match?.[2] ?? path).replace(/^"|"$/gu, "");
}

/**
 * 解析"字符串清单"文件。每个条目以「@@[编号] 路径」开头，内容到下一个条目之前为止。
 * 返回 Map<编号, 译文>，以及发现的问题。
 */
export function parseStringsFile(text) {
  const entries = new Map();
  const problems = [];
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  let current = null;
  const buffer = [];
  const flush = () => {
    if (current === null) return;
    entries.set(current, buffer.join("\n"));
    buffer.length = 0;
  };
  lines.forEach((line, k) => {
    const m = /^@@\[(\d+)\] (.*)$/u.exec(line);
    if (!m) {
      if (current === null) {
        if (line.trim()) problems.push(`第 ${k + 1} 行在第一个条目之前有多余内容：${line.slice(0, 60)}`);
        return;
      }
      buffer.push(line);
      return;
    }
    flush();
    current = Number(m[1]);
    if (entries.has(current)) problems.push(`条目 ${current} 出现了不止一次`);
  });
  flush();
  // 最后一个条目的结尾换行是清单格式自带的，去掉一个
  if (current !== null && entries.has(current)) {
    const last = entries.get(current);
    entries.set(current, last.endsWith("\n") ? last.slice(0, -1) : last);
  }
  return { entries, problems };
}

/** 生成字符串清单的条目部分：每个条目是「@@[编号] 路径」一行，后面是内容和一个换行。 */
export function formatStringsFile(entries) {
  return entries.map((entry) => `@@[${entry.index}] ${entry.path}\n${entry.skeleton}\n`).join("");
}
