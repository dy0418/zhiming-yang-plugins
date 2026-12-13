// edit.json：单期的唯一数据源（版式、画面文件、屏幕文字、逐句台词、主题）。
// 这里负责校验、给台词编号、排时间轴，以及生成给人读的 script.md。
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { CliError } from "./errors.mjs";
import { assColor, countChars, estimateSeconds, speakUnits, widthUnits } from "./text.mjs";

export const LAYOUTS = ["avatar-full", "avatar-split", "card", "quote", "image"];
export const LAYOUT_NAMES = { "avatar-full": "数字人全屏", "avatar-split": "上字下人", card: "要点卡", quote: "金句卡", image: "插图" };
/** 一句台词最多 32 个全角字符宽：字幕两行，每行 16 个。 */
export const LINE_MAX_UNITS = 32;
/** 句与句之间的停顿（秒）。 */
export const LINE_GAP = 0.12;
export const AUDIO_EXTENSIONS = [".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"];
export const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];
export const VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"];

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const NEEDS_VISUAL = new Set(["avatar-full", "avatar-split", "image"]);

export function defaultTheme(platform = process.platform) {
  const font = platform === "win32" ? "Microsoft YaHei" : platform === "darwin" ? "PingFang SC" : "Noto Sans CJK SC";
  return { bg: "#0F1B2D", accent: "#F5C542", title: "#FFFFFF", body: "#E6EDF7", font, tag: "" };
}

const ext = (file) => extname(String(file ?? "")).toLowerCase();
const units = (text) => Math.round(widthUnits(text) * 2) / 2;
const round3 = (value) => Math.round(value * 1000) / 1000;
const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

