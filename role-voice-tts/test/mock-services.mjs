// 本地假服务商：按三家官方文档的接口契约实现（2026-12 核对），让自测走真实的 HTTP 链路。
// 它只用来验证插件发出的请求形状和对响应的解析，不代表服务商的真实行为。
import { createServer } from "node:http";

export const KEYS = { zhipu: "zh-test-key", minimax: "mm-test-key", fishaudio: "fish-test-key" };

/** 标准的 44 字节文件头 + 静音采样的单声道 16 位 PCM。 */
export function wavBytes({ seconds = 1, sampleRate = 24000, channels = 1 } = {}) {
  const dataSize = Math.round(seconds * sampleRate) * channels * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8, "latin1");
  header.write("fmt ", 12, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, Buffer.alloc(dataSize)]);
}

/** 固定码率的 MP3 帧：MPEG-1 Layer III，44100 Hz，128 kbps，单声道，每帧 417 字节、约 26.1 毫秒。 */
export function mp3Bytes({ seconds = 12 } = {}) {
  const frames = Math.ceil((seconds * 44100) / 1152);
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0xc0]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

function parseMultipart(buffer, contentType) {
  const boundary = /boundary=("?)([^";]+)\1/.exec(contentType ?? "")?.[2];
  if (!boundary) return [];
  const delimiter = Buffer.from(`--${boundary}`);
  const parts = [];
  let start = buffer.indexOf(delimiter);
  while (start !== -1) {
    const next = buffer.indexOf(delimiter, start + delimiter.length);
    if (next === -1) break;
    const section = buffer.subarray(buffer.indexOf(0x0a, start) + 1, next - 2);
    const headerEnd = section.indexOf("\r\n\r\n");
    const headerText = section.subarray(0, headerEnd).toString("utf8");
    parts.push({
      name: /name="([^"]*)"/.exec(headerText)?.[1],
      filename: /filename="([^"]*)"/.exec(headerText)?.[1],
      type: /content-type:\s*([^\r\n]+)/i.exec(headerText)?.[1],
      text: headerText.includes("filename=") ? undefined : section.subarray(headerEnd + 4).toString("utf8"),
      size: section.length - headerEnd - 4,
    });
    start = next;
  }
  return parts;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function sendJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

function sendBytes(res, bytes, contentType) {
  res.writeHead(200, { "Content-Type": contentType });
  res.end(bytes);
}

const OK = { base_resp: { status_code: 0, status_msg: "success" } };

