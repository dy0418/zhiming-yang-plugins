/**
 * CLDR 复数规则：基数（cardinal）、序数词（ordinal），以及"数字区间 + 名词"的取则。
 * 数据见 ../data/cldr-plurals.json（由 tools/build-plural-data.mjs 从 CLDR 49 生成）。
 *
 * 规则求值全部用 BigInt 精确计算，不走浮点：CLDR 按"可见小数位"判定（1.0 与 1 属于不同分支），
 * 1.1 % 1 这类运算用浮点会得到 0.10000000000000009。
 */
import { readFileSync } from "node:fs";

const DATA = JSON.parse(readFileSync(new URL("../data/cldr-plurals.json", import.meta.url), "utf8"));
export const CLDR_VERSION = DATA._cldrVersion;
const ORDER = ["zero", "one", "two", "few", "many", "other"];
export const PLURAL_KEYWORDS = ORDER;

const int = (digits) => BigInt(digits);
const pow10 = (n) => 10n ** n;

/**
 * 把数字写法（"3"、"1.50"、"1.2c6"）拆成 CLDR 操作数 n i v w f t e。
 * 带指数的紧凑写法（"1c6" 即 100 万）：n、i 是乘上指数后的值，v w f t 取自尾数，e 是指数。
 * 这一点以 CLDR 官方样例为准（法语 1c6 属于 many，1c3 属于 other）。
 */
export function operands(input) {
  const match = /^(\d+)(?:\.(\d*))?(?:[cCeE](-?\d+))?$/u.exec(String(input).trim());
  if (!match) throw new Error(`无法识别的数字：${input}`);
  const [, intPart, fracRaw = "", exp = "0"] = match;
  const fracTrimmed = fracRaw.replace(/0+$/u, "");
  const exponent = int(exp);
  const mantissa = int(intPart + fracRaw);
  const n =
    exponent >= 0n
      ? { units: mantissa * pow10(exponent), scale: BigInt(fracRaw.length) }
      : { units: mantissa, scale: BigInt(fracRaw.length) - exponent };
  return {
    n,
    i: n.units / pow10(n.scale),
    v: BigInt(fracRaw.length),
    w: BigInt(fracTrimmed.length),
    f: int(fracRaw || "0"),
    t: int(fracTrimmed || "0"),
    e: exponent,
    c: exponent,
  };
}

// 操作数有两种形态：n 是 { units, scale }（units / 10^scale），其余是 BigInt 整数。下面的函数两种都接。
const isInteger = (x) => (typeof x === "bigint" ? true : x.scale === 0n || x.units % pow10(x.scale) === 0n);
const asInt = (x) => (typeof x === "bigint" ? x : x.units / pow10(x.scale));
const mod = (x, m) => {
  if (typeof x === "bigint") return x % m;
  return x.scale === 0n ? { units: x.units % m, scale: 0n } : { units: x.units % (m * pow10(x.scale)), scale: x.scale };
};
const cmp = (x, k) => {
  if (typeof x === "bigint") return x < k ? -1 : x > k ? 1 : 0;
  const right = k * pow10(x.scale);
  return x.units < right ? -1 : x.units > right ? 1 : 0;
};
/** "= 列表"：左边必须是整数，且落在列表的某个值或区间里（CLDR 的 in 语义）。 */
function inList(x, list) {
  if (!isInteger(x)) return false;
  const value = asInt(x);
  return list.some(({ lo, hi }) => value >= lo && value <= hi);
}
/** within：按实数比较，小数也算落在区间内。 */
function within(x, list) {
  return list.some(({ lo, hi }) => cmp(x, lo) >= 0 && cmp(x, hi) <= 0);
}

const cache = new Map();
const OPERANDS = new Set(["n", "i", "v", "w", "f", "t", "c", "e"]);
const isDigits = (token) => /^\d+$/u.test(token ?? "");

function tokenize(rule) {
  const tokens = [];
  const re = /\s*(not\b|within\b|in\b|is\b|and\b|or\b|mod\b|!=|≠|≈|[=%,]|\.\.|\d+|[nivwtfce]\b)/gy;
  let pos = 0;
  while (pos < rule.length) {
    re.lastIndex = pos;
    const match = re.exec(rule);
    if (!match) throw new Error(`无法解析的复数规则：${rule}`);
    tokens.push(match[1]);
    pos = re.lastIndex;
  }
  return tokens;
}

