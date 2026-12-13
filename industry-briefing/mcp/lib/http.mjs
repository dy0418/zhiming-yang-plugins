// 发往各消息平台的 HTTP 请求：每次调用一个超时，宿主取消时立刻中止；
// 凭证只发往平台自己的接口地址或用户填的 Webhook，所以不跟随重定向；响应体限长读取。
import { Cancelled } from "./errors.mjs";

const DEFAULT_TIMEOUT_MS = 20_000;
// 各平台的应答都是几百字节的 JSON；超过 1 MiB 的只可能是网关的错误页，不读进内存。
const MAX_RESPONSE_BYTES = 1024 * 1024;

/**
 * 网络层失败。kind 决定这条消息算不算「可能已送达」：
 * connect（没连上、证书不对）确定没发出去；timeout / reset / redirect 则可能已经送达，不该盲目重发。
 */
export class NetworkError extends Error {
  constructor(kind, detail) {
    super(detail || kind);
    this.name = "NetworkError";
    this.kind = kind;
  }
}

// 连接阶段就失败的错误码：请求体根本没发出去。
const NOT_DELIVERED = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "EPROTO",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
]);

function classify(error) {
  const code = error?.cause?.code ?? error?.code;
  if (error?.name === "TimeoutError" || code === "UND_ERR_HEADERS_TIMEOUT" || code === "UND_ERR_BODY_TIMEOUT") {
    return new NetworkError("timeout", "请求超时");
  }
  if (NOT_DELIVERED.has(code)) return new NetworkError("connect", "无法连接到平台接口");
  return new NetworkError("reset", "连接中断");
}

async function readLimited(response) {
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.length;
    if (total > MAX_RESPONSE_BYTES) throw new NetworkError("reset", "响应体过大");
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

/**
 * 返回 { status, ok, json, text }。非 2xx 不在这里抛错：各平台的拒绝方式不同
 * （钉钉用 HTTP 200 包 errcode，飞书用 HTTP 400 包 code），由各通道适配器按自家口径解读。
 */
export function createHttp({ fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  async function request(url, init) {
    const { signal } = init;
    if (signal?.aborted) throw new Cancelled();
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
        if (signal?.aborted) throw new Cancelled();
        throw classify(error);
      }
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel?.().catch(() => {});
        throw new NetworkError("redirect", `平台返回了重定向（HTTP ${response.status}）`);
      }
      let bytes;
      try {
        bytes = await readLimited(response);
      } catch (error) {
        if (signal?.aborted) throw new Cancelled();
        throw classify(error);
      }
      return { status: response.status, ok: response.ok, json: parseJson(bytes), text: bytes.toString("utf8").slice(0, 2000) };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }

  return { request };
}