/** 把用户写的 edit.json 补全成规范形式，同时收集错误和警告；不读写文件。 */
export function normalizeEdit(data, { platform = process.platform } = {}) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new CliError("edit.json 的顶层必须是一个对象");
  const errors = [];
  const warnings = [];
  const assigned = { segment: false, line: false };

  // 版式和安全区都是按 1080×1920 竖屏排的，别的画幅先不支持
  const canvas = [1080, 1920];
  const fps = 30;
  if (data.canvas && (data.canvas[0] !== 1080 || data.canvas[1] !== 1920)) warnings.push(`画幅目前只支持 1080×1920 竖屏，已按它处理：${JSON.stringify(data.canvas)}`);
  if (data.fps && Number(data.fps) !== 30) warnings.push(`帧率目前只支持 30，已按它处理：${data.fps}`);
  const theme = { ...defaultTheme(platform), ...(data.theme && typeof data.theme === "object" && !Array.isArray(data.theme) ? data.theme : {}) };
  for (const key of ["accent", "title", "body"]) {
    try {
      assColor(theme[key]);
    } catch {
      errors.push(`theme.${key} 不是合法的颜色（要写成 #RRGGBB）：${theme[key]}`);
      theme[key] = defaultTheme(platform)[key];
    }
  }
  const backgroundImage = IMAGE_EXTENSIONS.includes(ext(theme.bg));
  if (!backgroundImage) {
    try {
      assColor(theme.bg);
    } catch {
      errors.push(`theme.bg 要么是颜色（#RRGGBB），要么是背景图片的路径：${theme.bg}`);
      theme.bg = defaultTheme(platform).bg;
    }
  }
  theme.font = clean(theme.font) || defaultTheme(platform).font;
  theme.tag = clean(theme.tag);

  const cover = data.cover && typeof data.cover === "object" ? data.cover : undefined;
  if (cover) {
    if (!clean(cover.title)) errors.push("cover.title 是空的：封面需要一行大标题");
    if (units(clean(cover.title)) > 28) warnings.push(`封面大标题 ${units(clean(cover.title))} 个字符宽，超过四行（每行 7 字）会放不下`);
    cover.title = clean(cover.title);
    cover.subtitle = clean(cover.subtitle);
    cover.tag = clean(cover.tag);
    cover.visual = clean(cover.visual).replace(/\\/g, "/") || undefined;
    cover.fit = ["wide", "background"].includes(cover.fit) ? cover.fit : "contain";
    if (units(cover.subtitle) > 30) warnings.push("封面副标题超过两行（每行 15 字）");
  }
  const bgm = data.bgm && typeof data.bgm === "object" && clean(data.bgm.file) ? { file: clean(data.bgm.file).replace(/\\/g, "/"), volume: clamp(data.bgm.volume ?? 0.12, 0, 1) } : undefined;

  const rawSegments = Array.isArray(data.segments) ? data.segments : [];
  if (!rawSegments.length) errors.push("segments 还是空的：至少写一段（版式加几句台词）");
  const used = new Set(rawSegments.map((segment) => segment?.id).filter((id) => typeof id === "string"));
  const segments = rawSegments.map((raw, n) => {
    if (!raw || typeof raw !== "object") {
      errors.push(`第 ${n + 1} 段不是一个对象`);
      return null;
    }
    let id = raw.id ?? `s${String(n + 1).padStart(2, "0")}`;
    if (raw.id == null) {
      while (used.has(id)) id = `${id}x`;
      used.add(id);
      assigned.segment = true;
    }
    if (!ID_RE.test(String(id))) errors.push(`${id}：段落编号只能用小写字母、数字和连字符`);
    const layout = LAYOUTS.includes(raw.layout) ? raw.layout : "card";
    if (!LAYOUTS.includes(raw.layout)) errors.push(`${id}：版式「${raw.layout}」不存在，可选 ${LAYOUTS.join(" / ")}`);
    const visual = clean(raw.visual).replace(/\\/g, "/") || undefined;
    if (NEEDS_VISUAL.has(layout) && !visual) errors.push(`${id}：${LAYOUT_NAMES[layout]}版式需要 visual（画面文件）`);
    if (visual && NEEDS_VISUAL.has(layout) && !IMAGE_EXTENSIONS.includes(ext(visual)) && !VIDEO_EXTENSIONS.includes(ext(visual))) {
      errors.push(`${id}：画面文件不是图片或视频：${visual}`);
    }
    if (visual && !NEEDS_VISUAL.has(layout) && VIDEO_EXTENSIONS.includes(ext(visual))) {
      warnings.push(`${id}：${LAYOUT_NAMES[layout]}版式只把 visual 当背景图用，要放视频请改用数字人版式或 image`);
    }
    if (Number(raw.offset) > 0 && !(visual && VIDEO_EXTENSIONS.includes(ext(visual)))) warnings.push(`${id}：offset 只对视频画面有效，已忽略`);

    const title = clean(raw.title);
    if (layout === "quote" && !title) errors.push(`${id}：金句卡需要 title 写金句正文`);
    if (layout !== "quote" && units(title) > 30) warnings.push(`${id}：标题 ${units(title)} 个字符宽，超过三行会压到要点`);
    if (layout === "quote" && units(title) > 36) warnings.push(`${id}：金句 ${units(title)} 个字符宽，超过四行（每行 9 字）`);
    const bullets = (Array.isArray(raw.bullets) ? raw.bullets : []).map(clean).filter(Boolean);
    if (bullets.length > 4) warnings.push(`${id}：要点有 ${bullets.length} 条，超过四条会放不下`);
    bullets.forEach((bullet) => {
      if (units(bullet) > 30) warnings.push(`${id}：要点「${bullet.slice(0, 14)}…」超过两行（每行 15 字）`);
    });
    if (bullets.length && layout === "avatar-full") warnings.push(`${id}：数字人全屏版式不显示要点（会挡住人物），已忽略`);
    const source = (Array.isArray(raw.source) ? raw.source : []).map(clean).filter(Boolean);

    const rawLines = Array.isArray(raw.lines) ? raw.lines : [];
    if (!rawLines.length) errors.push(`${id}：没有台词（lines）`);
    const lines = rawLines.map((rawLine, m) => {
      const object = typeof rawLine === "string" ? { text: rawLine } : rawLine && typeof rawLine === "object" ? rawLine : {};
      const text = clean(object.text);
      if (!text) errors.push(`${id}：第 ${m + 1} 句台词是空的`);
      let lineId = object.id ?? `${id}-l${String(m + 1).padStart(2, "0")}`;
      if (object.id == null) assigned.line = true;
      if (used.has(lineId)) errors.push(`台词编号重复：${lineId}（整期的配音文件放在同一个目录，编号不能重复）`);
      used.add(lineId);
      if (!ID_RE.test(String(lineId))) errors.push(`${lineId}：台词编号只能用小写字母、数字和连字符`);
      const width = units(text);
      if (width > LINE_MAX_UNITS) errors.push(`${lineId}：这句 ${width} 个字符宽，超过 ${LINE_MAX_UNITS}（字幕只有两行），请拆成两句`);
      else if (speakUnits(text) < 4) warnings.push(`${lineId}：这句太短，单独配音会不自然，建议并入相邻句：${text}`);
      return { id: lineId, text, units: speakUnits(text) };
    });
    return {
      id,
      layout,
      visual,
      fit: raw.fit === "cover" ? "cover" : "contain",
      offset: Math.max(0, Number(raw.offset) || 0),
      tag: raw.tag === undefined ? undefined : clean(raw.tag),
      title,
      bullets,
      note: clean(raw.note),
      source,
      pause_after: clamp(raw.pause_after ?? 0.45, 0, 5),
      lines,
    };
  });
  return { edit: { canvas, fps, theme, cover, bgm, segments }, errors, warnings, assigned };
}