/** 把一条 CLDR 规则编译成 (操作数) => 布尔 值的函数。 */
export function compileRule(rule) {
  const cached = cache.get(rule);
  if (cached) return cached;
  const tokens = tokenize(rule);
  let k = 0;
  const peek = () => tokens[k];
  const next = () => tokens[k++];

  const expr = () => {
    const name = next();
    if (!OPERANDS.has(name)) throw new Error(`复数规则里应为操作数：${rule}`);
    if (peek() === "%" || peek() === "mod") {
      next();
      const divisor = next();
      if (!isDigits(divisor)) throw new Error(`复数规则里 % 后应为整数：${rule}`);
      return (o) => mod(o[name], int(divisor));
    }
    return (o) => o[name];
  };
  const list = () => {
    const items = [];
    for (;;) {
      const lo = next();
      if (!isDigits(lo)) throw new Error(`复数规则里应为数值：${rule}`);
      let hi = lo;
      if (peek() === "..") {
        next();
        hi = next();
        if (!isDigits(hi)) throw new Error(`复数规则里 .. 后应为数值：${rule}`);
      }
      items.push({ lo: int(lo), hi: int(hi) });
      if (peek() !== ",") return items;
      next();
    }
  };
  const relation = () => {
    const left = expr();
    let negate = false;
    if (peek() === "not") {
      negate = true;
      next();
    }
    const op = next();
    let kind = "eq";
    if (op === "!=" || op === "≠") negate = !negate;
    else if (op === "within" || op === "≈") kind = "within";
    else if (op !== "=" && op !== "is" && op !== "in") throw new Error(`复数规则里缺少比较符：${rule}`);
    const items = list();
    return (o) => {
      const hit = kind === "eq" ? inList(left(o), items) : within(left(o), items);
      return negate ? !hit : hit;
    };
  };
  const and = () => {
    let fn = relation();
    while (peek() === "and") {
      next();
      const right = relation();
      const left = fn;
      fn = (o) => left(o) && right(o);
    }
    return fn;
  };
  const or = () => {
    let fn = and();
    while (peek() === "or") {
      next();
      const right = and();
      const left = fn;
      fn = (o) => left(o) || right(o);
    }
    return fn;
  };
  const fn = or();
  if (k !== tokens.length) throw new Error(`复数规则有多余内容：${rule}`);
  cache.set(rule, fn);
  return fn;
}

/** 给定操作数，返回命中的分支；空规则（通常是 other）表示全部命中。 */
export function selectCategory(rules, ops) {
  for (const category of ORDER) {
    const rule = rules[category];
    if (rule === undefined) continue;
    if (rule === "" || compileRule(rule)(ops)) return category;
  }
  return "other";
}

/** 某个类型下没有专门规则的语言（多数语言没有序数词规则），按只有 other 处理。 */
const ONLY_OTHER = { categories: ["other"], rules: { other: "" }, samples: {}, ranges: null, generic: true };

/** BCP-47 子标签规范成 CLDR 的写法：语言小写、文字首字母大写（Latn）、地区大写（PT）。 */
function canonical(tag) {
  return String(tag ?? "")
    .trim()
    .replace(/_/gu, "-")
    .split("-")
    .filter(Boolean)
    .map((part, index) => {
      const lower = part.toLowerCase();
      if (index === 0) return lower;
      if (/^\d{3}$/u.test(part)) return part;
      if (lower.length === 4) return lower[0].toUpperCase() + lower.slice(1);
      if (lower.length === 2 || lower.length === 3) return lower.toUpperCase();
      return lower;
    })
    .join("-");
}

/** 把 BCP-47 标签解析成数据里的语言 ID：zh-Hant-TW → zh，pt-PT → pt-PT，es-419 → es。找不到返回 null。 */
export function resolveLang(tag) {
  const parts = canonical(tag).split("-").filter(Boolean);
  while (parts.length) {
    const id = parts.join("-");
    if (DATA.cardinal[id]) return id;
    parts.pop();
  }
  return null;
}

/** 某语言的分支、规则和官方样例。type 取 cardinal（复数）或 ordinal（序数词）。找不到语言返回 null。 */
export function pluralInfo(tag, type = "cardinal") {
  const id = resolveLang(tag);
  if (!id) return null;
  const rules = DATA[type][id];
  if (!rules) return { ...ONLY_OTHER, id, tag: String(tag) };
  return {
    id,
    tag: String(tag),
    categories: ORDER.filter((category) => category in rules),
    rules,
    samples: DATA.samples[type][id] ?? {},
    ranges: DATA.ranges[id] ?? null,
  };
}

/** 一个数在某语言里属于哪个分支。 */
export function categoryOf(tag, value, type = "cardinal") {
  const id = resolveLang(tag);
  if (!id) return null;
  return selectCategory(DATA[type][id] ?? ONLY_OTHER.rules, operands(value));
}

