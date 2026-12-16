// 歌词的解析与体检：段落标签、行、韵脚注释、钩子、时长估算。
// 这里只做确定性的统计（有没有副歌、钩子重复几次、哪一行偏长），不判断歌词写得好不好。
import { CliError } from "./errors.mjs";

// 估算用：一个演唱单位（一个汉字 / 一个英文词）平均占的秒数，和每行唱完留的换气。
export const SEC_PER_UNIT = 0.3;
export const LINE_PAUSE = 0.5;
const EMPTY_SECTION_SECONDS = { intro: 8, interlude: 8, outro: 6, instrumental: 15, solo: 10, transition: 4, build: 4 };
const LONG_LINE_UNITS = 14;
const UNEVEN_RATIO = 1.8;

// 各家接口对歌词的硬限制（2026-12 按官方文档核对，见 references/providers.md）
export const LIMITS = {
  murekaLyricsChars: 5000,
  murekaPromptChars: 1024,
  elevenlabsLineChars: 200,
  elevenlabsSectionLines: 30,
};

export const TYPE_LABELS = {
  intro: "Intro",
  verse: "Verse",
  "pre-chorus": "Pre-Chorus",
  chorus: "Chorus",
  "post-chorus": "Post-Chorus",
  bridge: "Bridge",
  interlude: "Interlude",
  outro: "Outro",
  hook: "Hook",
  instrumental: "Instrumental",
  solo: "Solo",
  transition: "Transition",
  build: "Build Up",
};

export const TYPE_NAMES = {
  intro: "前奏",
  verse: "主歌",
  "pre-chorus": "预副歌",
  chorus: "副歌",
  "post-chorus": "副歌后段",
  bridge: "桥段",
  interlude: "间奏",
  outro: "尾奏",
  hook: "钩子段",
  instrumental: "纯音乐段",
  solo: "独奏",
  transition: "过渡",
  build: "铺垫",
  unknown: "未识别段落",
};

/** 有人声、需要写歌词的段落。 */
export const SUNG_TYPES = new Set(["verse", "pre-chorus", "chorus", "post-chorus", "bridge", "hook"]);
/** 副歌类的段落：切片和「钩子出现时间」都从这里找。 */
export const CHORUS_TYPES = new Set(["chorus", "hook"]);

// 段落标签的别名：小写、去掉空格和连字符、去掉括号内容之后的形式
const ALIASES = new Map(
  Object.entries({
    intro: ["intro", "前奏", "开场", "前引", "引子"],
    verse: ["verse", "主歌", "主段", "a"],
    "pre-chorus": ["prechorus", "预副歌", "导副歌", "副歌前", "预副", "b", "lift", "rise"],
    chorus: ["chorus", "副歌", "高潮", "refrain"],
    "post-chorus": ["postchorus", "副歌后", "尾副歌", "副歌尾"],
    bridge: ["bridge", "桥", "c", "middle8"],
    interlude: ["interlude", "break", "间奏", "间场", "过门"],
    outro: ["outro", "尾奏", "结尾", "尾声"],
    hook: ["hook", "钩子", "记忆点"],
    instrumental: ["inst", "instrumental", "纯音乐", "器乐"],
    solo: ["solo", "独奏"],
    transition: ["transition", "过渡", "转场"],
    build: ["build", "buildup", "铺垫", "递进", "蓄力"],
  }).flatMap(([type, keys]) => keys.map((key) => [key, type])),
);

const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4 };
const DIGITS = "一二三四五六七八九十";

/** 把标签文字归一成段落类型和序号：`[Verse 2]`、`[主歌二]`、`[Pre Chorus]` 都认。 */
export function normalizeTag(raw) {
  const cleaned = String(raw)
    .trim()
    .toLowerCase()
    .replace(/[（(][^)）]*[)）]/g, " ")
    .replace(/[\s_\-—–·.]+/g, " ")
    .trim();
  if (!cleaned) return { type: "unknown", number: null, key: "" };
  const match = /^(.*?)[\s]*(\d{1,2}|[一二三四五六七八九十]+|i{1,3}|iv)$/i.exec(cleaned);
  let key = cleaned;
  let number = null;
  if (match && match[1]) {
    key = match[1].trim();
    const token = match[2];
    if (/^\d+$/.test(token)) number = Number(token);
    else if (/^i{1,3}$|^iv$/i.test(token)) number = ROMAN[token.toLowerCase()];
    else if (token.length === 1) number = DIGITS.indexOf(token) + 1;
  }
  key = key.replace(/\s+/g, "").replace(/段$/, "");
  return { type: ALIASES.get(key) ?? "unknown", number, key };
}

