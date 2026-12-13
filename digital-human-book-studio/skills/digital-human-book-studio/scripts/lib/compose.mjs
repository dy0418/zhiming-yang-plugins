// 合成：按 edit.json 把逐句配音、数字人画面、屏幕文字和字幕剪成一条成片，只依赖 ffmpeg。
// 做法：每一段先各自渲成无声的中间片（帧数取整），再交给最后一次编码统一拼起来、烧字幕、混音频。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { buildAss, buildCoverAss, buildSrt, GEO, segmentText } from "./ass.mjs";
import { audioState, buildTimeline, estimatedDurations, findAudio, IMAGE_EXTENSIONS, loadEdit, VIDEO_EXTENSIONS } from "./edit.mjs";
import { CliError } from "./errors.mjs";
import { assColor } from "./text.mjs";

const RATE = 48000;
const BYTES_PER_SECOND = RATE * 2 * 2; // 16 位立体声
const SEGMENT_PRESET = "veryfast";

const ext = (file) => extname(String(file ?? "")).toLowerCase();
const round3 = (value) => Math.round(value * 1000) / 1000;
/** ffmpeg 的颜色写法是 0xRRGGBB；顺带用 assColor 校验了格式（它返回的是 ASS 用的 BBGGRR，不能直接给 ffmpeg）。 */
const rgb = (color) => { assColor(color); return String(color).replace("#", "").toUpperCase(); };

export function findTools({ ffmpeg, ffprobe } = {}) {
  const found = {};
  for (const [key, name] of [["ffmpeg", ffmpeg], ["ffprobe", ffprobe]]) {
    const bin = name || process.env[`BOOK_${key.toUpperCase()}`] || key;
    const probe = spawnSync(bin, ["-version"], { windowsHide: true });
    if (probe.error || probe.status !== 0) {
      throw new CliError(
        `找不到 ${key}。请先安装 ffmpeg（Windows：winget install Gyan.FFmpeg；macOS：brew install ffmpeg），或用 --${key} 指定它的路径。`,
      );
    }
    found[key] = bin;
  }
  return found;
}

export function run(bin, args, { cwd, timeout = 600_000, maxBuffer = 1 << 29 } = {}) {
  const result = spawnSync(bin, args, { cwd, timeout, maxBuffer, windowsHide: true });
  if (result.error) throw new CliError(`${bin} 无法启动：${result.error.message}`);
  if (result.status !== 0) {
    const detail = result.stderr?.toString().trim().split("\n").slice(-6).join("\n");
    throw new CliError(`${bin} 执行失败（退出码 ${result.status}）：\n${detail}`);
  }
  return result.stdout;
}

function probeDuration(tools, file, cwd) {
  const seconds = Number(run(tools.ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { cwd }).toString().trim());
  if (!(seconds > 0)) throw new CliError(`读不到画面文件的时长：${file}`);
  return seconds;
}

