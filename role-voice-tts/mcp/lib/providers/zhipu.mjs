// 智谱 GLM-TTS（文本转语音）与 GLM-TTS-Clone（音色复刻），国内站 open.bigmodel.cn。
// 接口契约（2026-12 核对）：
//   POST /api/paas/v4/audio/speech  → 直接返回音频字节（wav），input 最长 1024 字
//   POST /api/paas/v4/files（multipart，purpose=voice-clone-input）→ file id
//   POST /api/paas/v4/voice/clone    → 复刻音色 ID + 试听音频的 file id（按次计费，失败不自动重试）
//   GET  /api/paas/v4/voice/list     → 官方与自定义音色
import { randomUUID } from "node:crypto";
import { HttpError } from "../http.mjs";
import { audioInfo, sniffAudio } from "../audio.mjs";
import { Cancelled, ToolError } from "../errors.mjs";
import { cleanEnv, serverText } from "../text.mjs";
import { asciiLabel, failure, httpFailure, resolveOrigin } from "./shared.mjs";

const DEFAULT_ORIGIN = "https://open.bigmodel.cn";
const MAX_TEXT_CHARS = 1024;
const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
const DEFAULT_PREVIEW = "你好，这是用新音色生成的一段试听音频。";

// 官方音色（audio/speech 的 voice 取值）；复刻音色用 voice/clone 返回的 ID。
const PRESET_VOICES = [
  { voiceId: "tongtong", name: "彤彤", description: "官方音色，默认" },
  { voiceId: "chuichui", name: "锤锤", description: "官方音色" },
  { voiceId: "xiaochen", name: "小陈", description: "官方音色" },
  { voiceId: "jam", name: "jam", description: "官方音色" },
  { voiceId: "kazi", name: "kazi", description: "官方音色" },
  { voiceId: "douji", name: "douji", description: "官方音色" },
  { voiceId: "luodo", name: "luodo", description: "官方音色" },
];

const CODE_TEXT = Object.assign(Object.create(null), {
  1000: "智谱 API Key 校验失败",
  1001: "请求没有带上 API Key：智谱 API Key 没有配置",
  1002: "智谱 API Key 非法",
  1004: "智谱 API Key 校验失败",
  1113: "智谱账户余额不足（GLM-TTS 不在 Coding 套餐额度内，需要在 bigmodel.cn 充值）",
  1214: "音色 ID 不存在（可能是换了账号的 API Key，音色要在同一账号下才能用）",
  1301: "文本未通过内容安全审核，可以调整措辞后重试",
});

