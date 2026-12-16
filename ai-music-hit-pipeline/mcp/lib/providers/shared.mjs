// 三家服务商共用的小工具：从响应头和文件头判断音频格式。
import { ToolError } from "../errors.mjs";

const BY_CONTENT_TYPE = [
  [/audio\/(mpeg|mp3)/i, ".mp3"],
  [/audio\/(x-)?(wav|wave)/i, ".wav"],
  [/audio\/(x-)?(mp4|m4a|aac)/i, ".m4a"],
  [/audio\/(x-)?(ogg|opus)/i, ".ogg"],
  [/audio\/(x-)?flac/i, ".flac"],
];

/** 看文件头：ID3 或帧同步字是 MP3，RIFF…WAVE 是 WAV，fLaC、OggS 各自打头。认不出返回 null。 */
export function sniffExtension(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes.subarray(0, 3).toString("latin1") === "ID3") return ".mp3";
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return ".mp3";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WAVE") return ".wav";
  if (bytes.subarray(0, 4).toString("latin1") === "fLaC") return ".flac";
  if (bytes.subarray(0, 4).toString("latin1") === "OggS") return ".ogg";
  return null;
}

/** 扩展名以文件头为准，其次响应头声明的类型，最后才用服务商给的 mime。 */
export function audioExtension({ bytes, contentType, mimeType }) {
  return sniffExtension(bytes) ?? BY_CONTENT_TYPE.find(([pattern]) => pattern.test(contentType ?? ""))?.[1] ?? BY_CONTENT_TYPE.find(([pattern]) => pattern.test(mimeType ?? ""))?.[1] ?? null;
}

/** 服务商没给时长时，从文件头估一个；估不出返回 null（有 ffmpeg 时工具会另外用 ffprobe 量）。 */
export function base64ToAudio(data, label) {
  if (typeof data !== "string" || !data.trim()) throw new ToolError(`${label} 没有返回音频数据。`);
  const bytes = Buffer.from(data, "base64");
  if (bytes.length < 128) throw new ToolError(`${label} 返回的音频数据不完整（只有 ${bytes.length} 字节）。`);
  return bytes;
}