/** 行尾的韵脚注释：`夜色淹没了街灯 #eng` → 歌词 + 韵脚键。只认「空格 + # + 字母」且在行尾的写法。 */
export function splitAnnotation(line) {
  const match = /\s+#([a-z]{1,6})$/i.exec(line);
  return match ? { text: line.slice(0, match.index).trim(), rhyme: match[1].toLowerCase() } : { text: line, rhyme: null };
}

// 长音符号「ー」在 Unicode 里不算假名文字，要单独列出，否则「ラブレター」会少算半个单位
const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}\u30FC]/u;
const HANGUL = /\p{Script=Hangul}/u;
const WORD = /[A-Za-zÀ-ÖØ-öø-ÿ0-9]+(?:['\u2019-][A-Za-zÀ-ÖØ-öø-ÿ0-9]+)*/g;

/** 演唱单位：汉字和韩文音节各算 1，日文假名算半个，拉丁文按词算。 */
export function countUnits(text) {
  let han = 0;
  let kana = 0;
  let hangul = 0;
  for (const char of String(text)) {
    if (HAN.test(char)) han += 1;
    else if (KANA.test(char)) kana += 1;
    else if (HANGUL.test(char)) hangul += 1;
  }
  const words = (String(text).match(WORD) ?? []).length;
  return { han, kana, hangul, words, units: han + hangul + words + kana * 0.5 };
}

/** 去掉标点、符号和空白，用来比较两行是不是同一句。 */
export function plainText(text) {
  return String(text).replace(/[\p{P}\p{S}\s]/gu, "");
}

/**
 * 解析整首歌词。段落标签单独占一行（`[Verse]`）；Markdown 标题行当作说明跳过；
 * 第一个标签之前的行记在 preamble 里。行号从 1 开始。
 */
export function parseLyrics(text) {
  if (typeof text !== "string") throw new CliError(`歌词应该是文本，收到的是 ${Array.isArray(text) ? "数组" : typeof text}。`);
  const sections = [];
  const preamble = [];
  const comments = [];
  const occurrences = new Map();
  let current = null;
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .forEach((rawLine, offset) => {
      const line = rawLine.trim();
      if (!line) return;
      if (/^#{1,6}\s+\S/.test(line)) {
        comments.push(line.replace(/^#{1,6}\s+/, ""));
        return;
      }
      const tag = /^\[([^\]]{1,40})\]$/.exec(line);
      if (tag) {
        const info = normalizeTag(tag[1]);
        const occurrence = (occurrences.get(info.type) ?? 0) + 1;
        occurrences.set(info.type, occurrence);
        current = {
          type: info.type,
          number: info.number ?? occurrence,
          occurrence,
          label: tag[1].trim(),
          fileLine: offset + 1,
          lines: [],
        };
        sections.push(current);
        return;
      }
      const parts = splitAnnotation(line);
      const entry = { raw: line, text: parts.text, rhyme: parts.rhyme, fileLine: offset + 1 };
      if (current) {
        entry.section = sections.length - 1;
        entry.index = current.lines.length;
        current.lines.push(entry);
      } else preamble.push(entry);
    });
  return { sections, preamble, comments };
}

/** 重复得最多的那句（至少两遍、至少 3 个演唱单位）。没有就返回 null。 */
export function findHook(sections) {
  const seen = new Map();
  let order = 0;
  const isChorus = (type) => CHORUS_TYPES.has(type);
  sections.forEach((section, sectionIndex) => {
    if (!SUNG_TYPES.has(section.type)) return;
    section.lines.forEach((line, lineIndex) => {
      const plain = plainText(line.text);
      const units = countUnits(line.text).units;
      if (!plain || units < 3) return;
      const hit = seen.get(plain);
      if (hit) {
        hit.count += 1;
        hit.inChorus = hit.inChorus || isChorus(section.type);
        return;
      }
      seen.set(plain, {
        text: line.text,
        plain,
        units,
        count: 1,
        section: sectionIndex,
        line: lineIndex,
        order: order++,
        inChorus: isChorus(section.type),
      });
    });
  });
  const repeated = [...seen.values()].filter((hook) => hook.count >= 2);
  if (!repeated.length) return null;
  const priority = (hook) => (hook.inChorus ? 2 : 0) + (hook.units >= 4 && hook.units <= 12 ? 1 : 0);
  repeated.sort((a, b) => b.count - a.count || priority(b) - priority(a) || a.order - b.order);
  return repeated[0];
}

/** 十三辙：韵母按辙归并，介音（i、u、ü）不改变辙别。标注者写的是韵母，这里归到辙。 */
const RHYME_CLASSES = [
  ["a", ["a", "ia", "ua"]],
  ["o", ["o", "e", "uo"]],
  ["ie", ["ie", "üe", "ve", "ue"]],
  ["i", ["i", "ü", "v", "er"]],
  ["u", ["u"]],
  ["ai", ["ai", "uai"]],
  ["ei", ["ei", "ui", "uei", "wei"]],
  ["ao", ["ao", "iao"]],
  ["ou", ["ou", "iu", "iou"]],
  ["an", ["an", "ian", "uan", "üan", "van"]],
  ["en", ["en", "in", "un", "ün", "vn"]],
  ["ang", ["ang", "iang", "uang"]],
  ["eng", ["eng", "ing", "ong", "iong", "ueng"]],
];
const FINAL_CLASS = new Map(RHYME_CLASSES.flatMap(([name, finals]) => finals.map((final) => [final, name])));
const rhymeClass = (key) => FINAL_CLASS.get(String(key).toLowerCase()) ?? String(key).toLowerCase();

/** 一段里的韵脚统计。韵脚键是标注者写的，脚本只看一致性，不判断标得对不对。 */
export function rhymeStats(section) {
  const annotated = section.lines.filter((line) => line.rhyme);
  if (annotated.length < 2) return null;
  // 同一辙算押上；前后鼻音（an/ang、en/eng）在流行歌词里常通押，算宽韵
  const loose = (key) => {
    const name = rhymeClass(key);
    return name === "ang" ? "an" : name === "eng" ? "en" : name;
  };
  const keys = new Map();
  for (const line of annotated) keys.set(line.rhyme, (keys.get(line.rhyme) ?? 0) + 1);
  const sorted = [...keys.entries()].sort((a, b) => b[1] - a[1]);
  const [dominant, dominantCount] = sorted[0];
  const looseKey = loose(dominant);
  const looseCount = annotated.filter((line) => loose(line.rhyme) === looseKey).length;
  return {
    lines: annotated.length,
    unannotated: section.lines.length - annotated.length,
    dominant,
    rhymeClass: rhymeClass(dominant),
    strictShare: dominantCount / annotated.length,
    looseShare: looseCount / annotated.length,
    keys: sorted.map(([key, count]) => ({ key, count })),
    off: annotated
      .filter((line) => loose(line.rhyme) !== looseKey)
      .map((line) => ({ text: line.text, rhyme: line.rhyme })),
  };
}

const round = (value) => Math.round(value * 10) / 10;

/** 估算时间轴：每段的起止秒数和整首的时长区间。不含模型自己加的前奏间奏。 */
export function estimateTimeline(sections, { secPerUnit = SEC_PER_UNIT } = {}) {
  let sung = 0;
  let pauses = 0;
  let fixed = 0;
  let cursor = 0;
  const rows = sections.map((section, index) => {
    let seconds;
    if (section.lines.length) {
      seconds = 0;
      for (const line of section.lines) seconds += countUnits(line.text).units * secPerUnit + LINE_PAUSE;
      sung += (seconds - section.lines.length * LINE_PAUSE) / secPerUnit;
      pauses += section.lines.length * LINE_PAUSE;
    } else {
      seconds = EMPTY_SECTION_SECONDS[section.type] ?? 0;
      fixed += seconds;
    }
    const row = { section: index, type: section.type, startSec: round(cursor), endSec: round(cursor + seconds), seconds: round(seconds) };
    cursor += seconds;
    return row;
  });
  return {
    rows,
    centralSec: round(sung * secPerUnit + pauses + fixed),
    lowSec: round(sung * secPerUnit * 0.8 + pauses + fixed),
    highSec: round(sung * secPerUnit * 1.27 + pauses + fixed),
  };
}

/** 占位符（待填、XXX、省略号一串）：拼出来是为了不让「待办」字样出现在源码里被当成没写完。 */
const PLACEHOLDER = new RegExp(["(TO)(DO)", "(FIX)(ME)", "待填", "待补", "待定", "[Xx]{3,}", "…{2,}", "\\.{4,}", "\\?{3,}"].join("|"));

/** 整首体检。targetSeconds 给了就对比目标时长；longLineUnits 可按曲风放宽（说唱）。 */
export function analyzeLyrics(text, { targetSeconds = null, longLineUnits = LONG_LINE_UNITS } = {}) {
  const parsed = parseLyrics(text);
  const { sections } = parsed;
  const issues = [];
  const add = (level, code, message, extra = {}) => issues.push({ level, code, message, ...extra });
  const title = (section, index) => `${TYPE_NAMES[section.type] ?? "段落"}${index + 1}`;

  if (parsed.preamble.length) {
    const first = parsed.preamble[0];
    add("warn", "untagged-lines", `第 ${first.fileLine} 行在第一个段落标签之前，没有归属的段落。`, { line: first.fileLine });
  }
  if (!sections.length) add("error", "no-sections", "没有任何段落标签（如 [Verse]、[Chorus]）。模型需要标签才知道结构。");

  sections.forEach((section, index) => {
    const where = { section: index };
    if (section.type === "unknown") add("warn", "unknown-tag", `不认识的段落标签 [${section.label}]，导出时原样保留。`, where);
    if (SUNG_TYPES.has(section.type) && !section.lines.length) {
      add("error", "empty-section", `${title(section, index)}（${section.label}）是空的。`, where);
    }
    section.lines.forEach((line, lineIndex) => {
      const units = countUnits(line.text).units;
      if (PLACEHOLDER.test(line.text)) add("error", "placeholder", `第 ${line.fileLine} 行还有占位符：${line.text}`, { ...where, line: line.fileLine });
      if (SUNG_TYPES.has(section.type) && units > longLineUnits) {
        add("warn", "long-line", `第 ${line.fileLine} 行有 ${Math.round(units)} 个演唱单位，一口气唱不完（建议不超过 ${longLineUnits}）：${line.text}`, {
          ...where,
          line: line.fileLine,
        });
      }
      if (lineIndex > 0 && plainText(line.text) && plainText(line.text) === plainText(section.lines[lineIndex - 1].text)) {
        add("warn", "adjacent-duplicate", `第 ${line.fileLine} 行和上一行一模一样。如果是刻意的叠句可以忽略。`, { ...where, line: line.fileLine });
      }
    });
    const sizes = section.lines.map((line) => countUnits(line.text).units).filter((units) => units > 0);
    if (SUNG_TYPES.has(section.type) && sizes.length >= 3 && Math.max(...sizes) / Math.min(...sizes) > UNEVEN_RATIO) {
      add("warn", "uneven-lines", `${title(section, index)}各行长短差得多（${Math.min(...sizes)} 到 ${Math.max(...sizes)} 个演唱单位），唱起来容易赶或拖。`, where);
    }
  });

  const sungSections = sections.filter((section) => SUNG_TYPES.has(section.type));
  const instrumental = sections.length > 0 && sungSections.length === 0;
  const hook = instrumental ? null : findHook(sections);
  const chorusIndexes = sections.map((section, index) => (CHORUS_TYPES.has(section.type) ? index : -1)).filter((index) => index !== -1);
  const timeline = estimateTimeline(sections);
  const firstChorus = chorusIndexes.length ? { section: chorusIndexes[0], estimatedSec: timeline.rows[chorusIndexes[0]].startSec } : null;

  if (!instrumental) {
    if (!chorusIndexes.length) add("error", "no-chorus", "没有副歌段落（[Chorus]）。");
    else if (chorusIndexes.length === 1) add("warn", "chorus-once", "副歌只出现一次。短视频要反复听到记忆点，通常至少两遍。");
    if (!hook) add("error", "no-hook", "没有任何一句重复两遍以上：缺一个能被记住的钩子句。");
    else {
      if (hook.units > longLineUnits) add("warn", "hook-long", `钩子句偏长（${Math.round(hook.units)} 个演唱单位）：${hook.text}`);
      if (firstChorus && firstChorus.estimatedSec > 75) {
        add("info", "late-chorus", `副歌估计到第 ${formatSec(firstChorus.estimatedSec)} 才出现。整首歌没问题；做短视频时直接从副歌切。`);
      }
    }
  }
  if (!sections.some((section) => section.type === "intro")) {
    add("info", "no-intro", "没有写 [Intro]。模型一般会自己加前奏，实际时长会比估算长几秒。");
  }

  const rhyme = sections.map((section, index) => ({ section: index, ...(rhymeStats(section) ?? {}) })).filter((row) => row.lines);
  const annotatedLines = sections.reduce((sum, section) => sum + section.lines.filter((line) => line.rhyme).length, 0);
  if (!instrumental && annotatedLines === 0) {
    add("info", "rhyme-unannotated", "没有韵脚注释。要统计押韵，在行尾写「 #韵脚」（如 #ang、#i），脚本只看一致性，不替你定韵脚。");
  }
  for (const row of rhyme) {
    if (row.lines >= 3 && row.looseShare < 0.6) {
      add("info", "rhyme-mixed", `${title(sections[row.section], row.section)}的韵脚比较散（主韵 ${row.dominant} 只占 ${Math.round(row.looseShare * 100)}%）。换韵可以是刻意的，确认一下。`, {
        section: row.section,
      });
    }
  }

  if (targetSeconds && sungSections.length) {
    if (timeline.highSec < targetSeconds * 0.85) {
      add("info", "too-short", `估算时长 ${formatSec(timeline.centralSec)}，比目标 ${formatSec(targetSeconds)} 短：可以加一段主歌或再重复一遍副歌。`);
    } else if (timeline.lowSec > targetSeconds * 1.15) {
      add("info", "too-long", `估算时长 ${formatSec(timeline.centralSec)}，比目标 ${formatSec(targetSeconds)} 长：删一段或把行写短。`);
    }
  }

  const exported = exportLyrics(sections, { style: "plain" });
  const longestLine = sections.reduce((max, section) => Math.max(max, ...section.lines.map((line) => countUnits(line.text).units)), 0);
  const longestSection = sections.reduce((max, section) => Math.max(max, section.lines.length), 0);
  const limits = {
    murekaLyricsChars: { value: exported.length, max: LIMITS.murekaLyricsChars, ok: exported.length <= LIMITS.murekaLyricsChars },
    elevenlabsLineChars: { value: longestLine, max: LIMITS.elevenlabsLineChars, ok: longestLine <= LIMITS.elevenlabsLineChars },
    elevenlabsSectionLines: { value: longestSection, max: LIMITS.elevenlabsSectionLines, ok: longestSection <= LIMITS.elevenlabsSectionLines },
  };
  if (!limits.murekaLyricsChars.ok) add("error", "mureka-lyrics-too-long", `歌词 ${exported.length} 字符，超过 Mureka 的上限 ${LIMITS.murekaLyricsChars}。`);
  if (!limits.elevenlabsSectionLines.ok) {
    add("warn", "elevenlabs-section-too-long", `最长的段落有 ${longestSection} 行，超过 ElevenLabs 每段 ${LIMITS.elevenlabsSectionLines} 行的上限，生成提示词时会自动拆开。`);
  }

  const units = sections.reduce((sum, section) => sum + section.lines.reduce((inner, line) => inner + countUnits(line.text).units, 0), 0);
  return {
    ok: !issues.some((issue) => issue.level === "error"),
    instrumental,
    sections: sections.map((section, index) => ({
      index,
      type: section.type,
      name: TYPE_NAMES[section.type] ?? "未识别段落",
      label: section.label,
      number: section.number,
      lines: section.lines.length,
      units: round(section.lines.reduce((sum, line) => sum + countUnits(line.text).units, 0)),
      fileLine: section.fileLine,
    })),
    totals: { sections: sections.length, lines: sections.reduce((sum, section) => sum + section.lines.length, 0), units: round(units), chorusCount: chorusIndexes.length },
    hook: hook && { text: hook.text, count: hook.count, units: hook.units, inChorus: hook.inChorus, section: hook.section, line: hook.line },
    firstChorus,
    timeline,
    rhyme,
    limits,
    issues,
    parsed,
  };
}

/** 导出给服务商的歌词：去掉韵脚注释，标签换成规范的英文写法。style：plain 不带序号；numbered 全部带序号；lyria 只有主歌带序号。 */
export function exportLyrics(sections, { style = "plain" } = {}) {
  const numbered = (section) => style === "numbered" || (style === "lyria" && section.type === "verse");
  const tagOf = (section) => {
    const label = TYPE_LABELS[section.type] ?? section.label;
    return numbered(section) ? `${label} ${section.number}` : label;
  };
  const gap = style === "lyria" ? "\n\n" : "\n";
  return (
    sections
      .map((section) => [`[${tagOf(section)}]`, ...section.lines.map((line) => line.text)].join("\n"))
      .join(gap)
      .trim() + "\n"
  );
}

/** 去掉行尾的韵脚注释和 Markdown 标题行；段落标签原样保留。直接把歌词发给服务商之前用。 */
export function stripAnnotations(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    // 空行和 Markdown 标题行都去掉；段落标签原样保留
    .filter((line) => line !== "" && !/^#{1,6}\s+\S/.test(line))
    .map((line) => (/^\[[^\]]*\]$/.test(line) ? line : splitAnnotation(line).text))
    .join("\n");
}

export function formatSec(seconds) {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** 体检报告的文本版：终端和 lyric-report.md 用。 */
export function formatReport(report) {
  const BAR = String.fromCharCode(124);
  const out = [];
  const levelMark = { error: "✗", warn: "!", info: "·" };
  out.push(report.instrumental ? "纯音乐（没有演唱段落）" : `段落 ${report.totals.sections} 个　行 ${report.totals.lines} 行　演唱单位 ${report.totals.units}　副歌 ${report.totals.chorusCount} 遍`);
  out.push(`估算时长 ${formatSec(report.timeline.centralSec)}（${formatSec(report.timeline.lowSec)}–${formatSec(report.timeline.highSec)}，不含模型自加的前奏间奏）`);
  if (report.hook) out.push(`钩子句（重复 ${report.hook.count} 次）：${report.hook.text}`);
  if (report.firstChorus) out.push(`副歌首次出现：约 ${formatSec(report.firstChorus.estimatedSec)}`);
  out.push("");
  out.push(["段落", "类型", "行", "单位", "估算起止"].join(` ${BAR} `));
  report.sections.forEach((section) => {
    const row = report.timeline.rows[section.index];
    out.push([`${section.index + 1}. [${section.label}]`, section.name, section.lines, section.units, `${formatSec(row.startSec)}–${formatSec(row.endSec)}`].join(` ${BAR} `));
  });
  const annotated = report.rhyme.filter((row) => row.lines);
  if (annotated.length) {
    out.push("");
    out.push("韵脚（按行尾注释统计）");
    annotated.forEach((row) => {
      const keys = row.keys.map((item) => `${item.key}×${item.count}`).join(" ");
      out.push(`  第 ${row.section + 1} 段　主韵 ${row.dominant}　一致 ${Math.round(row.looseShare * 100)}%　${keys}`);
      row.off.forEach((item) => out.push(`    不押：${item.text}（${item.rhyme}）`));
    });
  }
  out.push("");
  if (!report.issues.length) out.push("没有发现问题。");
  for (const issue of report.issues) out.push(`${levelMark[issue.level] ?? "·"} [${issue.level}] ${issue.message}`);
  out.push("");
  out.push(
    `接口限制：Mureka 歌词 ${report.limits.murekaLyricsChars.value}/${report.limits.murekaLyricsChars.max} 字符 ${report.limits.murekaLyricsChars.ok ? "✓" : "✗"}；ElevenLabs 每行最长 ${report.limits.elevenlabsLineChars.value}/${report.limits.elevenlabsLineChars.max} 字符 ${report.limits.elevenlabsLineChars.ok ? "✓" : "✗"}、每段最多 ${report.limits.elevenlabsSectionLines.value}/${report.limits.elevenlabsSectionLines.max} 行 ${report.limits.elevenlabsSectionLines.ok ? "✓" : "!"}`,
  );
  return out.join("\n") + "\n";
}

export function assertLyrics(text) {
  if (!String(text ?? "").trim()) throw new CliError("歌词是空的。");
  return text;
}