export function createZhipu({ env, http }) {
  const apiKey = () => cleanEnv(env.ROLE_TTS_ZHIPU_API_KEY) ?? cleanEnv(env.ZHIPU_API_KEY);
  const origin = () => resolveOrigin("ROLE_TTS_ZHIPU_BASE_URL", env.ROLE_TTS_ZHIPU_BASE_URL, DEFAULT_ORIGIN);
  const auth = () => ({ Authorization: `Bearer ${apiKey()}` });

  async function synthesize({ text, voiceId, options, signal }) {
    // 智谱只有 wav / pcm 两种输出；要 mp3 时如实说明，按 wav 保存。
    const body = { model: "glm-tts", input: text, voice: voiceId, response_format: "wav" };
    if (options.speed != null) body.speed = options.speed;
    if (options.volume != null) body.volume = options.volume;
    let bytes;
    try {
      bytes = await http.bytes(`${origin()}/api/paas/v4/audio/speech`, {
        headers: { ...auth(), "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      throw failure("语音合成", error, CODE_TEXT);
    }
    // 个别网关会用 HTTP 200 包一个 JSON 错误体：先认文件头，不是音频就不存。
    const format = sniffAudio(bytes);
    if (!format) {
      let detail;
      try {
        detail = JSON.parse(bytes.toString("utf8"))?.error;
      } catch {}
      throw new ToolError(
        `语音合成没有返回音频${detail?.message ? `：服务端消息：“${serverText(detail.message, 300)}”` : "（返回的内容不是音频）"}。`,
      );
    }
    const info = audioInfo(bytes, format);
    return {
      bytes,
      format,
      sampleRate: info?.sampleRate,
      durationMs: info?.durationMs,
      characters: Array.from(text).length,
      warnings: [],
    };
  }

  async function cloneVoice({ name, audio, transcript, previewText, signal }) {
    const form = new FormData();
    form.append("purpose", "voice-clone-input");
    form.append("file", new Blob([audio.bytes], { type: audio.mime }), audio.filename);
    const uploaded = await http
      .json(`${origin()}/api/paas/v4/files`, { headers: auth(), body: form, signal })
      .catch((error) => {
        throw failure("上传参考音频", error, CODE_TEXT);
      });
    const fileId = uploaded.json?.id;
    if (typeof fileId !== "string" || !fileId) throw failure("上传参考音频", httpFailure(uploaded), CODE_TEXT);

    // voice_name 在账号内必须唯一：角色名的 ASCII 片段 + 时间后缀，撞不上已有的音色。
    const voiceName = `zcode-${asciiLabel(name, 16, "voice")}-${Date.now().toString(36)}`;
    const body = {
      model: "glm-tts-clone",
      voice_name: voiceName,
      input: previewText || DEFAULT_PREVIEW,
      file_id: fileId,
      request_id: randomUUID(),
    };
    if (transcript) body.text = transcript;
    const cloned = await http
      .json(`${origin()}/api/paas/v4/voice/clone`, {
        headers: { ...auth(), "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      })
      .catch((error) => {
        throw failure("音色复刻", error, CODE_TEXT);
      });
    const voice = cloned.json?.voice;
    if (typeof voice !== "string" || !voice) throw failure("音色复刻", httpFailure(cloned), CODE_TEXT);

    // 复刻接口自带一段试听音频（file_id 指向，不额外计费）。拿不到不影响复刻结果，只是没有试听文件。
    let preview;
    const previewFileId = cloned.json.file_id;
    if (typeof previewFileId === "string" && previewFileId) {
      try {
        const bytes = await http.bytes(`${origin()}/api/paas/v4/files/${encodeURIComponent(previewFileId)}/content`, {
          method: "GET",
          headers: auth(),
          signal,
        });
        if (sniffAudio(bytes)) preview = { bytes, format: sniffAudio(bytes) };
      } catch (error) {
        if (error instanceof Cancelled) throw error;
      }
    }
    return { voiceId: voice, remoteName: voiceName, preview };
  }

  async function listVoices({ query, signal }) {
    const params = new URLSearchParams();
    if (query) params.set("voiceName", query);
    const listed = await http
      .json(`${origin()}/api/paas/v4/voice/list?${params}`, { method: "GET", headers: auth(), signal })
      .catch((error) => {
        throw failure("查询音色列表", error, CODE_TEXT);
      });
    if (!Array.isArray(listed.json?.voice_list)) throw failure("查询音色列表", httpFailure(listed), CODE_TEXT);
    const remote = listed.json.voice_list
      .filter((item) => item && typeof item.voice === "string")
      .map((item) => ({
        voiceId: item.voice,
        name: serverText(item.voice_name, 60),
        kind: item.voice_type === "OFFICIAL" ? "preset" : "clone",
        description: "在智谱账号下已有的音色",
        createdAt: serverText(item.create_time, 40),
      }));
    // 账号下的音色列表按关键词在服务端模糊匹配；官方预设音色是静态表，在本地按 ID 和名称匹配后并入（按音色 ID 去重）。
    const keyword = (query ?? "").toLowerCase();
    const merged = new Map();
    for (const voice of PRESET_VOICES) {
      if (!keyword || voice.voiceId.includes(keyword) || voice.name.toLowerCase().includes(keyword)) merged.set(voice.voiceId, voice);
    }
    for (const voice of remote) if (!merged.has(voice.voiceId)) merged.set(voice.voiceId, voice);
    return [...merged.values()];
  }

  return {
    id: "zhipu",
    label: "智谱 GLM-TTS",
    caps: {
      maxTextChars: MAX_TEXT_CHARS,
      models: ["glm-tts"],
      formats: ["wav"],
      emotion: false,
      pitch: false,
      language: false,
      volume: true,
    },
    reference: { formats: ["mp3", "wav"], maxBytes: MAX_REFERENCE_BYTES, minSeconds: 3, maxSeconds: 30, strictSeconds: false },
    configured: () => Boolean(apiKey()),
    missingKey:
      "没有配置智谱 API Key：在插件配置里填写「智谱 API Key」，或设置环境变量 ZHIPU_API_KEY，然后新建任务再试。GLM-TTS 不在 Coding 套餐额度内，需要 bigmodel.cn 账户有可用余额。",
    synthesize,
    cloneVoice,
    listVoices,
  };
}
