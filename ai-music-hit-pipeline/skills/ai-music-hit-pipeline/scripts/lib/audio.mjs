// 音频检测和切片：调用本机的 ffprobe / ffmpeg。没装时这些命令会说明缺什么，歌词、提示词、复盘等功能不受影响。
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { CliError } from "./errors.mjs";

const run = promisify(execFile);
let cached = null;

/** 找 ffprobe 和 ffmpeg。找不到就抛 CliError，说明去哪装。 */
export function findTools() {
  if (cached) return cached;
  for (const tool of ["ffprobe", "ffmpeg"]) {
    const result = spawnSync(tool, ["-version"], { encoding: "utf8" });
    if (result.error?.code === "ENOENT" || result.status !== 0) {
      throw new CliError(`找不到 ${tool}。请安装 FFmpeg（Windows: winget install Gyan.FFmpeg；macOS: brew install ffmpeg），并确认它在 PATH 里。`);
    }
  }
  const version = /ffmpeg version (\S+)/.exec(spawnSync("ffmpeg", ["-version"], { encoding: "utf8" }).stdout)?.[1] ?? "未知版本";
  cached = { ffmpeg: "ffmpeg", ffprobe: "ffprobe", version };
  return cached;
}

export function hasFfmpeg() {
  try {
    findTools();
    return true;
  } catch {
    return false;
  }
}

const lastNumber = (text, pattern) => {
  const found = [...text.matchAll(pattern)];
  return found.length ? Number(found.at(-1)[1]) : null;
};

/** 时长、采样率、响度、真峰值、开头和结尾的静音。需要 ffprobe 和 ffmpeg。 */
export async function probeAudio(file) {
  const tools = findTools();
  let info;
  try {
    info = JSON.parse((await run(tools.ffprobe, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { maxBuffer: 1 << 24 })).stdout);
  } catch (error) {
    throw new CliError(`ffprobe 读不了这个文件：${String(error?.stderr ?? error?.message).slice(0, 200)}`);
  }
  const stream = info.streams?.find((item) => item.codec_type === "audio") ?? info.streams?.[0];
  const durationSec = Number(info.format?.duration ?? stream?.duration);
  const result = {
    file,
    durationMs: Number.isFinite(durationSec) ? Math.round(durationSec * 1000) : null,
    sampleRate: stream ? Number(stream.sample_rate) : null,
    channels: stream ? Number(stream.channels) : null,
    codec: stream?.codec_name ?? null,
    bitrate: Number(info.format?.bit_rate) || null,
    sizeBytes: Number(info.format?.size) || null,
    lufs: null,
    truePeakDb: null,
    leadingSilenceSec: null,
    trailingSilenceSec: null,
  };
  try {
    // 一次过：ebur128 算响度和真峰值，silencedetect 找开头结尾的静音（ebur128 不改变送往下级的音频）
    const { stderr } = await run(
      tools.ffmpeg,
      ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true,silencedetect=noise=-45dB:d=0.25", "-f", "null", "-"],
      { maxBuffer: 1 << 24 },
    );
    result.lufs = lastNumber(stderr, /Integrated loudness:\s*I:\s*(-?[\d.]+)\s*LUFS/g);
    result.truePeakDb = lastNumber(stderr, /True peak:\s*Peak:\s*(-?[\d.]+)\s*dBFS/g);
    const starts = [...stderr.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((match) => Number(match[1]));
    const ends = [...stderr.matchAll(/silence_end:\s*(-?[\d.]+)/g)].map((match) => Number(match[1]));
    // 分析跑完了就是确定值：没检测到静音记 0，「未知」只留给没跑分析的情况
    result.leadingSilenceSec = starts.length && starts[0] <= 0.05 && ends.length ? Math.round(ends[0] * 100) / 100 : 0;
    result.trailingSilenceSec =
      ends.length && result.durationMs && ends.at(-1) >= durationSec - 0.05 && starts.length ? Math.round((durationSec - starts.at(-1)) * 100) / 100 : 0;
  } catch (error) {
    throw new CliError(`ffmpeg 分析失败：${String(error?.stderr ?? error?.message).slice(0, 200)}`);
  }
  return result;
}

/** 通用参考值（行业常用的流转响度惯例，不是任何平台的规定）：响度约 -14 LUFS，真峰值不高于 -1 dBTP。 */
export const LOUDNESS_REFERENCE = { lufs: -14, truePeak: -1 };

export function loudnessNotes(probe) {
  const notes = [];
  if (probe.lufs === null) return notes;
  if (probe.lufs > -8) notes.push(`响度 ${probe.lufs} LUFS 偏高：动态被压得很厉害，听感可能发闷发硬。`);
  else if (probe.lufs < -20) notes.push(`响度 ${probe.lufs} LUFS 偏低：在手机上会显得比别的歌小声。`);
  if (probe.truePeakDb !== null && probe.truePeakDb > LOUDNESS_REFERENCE.truePeak) notes.push(`真峰值 ${probe.truePeakDb} dBTP 超过 -1 dBTP：某些设备上可能出现爆音。`);
  if (probe.leadingSilenceSec !== null && probe.leadingSilenceSec > 1) notes.push(`开头有 ${probe.leadingSilenceSec} 秒静音：短视频里前一两秒就决定留不留人。`);
  if (probe.trailingSilenceSec !== null && probe.trailingSilenceSec > 2) notes.push(`结尾有 ${probe.trailingSilenceSec} 秒静音。`);
  if (!notes.length) notes.push(`响度 ${probe.lufs} LUFS，真峰值 ${probe.truePeakDb} dBTP，在常见参考值（约 -14 LUFS、不高于 -1 dBTP）附近。`);
  return notes;
}

/** 切出一段并转成 MP3，首尾各加一点淡入淡出防止爆音；在文件元数据里写明来源。 */
export async function cutClip({ input, output, startSec, seconds, metadata = {} }) {
  const tools = findTools();
  const fadeIn = 0.15;
  const fadeOut = Math.min(0.4, seconds / 3);
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-ss",
    String(Math.max(0, startSec)),
    "-i",
    input,
    "-t",
    String(seconds),
    "-vn",
    "-af",
    `afade=t=in:st=0:d=${fadeIn},afade=t=out:st=${(seconds - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}`,
    "-c:a",
    "libmp3lame",
    "-b:a",
    "192k",
  ];
  for (const [key, value] of Object.entries(metadata)) {
    if (value !== undefined && value !== null && value !== "") args.push("-metadata", `${key}=${value}`);
  }
  args.push(output);
  try {
    await run(tools.ffmpeg, args, { maxBuffer: 1 << 24 });
  } catch (error) {
    throw new CliError(`切片失败：${String(error?.stderr ?? error?.message).slice(0, 200)}`);
  }
  return output;
}
