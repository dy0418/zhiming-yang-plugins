// 联网核验的共享逻辑：带节奏的 fetch + 本地缓存。零依赖。
// 站点对访问频率有限制，两次请求之间至少间隔 intervalMs；遇到网页而非数据时等待重试。
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const UA = "intelligent-driving-expert-plugin/0.1.0 (Cursor plugin; low-volume fact verification)";

export class Checker {
  constructor(name, { intervalMs = 1500, cacheTtlMs = 7 * 24 * 3600 * 1000, retries = [8000, 30000] } = {}) {
    this.name = name;
    this.cacheDir = join(tmpdir(), name + "-cache");
    this.cacheTtlMs = cacheTtlMs;
    this.intervalMs = intervalMs;
    this.retries = retries;
    this._last = 0;
  }

  sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async pace() {
    const now = Date.now();
    const wait = this._last + this.intervalMs - now;
    if (wait > 0) await this.sleep(wait);
    this._last = Date.now();
  }

  cached(key) {
    const file = join(this.cacheDir, key + ".json");
    if (!existsSync(file)) return null;
    try {
      if (Date.now() - statSync(file).mtimeMs > this.cacheTtlMs) return null;
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  }

  store(key, obj) {
    try {
      mkdirSync(this.cacheDir, { recursive: true });
      writeFileSync(join(this.cacheDir, key + ".json"), JSON.stringify(obj), "utf8");
    } catch {
      // 缓存写不进去不影响结果
    }
  }

  // GET 一个 URL，返回 {status, text}。失败按 retries 等待重试，用尽后抛错。
  async get(url, { timeout = 30000, headers = {} } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt <= this.retries.length; attempt++) {
      await this.pace();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const res = await fetch(url, {
          headers: { "user-agent": UA, accept: "*/*", ...headers },
          redirect: "follow",
          signal: controller.signal,
        });
        clearTimeout(timer);
        const text = await res.text();
        if (res.status === 403 || res.status === 429 || res.status >= 500) {
          lastErr = new Error("HTTP " + res.status);
          if (attempt < this.retries.length) {
            await this.sleep(this.retries[attempt]);
            continue;
          }
        }
        return { status: res.status, text, finalUrl: res.url };
      } catch (e) {
        clearTimeout(timer);
        lastErr = e;
        if (attempt < this.retries.length) {
          await this.sleep(this.retries[attempt]);
          continue;
        }
      }
    }
    throw new Error("请求失败（" + (lastErr && lastErr.message ? lastErr.message : "未知") + "，已重试 " + this.retries.length + " 次）");
  }
}

// 从 HTML 里剥出正文文本（去脚本样式标签、压缩空白）。
export function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*\n+/g, "\n");
}
