// 由立项文件和歌词生成各家接口的请求体。所有长度限制、参数搭配的规则都在这里落实，
// 发请求之前就拦住会被接口打回的写法。接口契约 2026-12 按官方文档核对，见 references/providers.md。
import { ELEVENLABS_LENGTH_MS, MUREKA_DURATION, MUREKA_LANGUAGES } from "./brief.mjs";
import { CliError } from "./errors.mjs";
import { LIMITS, SUNG_TYPES, TYPE_LABELS, countUnits, estimateTimeline, exportLyrics } from "./lyrics.mjs";

const TEMPO_LABELS = { slow: "slow tempo", mid: "mid tempo", fast: "fast tempo" };
/** ElevenLabs 文档建议第一个块至少 6–7 个风格标签，并说「great production quality」这类通用标签适合补在后面。 */
const DEFAULT_STYLES = ["great production quality", "clear mix", "polished sound", "memorable melody", "tight rhythm section"];
const SECTION_SECONDS = { intro: 8, interlude: 8, outro: 6, instrumental: 15, solo: 10, transition: 4, build: 4 };
const GOOGLE_COST = "$0.08/首（lyria-3.5，官方价格，无免费额度）";
const GOOGLE_CLIP_COST = "$0.04/次（lyria-3-clip-preview，固定 30 秒）";
const ELEVENLABS_RATE = 0.15;

const clean = (value) => String(value ?? "").trim();

function styleParts(brief) {
  const style = brief.style;
  const parts = [style.genre, ...style.subgenres, ...style.mood, ...style.instruments];
  if (!brief.instrumental && clean(style.vocals.description)) parts.push(clean(style.vocals.description));
  if (typeof style.tempo === "number") parts.push(`${style.tempo} bpm`);
  else if (TEMPO_LABELS[style.tempo]) parts.push(TEMPO_LABELS[style.tempo]);
  if (clean(style.production)) parts.push(clean(style.production));
  if (clean(style.era)) parts.push(clean(style.era));
  const seen = new Set();
  return parts.map(clean).filter((part) => part && !seen.has(part.toLowerCase()) && seen.add(part.toLowerCase()));
}

const hasHan = (text) => /\p{Script=Han}/u.test(text);

/** 截到上限：在最后一个逗号处断开，不断在半个词中间。 */
function clip(text, max) {
  if (text.length <= max) return { text, clipped: false };
  const head = text.slice(0, max);
  const cut = head.lastIndexOf(", ");
  return { text: cut > max * 0.5 ? head.slice(0, cut) : head, clipped: true };
}

const LYRIA_LEAD = {
  zh: (style) => `创作一首${style ? `${style}风格` : ""}的歌曲。按下面的段落标签演唱，歌词一字不改：`,
  en: (style) => `Create a ${style ? `${style} ` : ""}song. Follow the section tags below and keep the lyrics exactly as written:`,
};
const LYRIA_INSTRUMENTAL = {
  zh: (style) => `创作一首${style ? `${style}风格` : ""}的纯音乐。只有器乐，没有人声，没有歌词。`,
  en: (style) => `Create an instrumental-only ${style ? `${style} ` : ""}track. Instruments only: no vocals and no lyrics.`,
};

function sectionSeconds(section) {
  if (section.lines.length) return estimateTimeline([section]).centralSec;
  return SECTION_SECONDS[section.type] ?? 4;
}

function durationNote(brief, provider) {
  const seconds = brief.duration_seconds;
  if (!seconds) return null;
  const within = seconds >= MUREKA_DURATION[0] && seconds <= MUREKA_DURATION[1];
  if (provider === "mureka") {
    return within
      ? brief.providers.mureka.model === "mureka-9.5"
        ? { level: "info", message: `目标时长 ${seconds} 秒已通过 duration 参数传给 mureka-9.5。` }
        : { level: "warn", message: `只有 mureka-9.5 支持 duration 参数（当前模型 ${brief.providers.mureka.model}），没传。时长已写进提示词，实际长度以模型为准。` }
      : { level: "warn", message: `目标时长 ${seconds} 秒超出 Mureka 的 120–300 秒，没传 duration。` };
  }
  return { level: "info", message: `目标时长 ${seconds} 秒已写进提示词；这家没有精确的时长参数。` };
}

