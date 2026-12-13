// 发往数据源的 HTTP 请求：同一数据源排队限速，每个请求一个超时，响应体限长读取，可选内存缓存。
// 用到的都是行情页面背后的公开接口，不涉及任何密钥。
import { ToolError } from "./errors.mjs";

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_BYTES = 12 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 80;

class Retryable extends Error {}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

export function createHttp({
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  gapMs = 80,
  retryDelayMs = 600,
  maxBytes = DEFAULT_MAX_BYTES,
} = {}) {
  const slots = new Map();
  const cache = new Map();

  // 同一主机的请求按先后排到间隔 gapMs 的时间片上，免得并发时把对方打限流。
  function reserve(url) {
    let host = "unknown";
    try {
      host = new URL(url).host;
    } catch {}
    const now = Date.now();
    const at = Math.max(now, slots.get(host) ?? 0);
    slots.set(host, at + gapMs);
    return at - now;
  }

  async function readLimited(response, limit) {
    if (Number(response.headers.get("content-length")) > limit) {
      await response.body?.cancel?.().catch(() => {});
      throw new ToolError("数据源响应过大，没有读取。");
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body ?? []) {
      total += chunk.length;
      if (total > limit) throw new ToolError("数据源响应过大，没有读取。");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function once(url, init, signal) {
    const wait = reserve(url);
    if (wait > 0) await sleep(wait, signal);
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), init.timeoutMs ?? timeoutMs);
    try {
      const response = await fetchImpl(url, { headers: init.headers, redirect: "follow", signal: controller.signal });
      if (response.status >= 500 || response.status === 429) {
        await response.body?.cancel?.().catch(() => {});
        throw new Retryable(`HTTP ${response.status}`);
      }
      const bytes = await readLimited(response, maxBytes);
      return { status: response.status, bytes, serverDate: response.headers.get("date") };
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error instanceof Retryable || error instanceof ToolError) throw error;
      // 断线、超时这类瞬时故障和上游 5xx 一样，值得再试一次。
      throw new Retryable(error?.name === "TimeoutError" ? "timeout" : String(error?.message ?? error?.name ?? "network error"));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }

  /** 取原始字节。ttlMs 大于 0 时在内存里缓存到过期，供行情类短缓存使用。 */
  async function get(url, { headers, signal, ttlMs = 0 } = {}) {
    const hit = cache.get(url);
    if (hit && hit.expires > Date.now()) return hit.value;
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const value = await once(url, { headers }, signal);
        if (ttlMs > 0) {
          cache.delete(url);
          cache.set(url, { value, expires: Date.now() + ttlMs });
          while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
        }
        return value;
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        // 响应过大是确定的结论，重试一次也还是过大
        if (error instanceof ToolError) throw error;
        lastError = error;
        if (attempt === 0) await sleep(retryDelayMs, signal);
      }
    }
    throw new ToolError(`连接数据源失败（${lastError?.message ?? "未知错误"}）`);
  }

  /** 取 JSON。上游返回空壳或网页时直接报错，不让后面拿着空值继续算。 */
  async function json(url, options = {}) {
    const response = await get(url, options);
    let parsed;
    try {
      parsed = JSON.parse(response.bytes.toString("utf8"));
    } catch {
      throw new ToolError(`数据源返回了无法解析的内容（HTTP ${response.status}），接口可能已变更。`);
    }
    return { ...response, json: parsed };
  }

  return { get, json, clearCache: () => cache.clear() };
}