function decodeAudio(tools, file, cwd) {
  const pcm = run(tools.ffmpeg, ["-v", "error", "-i", file, "-vn", "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "2", "-ar", String(RATE), "-"], { cwd });
  if (pcm.length < BYTES_PER_SECOND * 0.05) throw new CliError(`配音几乎无声或时长为 0：${file}`);
  return pcm;
}

/** 去掉句首句尾的静音，各留一点，让节奏紧凑且可预期。 */
export function trimSilence(pcm, { threshold = 0.01, keep = 0.04 } = {}) {
  const samples = pcm.length >> 1;
  const loud = (at) => Math.abs(pcm.readInt16LE(at * 2)) / 32768 > threshold;
  let first = 0;
  let last = samples - 1;
  while (first < samples && !loud(first)) first += 1;
  while (last > first && !loud(last)) last -= 1;
  const keepBytes = Math.round(keep * BYTES_PER_SECOND);
  const from = Math.max(0, first * 2 - keepBytes);
  const to = Math.min(pcm.length, last * 2 + 2 + keepBytes);
  const trimmed = from === 0 && to === pcm.length ? pcm : pcm.subarray(from, to);
  return { pcm: trimmed, seconds: trimmed.length / BYTES_PER_SECOND };
}

/** 各句音量对齐到相近的响度，峰值不超过 -1 dBFS。不同来源的配音拼在一起时不至于一句大一句小。 */
export function normalize(pcm, targetRms = 0.1) {
  const samples = pcm.length >> 1;
  let sum = 0;
  let peak = 0;
  for (let at = 0; at < samples; at += 1) {
    const sample = pcm.readInt16LE(at * 2);
    sum += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  const rms = Math.sqrt(sum / Math.max(1, samples)) / 32768;
  let gain = rms > 1e-4 ? targetRms / rms : 1;
  gain = Math.min(gain, 4, (0.891 * 32768) / Math.max(1, peak));
  if (Math.abs(gain - 1) < 0.03) return { pcm, gainDb: 0 };
  const out = Buffer.allocUnsafe(pcm.length);
  for (let at = 0; at < samples; at += 1) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm.readInt16LE(at * 2) * gain))), at * 2);
  return { pcm: out, gainDb: round3(20 * Math.log10(gain)) };
}