function buildMureka(brief, parsed, notes) {
  const options = brief.providers.mureka;
  const style = styleParts(brief);
  const seconds = brief.duration_seconds;
  const wantsDuration = seconds && options.model === "mureka-9.5" && seconds >= MUREKA_DURATION[0] && seconds <= MUREKA_DURATION[1];
  if (!wantsDuration && seconds) style.push(`about ${Math.round(seconds / 15) * 15} seconds long`);
  const prompt = clip(style.join(", "), LIMITS.murekaPromptChars);
  if (prompt.clipped) notes.push({ level: "warn", message: `Mureka 风格提示词超过 ${LIMITS.murekaPromptChars} 字符，已截短。` });
  const body = { model: options.model, prompt: prompt.text, n: 1 };
  const checks = [];
  if (!brief.instrumental) {
    const lyrics = exportLyrics(parsed.sections, { style: "plain" });
    if (lyrics.length > LIMITS.murekaLyricsChars) throw new CliError(`歌词 ${lyrics.length} 字符，超过 Mureka 上限 ${LIMITS.murekaLyricsChars}：先精简歌词。`);
    body.lyrics = lyrics;
    if (brief.style.vocals.gender !== "any") body.gender = brief.style.vocals.gender;
    checks.push(`歌词 ${lyrics.length}/${LIMITS.murekaLyricsChars} 字符`);
  }
  if (wantsDuration) body.duration = seconds;
  if (!style.length) notes.push({ level: "warn", message: "Mureka：立项里没写曲风，提示词是空的，模型会自己猜。" });
  const duration = durationNote(brief, "mureka");
  if (duration) notes.push(duration);
  return {
    endpoint: brief.instrumental ? "/v1/instrumental/generate" : "/v1/song/generate",
    region: options.region,
    async: true,
    body,
    checks,
    cost: "按生成首数计费，单价见 platform.mureka 的定价页（本插件未核实生成单价）",
  };
}

function buildGoogle(brief, parsed, notes) {
  const options = brief.providers.google;
  const style = styleParts(brief).join(", ");
  const lang = LYRIA_LEAD[brief.language] ? brief.language : "en";
  let input;
  if (brief.instrumental) input = LYRIA_INSTRUMENTAL[lang](style);
  else {
    let sections = parsed.sections;
    if (options.model === "lyria-3-clip-preview") {
      const chorus = sections.filter((section) => section.type === "chorus" || section.type === "hook");
      if (chorus.length) {
        sections = chorus.slice(0, 1);
        notes.push({ level: "warn", message: "Google：lyria-3-clip-preview 固定 30 秒，只放了第一段副歌。" });
      }
    }
    input = `${LYRIA_LEAD[lang](style)}\n\n${exportLyrics(sections, { style: "lyria" }).trim()}`;
  }
  if (lang !== brief.language) notes.push({ level: "info", message: "Google：这种语言的引导语没有模板，用了英文；歌词本身不受影响。" });
  const body = { model: options.model, input };
  if (options.format === "wav") body.response_format = { type: "audio" };
  notes.push({ level: "info", message: "Google：没有精确的时长参数，整首歌的长度主要由歌词长度决定。" });
  return {
    endpoint: "https://generativelanguage.googleapis.com/v1beta/interactions",
    async: false,
    body,
    checks: [`输入 ${input.length} 字符`],
    cost: options.model === "lyria-3-clip-preview" ? GOOGLE_CLIP_COST : GOOGLE_COST,
    output: options.format === "wav" ? "wav" : "mp3",
  };
}

function elevenlabsSections(brief, parsed) {
  // 每段最多 30 行，超了就拆成「段名 2」这样的续段；纯器乐段没有歌词，给一个默认时长
  const out = [];
  for (const section of parsed.sections) {
    const lines = section.lines.map((line) => line.text);
    const pieces = [];
    for (let at = 0; at < lines.length || (!lines.length && at === 0); at += LIMITS.elevenlabsSectionLines) {
      pieces.push(lines.slice(at, at + LIMITS.elevenlabsSectionLines));
    }
    pieces.forEach((piece, part) => {
      out.push({
        type: section.type,
        // 超过 30 行的段落拆成几段：名字后面标上是第几部分，免得几段同名
        label: `${TYPE_LABELS[section.type] ?? section.label} ${section.number}${part ? ` part ${part + 1}` : ""}`,
        part,
        pieces: pieces.length,
        lines: piece,
        seconds: sectionSeconds({ ...section, lines: section.lines.slice(part * LIMITS.elevenlabsSectionLines, (part + 1) * LIMITS.elevenlabsSectionLines) }),
        instrumental: !section.lines.length,
      });
    });
  }
  return out;
}

