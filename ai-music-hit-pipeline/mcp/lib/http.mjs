// 发往音乐服务商的 HTTP 请求：每次调用一个超时，宿主取消时立刻中止；
// 密钥只发往各服务商自己的固定地址，所以不跟随重定向；响应体按类型限长读取。
import { Cancelled, ToolError } from "./errors.mjs";

const DEFAULT_TIMEOUT_MS = 120_000;
// 正常的 JSON 响应远小于这个上限；音频另限 128 MiB（5 分钟的无压缩 WAV 约 50 MiB）；错误体另限 1 MiB。
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_ERROR_BYTES = 1024 * 1024;
export const MAX_AUDIO_BYTES = 128 * 1024 * 1024;

/** 服务端给了正文的状态码失败：各家适配器按自己的错误码口径翻译成人话。 */
export class HttpError extends Error {
  constructor(status, body) {
    super(`HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

function stop(signal) {
  if (signal?.aborted) throw new Cancelled();
}

async function discard(response) {
  await response.body?.cancel?.().catch(() => {});
}

/** 响应体只读前 max 字节：声明的长度超限就不读；没声明的边读边数，读满就停。 */
async function readLimited(response, max) {
  if (Number(response.headers.get("content-length")) > max) {
    await discard(response);
    throw new ToolError("服务端响应过大，没有读取。");
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.length;
    if (total > max) throw new ToolError("服务端响应过大，没有读取。");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(bytes) {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    return undefined;
  }
}

function headersOf(response) {
  const out = {};
  for (const [name, value] of response.headers ?? []) out[name.toLowerCase()] = value;
  return out;
}

/**
 * 请求 + 读响应共用一个超时：只管到响应头的话，一个只出不进的正文会把调用挂到宿主的硬上限。
 */
export function createHttp({ fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  async function transfer(url, init, consume) {
    const { signal } = init;
    stop(signal);
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(
      () => controller.abort(new DOMException("timeout", "TimeoutError")),
      init.timeoutMs ?? timeoutMs,
    );
    try {
      let response;
      try {
        response = await fetchImpl(url, {
          method: init.method,
          headers: init.headers,
          body: init.body,
          redirect: "manual",
          signal: controller.signal,
        });
      } catch (error) {
        stop(signal);
        throw new ToolError(error?.name === "TimeoutError" ? "请求超时（生成一首歌可能要几分钟，可以稍后重试）" : "网络错误（无法连接服务端）");
      }
      if (response.status >= 300 && response.status < 400) {
        await discard(response);
        throw new ToolError(`服务端返回了重定向（HTTP ${response.status}），已拒绝。`);
      }
      try {
        return await consume(response);
      } catch (error) {
        stop(signal);
        if (error instanceof ToolError || error instanceof HttpError) throw error;
        throw new ToolError(error?.name === "TimeoutError" ? "读取响应超时" : "读取响应时连接中断");
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }

  /** 期望 JSON 的接口。失败时的正文原样带回，交给适配器翻译。 */
  async function json(url, init) {
    return transfer(url, { ...init, method: init.method ?? "POST" }, async (response) => {
      const bytes = await readLimited(response, MAX_JSON_BYTES);
      return { status: response.status, ok: response.ok, json: parseJson(bytes), text: bytes.toString("utf8"), headers: headersOf(response) };
    });
  }

  /** 期望二进制音频的接口。非 2xx 时正文通常是 JSON 错误体，读出来放进 HttpError。 */
  async function binary(url, init, max = MAX_AUDIO_BYTES) {
    return transfer(url, { ...init, method: init.method ?? "POST" }, async (response) => {
      if (!response.ok) {
        const raw = await readLimited(response, MAX_ERROR_BYTES);
        throw new HttpError(response.status, parseJson(raw) ?? raw.toString("utf8"));
      }
      const headers = headersOf(response);
      return { bytes: await readLimited(response, max), contentType: headers["content-type"] ?? "", headers };
    });
  }

  return { json, binary };
}
