// ElevenLabs Music：同步接口，成功时直接返回音频文件，失败时是 JSON 错误体。
// 契约 2026-12 按官方文档核对（elevenlabs.io/docs/api-reference/music/compose），见 references/providers.md。
//   POST /v1/music   头：xi-api-key　体：model_id + prompt 或 composition_plan
import { ToolError } from "../errors.mjs";
import { HttpError } from "../http.mjs";
import { cleanEnv, serverText } from "../text.mjs";
import { audioExtension } from "./shared.mjs";

export const ELEVENLABS_MODELS = ["music_v1", "music_v2", "music_v2_5"];
const HOST = "https://api.elevenlabs.io";

/** 错误体是 { detail: { message, status } }，参数校验失败时 detail 是数组。 */
function translate(error) {
  const detail = error.body?.detail;
  if (Array.isArray(detail)) {
    const first = detail[0] ?? {};
    return new ToolError(`ElevenLabs 认为请求参数不对（${serverText(`${first.loc?.join(".") ?? ""} ${first.msg ?? ""}`, 200)}）。v1 模型用 sections，v2 模型用 chunks，检查 composition_plan 的写法。`);
  }
  const message = serverText(detail?.message ?? (typeof error.body === "string" ? error.body : ""), 260);
  const name = String(detail?.status ?? "").toLowerCase();
  const known = {
    400: `ElevenLabs 认为请求参数不对：${message}`,
    401: `ElevenLabs：API Key 无效：${message}`,
    402: `ElevenLabs：积分或余额不足（音乐按 $0.15/分钟计费）：${message}`,
    403: `ElevenLabs：没有权限使用音乐接口（检查账号和计划）：${message}`,
    404: `ElevenLabs：找不到接口或模型：${message}`,
    422: `ElevenLabs 认为请求参数不对：${message}`,
    429: `ElevenLabs：请求过快或并发超限，稍等再试：${message}`,
    500: `ElevenLabs 服务端出错，稍后重试`,
    503: `ElevenLabs 服务繁忙，稍后重试`,
  };
  return new ToolError(known[error.status] ?? `ElevenLabs 返回了 HTTP ${error.status}：${message || "没有说明"}`);
}

export function createElevenLabs({ env, http }) {
  const key = cleanEnv(env.AI_MUSIC_ELEVENLABS_API_KEY);
  const base = (cleanEnv(env.AI_MUSIC_ELEVENLABS_BASE_URL) ?? HOST).replace(/\/+$/, "");
  const defaultModel = cleanEnv(env.AI_MUSIC_ELEVENLABS_MODEL) ?? "music_v1";
  const headers = { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg, audio/wav, application/json" };

  return {
    id: "elevenlabs",
    label: "ElevenLabs Music",
    async: false,
    models: ELEVENLABS_MODELS,
    defaultModel,
    configured: () => Boolean(key),
    pricing: "每分钟 $0.15，另每个微调 $1.50（官方价格）",
    commercialUse: "官方条款：免费计划只能非商用；付费计划（Starter 起）可用于商业用途",
    watermark: "官方文档未说明音频水印；可选 sign_with_c2pa 给 MP3 签名（本插件未启用）",

    async generate({ body, signal }) {
      let response;
      try {
        response = await http.binary(`${base}/v1/music`, { headers, body: JSON.stringify(body), signal, timeoutMs: 300_000 });
      } catch (error) {
        if (error instanceof HttpError) throw translate(error);
        throw error;
      }
      const extension = audioExtension({ bytes: response.bytes, contentType: response.contentType });
      if (!extension) throw new ToolError(`ElevenLabs 返回的内容不是认识的音频格式（${serverText(response.contentType, 80) || "没有类型"}），没有保存。`);
      return { bytes: response.bytes, extension, requestId: serverText(response.headers["request-id"] ?? response.headers["x-request-id"], 128) };
    },
  };
}