function buildElevenlabs(brief, parsed, notes) {
  const options = brief.providers.elevenlabs;
  const style = styleParts(brief);
  const avoid = brief.style.avoid.map(clean).filter(Boolean);
  if (style.some(hasHan)) notes.push({ level: "warn", message: "ElevenLabs：官方文档建议风格标签用英文，现在有中文标签，效果可能打折。" });
  const seconds = brief.duration_seconds;
  if (brief.instrumental) {
    if (!style.length) throw new CliError("ElevenLabs 纯音乐模式只有一个提示词：请先在立项的 style 里写上曲风。");
    const length = seconds ? Math.min(Math.max(seconds * 1000, ELEVENLABS_LENGTH_MS[0]), ELEVENLABS_LENGTH_MS[1]) : null;
    return {
      endpoint: "https://api.elevenlabs.io/v1/music",
      async: false,
      body: {
        model_id: options.model,
        prompt: `An instrumental-only track with no vocals: ${style.join(", ")}.`,
        force_instrumental: true,
        ...(length ? { music_length_ms: length } : {}),
      },
      checks: [length ? `时长 ${seconds} 秒` : "时长由模型决定"],
      cost: `约 $${((length ?? 180000) / 60000 * ELEVENLABS_RATE).toFixed(2)}（$0.15/分钟 × 估 ${(length ?? 180000) / 60000} 分钟）`,
      output: "mp3",
    };
  }
  const sections = elevenlabsSections(brief, parsed);
  const longLine = parsed.sections.flatMap((section) => section.lines).find((line) => line.text.length > LIMITS.elevenlabsLineChars);
  if (longLine) throw new CliError(`有一行歌词 ${longLine.text.length} 字符，超过 ElevenLabs 每行 ${LIMITS.elevenlabsLineChars} 字符的上限：${longLine.text.slice(0, 30)}…`);
  const minutes = sections.reduce((sum, section) => sum + section.seconds, 0) / 60;
  const cost = `约 $${(minutes * ELEVENLABS_RATE).toFixed(2)}（$0.15/分钟 × 估 ${minutes.toFixed(1)} 分钟）`;
  const globals = [...style];
  if (sections.some((section) => section.instrumental)) {
    notes.push({ level: "warn", message: "ElevenLabs：纯器乐段落（前奏、间奏）按空歌词段传入，这一点没有在真实接口上验证过；如果返回 422，把 [Intro]/[Interlude] 段删掉再试。" });
  }
  if (options.model === "music_v1") {
    return {
      endpoint: "https://api.elevenlabs.io/v1/music",
      async: false,
      body: {
        model_id: options.model,
        composition_plan: {
          positive_global_styles: globals,
          negative_global_styles: avoid,
          sections: sections.map((section) => ({
            section_name: section.label,
            positive_local_styles: [...globals, ...(section.type === "chorus" && clean(brief.style.chorus) ? [clean(brief.style.chorus)] : [])],
            negative_local_styles: avoid,
            duration_ms: Math.round(Math.min(Math.max(section.seconds, 3), 120) * 1000),
            lines: section.lines,
          })),
        },
      },
      checks: [`${sections.length} 段`, `估 ${minutes.toFixed(1)} 分钟`],
      cost,
      output: "mp3",
    };
  }
  const chunks = sections.map((section, index) => {
    // 文档说第一个块的风格标签最重要，至少 6–7 个：不够就用通用标签补
    const styles = [...style];
    if (index === 0) {
      for (const filler of DEFAULT_STYLES) {
        if (styles.length >= 6) break;
        if (!styles.some((item) => item.toLowerCase() === filler)) styles.push(filler);
      }
    }
    return {
      text: [`[${section.label}]`, ...(section.instrumental ? ["{instrumental}"] : section.lines)].join("\n"),
      duration_ms: Math.round(Math.min(Math.max(section.seconds, 3), 120) * 1000),
      positive_styles: styles,
      negative_styles: avoid,
      context_adherence: "high",
    };
  });
  return {
    endpoint: "https://api.elevenlabs.io/v1/music",
    async: false,
    body: { model_id: options.model, composition_plan: { chunks } },
    checks: [`${chunks.length} 个块`, `估 ${minutes.toFixed(1)} 分钟`],
    cost,
    output: "mp3",
  };
}

/** 生成 prompts.json 的内容。致命问题抛 CliError，可读的提醒放在 notes 里。 */
export function buildPrompts({ brief, report }) {
  const parsed = report.parsed;
  const notes = [];
  if (!brief.instrumental && !parsed.sections.some((section) => SUNG_TYPES.has(section.type))) {
    throw new CliError("歌词里没有演唱段落。如果这是一首纯音乐，把立项里的 instrumental 设为 true。");
  }
  const providers = {
    mureka: buildMureka(brief, parsed, notes),
    google: buildGoogle(brief, parsed, notes),
    elevenlabs: buildElevenlabs(brief, parsed, notes),
  };
  if (!MUREKA_LANGUAGES.includes(brief.language)) {
    notes.push({ level: "warn", message: `Mureka 公布的支持语言里没有「${brief.language}」：这一家的请求体照常生成，但建议优先用另外两家。` });
  }
  return { generated_at: new Date().toISOString(), title: brief.title, instrumental: brief.instrumental, providers, notes };
}
