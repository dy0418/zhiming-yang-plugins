// 立项文件 brief.json 的默认值和校验。模型名、语言、时长范围都来自各家官方文档（见 references/providers.md）。
import { CliError } from "./errors.mjs";

/** Mureka FAQ 列出的歌曲语言：中英日韩葡西德意法俄。 */
export const MUREKA_LANGUAGES = ["zh", "en", "ja", "ko", "pt", "es", "de", "fr", "it", "ru"];
export const USES = {
  "short-video": "短视频",
  streaming: "流媒体发行",
  brand: "品牌或活动用曲",
  bgm: "纯音乐或氛围 BGM",
  game: "游戏或影视配乐",
  other: "其他",
};
export const MUREKA_MODELS = ["auto", "mureka-7.6", "mureka-o2", "mureka-8", "mureka-9", "mureka-9.5"];
export const GOOGLE_MODELS = ["lyria-3.5", "lyria-3-clip-preview"];
export const ELEVENLABS_MODELS = ["music_v1", "music_v2", "music_v2_5"];
export const MUREKA_REGIONS = ["cn", "ai"];
/** Mureka 的目标时长（秒）：只有 mureka-9.5 支持。 */
export const MUREKA_DURATION = [120, 300];
/** ElevenLabs 纯音乐模式 music_length_ms 的范围（毫秒）。 */
export const ELEVENLABS_LENGTH_MS = [3000, 600000];

export const DEFAULT_BRIEF = {
  title: "",
  language: "zh",
  use: "short-video",
  audience: "",
  scenario: "",
  selling_point: "",
  instrumental: false,
  duration_seconds: null,
  style: {
    genre: "",
    subgenres: [],
    mood: [],
    tempo: "",
    instruments: [],
    vocals: { gender: "any", description: "" },
    production: "",
    era: "",
    chorus: "",
    avoid: [],
  },
  providers: {
    mureka: { model: "auto", region: "cn" },
    google: { model: "lyria-3.5", format: "mp3" },
    elevenlabs: { model: "music_v1" },
  },
  // 主观评分（1–5），由审听的人或代理填；不填就不计入
  ratings: { hook: null, title: null, emotion: null, style: null },
};

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function merge(defaults, input) {
  if (!isObject(defaults) || !isObject(input)) return input;
  const out = { ...defaults };
  for (const [key, value] of Object.entries(input)) {
    out[key] = isObject(defaults[key]) && isObject(value) ? merge(defaults[key], value) : value;
  }
  return out;
}

const asList = (value) =>
  Array.isArray(value)
    ? value.map((item) => String(item).trim()).filter(Boolean)
    : typeof value === "string" && value.trim()
      ? [value.trim()]
      : [];

const oneOf = (value, allowed, label) => {
  const text = String(value ?? "").trim();
  if (!allowed.includes(text)) throw new CliError(`${label}只能是：${allowed.join("、")}。收到的是「${text || "空"}」。`);
  return text;
};

/** 读入并补全立项文件：致命的错误直接抛出，可改进的地方放进 issues。 */
export function loadBrief(input) {
  if (!isObject(input)) throw new CliError("brief.json 应该是一个 JSON 对象。");
  const brief = merge(DEFAULT_BRIEF, input);
  const issues = [];
  const note = (level, code, message) => issues.push({ level, code, message });

  brief.title = String(brief.title ?? "").trim();
  brief.language = String(brief.language || "zh").trim().toLowerCase();
  brief.use = Object.hasOwn(USES, brief.use) ? brief.use : "other";
  brief.instrumental = Boolean(brief.instrumental);
  const rawDuration = brief.duration_seconds;
  brief.duration_seconds = rawDuration === null || rawDuration === "" || rawDuration === undefined ? null : Number(rawDuration);
  if (brief.duration_seconds !== null && !Number.isFinite(brief.duration_seconds)) throw new CliError("duration_seconds 应该是秒数。");
  if (brief.duration_seconds !== null && (brief.duration_seconds < MUREKA_DURATION[0] || brief.duration_seconds > MUREKA_DURATION[1])) {
    note("warn", "duration-range", `目标时长 ${brief.duration_seconds} 秒超出 Mureka 接受的 ${MUREKA_DURATION[0]}–${MUREKA_DURATION[1]} 秒：Mureka 会改用自动时长，其他家靠提示词里的时长描述。`);
  }

  const style = brief.style;
  if (!isObject(style) || !isObject(style.vocals)) throw new CliError("brief.json 的 style 和 style.vocals 应该是对象。");
  for (const key of ["subgenres", "mood", "instruments", "avoid"]) style[key] = asList(style[key]);
  style.genre = String(style.genre ?? "").trim();
  style.vocals.gender = oneOf(style.vocals.gender, ["female", "male", "any"], "style.vocals.gender");
  if (!brief.title) note("warn", "no-title", "还没定歌名，可以先用暂定名。");
  if (!style.genre) note("warn", "no-genre", "没写曲风（style.genre），模型会自己猜。");
  if (!MUREKA_LANGUAGES.includes(brief.language)) {
    note("info", "language", `Mureka 公布的支持语言里没有「${brief.language}」，这家可能唱不好；可以换 Google 或 ElevenLabs。`);
  }
  if (style.tempo !== "" && !["slow", "mid", "fast"].includes(style.tempo) && !(typeof style.tempo === "number" && style.tempo >= 40 && style.tempo <= 220)) {
    throw new CliError("style.tempo 填 slow、mid、fast 或 40–220 之间的 BPM 数字。");
  }

  const providers = brief.providers;
  if (!isObject(providers) || !["mureka", "google", "elevenlabs"].every((name) => isObject(providers[name]))) {
    throw new CliError("brief.json 的 providers.mureka / google / elevenlabs 应该是对象。");
  }
  providers.mureka.model = oneOf(providers.mureka.model, MUREKA_MODELS, "providers.mureka.model");
  providers.mureka.region = oneOf(providers.mureka.region, MUREKA_REGIONS, "providers.mureka.region");
  providers.google.model = oneOf(providers.google.model, GOOGLE_MODELS, "providers.google.model");
  providers.google.format = oneOf(providers.google.format, ["mp3", "wav"], "providers.google.format");
  providers.elevenlabs.model = oneOf(providers.elevenlabs.model, ELEVENLABS_MODELS, "providers.elevenlabs.model");

  for (const [key, value] of Object.entries(brief.ratings)) {
    if (value === null || value === undefined || value === "") {
      brief.ratings[key] = null;
      continue;
    }
    const rating = Number(value);
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) throw new CliError(`ratings.${key} 应该是 1–5 的数字，不填就写 null。`);
    brief.ratings[key] = rating;
  }
  return { brief, issues };
}
