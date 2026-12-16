// 短视频切片方案和歌词字幕：只依据 take 登记的时长和歌词时间戳做确定性的计算。
import { CliError } from "./errors.mjs";
import { CHORUS_TYPES, plainText } from "./lyrics.mjs";

/** 服务商在音频尾部加的音频标识（毫秒）。Mureka 更新日志 2025-10-30：生成的歌曲尾部添加 5 秒水印音频。 */
export const TAIL_WATERMARK_MS = { mureka: 5000 };
export const DEFAULT_LENGTHS = [15, 30, 60];

export function formatClock(ms) {
  const seconds = Math.max(0, ms) / 1000;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${minutes}:${rest < 10 ? "0" : ""}${rest.toFixed(1)}`;
}

/** 把登记的歌词时间戳归一成 { type, start, end, lines:[{start,end,text}] }（毫秒）。 */
export function normalizeSections(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((section) => {
    const start = Number(section?.start ?? section?.start_ms);
    const end = Number(section?.end ?? section?.end_ms);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
    const lines = Array.isArray(section?.lines) ? section.lines : [];
    return [
      {
        type: String(section.section_type ?? section.type ?? "unknown").toLowerCase(),
        start,
        end,
        lines: lines.flatMap((line) => {
          const from = Number(line?.start ?? line?.start_ms);
          const to = Number(line?.end ?? line?.end_ms);
          const text = String(line?.text ?? "").trim();
          return Number.isFinite(from) && text ? [{ start: from, end: Number.isFinite(to) && to > from ? to : null, text }] : [];
        }),
      },
    ];
  });
}

/** 时间戳里重复最多的那句，当作钩子句。只出现一次的不算。 */
export function dominantHook(sections) {
  const counts = new Map();
  for (const section of sections) {
    for (const line of section.lines) {
      const plain = plainText(line.text);
      if (plain) counts.set(plain, (counts.get(plain) ?? 0) + 1);
    }
  }
  return [...counts.entries()].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

export function buildLrc(sections) {
  const lines = sections.flatMap((section) => section.lines).sort((a, b) => a.start - b.start);
  return lines.map((line) => `[${formatClock(line.start)}]${line.text}`).join("\n") + (lines.length ? "\n" : "");
}

function srtTime(ms) {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor((total % 3600000) / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(total % 1000).padStart(3, "0")}`;
}

export function buildSrt(sections) {
  const lines = sections.flatMap((section) => section.lines).sort((a, b) => a.start - b.start);
  return (
    lines
      .map((line, index) => {
        const next = lines[index + 1]?.start ?? Number.POSITIVE_INFINITY;
        const end = Math.min(line.end ?? Math.min(line.start + 3000, next), next);
        return `${index + 1}\n${srtTime(line.start)} --> ${srtTime(end)}\n${line.text}\n`;
      })
      .join("\n")
      .trim() + "\n"
  );
}

/** 切片方案：每个目标长度给一个窗口，围绕副歌（或含钩子句的段落）选。 */
export function planCuts(take, { lengths = DEFAULT_LENGTHS, leadInSeconds = 1 } = {}) {
  const duration = Number(take.duration_ms);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new CliError("这条 take 没有时长（duration_ms）：先用 probe 读取音频，或在登记时填上。");
  }
  const sections = normalizeSections(take.lyrics_sections);
  const tailMs = TAIL_WATERMARK_MS[take.provider] ?? 0;
  const leadMs = Math.round(leadInSeconds * 1000);
  const hookPlain = plainText(take.hook_text ?? "") || dominantHook(sections);
  const allLines = sections.flatMap((section) => section.lines);
  const choruses = sections.filter((section) => CHORUS_TYPES.has(section.type));
  const pool = choruses.length ? choruses : sections.filter((section) => section.lines.length);
  const notes = [];
  if (!choruses.length && pool.length) notes.push("时间戳里没有标出副歌：每一段都当候选，按「窗口里歌词多、含钩子句」来选。");

  const clips = lengths.map((length) => {
    const ms = length * 1000;
    if (duration <= ms) {
      return {
        length,
        startMs: 0,
        endMs: duration,
        blind: false,
        section: null,
        linesInside: allLines.filter((line) => line.start < duration).length,
        hasHook: hookPlain ? allLines.some((line) => plainText(line.text) === hookPlain) : null,
        includesTailWatermark: tailMs > 0,
        reason: `整首只有 ${formatClock(duration)}，不超过 ${length} 秒：整首发布。`,
      };
    }
    if (!pool.length) {
      const start = Math.round((duration * 0.3) / 1000) * 1000;
      return {
        length,
        startMs: start,
        endMs: start + ms,
        blind: true,
        section: null,
        linesInside: null,
        hasHook: null,
        includesTailWatermark: start + ms > duration - tailMs,
        reason: "没有歌词时间戳：按常见结构在整首约三成处盲切。必须试听确认这里是不是副歌。",
      };
    }
    let best = null;
    for (const section of pool) {
      const start = Math.max(0, Math.min(section.start - leadMs, duration - ms));
      const end = start + ms;
      const inside = allLines.filter((line) => line.start >= start && line.start < end);
      const hasHook = hookPlain ? inside.some((line) => plainText(line.text) === hookPlain) : false;
      const overlap = Math.max(0, Math.min(end, section.end) - Math.max(start, section.start));
      const score = inside.length + (hasHook ? 3 : 0) + overlap / (section.end - section.start);
      if (!best || score > best.score) {
        best = { length, startMs: start, endMs: end, blind: false, section, linesInside: inside.length, hasHook, score: Math.round(score * 100) / 100 };
      }
    }
    best.includesTailWatermark = best.endMs > duration - tailMs;
    best.reason = `${best.section.type === "chorus" ? "副歌" : "段落"}从 ${formatClock(best.section.start)} 开始${best.hasHook ? "，窗口里有钩子句" : ""}，含 ${best.linesInside} 行歌词。`;
    return best;
  });

  const timed = sections.some((section) => section.lines.length);
  if (!timed) notes.push("没有逐句时间戳，生成不了歌词字幕（LRC / SRT）。Mureka 的任务结果自带歌词时间戳；其他两家要另外做对齐。");
  if (tailMs) {
    notes.push(`这家在音频末尾加了 ${tailMs / 1000} 秒音频标识。完整版发布时不要剪掉它；切片里不含它，所以发切片时更要在平台上声明 AI 生成。`);
  }
  return {
    take: take.id ?? null,
    provider: take.provider ?? null,
    durationMs: duration,
    tailWatermarkMs: tailMs,
    clips,
    subtitles: timed ? { lrc: buildLrc(sections), srt: buildSrt(sections) } : null,
    sections,
    notes,
  };
}

export function formatCutPlan(plan) {
  const out = [`take ${plan.take ?? "?"}　${plan.provider ?? "未知来源"}　时长 ${formatClock(plan.durationMs)}`, ""];
  for (const clip of plan.clips) {
    const mark = clip.blind ? "盲切" : "推荐";
    const tail = clip.includesTailWatermark ? "　含尾部音频标识" : "";
    out.push(`${String(clip.length).padStart(2)} 秒　${mark}　${formatClock(clip.startMs)} → ${formatClock(clip.endMs)}${tail}`);
    out.push(`        ${clip.reason}`);
  }
  out.push("");
  out.push(plan.subtitles ? "歌词字幕：已生成 LRC 和 SRT。" : "歌词字幕：没有逐句时间戳，未生成。");
  for (const note of plan.notes) out.push(`· ${note}`);
  return out.join("\n") + "\n";
}