function clamp(value, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : min;
}

export async function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw new CliError(`${file} 不是合法的 JSON：${error.message}`);
  }
}

/** 读 edit.json 并规范补全。有问题时抛出全部错误，修完再来。 */
export async function loadEdit(dir, { platform = process.platform } = {}) {
  const file = join(dir, "edit.json");
  const raw = await readJson(file);
  if (raw === undefined) throw new CliError(`找不到 edit.json：${file}`);
  const result = normalizeEdit(raw, { platform });
  if (result.errors.length) throw new CliError(`edit.json 有 ${result.errors.length} 处问题：\n- ${result.errors.join("\n- ")}`);
  return result;
}

/** 配音文件按约定放在 audio/<台词编号>.<扩展名>。 */
export function findAudio(dir, lineId) {
  for (const extension of AUDIO_EXTENSIONS) {
    const relative = `audio/${lineId}${extension}`;
    if (existsSync(join(dir, relative))) return relative;
  }
  return undefined;
}

/**
 * 每句配音的现状。audio/<编号>.txt 是生成配音那一刻的台词快照：
 * 快照和现在的台词不一致，说明台词改过了，这段配音是旧的。
 */
/** 草稿配音登记表：draft-voice 生成的系统语音记在 audio/drafts.json（带文件大小和修改时间），提醒发布前换成正式配音。 */
export function readDrafts(dir) {
  const file = join(dir, "audio", "drafts.json");
  if (!existsSync(file)) return {};
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    return data && typeof data.lines === "object" && data.lines !== null ? data.lines : {};
  } catch {
    return {};
  }
}

function isDraft(dir, drafts, line, file) {
  const entry = drafts[line];
  if (!entry || !file || entry.file !== file) return false;
  try {
    const info = statSync(join(dir, file));
    // 文件被正式录音或 TTS 的成品覆盖后，大小或时间会对不上，就不再当成草稿
    return info.size === entry.size && Math.abs(info.mtimeMs - entry.mtime) < 1;
  } catch {
    return false;
  }
}

export function audioState(dir, edit) {
  const drafts = readDrafts(dir);
  return edit.segments.flatMap((segment) => segment.lines.map((line) => {
    const file = findAudio(dir, line.id);
    const snapshotFile = join(dir, "audio", `${line.id}.txt`);
    const snapshot = existsSync(snapshotFile) ? clean(readFileSync(snapshotFile, "utf8")) : undefined;
    return { id: line.id, segment: segment.id, text: line.text, file, snapshot, draft: isDraft(dir, drafts, line.id, file), stale: Boolean(file && snapshot !== undefined && snapshot !== line.text) };
  }));
}

