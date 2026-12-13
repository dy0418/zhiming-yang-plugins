// 音频的轻量识别：只看文件头和帧头，不依赖 ffmpeg。用来决定扩展名、校验返回的确实是音频、
// 以及在克隆前本地估一下参考音频时长（能在上传前拦下不合格的素材，省一次按次计费的复刻）。
const MIME = Object.assign(Object.create(null), {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/opus",
  aac: "audio/aac",
});
const MIME_TO_FORMAT = Object.assign(Object.create(null), {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/aac": "aac",
});

export const AUDIO_FORMATS = new Set(Object.keys(MIME));
export const MIME_BY_FORMAT = MIME;

export function mimeOf(format) {
  return MIME[format];
}

export function formatOfMime(mime) {
  return MIME_TO_FORMAT[String(mime ?? "").split(";")[0].trim().toLowerCase()];
}

/** 按文件头认格式：登录页、错误 JSON、空响应都不会被当成音频存下来。 */
export function sniffAudio(bytes) {
  if (bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WAVE") return "wav";
  if (bytes.length >= 4 && bytes.toString("latin1", 0, 4) === "fLaC") return "flac";
  if (bytes.length >= 4 && bytes.toString("latin1", 0, 4) === "OggS") return "ogg";
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return "mp3";
  // 帧同步字 11 个 1 同时也是 ADTS AAC 的开头，靠 layer 位（第 2 个字节的 bit2–bit1）区分：AAC 的 layer 是 00（MPEG 里是保留值）。
  if (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0) return "mp3";
  return undefined;
}

export function formatOfExtension(value) {
  const match = /\.([a-z0-9]+)$/i.exec(String(value ?? ""));
  const format = match?.[1].toLowerCase();
  return AUDIO_FORMATS.has(format) ? format : undefined;
}

function wavInfo(bytes) {
  if (bytes.length < 44 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WAVE") return undefined;
  let offset = 12;
  let fmt;
  let dataBytes = 0;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === "fmt " && start + 16 <= bytes.length) {
      fmt = {
        channels: bytes.readUInt16LE(start + 2),
        sampleRate: bytes.readUInt32LE(start + 4),
        byteRate: bytes.readUInt32LE(start + 8),
        bitsPerSample: bytes.readUInt16LE(start + 14),
      };
    } else if (id === "data") {
      // 边生成边写的服务端常把 data 长度留成 0 或 0xFFFFFFFF，这时按实际剩余字节算。
      const remaining = Math.max(0, bytes.length - start);
      dataBytes = size === 0 || size > remaining ? remaining : size;
    }
    offset = start + size + (size & 1);
  }
  if (!fmt?.byteRate) return undefined;
  return { ...fmt, durationMs: (dataBytes / fmt.byteRate) * 1000 };
}

// kbps 表：键 1 是 MPEG-1，2 是 MPEG-2/2.5；下标是 layer（1/2/3）。0 和 15 是非法值。
const BITRATES = {
  1: { 1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0], 2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0], 3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0] },
  2: { 1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0], 3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0] },
};
const SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function mp3FrameAt(bytes, offset) {
  if (offset + 4 > bytes.length || bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) return undefined;
  const version = (bytes[offset + 1] >> 3) & 3; // 3: MPEG-1  2: MPEG-2  0: MPEG-2.5  1: 保留
  const layerBits = (bytes[offset + 1] >> 1) & 3; // 3: I  2: II  1: III  0: 保留（AAC）
  const bitrateIndex = bytes[offset + 2] >> 4;
  const rateIndex = (bytes[offset + 2] >> 2) & 3;
  if (version === 1 || layerBits === 0 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return undefined;
  const mpeg1 = version === 3;
  const layer = 4 - layerBits;
  const kbps = BITRATES[mpeg1 ? 1 : 2][layer][bitrateIndex];
  const rate = SAMPLE_RATES[version][rateIndex];
  const padding = (bytes[offset + 2] >> 1) & 1;
  const samples = layer === 1 ? 384 : layer === 2 ? 1152 : mpeg1 ? 1152 : 576;
  const length =
    layer === 1
      ? Math.floor((12 * kbps * 1000) / rate + padding) * 4
      : Math.floor(((mpeg1 || layer === 2 ? 144 : 72) * kbps * 1000) / rate) + padding;
  return { rate, samples, length, channels: ((bytes[offset + 3] >> 6) & 3) === 3 ? 1 : 2 };
}

/** 逐帧累加时长：固定码率和可变码率都适用（不像「文件大小 ÷ 码率」在 VBR 下会偏很多）。 */
function mp3Info(bytes) {
  let offset = 0;
  if (bytes.length >= 10 && bytes.toString("latin1", 0, 3) === "ID3") {
    const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
    offset = 10 + size + (bytes[5] & 0x10 ? 10 : 0);
  }
  // 文件头可能带少量填充：往后找一个合法帧，且它的下一帧也合法，避免误认同步字。
  let start = -1;
  const searchEnd = Math.min(bytes.length - 4, offset + 4096);
  for (let at = offset; at <= searchEnd; at += 1) {
    const head = mp3FrameAt(bytes, at);
    if (head && (at + head.length >= bytes.length || mp3FrameAt(bytes, at + head.length))) {
      start = at;
      break;
    }
  }
  if (start < 0) return undefined;
  let seconds = 0;
  let rate;
  let channels;
  let frames = 0;
  for (let at = start; at + 4 <= bytes.length && frames < 4_000_000; ) {
    const head = mp3FrameAt(bytes, at);
    if (!head) {
      if (bytes.toString("latin1", at, at + 3) === "TAG" && bytes.length - at === 128) break; // 末尾的 ID3v1
      at += 1;
      continue;
    }
    seconds += head.samples / head.rate;
    rate = head.rate;
    channels = head.channels;
    frames += 1;
    at += head.length;
  }
  return rate ? { sampleRate: rate, channels, durationMs: seconds * 1000 } : undefined;
}

/** 能识别的格式给出采样率、声道、时长；其余格式（m4a、flac 等）不解码，返回 undefined。 */
export function audioInfo(bytes, format) {
  if (format === "wav") return wavInfo(bytes);
  if (format === "mp3") return mp3Info(bytes);
  return undefined;
}
