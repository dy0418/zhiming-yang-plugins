// MiniMax 语音（国内站 api.minimax.cn）：同步合成 T2A v2、音色快速复刻、音色查询。
// 接口契约（2026-12 核对）：
//   POST /v1/t2a_v2           → JSON，data.audio 是 hex 编码的音频，extra_info 带时长与计费字符；text < 10000 字
//   POST /v1/files/upload     → multipart，purpose=voice_clone，file.file_id 为整数
//   POST /v1/voice_clone      → 用上传的音频复刻，voice_id 由调用方指定；账号需先完成实名认证
//   POST /v1/get_voice        → 系统音色、复刻音色、文生音色
// 这些接口都不需要 GroupId。
import { randomUUID } from "node:crypto";
import { HttpError } from "../http.mjs";
import { audioInfo, sniffAudio } from "../audio.mjs";
import { ToolError } from "../errors.mjs";
import { cleanEnv, normalizeKey, serverText, serverToken } from "../text.mjs";
import { asciiLabel, decodeHex, failure, httpFailure, resolveOrigin } from "./shared.mjs";

const DEFAULT_ORIGIN = "https://api.minimax.cn";
const DEFAULT_MODEL = "speech-2.8-hd";
const MAX_TEXT_CHARS = 10000;
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;

const MODELS = [
  "speech-2.8-hd",
  "speech-2.8-turbo",
  "speech-2.6-hd",
  "speech-2.6-turbo",
  "speech-02-hd",
  "speech-02-turbo",
  "speech-01-hd",
  "speech-01-turbo",
];

// fluent / whisper 只对 speech-2.6 系列生效；其余情绪各模型都支持。
const EMOTIONS = ["happy", "sad", "angry", "fearful", "disgusted", "surprised", "calm", "fluent", "whisper"];

const CODE_TEXT = Object.assign(Object.create(null), {
  1000: "MiniMax 服务内部错误，可以稍后重试",
  1001: "MiniMax 处理超时，可以稍后重试",
  1002: "触发 MiniMax 限流，请稍后再试",
  1004: "MiniMax 鉴权失败，检查 API Key 是否正确",
  1008: "MiniMax 账户余额不足",
  1026: "输入文本未通过风控",
  1027: "生成结果未通过风控",
  1039: "触发 MiniMax 限流，请稍后再试",
  1040: "参考音频未通过风控",
  1042: "文本里不可见字符占比过高",
  1043: "参考音频和文稿对不上（ASR 校验失败）",
  2013: "请求参数不合法",
  2037: "参考音频时长不符合要求（需要 10 秒到 5 分钟）",
  2038: "账号未开通声音复刻：需要先在 MiniMax 开放平台完成个人实名认证或企业认证",
  2039: "音色 ID 重复，请重新克隆",
  2042: "无权使用该音色（不是当前账号创建的）",
  2043: "所选模型不支持该音色",
  2051: "参考音频质量不达标（噪声大、多人说话或有人声以外的声音）",
  2052: "复刻音色槽位已满，请在 MiniMax 控制台删除不用的音色",
  2053: "MiniMax 额度不足",
  2054: "音色不存在（可能是换了账号的 API Key）",
  2160: "语音识别服务暂时不可用，请稍后重试",
});

function finiteNumber(value) {
  const number = Number(value);
  return value !== undefined && value !== null && value !== "" && Number.isFinite(number) ? number : undefined;
}

// 文档把 file_id 标成 int64，示例里却是字符串占位：两种写法都认，统一成数字发回去。
function fileIdOf(value) {
  if (Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d{1,15}$/.test(value)) return Number(value);
  return undefined;
}

function succeeded({ ok, status, json, text }) {
  if (!ok || !json || Number(json.base_resp?.status_code ?? NaN) !== 0) {
    return { error: new HttpError(status, json ?? text) };
  }
  return { json };
}