/** 时间轴：每句的起止由配音时长决定；每一段的帧数取整，段尾补静音，保证音画逐段对齐。 */
export function buildTimeline(edit, durations) {
  let cursor = 0;
  const segments = [];
  const lines = [];
  for (const segment of edit.segments) {
    const start = cursor;
    const own = [];
    for (const line of segment.lines) {
      const seconds = durations.get(line.id);
      if (!(seconds > 0)) throw new CliError(`台词 ${line.id} 没有配音，或音频时长为 0`);
      const record = { id: line.id, segment: segment.id, text: line.text, start: round3(cursor), end: round3(cursor + seconds), seconds: round3(seconds), chars: countChars(line.text) };
      lines.push(record);
      own.push(record);
      cursor += seconds + LINE_GAP;
    }
    // 这一段自己的时长：句与句的停顿留在段内，最后一句后面不留句间停顿，换成段尾停顿
    const frames = Math.max(1, Math.round((cursor - LINE_GAP + segment.pause_after - start) * edit.fps));
    cursor = start + frames / edit.fps;
    segments.push({ id: segment.id, layout: segment.layout, title: segment.title, visual: segment.visual ?? "", start: round3(start), end: round3(cursor), frames, lines: own.map((line) => line.id) });
  }
  return { fps: edit.fps, canvas: edit.canvas, duration: round3(cursor), frames: segments.reduce((n, segment) => n + segment.frames, 0), segments, lines };
}

/** 按字数估每句的秒数（配音还没有时用）。 */
export function estimatedDurations(edit) {
  return new Map(edit.segments.flatMap((segment) => segment.lines).map((line) => [line.id, Math.max(0.6, estimateSeconds(line.text))]));
}

const cell = (text) => clean(text).replace(/\|/g, "｜");

export function renderScript(edit, { title, book, warnings = [] } = {}) {
  const allLines = edit.segments.flatMap((segment) => segment.lines);
  const chars = allLines.reduce((n, line) => n + countChars(line.text), 0);
  const seconds = allLines.reduce((n, line) => n + estimateSeconds(line.text), 0) + LINE_GAP * allLines.length + edit.segments.reduce((n, segment) => n + segment.pause_after, 0);
  const out = [];
  out.push(`# ${title || "口播稿"}`, "");
  if (book) out.push(`书：${book}`);
  out.push(`画幅：竖屏 ${edit.canvas[0]}×${edit.canvas[1]}　｜　统计：${edit.segments.length} 段、${allLines.length} 句、${chars} 字`);
  out.push(`预计口播 ${Math.round(seconds)} 秒（按每分钟约 260 字估算）；成片时长以实际配音为准。`, "");
  out.push("## 口播稿", "");
  for (const segment of edit.segments) {
    out.push(`**${segment.id}　${LAYOUT_NAMES[segment.layout]}${segment.title ? `　${segment.title}` : ""}**`, "");
    for (const line of segment.lines) out.push(`- ${line.id}　${line.text}`);
    out.push("");
  }
  out.push("## 分镜表", "", "| 段 | 版式 | 画面文件 | 屏上文字 | 句数 | 依据 |", "|---|---|---|---|---|---|");
  for (const segment of edit.segments) {
    const screen = [
      segment.title ? `标题：${segment.title}` : "",
      segment.bullets.length ? `要点：${segment.bullets.join("；")}` : "",
      segment.note ? `备注：${segment.note}` : "",
    ].filter(Boolean).join("<br>") || "仅字幕";
    out.push(`| ${segment.id} | ${LAYOUT_NAMES[segment.layout]} | ${cell(segment.visual || "无")} | ${cell(screen)} | ${segment.lines.length} | ${segment.source.join("、") || "—"} |`);
  }
  out.push("", "## 检查结果", "");
  if (warnings.length) warnings.forEach((warning) => out.push(`- 警告：${warning}`));
  else out.push("未发现问题。");
  out.push("");
  return out.join("\n");
}
