// 屏幕文字与字幕：把 edit.json 里的栏目标签、标题、要点、金句和逐句台词排成 ASS（由 ffmpeg 的 libass 烧进画面），
// 以及可以外挂的 SRT。按竖屏 1080×1920 排版，避开平台的顶部、右侧按钮列和底部文案区。
import { assColor, assText, assTime, srtTime, wrapText } from "./text.mjs";

// 微软雅黑一行的行高约为字号的 1.3 倍，逐条定位时按它推算
const LH = 1.3;
const line = (size) => Math.round(size * LH);

export const GEO = {
  tag: { x: 60, y: 140, size: 36 },
  title: { y: 270, size: 84, units: 10, gap: 44 },
  body: { x: 124, size: 56, units: 15, gap: 26, dotX: 80, dotSize: 22 },
  // 数字人全屏时人物在上半屏，标题放在胸前、字幕上方
  fullTitleY: 1120,
  // 上字下人：文字区到这条线为止，下面是数字人
  splitBottom: 998,
  cardBottom: 1420,
  quote: { y: 900, size: 92, units: 9, noteSize: 44 },
  // 字幕底边距画面底部 300：抖音、视频号的文案和音乐条占着底下这一块
  sub: { size: 60, units: 16, marginX: 50, marginV: 300 },
  cover: { tagY: 300, titleY: 560, size: 118, units: 7, subSize: 52, subUnits: 15, barGap: 46, visualH: 680, wideTop: 1120 },
};

