// Mureka（昆仑万维）：异步任务。接口契约 2026-12 按官方 OpenAPI 定义核对，见 references/providers.md。
// POST /v1/song/generate            歌词成曲（纯音乐走 /v1/instrumental/generate）
// GET  /v1/song/query/{task_id}     查询任务（纯音乐走 /v1/instrumental/query/{task_id}）
import { ToolError } from "../errors.mjs";
import { HttpError } from "../http.mjs";
import { cleanEnv, serverText } from "../text.mjs";

export const MUREKA_MODELS = ["auto", "mureka-7.6", "mureka-o2", "mureka-8", "mureka-9", "mureka-9.5"];
export const MUREKA_LYRICS_MAX = 5000;
export const MUREKA_PROMPT_MAX = 1024;
export const MUREKA_DURATION = [120, 300];
const PENDING = new Set(["preparing", "queued", "running", "streaming"]);
const FAILED = new Set(["failed", "timeouted", "cancelled"]);
const HOSTS = { cn: "https://api.mureka.cn", ai: "https://api.mureka.ai" };

/** 官方错误码页 + 快速入门里的错误体 { error: { message }, trace_id }。 */
function translate(response) {
  const message = serverText(response.json?.error?.message ?? response.text, 240);
  const trace = serverText(response.json?.trace_id, 64);
  const suffix = trace ? `（trace_id ${trace}）` : "";
  const quota = /quota|billing/i.test(message);
  const known = {
    400: `Mureka 认为请求参数不对：${message || "没有给出原因"}${suffix}`,
    401: `Mureka 鉴权失败：检查 API Key 是否填写正确、是否属于当前接入区域${suffix}`,
    403: `Mureka 拒绝访问：当前地区不支持这个接入点（国内账号用区域 cn，国际账号用 ai）${suffix}`,
    429: quota
      ? `Mureka 余额已用完，请到平台充值后再试${suffix}`
      : `Mureka 触发了限流或并发已满（按充值档位限制同时生成的任务数），稍等再试${suffix}`,
    451: `Mureka：歌词或提示词没有通过内容审核，修改后再提交${suffix}`,
    500: `Mureka 服务端出错，稍后重试${suffix}`,
    503: `Mureka 服务繁忙，稍后重试${suffix}`,
  };
  return new ToolError(known[response.status] ?? `Mureka 返回了 HTTP ${response.status}：${message || "没有说明"}${suffix}`);
}

function normalizeChoice(choice) {
  if (!choice || typeof choice !== "object") return null;
  return {
    index: Number.isInteger(choice.index) ? choice.index : 0,
    id: typeof choice.id === "string" ? choice.id : null,
    url: typeof choice.url === "string" ? choice.url : null,
    flacUrl: typeof choice.flac_url === "string" ? choice.flac_url : null,
    wavUrl: typeof choice.wav_url === "string" ? choice.wav_url : null,
    durationMs: Number.isFinite(Number(choice.duration)) && Number(choice.duration) > 0 ? Math.round(Number(choice.duration)) : null,
    lyricsSections: Array.isArray(choice.lyrics_sections) ? choice.lyrics_sections : [],
  };
}

function normalizeTask(task, taskId) {
  const rawStatus = typeof task?.status === "string" ? task.status : "unknown";
  return {
    id: String(task?.id ?? taskId),
    rawStatus,
    status: rawStatus === "succeeded" ? "succeeded" : FAILED.has(rawStatus) ? "failed" : "pending",
    model: typeof task?.model === "string" ? task.model : null,
    failedReason: typeof task?.failed_reason === "string" ? serverText(task.failed_reason, 240) : "",
    choices: (Array.isArray(task?.choices) ? task.choices : []).map(normalizeChoice).filter(Boolean),
  };
}

export function createMureka({ env, http }) {
  const key = cleanEnv(env.AI_MUSIC_MUREKA_API_KEY);
  const region = cleanEnv(env.AI_MUSIC_MUREKA_REGION)?.toLowerCase() === "ai" ? "ai" : "cn";
  // 自测时用环境变量把请求指到本地假服务商
  const base = (cleanEnv(env.AI_MUSIC_MUREKA_BASE_URL) ?? HOSTS[region]).replace(/\/+$/, "");
  const defaultModel = cleanEnv(env.AI_MUSIC_MUREKA_MODEL) ?? "auto";
  const auth = { authorization: `Bearer ${key}`, "content-type": "application/json" };
  const kind = (instrumental) => (instrumental ? "instrumental" : "song");

  return {
    id: "mureka",
    label: "Mureka",
    async: true,
    models: MUREKA_MODELS,
    defaultModel,
    configured: () => Boolean(key),
    region,
    pricing: "按生成首数计费（本插件固定每次 1 首）；单价见 platform.mureka 的定价页",
    commercialUse: "官方 FAQ：付费充值调用生成的内容，使用者拥有完整的使用权和商业授权",
    watermark: "官方在每首生成音频的末尾加了 5 秒音频水印（更新日志 2025-10-30）",

    async submit({ body, instrumental, signal }) {
      let response;
      try {
        response = await http.json(`${base}/v1/${kind(instrumental)}/generate`, { headers: auth, body: JSON.stringify(body), signal });
      } catch (error) {
        if (error instanceof HttpError) throw translate({ status: error.status, json: error.body, text: "" });
        throw error;
      }
      if (!response.ok) throw translate(response);
      const task = normalizeTask(response.json, "");
      if (!response.json?.id) throw new ToolError("Mureka 接受了请求，但没有返回任务编号，无法查询结果。请到平台控制台确认是否已扣费。");
      return task;
    },

    async query({ taskId, instrumental, signal }) {
      let response;
      try {
        response = await http.json(`${base}/v1/${kind(instrumental)}/query/${encodeURIComponent(taskId)}`, { method: "GET", headers: { authorization: auth.authorization }, signal });
      } catch (error) {
        if (error instanceof HttpError) throw translate({ status: error.status, json: error.body, text: "" });
        throw error;
      }
      if (!response.ok) throw translate(response);
      if (!response.json || typeof response.json !== "object") throw new ToolError("Mureka 的任务查询结果不是 JSON，无法判断状态。");
      return normalizeTask(response.json, taskId);
    },

    /** 下载生成结果。地址是服务商给的音频地址，不带 API Key。 */
    async download({ url, signal }) {
      const target = new URL(url);
      if (target.protocol !== "https:" && target.protocol !== "http:") throw new ToolError("Mureka 返回的音频地址不是 http(s)，已拒绝下载。");
      try {
        return await http.binary(url.toString(), { method: "GET", signal });
      } catch (error) {
        if (error instanceof HttpError) throw new ToolError(`下载生成结果失败（HTTP ${error.status}）：音频地址有效期 30 天，可以稍后再试 get_music_task。`);
        throw error;
      }
    },
  };
}