export function createMinimax({ env, http }) {
  const apiKey = () => cleanEnv(env.ROLE_TTS_MINIMAX_API_KEY) ?? cleanEnv(env.MINIMAX_API_KEY);
  const origin = () => resolveOrigin("ROLE_TTS_MINIMAX_BASE_URL", env.ROLE_TTS_MINIMAX_BASE_URL, DEFAULT_ORIGIN);
  const defaultModel = () => cleanEnv(env.ROLE_TTS_MINIMAX_MODEL) ?? DEFAULT_MODEL;
  const auth = () => ({ Authorization: `Bearer ${apiKey()}` });
  const jsonHeaders = () => ({ ...auth(), "Content-Type": "application/json" });

  async function synthesize({ text, voiceId, options, signal }) {
    const model = options.model ?? defaultModel();
    // 工具参数里的 model 在 tools.mjs 校验过；这里挡的是插件配置里填错的默认模型。
    if (!MODELS.includes(model)) {
      throw new ToolError(`插件配置里的「MiniMax 合成模型」${serverToken(model, 64)} 不是可用值，可用：${MODELS.join("、")}。请在插件配置里改正。`);
    }
    const format = options.format === "wav" ? "wav" : "mp3";
    const voice = { voice_id: voiceId, speed: options.speed ?? 1, vol: options.volume ?? 1 };
    if (options.pitch != null) voice.pitch = options.pitch;
    if (options.emotion) voice.emotion = options.emotion;
    const body = {
      model,
      text,
      stream: false,
      voice_setting: voice,
      audio_setting: { sample_rate: 32000, channel: 1, format, ...(format === "mp3" ? { bitrate: 128000 } : {}) },
      // 默认的 hex 形式：一次请求拿全音频；url 形式还要再下载一次，且链接 24 小时过期。
      output_format: "hex",
    };
    if (options.language) body.language_boost = options.language;
    const response = await http
      .json(`${origin()}/v1/t2a_v2`, { headers: jsonHeaders(), body: JSON.stringify(body), signal })
      .catch((error) => {
        throw failure("语音合成", error, CODE_TEXT);
      });
    const outcome = succeeded(response);
    if (outcome.error) throw failure("语音合成", outcome.error, CODE_TEXT);
    const bytes = decodeHex(outcome.json.data?.audio, "MiniMax");
    const actual = sniffAudio(bytes);
    if (!actual) throw new ToolError("MiniMax 返回的内容不是音频，没有保存。");
    const extra = outcome.json.extra_info ?? {};
    return {
      bytes,
      format: actual,
      sampleRate: finiteNumber(extra.audio_sample_rate),
      durationMs: finiteNumber(extra.audio_length),
      characters: Array.from(text).length,
      billedCharacters: finiteNumber(extra.usage_characters),
      warnings: [],
    };
  }

  async function cloneVoice({ name, audio, signal }) {
    const form = new FormData();
    form.append("purpose", "voice_clone");
    form.append("file", new Blob([audio.bytes], { type: audio.mime }), audio.filename);
    const uploaded = await http
      .json(`${origin()}/v1/files/upload`, { headers: auth(), body: form, signal })
      .catch((error) => {
        throw failure("上传参考音频", error, CODE_TEXT);
      });
    const fileId = fileIdOf(uploaded.json?.file?.file_id);
    if (!fileId || Number(uploaded.json?.base_resp?.status_code ?? NaN) !== 0) {
      throw failure("上传参考音频", httpFailure(uploaded), CODE_TEXT);
    }

    // voice_id 由调用方指定并保证唯一：字母开头，只含字母数字和 - _，8–256 位，末位不能是 - 或 _。
    const voiceId = `ZCode-${asciiLabel(name, 20, "voice")}-${randomUUID().slice(0, 8)}`;
    const cloned = await http
      .json(`${origin()}/v1/voice_clone`, {
        headers: jsonHeaders(),
        body: JSON.stringify({ file_id: fileId, voice_id: voiceId }),
        signal,
      })
      .catch((error) => {
        throw failure("音色复刻", error, CODE_TEXT);
      });
    const outcome = succeeded(cloned);
    if (outcome.error) throw failure("音色复刻", outcome.error, CODE_TEXT);
    if (Number(outcome.json.input_sensitive_type ?? 0) > 0) {
      throw new ToolError(
        `音色复刻失败：参考音频未通过 MiniMax 风控（类型 ${serverText(outcome.json.input_sensitive_type, 8)}），换一段干净的单一说话人录音再试。`,
      );
    }
    return { voiceId, remoteName: voiceId };
  }

  // get_voice 没有关键词参数，也没分页：一次取全量，在本地按音色 ID、名称、描述过滤。
  async function listVoices({ query, signal }) {
    const listed = await http
      .json(`${origin()}/v1/get_voice`, {
        headers: jsonHeaders(),
        body: JSON.stringify({ voice_type: "all" }),
        signal,
      })
      .catch((error) => {
        throw failure("查询音色列表", error, CODE_TEXT);
      });
    const outcome = succeeded(listed);
    if (outcome.error) throw failure("查询音色列表", outcome.error, CODE_TEXT);
    const key = normalizeKey(query);
    const map = (items, kind) =>
      (Array.isArray(items) ? items : [])
        .filter((item) => item && typeof item.voice_id === "string")
        .map((item) => ({
          voiceId: item.voice_id,
          name: serverText(item.voice_name, 60),
          kind,
          description:
            serverText([].concat(item.description ?? []).join("；"), 200) ||
            (kind === "clone" ? "当前账号复刻的音色" : ""),
          createdAt: serverText(item.created_time, 40),
        }))
        .filter((voice) => !key || [voice.voiceId, voice.name, voice.description].some((field) => normalizeKey(field).includes(key)));
    const json = outcome.json;
    return [
      ...map(json.system_voice, "preset"),
      ...map(json.voice_cloning, "clone"),
      ...map(json.voice_generation, "designed"),
    ];
  }

  return {
    id: "minimax",
    label: "MiniMax 语音",
    caps: {
      maxTextChars: MAX_TEXT_CHARS,
      models: MODELS,
      formats: ["mp3", "wav"],
      emotion: EMOTIONS,
      pitch: true,
      language: true,
      volume: true,
    },
    reference: { formats: ["mp3", "m4a", "wav"], maxBytes: MAX_REFERENCE_BYTES, minSeconds: 10, maxSeconds: 300, strictSeconds: true },
    configured: () => Boolean(apiKey()),
    missingKey:
      "没有配置 MiniMax API Key：在插件配置里填写「MiniMax API Key」，或设置环境变量 MINIMAX_API_KEY，然后新建任务再试。声音复刻还要求 MiniMax 账号已完成实名认证。",
    defaultModel,
    synthesize,
    cloneVoice,
    listVoices,
  };
}
