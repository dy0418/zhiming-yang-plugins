/**
 * ICU MessageFormat 参数解析（只解析参数结构，够守卫用）：
 *   简单参数  {name}  {count, number}  {amount, number, 0.00}  {when, date, yMMMd}
 *   分支参数  {count, plural, one {…} other {…}}
 *              {pos, selectordinal, one {…} two {…} other {…}}
 *              {gender, select, male {…} female {…} other {…}}
 *
 * 解析不了的花括号返回 null，调用方按普通文字处理。撇号规则与 ICU 默认模式一致：
 * 单撇号只有紧挨在 { } # | 前面时才是引号起点，其余情况就是字面撇号。
 */

const CHOICE_TYPES = new Set(["plural", "select", "selectordinal"]);
const SIMPLE_TYPES = new Set(["number", "date", "time", "spellout", "ordinal", "duration"]);
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*/u;
const KEY = /^[^\s{}]+/u;

class Fail extends Error {}

const ws = (s, i) => {
  while (i < s.length && /\s/u.test(s[i])) i += 1;
  return i;
};

/** 样式部分到同层第一个 } 为止，允许嵌套花括号。返回 } 的位置。 */
function skipStyle(s, i) {
  let depth = 0;
  for (; i < s.length; i += 1) {
    const c = s[i];
    if (c === "'") {
      const close = s.indexOf("'", i + 1);
      if (close < 0) throw new Fail("unterminated quote");
      i = close;
    } else if (c === "{") depth += 1;
    else if (c === "}") {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  throw new Fail("unterminated style");
}

/** 解析到与起始 { 配对的 } 之后的位置。parentType 决定撇号后的 # 是否算引号（只有复数分支里算）。 */
function parseMessage(s, i, parentType) {
  const plural = parentType === "plural" || parentType === "selectordinal";
  let quoted = false;
  for (; i < s.length; i += 1) {
    const c = s[i];
    if (quoted) {
      if (c === "'") {
        if (s[i + 1] === "'") i += 1;
        else quoted = false;
      }
      continue;
    }
    if (c === "'") {
      const next = s[i + 1];
      if (next === "'") i += 1;
      else if (next === "{" || next === "}" || next === "|" || (plural && next === "#")) quoted = true;
      continue;
    }
    if (c === "{") {
      const arg = parseArg(s, i);
      if (!arg) throw new Fail("bad argument");
      i = arg.end - 1;
      continue;
    }
    if (c === "}") return i + 1;
  }
  throw new Fail("unterminated message");
}

/** 从 s[start] === "{" 解析一个参数。成功返回节点，失败返回 null。 */
export function parseArg(s, start) {
  if (s[start] !== "{") return null;
  try {
    let i = ws(s, start + 1);
    const name = NAME.exec(s.slice(i, i + 128));
    if (!name) return null;
    const argName = name[0];
    i = ws(s, i + argName.length);
    let type = null;
    if (s[i] === ",") {
      i = ws(s, i + 1);
      const typeName = /^[A-Za-z]+/u.exec(s.slice(i, i + 32));
      if (!typeName) return null;
      type = typeName[0];
      i = ws(s, i + type.length);
      if (CHOICE_TYPES.has(type)) {
        // 分支参数的类型名后面必须还有逗号：{name, plural, one {…} other {…}}
        if (s[i] !== ",") return null;
        i = ws(s, i + 1);
        const cases = [];
        for (;;) {
          i = ws(s, i);
          if (s[i] === "}") return { start, end: i + 1, kind: "choice", name: argName, type, cases };
          const key = KEY.exec(s.slice(i, i + 64));
          if (!key) return null;
          i = ws(s, i + key[0].length);
          if (s[i] !== "{") return null;
          const contentStart = i + 1;
          i = parseMessage(s, contentStart, type);
          cases.push({ key: key[0], contentStart, contentEnd: i - 1 });
        }
      }
      if (!SIMPLE_TYPES.has(type)) return null;
      if (s[i] === ",") i = skipStyle(s, i + 1);
      i = ws(s, i);
    }
    if (s[i] !== "}") return null;
    return { start, end: i + 1, kind: "simple", name: argName, type };
  } catch (error) {
    if (error instanceof Fail) return null;
    throw error;
  }
}

/** 文本里顶层出现的全部 ICU 参数；解析不了的花括号当普通文字跳过。 */
export function parseArgs(text) {
  const out = [];
  let i = 0;
  while ((i = text.indexOf("{", i)) >= 0) {
    const arg = parseArg(text, i);
    if (arg) {
      out.push(arg);
      i = arg.end;
    } else i += 1;
  }
  return out;
}

/** 一个参数里用到的全部变量（含自身和嵌套的分支），返回排好序的 "类型:变量名" 列表，用来做多重集比较。 */
export function collectVariables(node, text) {
  const out = [`${node.type ?? "arg"}:${node.name}`];
  if (node.kind !== "choice") return out;
  for (const c of node.cases) {
    const inner = text.slice(c.contentStart, c.contentEnd);
    for (const child of parseArgs(inner)) out.push(...collectVariables(child, inner));
  }
  return out.sort();
}

/** 危险撇号的位置：单撇号紧挨在 { } | 前面。ICU 会把它当作引号起点，后面的占位符就失效了。'' 是已转义的字面撇号，不算。 */
export function riskyApostrophes(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "'") continue;
    if (text[i + 1] === "'") {
      i += 1;
      continue;
    }
    if ("{}|".includes(text[i + 1] ?? "")) out.push(i);
  }
  return out;
}