/** "3–5 天"这类区间的名词该用哪个分支：按 CLDR plural ranges，由起点和终点共同决定。 */
export function rangeCategory(tag, start, end) {
  const info = pluralInfo(tag);
  if (!info) return null;
  const key = `${categoryOf(tag, start)}-${categoryOf(tag, end)}`;
  return info.ranges?.[key] ?? key.split("-")[1] ?? "other";
}

/** 展开 CLDR 样例列表（"1, 21, 31, …"、"0.0~1.5, 10.0"），遇到省略号为止。 */
export function expandSamples(list, maxEach = 12) {
  const out = [];
  const endpoint = (text) => {
    const match = /^(\d+)(?:\.(\d*))?(?:[ceE](-?\d+))?$/u.exec(text);
    return match ? { int: match[1], frac: match[2] ?? "", exp: match[3] ?? "0" } : null;
  };
  for (const item of String(list ?? "")
    .split(",")
    .map((piece) => piece.trim())
    .filter(Boolean)) {
    if (item === "…") break;
    const range = /^(.+?)~(.+)$/u.exec(item);
    if (!range) {
      out.push(item);
      continue;
    }
    const from = endpoint(range[1]);
    const to = endpoint(range[2]);
    if (!from || !to || from.frac.length !== to.frac.length || from.exp !== to.exp) continue;
    // 以 10^-scale 为单位逐个步进；区间太长时只取头尾各几个。
    const scale = from.frac.length;
    let cursor = BigInt(from.int + from.frac);
    const last = BigInt(to.int + to.frac);
    const count = Number(last - cursor) + 1;
    const suffix = from.exp === "0" ? "" : `c${from.exp}`;
    const format = (units) => {
      const digits = units.toString().padStart(scale + 1, "0");
      return scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}${suffix}` : `${digits}${suffix}`;
    };
    for (let i = 0; i < count; i += 1) {
      if (i < maxEach || i >= count - Math.floor(maxEach / 2)) out.push(format(cursor));
      cursor += 1n;
    }
  }
  return out;
}

const NAMES = {
  af: "Afrikaans/南非荷兰语",
  am: "Amharic/阿姆哈拉语",
  ar: "Arabic/阿拉伯语",
  az: "Azerbaijani/阿塞拜疆语",
  be: "Belarusian/白俄罗斯语",
  bg: "Bulgarian/保加利亚语",
  bn: "Bengali/孟加拉语",
  bs: "Bosnian/波斯尼亚语",
  ca: "Catalan/加泰罗尼亚语",
  ceb: "Cebuano/宿务语",
  cs: "Czech/捷克语",
  cy: "Welsh/威尔士语",
  da: "Danish/丹麦语",
  de: "German/德语",
  el: "Greek/希腊语",
  en: "English/英语",
  eo: "Esperanto/世界语",
  es: "Spanish/西班牙语",
  et: "Estonian/爱沙尼亚语",
  eu: "Basque/巴斯克语",
  fa: "Persian/波斯语",
  fi: "Finnish/芬兰语",
  fil: "Filipino/菲律宾语",
  fr: "French/法语",
  ga: "Irish/爱尔兰语",
  gd: "Scottish Gaelic/苏格兰盖尔语",
  gl: "Galician/加利西亚语",
  gu: "Gujarati/古吉拉特语",
  ha: "Hausa/豪萨语",
  he: "Hebrew/希伯来语",
  hi: "Hindi/印地语",
  hr: "Croatian/克罗地亚语",
  hu: "Hungarian/匈牙利语",
  hy: "Armenian/亚美尼亚语",
  id: "Indonesian/印度尼西亚语",
  is: "Icelandic/冰岛语",
  it: "Italian/意大利语",
  ja: "Japanese/日语",
  jv: "Javanese/爪哇语",
  ka: "Georgian/格鲁吉亚语",
  kk: "Kazakh/哈萨克语",
  km: "Khmer/高棉语",
  kn: "Kannada/卡纳达语",
  ko: "Korean/韩语（朝鲜语）",
  ky: "Kyrgyz/吉尔吉斯语",
  lo: "Lao/老挝语",
  lt: "Lithuanian/立陶宛语",
  lv: "Latvian/拉脱维亚语",
  mk: "Macedonian/马其顿语",
  ml: "Malayalam/马拉雅拉姆语",
  mn: "Mongolian/蒙古语",
  mr: "Marathi/马拉地语",
  ms: "Malay/马来语",
  my: "Burmese/缅甸语",
  ne: "Nepali/尼泊尔语",
  nl: "Dutch/荷兰语",
  no: "Norwegian/挪威语",
  nb: "Norwegian Bokmål/挪威语（博克马尔）",
  nn: "Norwegian Nynorsk/挪威语（尼诺斯克）",
  pa: "Punjabi/旁遮普语",
  pl: "Polish/波兰语",
  ps: "Pashto/普什图语",
  pt: "Portuguese/葡萄牙语",
  ro: "Romanian/罗马尼亚语",
  ru: "Russian/俄语",
  si: "Sinhala/僧伽罗语",
  sk: "Slovak/斯洛伐克语",
  sl: "Slovenian/斯洛文尼亚语",
  sq: "Albanian/阿尔巴尼亚语",
  sr: "Serbian/塞尔维亚语",
  sv: "Swedish/瑞典语",
  sw: "Swahili/斯瓦希里语",
  ta: "Tamil/泰米尔语",
  te: "Telugu/泰卢固语",
  tg: "Tajik/塔吉克语",
  th: "Thai/泰语",
  tr: "Turkish/土耳其语",
  uk: "Ukrainian/乌克兰语",
  ur: "Urdu/乌尔都语",
  uz: "Uzbek/乌兹别克语",
  vi: "Vietnamese/越南语",
  yue: "Cantonese/粤语",
  zh: "Chinese/中文",
  zu: "Zulu/祖鲁语",
};
const VARIANTS = {
  "de-AT": "Austrian German/奥地利德语",
  "de-CH": "Swiss German/瑞士德语",
  "en-AU": "Australian English/澳大利亚英语",
  "en-CA": "Canadian English/加拿大英语",
  "en-GB": "British English/英式英语",
  "en-IN": "Indian English/印度英语",
  "en-US": "American English/美式英语",
  "es-419": "Latin American Spanish/拉美西班牙语",
  "es-ES": "European Spanish/西班牙（卡斯蒂利亚）西班牙语",
  "es-MX": "Mexican Spanish/墨西哥西班牙语",
  "fr-CA": "Canadian French/加拿大法语",
  "fr-CH": "Swiss French/瑞士法语",
  "fr-FR": "French (France)/法国法语",
  "pt-BR": "Brazilian Portuguese/巴西葡萄牙语",
  "pt-PT": "European Portuguese/欧洲葡萄牙语",
  "zh-Hans": "Simplified Chinese/简体中文",
  "zh-Hant": "Traditional Chinese/繁体中文",
  "zh-Hant-HK": "Traditional Chinese (Hong Kong)/香港繁体中文",
  "zh-Hant-TW": "Traditional Chinese (Taiwan)/台湾繁体中文",
  "zh-HK": "Chinese (Hong Kong)/香港中文",
  "zh-TW": "Chinese (Taiwan)/台湾中文",
  "zh-CN": "Chinese (Mainland China)/大陆简体中文",
  "zh-SG": "Chinese (Singapore)/新加坡中文",
  "ar-EG": "Egyptian Arabic/埃及阿拉伯语",
  "ar-SA": "Gulf Arabic/海湾阿拉伯语",
  "ko-KP": "Korean (DPRK)/朝鲜语",
  "ko-KR": "Korean (South Korea)/韩国语",
};

/** 语言名称："俄语 (Russian)"。只认得代码时返回代码本身。 */
export function languageName(tag) {
  const text = String(tag ?? "").trim();
  const exact = VARIANTS[text] ?? NAMES[text.toLowerCase()];
  if (exact) {
    const [english, chinese] = exact.split("/");
    return `${chinese} (${english})`;
  }
  const base = text.toLowerCase().split("-")[0];
  const id = resolveLang(text);
  const known = NAMES[base] ?? NAMES[id ?? ""] ?? NAMES[id?.split("-")[0] ?? ""];
  if (!known) return text;
  const [english, chinese] = known.split("/");
  const variant = VARIANTS[text.toUpperCase()] ?? VARIANTS[text.replace(/^[a-z]{2,3}/u, (code) => code.toLowerCase())];
  const suffix = variant && variant !== known ? ` · ${variant.split("/")[0]}` : "";
  return `${chinese} (${english})${suffix}`;
}

/** 只要中文名："俄语"。用来说一句话的时候比 "俄语 (Russian)" 顺。 */
export const chineseName = (tag) => languageName(tag).split(" (")[0];

export function allLanguages(type = "cardinal") {
  return Object.keys(DATA[type])
    .sort()
    .map((id) => ({ id, categories: ORDER.filter((category) => category in DATA[type][id]) }));
}
