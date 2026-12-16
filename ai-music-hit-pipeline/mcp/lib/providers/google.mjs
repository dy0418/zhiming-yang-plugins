// Google Lyria 3.5：走 Gemini API 的 Interactions 接口，同步返回 JSON，音频是 base64 放在 steps 里。
// 契约 2026-12 按官方文档核对（aistudio.google.com/docs/music-generation），见 references/providers.md。
//   POST /v1beta/interactions   头：x-goog-api-key、Api-Revision: 2026-05-20
//   响应：steps[].type == "model_output" → content[] 里 type "audio"（data）和 "text"（歌词与结构）
import { ToolError } from "../errors.mjs";
import { cleanEnv, serverText } from "../text.mjs";
import { audioExtension, base64ToAudio } from "./shared.mjs";

export const GOOGLE_MODELS = ["lyria-3.5", "lyria-3-clip-preview"];
/** 官方 REST 示例里带的接口版本头。 */
const API_REVISION = "2026-05-20";
const HOST = "https://generativelanguage.googleapis.com/v1beta";

function translate(response) {
  const error = response.json?.error;
  const message = serverText(error?.message ?? response.text, 260);
  const status = String(error?.status ?? "").toUpperCase();
  const byStatus = {
    INVALID_ARGUMENT: `Google 认为请求参数不对：${message}`,
    FAILED_PRECONDITION: `Google：账号没有满足使用条件（例如没有开通计费）：${message}`,
    PERMISSION_DENIED: `Google：这把 API Key 没有权限使用这个接口或模型：${message}`,
    NOT_FOUND: `Google：找不到模型或接口（检查模型名是否写对）：${message}`,
    RESOURCE_EXHAUSTED: `Google：额度用完或请求过快（Lyria 3.5 没有免费额度，需要账号开通计费）：${message}`,
    UNAUTHENTICATED: `Google：API Key 无效：${message}`,
  };
  if (byStatus[status]) return new ToolError(byStatus[status]);
  if (/api key not valid/i.test(message)) return new ToolError(`Google：API Key 无效：${message}`);
  return new ToolError(`Google 返回了 HTTP ${response.status}：${message || "没有说明"}`);
}

/** 从响应里取出音频块和文字块。 */
export function extractOutput(json) {
  let audio = null;
  const texts = [];
  for (const step of Array.isArray(json?.steps) ? json.steps : []) {
    if (step?.type && step.type !== "model_output") continue;
    for (const block of Array.isArray(step?.content) ? step.content : []) {
      if (!audio && block?.type === "audio" && typeof block.data === "string") audio = block;
      else if (block?.type === "text" && typeof block.text === "string") texts.push(block.text);
    }
  }
  // 便捷字段 output_audio / output_text 是 SDK 里的名字；REST 响应里有没有没有核实，有就用上
  if (!audio && typeof json?.output_audio?.data === "string") audio = json.output_audio;
  if (!texts.length && typeof json?.output_text === "string") texts.push(json.output_text);
  return { audio, text: texts.join("\n") };
}

export function createGoogle({ env, http }) {
  const key = cleanEnv(env.AI_MUSIC_GOOGLE_API_KEY);
  const base = (cleanEnv(env.AI_MUSIC_GOOGLE_BASE_URL) ?? HOST).replace(/\/+$/, "");
  const defaultModel = cleanEnv(env.AI_MUSIC_GOOGLE_MODEL) ?? "lyria-3.5";
  const headers = { "x-goog-api-key": key, "content-type": "application/json", "api-revision": API_REVISION };

  return {
    id: "google",
    label: "Google Lyria",
    async: false,
    models: GOOGLE_MODELS,
    defaultModel,
    configured: () => Boolean(key),
    pricing: "lyria-3.5 每首 $0.08；lyria-3-clip-preview 每次 $0.04（官方价格，无免费额度）",
    commercialUse: "以 Gemini API 条款为准（本插件未核对其商用条款，商用前请自己确认）",
    watermark: "官方文档：所有生成的音频都带 SynthID 音频水印（人耳听不到）",

    async generate({ body, signal }) {
      let response;
      try {
        response = await http.json(`${base}/interactions`, { headers, body: JSON.stringify(body), signal, timeoutMs: 300_000 });
      } catch (error) {
        if (error?.body !== undefined && error.status !== undefined) throw translate({ status: error.status, json: error.body, text: "" });
        throw error;
      }
      if (!response.ok) throw translate(response);
      const output = extractOutput(response.json);
      const bytes = base64ToAudio(output.audio?.data, "Google Lyria");
      return {
        bytes,
        extension: audioExtension({ bytes, contentType: response.headers["content-type"], mimeType: output.audio?.mime_type }),
        lyricsText: output.text,
        requestId: serverText(response.headers["request-id"] ?? response.json?.id, 128),
      };
    },
  };
}