const HEADER = ["[Script Info]", "ScriptType: v4.00+", "PlayResX: 1080", "PlayResY: 1920", "ScaledBorderAndShadow: yes", "; 不自动折行：折行由 wrapText 按显示宽度算好", "WrapStyle: 2", "YCbCr Matrix: TV.709", "", "[V4+ Styles]", "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding"];
const EVENT_FORMAT = ["", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"];

function styles(theme) {
  const outline = "&H00141414";
  const row = (name, size, color, extra = {}) =>
    `Style: ${name},${theme.font},${size},${assColor(color)},&H000000FF,${extra.box ?? outline},${extra.back ?? "&H80000000"},${extra.bold ? -1 : 0},0,0,0,100,100,${extra.spacing ?? 0.5},0,${extra.box ? 3 : 1},${extra.width ?? 0},${extra.shadow ?? 0},${extra.align ?? 2},${extra.marginL ?? 0},${extra.marginR ?? 0},${extra.marginV ?? 0},1`;
  return [
    row("Tag", GEO.tag.size, theme.accent, { box: assColor(theme.bg, "40"), width: 12, align: 7, bold: true, spacing: 1 }),
    row("Title", GEO.title.size, theme.title, { bold: true, width: 5, align: 8, spacing: 2 }),
    // 压在数字人画面上的标题：加粗描边，不加底色带
    row("TitleStrong", GEO.title.size, theme.title, { bold: true, width: 6, align: 8, shadow: 1, spacing: 2 }),
    row("Body", GEO.body.size, theme.body, { width: 4, align: 7 }),
    row("Dot", GEO.body.dotSize, theme.accent, { width: 0, align: 7 }),
    row("Quote", GEO.quote.size, theme.title, { bold: true, align: 8, spacing: 2 }),
    row("Note", GEO.quote.noteSize, theme.body, { width: 3, align: 8 }),
    row("Sub", GEO.sub.size, theme.title, { bold: true, width: 4, shadow: 1, align: 2, marginL: GEO.sub.marginX, marginR: GEO.sub.marginX, marginV: GEO.sub.marginV, spacing: 1 }),
    row("CoverTitle", GEO.cover.size, theme.title, { bold: true, width: 6, align: 7, spacing: 2 }),
    row("CoverSub", GEO.cover.subSize, theme.body, { width: 4, align: 7 }),
  ].join("\n");
}

// 有 x 的条目逐条定位；字幕没有 x，按样式里的页边距排在底部居中
const dialogue = (start, end, item) => {
  const override = item.x === undefined ? "" : `{\\an${item.align}\\pos(${item.x},${item.y})}`;
  return `Dialogue: 0,${assTime(start)},${assTime(end)},${item.style},,0,0,0,,${override}${item.text.split("\n").map(assText).join("\\N")}`;
};

/** 标题和要点怎么排。返回逐条的定位，以及文字区的底边（合成器据此给画面压暗）。 */
export function layoutText(segment) {
  const items = [];
  const warnings = [];
  const full = segment.layout === "avatar-full";
  const titleLines = segment.title ? wrapText(segment.title, GEO.title.units) : [];
  if (titleLines.length > 3) warnings.push(`${segment.id}：标题排到了 ${titleLines.length} 行，会压到后面的内容`);
  let y = full ? GEO.fullTitleY : GEO.title.y;
  titleLines.forEach((text, n) => items.push({ style: full ? "TitleStrong" : "Title", text, x: 540, y: y + n * line(GEO.title.size), align: 8 }));
  if (titleLines.length) y += titleLines.length * line(GEO.title.size) + GEO.title.gap;

  const limit = segment.layout === "avatar-split" ? GEO.splitBottom : GEO.cardBottom;
  if (segment.bullets.length && !full) {
    segment.bullets.forEach((bullet, n) => {
      const wrapped = wrapText(bullet, GEO.body.units).slice(0, 2);
      if (y + line(GEO.body.size) > limit) {
        warnings.push(`${segment.id}：第 ${n + 1} 条要点超出文字区，画面上省略了它（配音里仍有）`);
        return;
      }
      items.push({ style: "Dot", text: "■", x: GEO.body.dotX, y: y + 22, align: 7 });
      items.push({ style: "Body", text: wrapped.join("\n"), x: GEO.body.x, y, align: 7 });
      y += wrapped.length * line(GEO.body.size) + GEO.body.gap;
    });
  }
  return { items, bottom: items.length ? y - GEO.body.gap : 0, warnings };
}

function layoutQuote(segment) {
  const lines = wrapText(segment.title, GEO.quote.units).slice(0, 5);
  const height = lines.length * line(GEO.quote.size);
  const items = lines.map((text, n) => ({ style: "Quote", text, x: 540, y: GEO.quote.y - height / 2 + n * line(GEO.quote.size), align: 8 }));
  if (segment.note) items.push({ style: "Note", text: segment.note.startsWith("——") ? segment.note : `—— ${segment.note}`, x: 540, y: GEO.quote.y + height / 2 + 60, align: 8 });
  return { items, bottom: 0, warnings: [] };
}

export function segmentText(segment) {
  return segment.layout === "quote" ? layoutQuote(segment) : layoutText(segment);
}

/** 整期的 ASS：每段的标签、标题、要点，加上逐句字幕。 */
export function buildAss(edit, timeline) {
  const events = [];
  const warnings = [];
  const spanOf = new Map(timeline.segments.map((segment) => [segment.id, segment]));
  for (const segment of edit.segments) {
    const span = spanOf.get(segment.id);
    if (!span) continue;
    const { start, end } = span;
    const tag = segment.tag === undefined ? edit.theme.tag : segment.tag;
    if (tag) events.push(dialogue(start, end, { style: "Tag", text: assText(tag), x: GEO.tag.x, y: GEO.tag.y, align: 7 }));
    const laid = segmentText(segment);
    warnings.push(...laid.warnings);
    laid.items.forEach((item) => events.push(dialogue(start, end, item)));
  }
  timeline.lines.forEach((line, n) => {
    const next = timeline.lines[n + 1]?.start ?? Infinity;
    const stop = Math.max(Math.min(line.end + 0.3, next), line.start + 0.2);
    events.push(dialogue(line.start, stop, { style: "Sub", text: wrapText(line.text, GEO.sub.units).join("\n"), align: 2 }));
  });
  return { ass: [...HEADER, styles(edit.theme), ...EVENT_FORMAT, ...events, ""].join("\n"), warnings };
}

export function buildSrt(timeline) {
  return timeline.lines
    .map((line, n) => {
      const stop = Math.max(Math.min(line.end + 0.3, timeline.lines[n + 1]?.start ?? Infinity), line.start + 0.2);
      return `${n + 1}\n${srtTime(line.start)} --> ${srtTime(stop)}\n${wrapText(line.text, GEO.sub.units).join("\n")}\n`;
    })
    .join("\n");
}

/** 封面的文字：左上角栏目标签、左对齐的大标题、标题下方的强调条位置、副标题。 */
export function buildCoverAss(edit) {
  const cover = edit.cover;
  if (!cover) return undefined;
  const events = [];
  const push = (style, text, x, y, align) => events.push(`Dialogue: 0,0:00:00.00,0:00:01.00,${style},,0,0,0,,{\\an${align}\\pos(${x},${y})}${assText(text)}`);
  const tag = cover.tag || edit.theme.tag;
  if (tag) push("Tag", tag, GEO.tag.x, GEO.cover.tagY, 7);
  const titleLines = wrapText(cover.title, GEO.cover.units).slice(0, 4);
  titleLines.forEach((text, n) => push("CoverTitle", text, 90, GEO.cover.titleY + n * line(GEO.cover.size), 7));
  const barY = GEO.cover.titleY + titleLines.length * line(GEO.cover.size) + GEO.cover.barGap;
  wrapText(cover.subtitle, GEO.cover.subUnits).slice(0, 2).forEach((text, n) => push("CoverSub", text, 90, barY + 80 + n * line(GEO.cover.subSize), 7));
  return { ass: [...HEADER, styles(edit.theme), ...EVENT_FORMAT, ...events, ""].join("\n"), barY };
}