function wav(pcm) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(BYTES_PER_SECOND, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

const coverScale = (w, h) => `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}:(iw-${w})/2:(ih-${h})/2,setsar=1`;
const containScale = (w, h) => `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;

function loopsNeeded(sourceSeconds, offset, needSeconds) {
  if (sourceSeconds >= offset + needSeconds + 0.05) return 0;
  return Math.max(0, Math.ceil((offset + needSeconds) / sourceSeconds) - 1);
}

/** 一段的 ffmpeg 参数。中间片只有画面、没有 B 帧、时间基统一，拼起来才严丝合缝。 */
export function segmentCommand({ segment, span, edit, sourceSeconds = 0, out }) {
  const [W, H] = edit.canvas;
  const fps = edit.fps;
  const frames = span.frames;
  const seconds = frames / fps;
  const inputs = [];
  const chains = [];
  const notes = [];
  const visual = segment.visual;
  const visualIsVideo = VIDEO_EXTENSIONS.includes(ext(visual));
  const backgroundIsImage = IMAGE_EXTENSIONS.includes(ext(edit.theme.bg));
  const text = segmentText(segment);
  const hasText = text.items.length > 0;

  let source = null;
  if (visual) {
    if (visualIsVideo) {
      const loops = loopsNeeded(sourceSeconds, segment.offset, seconds);
      if (loops > 0) {
        notes.push(`${segment.id}：画面比段落短，循环了 ${loops} 次，接缝处会有跳动`);
        inputs.push("-stream_loop", String(loops));
      }
    } else inputs.push("-loop", "1", "-framerate", String(fps));
    inputs.push("-i", visual);
    const label = `${inputs.filter((arg) => arg === "-i").length - 1}:v`;
    source = `[${label}]`;
    if (visualIsVideo && segment.offset > 0) {
      chains.push(`[${label}]trim=start=${segment.offset}:duration=${seconds},setpts=PTS-STARTPTS[src]`);
      source = "[src]";
    }
  }

  let base = null;
  const needsBase = segment.layout === "avatar-split" || (["card", "quote"].includes(segment.layout) && !visual);
  if (needsBase) {
    if (backgroundIsImage) inputs.push("-loop", "1", "-framerate", String(fps), "-i", edit.theme.bg);
    else inputs.push("-f", "lavfi", "-i", `color=c=0x${rgb(edit.theme.bg)}:s=${W}x${H}:r=${fps}`);
    base = `${inputs.filter((arg) => arg === "-i").length - 1}:v`;
  }

  if (segment.layout === "avatar-full") {
    // 标题靠粗描边压在画面上（见 ass.mjs 的 TitleStrong），不垫底色带
    chains.push(`${source}${coverScale(W, H)},fps=${fps}[v0]`);
  } else if (segment.layout === "avatar-split") {
    // 上字下人：数字人整幅缩进下半屏（默认完整显示，不裁掉生成画面上的任何标识）
    const zone = H - GEO.splitBottom;
    chains.push(`[${base}]${coverScale(W, H)},fps=${fps}[base]`);
    chains.push(`${source}${segment.fit === "cover" ? coverScale(W, zone) : containScale(W, zone)},fps=${fps}[host]`);
    chains.push("[base][host]overlay=x=(W-w)/2:y=H-h,drawbox=x=0:y=" + (GEO.splitBottom - 5) + `:w=${W}:h=5:color=0x${rgb(edit.theme.accent)}@1:t=fill[v0]`);
  } else if (segment.layout === "image") {
    // 有文字时整幅均匀压暗。只压暗顶上一条的话，硬边在真实图片上很难看
    chains.push(`${source}${coverScale(W, H)},fps=${fps}${hasText ? `,drawbox=x=0:y=0:w=${W}:h=${H}:color=black@0.4:t=fill` : ""}[v0]`);
  } else if (visual) {
    // 带背景图的要点卡、金句卡：压暗，给文字让路
    const dark = segment.layout === "quote" ? 0.55 : 0.5;
    chains.push(`${source}${coverScale(W, H)},boxblur=luma_radius=28:luma_power=2,drawbox=x=0:y=0:w=${W}:h=${H}:color=black@${dark}:t=fill,fps=${fps}[v0]`);
  } else {
    chains.push(`[${base}]${coverScale(W, H)},fps=${fps}${hasText && backgroundIsImage ? `,drawbox=x=0:y=0:w=${W}:h=${H}:color=black@0.4:t=fill` : ""}[v0]`);
  }
  // 帧数必须正好是 frames：先截断，不够就定格最后一帧补足
  chains.push("[v0]trim=end_frame=" + frames + ",tpad=stop_mode=clone:stop=" + frames + ",trim=end_frame=" + frames + ",setpts=PTS-STARTPTS,format=yuv420p[vout]");

  return {
    notes,
    args: [
      "-y", ...inputs,
      "-filter_complex", chains.join(";"),
      "-map", "[vout]", "-an",
      "-c:v", "libx264", "-preset", SEGMENT_PRESET, "-crf", "14", "-bf", "0", "-pix_fmt", "yuv420p",
      "-video_track_timescale", String(fps * 1000),
      "-t", seconds.toFixed(4),
      out,
    ],
  };
}

/** 旁白音轨：一条和画面等长的静音，把每句配音按时间轴上的起点贴进去，句间和段尾自然是静音。 */
export function buildNarration(timeline, pcmOf) {
  const track = Buffer.alloc(Math.round(timeline.duration * BYTES_PER_SECOND));
  for (const line of timeline.lines) {
    const pcm = pcmOf.get(line.id);
    if (!pcm) continue;
    const at = Math.round(line.start * BYTES_PER_SECOND);
    pcm.copy(track, at, 0, Math.min(pcm.length, track.length - at));
  }
  return track;
}

/**
 * 合成一期。总是写出 ASS、SRT 和 timeline.json；不是 dry-run 时渲染成片并做技术检查。
 */
export async function compose(options) {
  const { dir, only = [], outName, dryRun = false, keepWork = false, preset = "fast", allowStale = false, makeCover = true, onStep } = options;
  const { edit, warnings } = await loadEdit(dir);
  const episode = JSON.parse(await readFile(join(dir, "episode.json"), "utf8").catch(() => '{"title":"口播稿"}'));
  const selected = only.length ? edit.segments.filter((segment) => only.includes(segment.id)) : edit.segments;
  const unknown = only.filter((id) => !edit.segments.some((segment) => segment.id === id));
  if (unknown.length) throw new CliError(`edit.json 里没有这些段落：${unknown.join("、")}`);
  if (!selected.length) throw new CliError("edit.json 里还没有段落");

  const state = audioState(dir, edit).filter((line) => selected.some((segment) => segment.id === line.segment));
  const missing = state.filter((line) => !line.file).map((line) => line.id);
  if (missing.length && !dryRun) throw new CliError(`这些台词还没有配音（放在 audio/<台词编号>.mp3 或 .wav）：${missing.join("、")}。只想看排版和时间轴可以加 --dry-run`);
  const stale = state.filter((line) => line.stale).map((line) => line.id);
  if (stale.length && !allowStale) throw new CliError(`这些台词改过，配音是旧的：${stale.join("、")}。重新配音，或确认无误后加 --allow-stale`);

  let tools;
  try {
    tools = findTools(options);
  } catch (error) {
    if (!dryRun) throw error;
  }
  const scoped = { ...edit, segments: selected };
  const durations = new Map();
  const pcmOf = new Map();
  const gains = new Map();
  if (tools) {
    for (const line of state.filter((item) => item.file)) {
      const { pcm, seconds } = trimSilence(decodeAudio(tools, line.file, dir));
      const normalized = normalize(pcm);
      durations.set(line.id, seconds);
      pcmOf.set(line.id, normalized.pcm);
      if (normalized.gainDb) gains.set(line.id, normalized.gainDb);
    }
  }
  // 预演时没配音的句子按字数估时长
  for (const [id, seconds] of estimatedDurations(scoped)) if (!durations.has(id)) durations.set(id, seconds);
  const timeline = buildTimeline(scoped, durations);

  const stem = outName ? outName.replace(/\.mp4$/i, "") : `${dir.split(/[\\/]/).at(-1)}${only.length ? "-preview" : ""}`;
  const work = join(dir, "out", ".work");
  // 字幕文件留在 out/ 里：预演时可以打开看排版，发布后也可以拿去别处用
  const assRel = `out/${stem}.ass`;
  const built = buildAss(scoped, timeline);
  await writeFile(join(dir, assRel), built.ass, "utf8");
  await writeFile(join(dir, "out", `${stem}.srt`), buildSrt(timeline), "utf8");

  const record = {
    episode: episode.title,
    stem,
    estimated: !tools || missing.length > 0,
    missingAudio: missing,
    fps: timeline.fps,
    canvas: timeline.canvas,
    duration: timeline.duration,
    frames: timeline.frames,
    segments: timeline.segments.map((segment) => ({ ...segment, bullets: scoped.segments.find((item) => item.id === segment.id)?.bullets ?? [] })),
    lines: timeline.lines.map((line) => ({ ...line, audio: findAudio(dir, line.id), gain_db: gains.get(line.id) ?? 0, chars_per_second: round3(line.chars / line.seconds) })),
    draftAudio: state.filter((line) => line.draft).length,
    warnings: [...warnings, ...built.warnings],
  };

  const commands = [];
  for (const [n, segment] of timeline.segments.entries()) {
    const full = scoped.segments[n];
    const source = tools && full.visual && VIDEO_EXTENSIONS.includes(ext(full.visual)) ? probeDuration(tools, full.visual, dir) : 0;
    commands.push(segmentCommand({ segment: full, span: segment, edit: scoped, sourceSeconds: source, out: `out/.work/${stem}-seg-${String(n + 1).padStart(2, "0")}.mp4` }));
  }
  for (const command of commands) record.warnings.push(...command.notes);
  await writeFile(join(dir, "out", `${stem}.timeline.json`), `${JSON.stringify(record, null, 2)}\n`, "utf8");
  if (dryRun) return { ...record, dryRun: true, commands: [["ffmpeg", "-i", "out/.work/narration.wav", "(音频由各句配音按时间轴拼成)"], ...commands.map((command) => ["ffmpeg", ...command.args])] };

  await mkdir(work, { recursive: true });
  await writeFile(join(work, `${stem}.narration.wav`), wav(buildNarration(timeline, pcmOf)));
  for (const [n, command] of commands.entries()) {
    run(tools.ffmpeg, command.args, { cwd: dir });
    if (onStep) await onStep(`已渲染第 ${n + 1}/${commands.length} 段`);
  }
  const listName = `out/.work/${stem}.concat.txt`;
  // 清单里的路径相对清单文件所在目录解析，所以只写文件名
  await writeFile(join(dir, listName), timeline.segments.map((_, n) => `file '${stem}-seg-${String(n + 1).padStart(2, "0")}.mp4'`).join("\n"), "utf8");

  const bgm = scoped.bgm && existsSync(join(dir, scoped.bgm.file)) ? scoped.bgm : undefined;
  if (scoped.bgm && !bgm) record.warnings.push(`配乐文件不存在，这一版没有配乐：${scoped.bgm.file}`);
  const inputs = ["-y", "-f", "concat", "-safe", "0", "-i", listName, "-i", `out/.work/${stem}.narration.wav`];
  const chains = [`[0:v]ass=${assRel}[v]`];
  if (bgm) {
    inputs.push("-stream_loop", "-1", "-i", bgm.file);
    chains.push(
      `[2:a]volume=${bgm.volume},atrim=duration=${timeline.duration},afade=t=in:d=1,afade=t=out:st=${Math.max(0, timeline.duration - 2).toFixed(3)}:d=2[bg]`,
      "[1:a][bg]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97:level=false[a]",
    );
  } else chains.push("[1:a]anull[a]");
  const finalOut = `out/${stem}.mp4`;
  run(tools.ffmpeg, [
    ...inputs,
    "-filter_complex", chains.join(";"),
    "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-preset", preset, "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(timeline.fps),
    "-c:a", "aac", "-b:a", "192k", "-ar", String(RATE),
    "-movflags", "+faststart",
    finalOut,
  ], { cwd: dir });

  const qc = await qualityCheck(tools, { dir, stem, timeline });
  record.qc = qc.checks;
  record.qcFrames = [...qc.frames, qc.sheet];
  record.warnings.push(...qc.warnings);
  if (makeCover && edit.cover && !only.length) {
    const coverWarnings = [];
    await renderCover(tools, { dir, edit, video: finalOut, warnings: coverWarnings });
    record.warnings.push(...coverWarnings);
    record.cover = coverWarnings.length ? undefined : join(dir, "out", "cover.jpg");
  }
  await writeFile(join(dir, "out", `${stem}.timeline.json`), `${JSON.stringify(record, null, 2)}\n`, "utf8");
  if (!keepWork) await rm(work, { recursive: true, force: true });
  return { ...record, file: join(dir, finalOut) };
}

/** 技术检查：分辨率、帧数、音画时长、有没有音轨；再从每段抽一帧、拼一张总览图，供人眼复看。 */
async function qualityCheck(tools, { dir, stem, timeline }) {
  const info = JSON.parse(run(tools.ffprobe, ["-v", "error", "-count_frames", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,nb_read_frames", "-of", "json", `out/${stem}.mp4`], { cwd: dir }));
  const video = info.streams.find((stream) => stream.codec_type === "video");
  const audio = info.streams.find((stream) => stream.codec_type === "audio");
  const frames = Number(video?.nb_read_frames);
  const checks = [];
  const warnings = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) warnings.push(`${name}：${detail}`);
  };
  check("分辨率", video?.width === timeline.canvas[0] && video?.height === timeline.canvas[1], `${video?.width}×${video?.height}`);
  check("帧数", frames === timeline.frames, `成片 ${frames} 帧，时间轴 ${timeline.frames} 帧`);
  check("音画对齐", Boolean(audio) && Math.abs(Number(info.format.duration) - timeline.duration) <= 1 / timeline.fps + 0.05, `成片 ${round3(Number(info.format.duration))} 秒，时间轴 ${timeline.duration} 秒`);
  check("音轨", Boolean(audio), audio ? audio.codec_name : "没有音轨");

  await mkdir(join(dir, "out", "qc"), { recursive: true });
  const framesOut = [];
  for (const segment of timeline.segments) {
    const at = segment.start + Math.min(1.2, (segment.end - segment.start) / 2);
    const name = `out/qc/${stem}-${segment.id}.jpg`;
    run(tools.ffmpeg, ["-v", "error", "-y", "-ss", at.toFixed(3), "-i", `out/${stem}.mp4`, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "3", name], { cwd: dir });
    framesOut.push(join(dir, name));
  }
  const tiles = Math.min(12, timeline.segments.length);
  const sheet = `out/qc/${stem}-sheet.jpg`;
  run(tools.ffmpeg, ["-v", "error", "-y", "-i", `out/${stem}.mp4`, "-vf", `fps=${tiles / timeline.duration},scale=270:-2,tile=4x${Math.ceil(tiles / 4)}`, "-frames:v", "1", "-q:v", "3", sheet], { cwd: dir });
  return { checks, warnings, frames: framesOut, sheet };
}

/**
 * 封面。cover.at 有值时直接取成片的那一秒；否则排一版：底色或背景图，左上角栏目，左对齐的大标题，
 * 标题下一道强调色横条，副标题。cover.visual 是人物或插图时：默认完整放在下半屏（contain）；
 * fit 为 wide 时铺满下半屏并裁掉两侧；fit 为 background 时铺满整幅、虚化压暗。
 */
export async function renderCover(tools, { dir, edit, video, warnings = [] }) {
  const [W, H] = edit.canvas;
  const target = "out/cover.jpg";
  if (edit.cover.at !== undefined && edit.cover.at !== null && edit.cover.at !== "") {
    run(tools.ffmpeg, ["-v", "error", "-y", "-ss", String(Number(edit.cover.at) || 0), "-i", video, "-frames:v", "1", "-q:v", "2", target], { cwd: dir });
    return;
  }
  const built = buildCoverAss(edit);
  const assFile = "out/.cover.ass";
  await writeFile(join(dir, assFile), built.ass, "utf8");
  const bar = `drawbox=x=90:y=${built.barY}:w=220:h=12:color=0x${rgb(edit.theme.accent)}@1:t=fill`;
  const visual = edit.cover.visual && existsSync(join(dir, edit.cover.visual)) ? edit.cover.visual : undefined;
  if (edit.cover.visual && !visual) warnings.push(`封面的画面文件不存在，封面只用了底色：${edit.cover.visual}`);
  const fit = edit.cover.fit === "background" || edit.cover.fit === "wide" ? edit.cover.fit : "contain";
  const color = `color=c=0x${rgb(edit.theme.bg)}:s=${W}x${H}`;
  let args;
  if (!visual) {
    args = ["-f", "lavfi", "-i", color, "-vf", `${bar},ass=${assFile}`];
  } else if (fit === "background") {
    args = ["-i", visual, "-vf", `${coverScale(W, H)},boxblur=luma_radius=28:luma_power=2,drawbox=x=0:y=0:w=${W}:h=${H}:color=black@0.5:t=fill,${bar},ass=${assFile}`];
  } else if (fit === "wide") {
    // 铺满下半屏，裁掉两侧：人物半身照这样更有冲击力
    const zone = H - GEO.cover.wideTop;
    args = ["-f", "lavfi", "-i", color, "-i", visual, "-filter_complex", `[1:v]${coverScale(W, zone)},drawbox=x=0:y=0:w=${W}:h=${zone}:color=black@0.15:t=fill[fg];[0:v][fg]overlay=x=0:y=${GEO.cover.wideTop},${bar},ass=${assFile}`];
  } else {
    args = ["-i", visual, "-f", "lavfi", "-i", `color=c=0x${rgb(edit.theme.bg)}:s=${W}x${H}`, "-filter_complex", `[0:v]${containScale(W, GEO.cover.visualH)}[fg];[1:v][fg]overlay=x=(W-w)/2:y=H-h-60,${bar},ass=${assFile}`];
  }
  try {
    run(tools.ffmpeg, ["-v", "error", "-y", ...args, "-frames:v", "1", "-q:v", "2", target], { cwd: dir });
  } finally {
    await rm(join(dir, assFile), { force: true });
  }
}