export async function startMockServices() {
  // calls：收到的每个请求；fail：按「方法 路径」预置的一次性失败响应；files：上传过的文件。
  const state = { calls: [], fail: new Map(), files: new Map() };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const route = `${req.method} ${url.pathname}`;
    const contentType = req.headers["content-type"] ?? "";
    let body;
    try {
      body = await readBody(req);
    } catch {
      return;
    }
    const parsed = contentType.startsWith("application/json")
      ? JSON.parse(body.toString("utf8") || "null")
      : contentType.startsWith("multipart/form-data")
        ? parseMultipart(body, contentType)
        : undefined;
    state.calls.push({
      route,
      query: Object.fromEntries(url.searchParams),
      auth: req.headers.authorization,
      model: req.headers.model,
      contentType,
      body: parsed,
    });
    // 预置的失败响应也要算作一次请求（复刻失败后有没有自动重试，靠它来数）。
    const injected = state.fail.get(route);
    if (injected) {
      state.fail.delete(route);
      return injected.type === "bytes"
        ? sendBytes(res, injected.bytes, injected.contentType)
        : sendJson(res, injected.status, injected.body);
    }

    // ── 智谱：错误体 {error:{code,message}}，鉴权失败是 HTTP 401 ──
    if (route === "POST /api/paas/v4/files") {
      if (req.headers.authorization !== `Bearer ${KEYS.zhipu}`) {
        return sendJson(res, 401, { error: { code: "1001", message: "Header中未收到Authorization参数，无法进行身份验证。" } });
      }
      const file = parsed.find((part) => part.name === "file");
      state.zhCount = (state.zhCount ?? 0) + 1;
      const id = `file_src_${String(state.zhCount).padStart(3, "0")}`;
      state.files.set(id, file);
      return sendJson(res, 200, { id, object: "file", bytes: file.size, created_at: 1700000000, filename: file.filename, purpose: "voice-clone-input" });
    }
    if (route === "POST /api/paas/v4/voice/clone") {
      if (req.headers.authorization !== `Bearer ${KEYS.zhipu}`) return sendJson(res, 401, { error: { code: "1001", message: "no auth" } });
      if (!state.files.has(parsed.file_id)) return sendJson(res, 404, { error: { code: "1214", message: "文件不存在" } });
      return sendJson(res, 200, {
        voice: "voice_clone_test_001",
        file_id: "file_preview_001",
        file_purpose: "voice-clone-output",
        request_id: parsed.request_id,
      });
    }
    if (route === "GET /api/paas/v4/files/file_preview_001/content") return sendBytes(res, wavBytes({ seconds: 3 }), "audio/wav");
    if (route === "POST /api/paas/v4/audio/speech") {
      if (req.headers.authorization !== `Bearer ${KEYS.zhipu}`) return sendJson(res, 401, { error: { code: "1001", message: "no auth" } });
      return sendBytes(res, wavBytes({ seconds: Array.from(parsed.input).length * 0.2 }), "audio/wav");
    }
    if (route === "GET /api/paas/v4/voice/list") {
      const keyword = url.searchParams.get("voiceName") ?? "";
      const all = [
        { voice: "tongtong", voice_name: "彤彤", voice_type: "OFFICIAL", download_url: "https://example.invalid/tongtong.mp3", create_time: "2024-03-15 14:30:52" },
        { voice: "voice_clone_test_001", voice_name: "zcode-test", voice_type: "PRIVATE", download_url: "", create_time: "2026-12-12 10:00:00" },
      ];
      return sendJson(res, 200, { voice_list: all.filter((item) => !keyword || item.voice_name.includes(keyword) || item.voice.includes(keyword)) });
    }

    // ── MiniMax：错误也走 HTTP 200，靠 base_resp.status_code 表达 ──
    if (route === "POST /v1/files/upload") {
      if (req.headers.authorization !== `Bearer ${KEYS.minimax}`) return sendJson(res, 200, { base_resp: { status_code: 1004, status_msg: "login fail" } });
      const file = parsed.find((part) => part.name === "file");
      state.files.set("mm", file);
      return sendJson(res, 200, { file: { file_id: 3001, bytes: file.size, created_at: 1700000000, filename: file.filename, purpose: "voice_clone" }, ...OK });
    }
    if (route === "POST /v1/voice_clone") {
      if (req.headers.authorization !== `Bearer ${KEYS.minimax}`) return sendJson(res, 200, { base_resp: { status_code: 1004, status_msg: "login fail" } });
      return sendJson(res, 200, { input_sensitive: false, input_sensitive_type: 0, demo_audio: "", ...OK });
    }
    if (route === "POST /v1/t2a_v2") {
      if (req.headers.authorization !== `Bearer ${KEYS.minimax}`) return sendJson(res, 200, { base_resp: { status_code: 1004, status_msg: "login fail" } });
      // 按请求的音频格式返回：wav 或 mp3。
      const wav = parsed.audio_setting?.format === "wav";
      const audio = wav ? wavBytes({ seconds: 3, sampleRate: 32000 }) : mp3Bytes({ seconds: 3 });
      return sendJson(res, 200, {
        data: { audio: audio.toString("hex"), status: 2 },
        extra_info: {
          audio_length: 3000,
          audio_sample_rate: wav ? 32000 : 44100,
          audio_size: audio.length,
          bitrate: 128000,
          word_count: 20,
          invisible_character_ratio: 0,
          usage_characters: 26,
          audio_format: wav ? "wav" : "mp3",
          audio_channel: 1,
        },
        trace_id: "01b8bf9bb7433cc75c18eee6cfa8fe21",
        ...OK,
      });
    }
    if (route === "POST /v1/get_voice") {
      if (req.headers.authorization !== `Bearer ${KEYS.minimax}`) return sendJson(res, 200, { base_resp: { status_code: 1004, status_msg: "login fail" } });
      return sendJson(res, 200, {
        system_voice: [
          { voice_id: "male-qn-qingse", voice_name: "青涩青年", description: ["一个青涩的男声"] },
          { voice_id: "female-yujie", voice_name: "御姐", description: ["成熟的女声"] },
        ],
        voice_cloning: [{ voice_id: parsed.voice_type === "all" ? "ZCode-voice-abc" : "", description: [], created_time: "2026-12-12" }],
        voice_generation: [],
        ...OK,
      });
    }

    // ── Fish Audio：错误体 {status,message}，鉴权失败是 HTTP 401 ──
    if (route === "POST /model") {
      if (req.headers.authorization !== `Bearer ${KEYS.fishaudio}`) return sendJson(res, 401, { status: 401, message: "this route requires an api-key" });
      state.files.set("fish", parsed);
      const stateName = parsed.find((part) => part.name === "title")?.text === "训练中" ? "created" : "trained";
      return sendJson(res, 201, { _id: "fishmodel001", type: "tts", title: parsed.find((part) => part.name === "title")?.text, state: stateName, visibility: "private", languages: ["zh"] });
    }
    if (route === "GET /model/fishmodel001") return sendJson(res, 200, { _id: "fishmodel001", type: "tts", title: "训练中", state: "trained", visibility: "private" });
    if (route === "GET /model") {
      if (url.searchParams.get("self") === "true") {
        return sendJson(res, 200, { total: 1, has_more: false, items: [{ _id: "fishmodel001", title: "自己克隆的", type: "tts", state: "trained", visibility: "private", task_count: 3, like_count: 0, languages: ["zh"], author: { nickname: "me" }, licensed: false }] });
      }
      const keyword = url.searchParams.get("title") ?? "";
      const all = [
        { _id: "8d96d5525334476aa67677fb43059dc5", title: "悟空-电视剧", type: "tts", state: "trained", visibility: "public", task_count: 7894, like_count: 374, languages: ["zh"], author: { nickname: "ywaby" }, description: "A bold male voice", licensed: false },
        { _id: "9f850ee9ada24b20a6866825eaefd3f8", title: "Goku (Mario Castañeda)", type: "tts", state: "trained", visibility: "public", task_count: 560040, like_count: 2757, languages: ["es"], author: { nickname: "FigmaLink25" }, licensed: true },
      ];
      const items = all.filter((item) => !keyword || item.title.includes(keyword));
      return sendJson(res, 200, { total: items.length, has_more: false, items });
    }
    if (route === "POST /v1/tts") {
      if (req.headers.authorization !== `Bearer ${KEYS.fishaudio}`) return sendJson(res, 401, { status: 401, message: "this route requires an api-key or Authorization: Bearer <api key> header" });
      return sendBytes(res, mp3Bytes({ seconds: 2 }), "audio/mpeg");
    }
    return sendJson(res, 404, { status: 404, message: `Nothing matches the given URI: ${route}` });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    state,
    callsTo: (route) => state.calls.filter((call) => call.route === route),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
