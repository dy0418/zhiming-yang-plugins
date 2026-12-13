import test from "node:test";
import assert from "node:assert/strict";
import { createHttp } from "../mcp/lib/http.mjs";

const ok = (body = { ok: true }) => new Response(JSON.stringify(body), { status: 200 });
const fast = { retryDelayMs: 1, gapMs: 0 };

test("请求层：网络错误与 5xx、429 各重试一次，仍失败时给出连接失败", async () => {
  let calls = 0;
  const flaky = createHttp({ ...fast, fetchImpl: async () => {
    calls += 1;
    if (calls === 1) throw new TypeError("ECONNRESET");
    return ok({ n: calls });
  } });
  assert.equal((await flaky.json("https://a.test/x")).json.n, 2);
  assert.equal(calls, 2);

  for (const status of [503, 429]) {
    calls = 0;
    const broken = createHttp({ ...fast, fetchImpl: async () => {
      calls += 1;
      return new Response("oops", { status });
    } });
    await assert.rejects(broken.json("https://a.test/x"), (error) => error instanceof Error && /连接数据源失败/.test(error.message) && error.message.includes(`HTTP ${status}`));
    assert.equal(calls, 2);
  }

  // 4xx 不重试，也不当作连接失败：正文不是 JSON 时按无法解析处理，由调用方说明
  calls = 0;
  const missing = createHttp({ ...fast, fetchImpl: async () => {
    calls += 1;
    return new Response("nope", { status: 404 });
  } });
  await assert.rejects(missing.json("https://a.test/x"), /无法解析的内容（HTTP 404）/);
  assert.equal(calls, 1);
  calls = 0;
  const empty = createHttp({ ...fast, fetchImpl: async () => {
    calls += 1;
    return ok(null);
  } });
  assert.equal((await empty.json("https://a.test/x")).json, null);
  assert.equal(calls, 1);
});

test("请求层：超时算一次失败，重试后成功", async () => {
  let calls = 0;
  const slow = createHttp({
    ...fast,
    timeoutMs: 15,
    // 第一次一直不返回，直到被超时信号中止
    fetchImpl: (url, init) =>
      new Promise((resolve, reject) => {
        calls += 1;
        if (calls === 1) init.signal.addEventListener("abort", () => reject(init.signal.reason));
        else resolve(ok());
      }),
  });
  assert.equal((await slow.json("https://a.test/x")).json.ok, true);
  assert.equal(calls, 2);
});

test("请求层：取消信号原样抛出，不再重试", async () => {
  let calls = 0;
  const hanging = createHttp({ ...fast, fetchImpl: (url, init) =>
    new Promise((resolve, reject) => {
      calls += 1;
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
    }),
  });
  const controller = new AbortController();
  const pending = hanging.json("https://a.test/x", { signal: controller.signal });
  controller.abort(new Error("host cancelled"));
  await assert.rejects(pending, /host cancelled/);
  assert.equal(calls, 1);
  // 取消之后再发请求同样立即失败
  await assert.rejects(hanging.json("https://a.test/x", { signal: controller.signal }), /host cancelled/);
});

test("请求层：响应超过上限时不读，也不重试", async () => {
  let calls = 0;
  const small = createHttp({ ...fast, maxBytes: 1000, fetchImpl: async () => {
    calls += 1;
    return new Response("x".repeat(5000));
  } });
  await assert.rejects(small.json("https://a.test/x"), /响应过大/);
  assert.equal(calls, 1);
  // 声明了长度就直接拒绝
  calls = 0;
  const declared = createHttp({ ...fast, maxBytes: 1000, fetchImpl: async () => {
    calls += 1;
    return new Response("x", { status: 200, headers: { "content-length": "5000" } });
  } });
  await assert.rejects(declared.get("https://a.test/x"), /响应过大/);
  assert.equal(calls, 1);
});

test("请求层：带缓存时间的请求在过期前不再发第二次", async () => {
  let calls = 0;
  const cached = createHttp({ ...fast, fetchImpl: async () => {
    calls += 1;
    return ok();
  } });
  const url = "https://a.test/x";
  await cached.json(url, { ttlMs: 60_000 });
  await cached.json(url, { ttlMs: 60_000 });
  assert.equal(calls, 1);
  // 缓存还有效时，没要求缓存的请求也直接用缓存
  await cached.json(url);
  assert.equal(calls, 1);
  await cached.json("https://a.test/y", { ttlMs: 60_000 });
  assert.equal(calls, 2);
  cached.clearCache();
  await cached.json(url, { ttlMs: 60_000 });
  assert.equal(calls, 3);
  // 原始字节与 JSON 共用同一份缓存
  assert.equal((await cached.get(url)).bytes.length, 11);
  assert.equal(calls, 3);
  // 过期之后重新请求
  cached.clearCache();
  await cached.json(url, { ttlMs: 5 });
  assert.equal(calls, 4);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await cached.json(url, { ttlMs: 60_000 });
  assert.equal(calls, 5);
  // 响应头里的时间也一并带回，取不到时是 null
  assert.ok("serverDate" in (await cached.json(url, { ttlMs: 60_000 })));
  assert.equal((await cached.json(url, { ttlMs: 60_000 })).serverDate, null);
  assert.equal(calls, 5);
});
