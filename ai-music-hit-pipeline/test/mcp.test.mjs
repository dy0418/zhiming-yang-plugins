// 自测：起一个按三家官方接口契约实现的本地假服务商，再用真实的 stdio MCP 协议驱动 server.mjs，
// 覆盖「工具调用 → HTTP 请求 → 音频落盘登记 → 任务轮询」整条链路和各家的错误翻译。运行：npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG, GOOD_BRIEF, GOOD_LYRICS, KEYS, LYRICS_SECTIONS, cli, createClient, makeAudio, startMockMusic, tempDir, testEnv, workspace } from "./helpers.mjs";
import { extractOutput } from "../mcp/lib/providers/google.mjs";
import { audioExtension, sniffExtension } from "../mcp/lib/providers/shared.mjs";
import { pollInterval } from "../mcp/lib/runtime.mjs";
import { serverText, serverToken, wellFormed } from "../mcp/lib/text.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const textOf = (response) => response.content[0].text;
const parse = (response) => JSON.parse(textOf(response));

let mock;
let ws;
let dataDir;
let client;
const extraClients = [];

before(async () => {
  mock = await startMockMusic();
  ws = await workspace();
  dataDir = await tempDir("ai-music-data-");
  if (FFMPEG) {
    const file = join(ws.dir, "tone.mp3");
    makeAudio(file, { seconds: 12 });
    mock.state.audio.mp3 = await readFile(file);
  }
  client = createClient(testEnv(ws.dir, dataDir, mock.origin), ws.dir);
  // 一个填好歌词和立项的项目，提示词由命令行生成，供 plan 模式使用
  assert.equal(cli(["init", "ai-music/song", "--title", "晚风吹过便利店"], ws.dir).code, 0);
  await writeFile(join(ws.dir, "ai-music", "song", "lyrics.md"), GOOD_LYRICS);
  await writeFile(join(ws.dir, "ai-music", "song", "brief.json"), JSON.stringify(GOOD_BRIEF));
  assert.equal(cli(["prompt-build", "ai-music/song"], ws.dir).code, 0);
});

after(async () => {
  for (const extra of extraClients) await extra.stop().catch(() => {});
  if (client) await client.stop();
  if (mock) await mock.close();
  for (const directory of [ws?.dir, dataDir]) if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
});

async function ok(name, args) {
  const response = await client.call(name, args);
  assert.notEqual(response.isError, true, textOf(response));
  return response;
}
async function fails(name, args) {
  const response = await client.call(name, args);
  assert.equal(response.isError, true, `期望报错，实际返回：${textOf(response)}`);
  return textOf(response);
}
const callsOf = (route) => mock.state.calls.filter((call) => call.route === route);
const lastCall = (route) => callsOf(route).at(-1);
const takeFile = (dir, id) => join(ws.dir, dir, "takes", id);
const injected = (route, status, body) => mock.state.fail.set(route, { status, body });
/** 另起一个环境不同的服务端（比如没配某家的密钥）。 */
async function anotherClient(overrides) {
  const extra = createClient(testEnv(ws.dir, dataDir, mock.origin, overrides), ws.dir);
  extraClients.push(extra);
  await extra.rpc("initialize", { protocolVersion: "2025-06-18" });
  return extra;
}

// ── 模块加载 ──

test("mcp: 所有模块都能加载（导入的导出名都对得上）", async () => {
  // node --check 只查语法；导入了不存在的导出要到运行时才报错，而那会让服务端根本起不来
  const root = new URL("../", import.meta.url);
  const modules = [
    "mcp/server.mjs",
    "mcp/lib/errors.mjs",
    "mcp/lib/http.mjs",
    "mcp/lib/fsx.mjs",
    "mcp/lib/text.mjs",
    "mcp/lib/runtime.mjs",
    "mcp/lib/tools.mjs",
    "mcp/lib/providers/index.mjs",
    "mcp/lib/providers/mureka.mjs",
    "mcp/lib/providers/google.mjs",
    "mcp/lib/providers/elevenlabs.mjs",
    "mcp/lib/providers/shared.mjs",
    "skills/ai-music-hit-pipeline/scripts/lib/state.mjs",
    "skills/ai-music-hit-pipeline/scripts/lib/audio.mjs",
    "skills/ai-music-hit-pipeline/scripts/lib/cuts.mjs",
    "skills/ai-music-hit-pipeline/scripts/lib/lyrics.mjs",
    "skills/ai-music-hit-pipeline/scripts/lib/brief.mjs",
    "skills/ai-music-hit-pipeline/scripts/lib/prompts.mjs",
    "skills/ai-music-hit-pipeline/scripts/lib/scoring.mjs",
    "skills/ai-music-hit-pipeline/scripts/lib/errors.mjs",
  ];
  for (const file of modules) await import(new URL(file, root));
  const { createRuntime } = await import(new URL("mcp/lib/runtime.mjs", root));
  const runtime = createRuntime({ env: { ZCODE_PROJECT_DIR: ws.dir }, workspace: ws.dir });
  assert.deepEqual(
    runtime.tools.list.map((tool) => tool.name),
    ["music_providers", "generate_music", "get_music_task", "probe_audio"],
  );
});

// ── 协议 ──

test("mcp: 握手、工具清单、协议错误", async () => {
  const init = await client.rpc("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.result.serverInfo.name, "ai-music-hit-pipeline");
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal((await client.rpc("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion, "2025-06-18");
  assert.equal((await client.rpc("ping", {})).result !== undefined, true);
  const list = await client.rpc("tools/list", {});
  assert.deepEqual(
    list.result.tools.map((tool) => tool.name).sort(),
    ["generate_music", "get_music_task", "music_providers", "probe_audio"],
  );
  for (const tool of list.result.tools) {
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(typeof tool.description, "string");
  }
  const unknown = await client.rpc("tools/call", { name: "no_such_tool", arguments: {} });
  assert.equal(unknown.error.code, -32602);
  const method = await client.rpc("no/such/method", {});
  assert.equal(method.error.code, -32601);
  client.write({ jsonrpc: "2.0", method: "tools/call", params: { name: "generate_music", arguments: {} } });
  await sleep(150);
  assert.equal(mock.state.calls.length, 0, "不带 id 的通知不应执行生成");
  client.notify("notifications/initialized", {});
  await sleep(50);
});

// ── 服务商清单 ──

test("music_providers: 配置状态、默认服务商、价格与水印说明", async () => {
  const info = parse(await ok("music_providers", {}));
  assert.equal(info.default_provider, "mureka");
  assert.deepEqual(
    info.providers.map((provider) => [provider.id, provider.configured, provider.async, provider.default_model]),
    [["mureka", true, true, "auto"], ["google", true, false, "lyria-3.5"], ["elevenlabs", true, false, "music_v1"]],
  );
  assert.equal(info.providers[0].watermark.includes("5 秒"), true);
  assert.equal(info.providers[0].commercial_use.includes("商业授权"), true);
  assert.equal(info.providers[1].pricing.includes("$0.08"), true);
  assert.equal(info.providers[2].pricing.includes("$0.15"), true);
  assert.equal(info.default_take_dir, "ai-music/_takes");

  const onlyGoogle = await anotherClient({ AI_MUSIC_MUREKA_API_KEY: "", AI_MUSIC_ELEVENLABS_API_KEY: "   " });
  const second = JSON.parse(textOf((await onlyGoogle.rpc("tools/call", { name: "music_providers", arguments: {} })).result));
  assert.equal(second.default_provider, "google");
  assert.deepEqual(second.providers.map((provider) => provider.configured), [false, true, false]);

  const chosen = await anotherClient({ AI_MUSIC_DEFAULT_PROVIDER: "elevenlabs" });
  assert.equal(JSON.parse(textOf((await chosen.rpc("tools/call", { name: "music_providers", arguments: {} })).result)).default_provider, "elevenlabs");
});

// ── Mureka：异步任务 ──

test("mureka: 提交后立即返回任务编号，查询两次后拿到结果并登记进项目", async () => {
  mock.state.murekaStatuses = ["running", "succeeded"];
  const submitted = parse(
    await ok("generate_music", {
      provider: "mureka",
      project_dir: "ai-music/song",
      lyrics: GOOD_LYRICS,
      prompt: "mandopop, warm, 88 bpm",
      model: "mureka-9.5",
      gender: "male",
      duration_seconds: 170.1,
      poll_seconds: 0,
    }),
  );
  assert.equal(submitted.status, "pending");
  assert.equal(submitted.provider, "mureka");
  assert.equal(submitted.model, "mureka-9.5");
  assert.ok(submitted.notes.some((note) => note.includes("不要重复提交")));
  const taskId = submitted.task_id;
  assert.equal(/^[A-Za-z0-9_-]{1,64}$/.test(taskId), true);

  const sent = lastCall("POST /mureka/v1/song/generate");
  assert.equal(sent.auth, `Bearer ${KEYS.mureka}`);
  assert.equal(sent.body.n, 1);
  assert.equal(sent.body.model, "mureka-9.5");
  assert.equal(sent.body.gender, "male");
  assert.equal(sent.body.duration, 170);
  // 直接传参时只去掉行尾的韵脚注释和空行，段落标签保持用户写的样子
  assert.equal(sent.body.lyrics.includes("#"), false);
  assert.equal(sent.body.lyrics.startsWith("[Intro]\n[Verse 1]\n晚风吹过便利店\n关东煮还冒着烟\n"), true);

  const waiting = parse(await ok("get_music_task", { task_id: taskId, poll_seconds: 0 }));
  assert.equal(waiting.status, "pending");
  assert.equal(waiting.raw_status, "running");
  assert.equal(callsOf(`GET /mureka/v1/song/query/${taskId}`).length, 1);

  const done = parse(await ok("get_music_task", { task_id: taskId, poll_seconds: 0 }));
  assert.equal(done.status, "completed");
  assert.equal(done.take_id, "t001");
  assert.equal(done.duration_ms, 186000);
  assert.equal(done.lyrics_sections, 4);
  assert.equal(done.hook_text, "别怕天黑我陪你走");
  assert.equal(existsSync(takeFile("ai-music/song", "t001.mp3")), true);
  assert.equal(existsSync(done.take_json), true);
  assert.equal(done.ai_label.includes("水印"), true);
  assert.equal(done.notes.some((note) => note.includes("声明 AI 生成")), true);
  const record = JSON.parse(await readFile(done.take_json, "utf8"));
  assert.equal(record.provider, "mureka");
  assert.equal(record.model, "mureka-9.5");
  assert.equal(record.task_id, taskId);
  assert.equal(record.lyrics_sections.length, 4);
  assert.deepEqual(record.lyrics_sections[2].lines[0], { start: 56000, end: 62000, text: "别怕天黑我陪你走" });
  assert.equal(record.choice_id, "song-1");
  assert.equal(record.prompt, "mandopop, warm, 88 bpm");
  // 下载音频时不带 API Key：音频地址不是服务商的接口地址
  const download = lastCall("GET /audio/song.mp3");
  assert.equal(download.auth, null);
  const remembered = JSON.parse(await readFile(join(dataDir, "tasks.json"), "utf8"));
  assert.equal(remembered[taskId].model, "mureka-9.5");
});

test("mureka: 一次调用内等到结果；任务失败时说明原因", async () => {
  const result = parse(
    await ok("generate_music", {
      provider: "mureka",
      project_dir: "ai-music/song",
      lyrics: GOOD_LYRICS,
      prompt: "mandopop",
      poll_seconds: 30,
    }),
  );
  assert.equal(result.status, "completed");
  assert.equal(result.take_id, "t002");
  assert.equal(callsOf("GET /mureka/v1/song/query/" + result.task_id).length, 2);
  assert.equal(result.notes.length > 0, true);

  mock.state.murekaStatuses = ["failed"];
  mock.state.murekaFailReason = "lyrics blocked by safety review";
  const failed = await fails("generate_music", { provider: "mureka", lyrics: GOOD_LYRICS, prompt: "mandopop", poll_seconds: 30 });
  assert.equal(failed.includes("没有成功") && failed.includes("safety review"), true);
  const failedTask = await fails("get_music_task", { task_id: "999", poll_seconds: 0 });
  assert.equal(failedTask.includes("HTTP 404"), true);
  // 超时和被取消也算失败，不能当成还在生成
  for (const status of ["timeouted", "cancelled"]) {
    mock.state.murekaStatuses = [status];
    assert.ok((await fails("generate_music", { provider: "mureka", lyrics: GOOD_LYRICS, prompt: "pop", poll_seconds: 30 })).includes("没有成功"));
  }
  mock.state.murekaStatuses = ["running", "succeeded"];
});

test("mureka: plan 模式用的是 prompt-build 的请求体；纯音乐走另一个接口", async () => {
  const plan = JSON.parse(await readFile(join(ws.dir, "ai-music", "song", "prompts.json"), "utf8"));
  const submitted = parse(await ok("generate_music", { provider: "mureka", plan: "ai-music/song/prompts.json", poll_seconds: 0 }));
  const sent = lastCall("POST /mureka/v1/song/generate").body;
  assert.equal(sent.model, "mureka-9.5");
  assert.equal(sent.lyrics, plan.providers.mureka.body.lyrics);
  assert.equal(sent.prompt, plan.providers.mureka.body.prompt);
  assert.equal(sent.duration, 170);
  // 没给 project_dir：结果存进 plan 所在的项目，而不是默认的 _takes
  assert.equal(submitted.project_dir.endsWith(join("ai-music", "song")), true);
  assert.equal(existsSync(join(ws.dir, "ai-music", "song", "takes")), true);

  await writeFile(join(ws.dir, "ai-music", "song", "brief.json"), JSON.stringify({ ...GOOD_BRIEF, instrumental: true }));
  assert.equal(cli(["prompt-build", "ai-music/song"], ws.dir).code, 0);
  const instrumental = parse(await ok("generate_music", { provider: "mureka", plan: "ai-music/song/prompts.json", poll_seconds: 30 }));
  assert.equal(instrumental.status, "completed");
  assert.equal(callsOf("POST /mureka/v1/instrumental/generate").length, 1);
  assert.equal("lyrics" in callsOf("POST /mureka/v1/instrumental/generate")[0].body, false);
  assert.equal(instrumental.lyrics_sections, 0);
  await writeFile(join(ws.dir, "ai-music", "song", "brief.json"), JSON.stringify(GOOD_BRIEF));
  assert.equal(cli(["prompt-build", "ai-music/song"], ws.dir).code, 0);
});

test("mureka: 本地拦住会被接口打回的写法", async () => {
  const before = callsOf("POST /mureka/v1/song/generate").length;
  assert.ok((await fails("generate_music", { provider: "mureka", prompt: "pop" })).includes("必须给歌词"));
  assert.ok((await fails("generate_music", { provider: "mureka", lyrics: "字".repeat(5001) })).includes("超过 Mureka 上限"));
  assert.ok((await fails("generate_music", { provider: "mureka", lyrics: GOOD_LYRICS, model: "mureka-99" })).includes("model 只能是"));
  assert.ok((await fails("generate_music", { provider: "mureka", lyrics: GOOD_LYRICS, gender: "童声" })).includes("gender"));
  assert.ok((await fails("generate_music", { provider: "mureka", lyrics: GOOD_LYRICS, prompt: "风".repeat(1025) })).includes("超过 Mureka 上限"));
  assert.ok((await fails("generate_music", { provider: "mureka", instrumental: true })).includes("纯音乐需要风格提示词"));
  assert.equal(callsOf("POST /mureka/v1/song/generate").length, before, "校验没过就不该发请求");

  const auto = parse(
    await ok("generate_music", {
      provider: "mureka",
      lyrics: GOOD_LYRICS,
      prompt: "pop",
      model: "auto",
      duration_seconds: 170,
      poll_seconds: 0,
    }),
  );
  const sent = lastCall("POST /mureka/v1/song/generate").body;
  assert.equal("duration" in sent, false);
  assert.ok(auto.notes.some((note) => note.includes("没有发送 duration")));

  await writeFile(
    join(ws.dir, "plan-handmade.json"),
    JSON.stringify({ providers: { mureka: { body: { model: "mureka-9.5", lyrics: "[Chorus]\n钩子句\n", n: 3, vocal_id: "v-1", duration: 170, reference_id: "r-1" } } } }),
  );
  const handmade = parse(await ok("generate_music", { provider: "mureka", plan: "plan-handmade.json", poll_seconds: 0 }));
  const body = lastCall("POST /mureka/v1/song/generate").body;
  assert.equal(body.n, 1);
  assert.equal("vocal_id" in body && "reference_id" in body, false);
  assert.equal(body.duration, 170);
  assert.ok(handmade.notes.some((note) => note.includes("n 已改成 1")));
  assert.ok(handmade.notes.some((note) => note.includes("vocal_id")));
});

test("mureka: 服务商的错误码翻译成原因和下一步", async () => {
  const args = { provider: "mureka", lyrics: GOOD_LYRICS, prompt: "pop", poll_seconds: 0 };
  injected("POST /mureka/v1/song/generate", 401, { error: { message: "Invalid Authentication" }, trace_id: "tr-1" });
  const auth = await fails("generate_music", args);
  assert.equal(auth.includes("鉴权失败") && auth.includes("tr-1"), true);
  injected("POST /mureka/v1/song/generate", 403, { error: { message: "Forbidden" } });
  assert.ok((await fails("generate_music", args)).includes("地区不支持"));
  injected("POST /mureka/v1/song/generate", 429, { error: { message: "You exceeded your current quota, please check your billing details" } });
  assert.ok((await fails("generate_music", args)).includes("余额"));
  injected("POST /mureka/v1/song/generate", 429, { error: { message: "Rate limit reached for requests" } });
  assert.ok((await fails("generate_music", args)).includes("限流"));
  injected("POST /mureka/v1/song/generate", 451, { error: { message: "content blocked" } });
  assert.ok((await fails("generate_music", args)).includes("内容审核"));
  injected("POST /mureka/v1/song/generate", 503, { error: { message: "overloaded" } });
  assert.ok((await fails("generate_music", args)).includes("繁忙"));
  injected("POST /mureka/v1/song/generate", 400, { error: { message: "duration is only supported by mureka-9.5" } });
  const bad = await fails("generate_music", args);
  assert.ok(bad.includes("参数不对") && bad.includes("mureka-9.5"));
  injected("POST /mureka/v1/song/generate", 418, { error: { message: "teapot" } });
  assert.ok((await fails("generate_music", args)).includes("HTTP 418"));
});

test("mureka: 没配密钥、路径越界、plan 文件不对时都报错", async () => {
  const noKey = await anotherClient({ AI_MUSIC_MUREKA_API_KEY: "" });
  const message = textOf((await noKey.rpc("tools/call", { name: "generate_music", arguments: { provider: "mureka", lyrics: GOOD_LYRICS } })).result);
  assert.equal(message.includes("没有配置 Mureka 的 API Key"), true);
  const wrongKey = await anotherClient({ AI_MUSIC_MUREKA_API_KEY: "wrong-key" });
  assert.ok(textOf((await wrongKey.rpc("tools/call", { name: "generate_music", arguments: { provider: "mureka", lyrics: GOOD_LYRICS, poll_seconds: 0 } })).result).includes("鉴权失败"));

  const outside = join(tmpdir(), "ai-music-outside");
  assert.ok((await fails("generate_music", { provider: "mureka", lyrics: GOOD_LYRICS, project_dir: outside, poll_seconds: 0 })).includes("必须在工作区内"));
  assert.ok((await fails("generate_music", { provider: "mureka", lyrics: GOOD_LYRICS, project_dir: "../../" + "up/".repeat(3), poll_seconds: 0 })).includes("工作区"));
  assert.ok((await fails("generate_music", { provider: "suno", lyrics: GOOD_LYRICS })).includes("未知服务商"));
  assert.ok((await fails("generate_music", { provider: "mureka", plan: "ai-music/no-plan.json" })).includes("读不到"));
  await writeFile(join(ws.dir, "plan-broken.json"), "{not json");
  assert.ok((await fails("generate_music", { provider: "mureka", plan: "plan-broken.json" })).includes("不是合法的 JSON"));
  await writeFile(join(ws.dir, "plan-empty.json"), JSON.stringify({ providers: {} }));
  assert.ok((await fails("generate_music", { provider: "mureka", plan: "plan-empty.json" })).includes("没有 mureka 的请求体"));
  assert.ok((await fails("generate_music", { provider: "mureka", plan: 42 })).includes("plan 应该是"));
  assert.ok((await fails("get_music_task", {})).includes("task_id"));
  assert.ok((await fails("get_music_task", { task_id: "../../etc" })).includes("任务编号"));
  assert.ok((await fails("get_music_task", { task_id: "1", provider: "google" })).includes("同步接口"));
  const noKeyTask = await anotherClient({ AI_MUSIC_MUREKA_API_KEY: "" });
  assert.ok(textOf((await noKeyTask.rpc("tools/call", { name: "get_music_task", arguments: { task_id: "1" } })).result).includes("没有配置 Mureka"));
});

test("mureka: 可以取第几条结果", async () => {
  const submitted = parse(await ok("generate_music", { provider: "mureka", lyrics: GOOD_LYRICS, prompt: "pop", poll_seconds: 0 }));
  const second = parse(await ok("get_music_task", { task_id: submitted.task_id, choice: 1, poll_seconds: 30 }));
  assert.equal(second.status, "completed");
  assert.equal(second.file.endsWith(".wav"), true);
  assert.equal(existsSync(second.file), true);
});

test("mureka: 音频地址重定向到别处时拒绝跟随，不把下载引到未知地址", async () => {
  mock.state.audioPath = "/redirect.mp3";
  const downloadsBefore = callsOf("GET /audio/song.mp3").length;
  const submitted = parse(await ok("generate_music", { provider: "mureka", lyrics: GOOD_LYRICS, prompt: "pop", poll_seconds: 0 }));
  const message = await fails("get_music_task", { task_id: submitted.task_id, poll_seconds: 30 });
  assert.ok(message.includes("重定向"), message);
  assert.equal(callsOf("GET /redirect.mp3").length, 1);
  assert.equal(callsOf("GET /audio/song.mp3").length, downloadsBefore, "不应该跟着重定向去下载");
  mock.state.audioPath = "/audio/song.mp3";
});

// ── Google Lyria、ElevenLabs：同步接口 ──

test("google: 请求头、请求体、按文件头判断格式、保存返回的文字", async () => {
  mock.state.googleText = "[Verse 1]\n晚风吹过便利店\n[Chorus]\n别怕天黑我陪你走";
  const result = parse(await ok("generate_music", { provider: "google", plan: "ai-music/song/prompts.json" }));
  const sent = lastCall("POST /google/v1beta/interactions");
  assert.equal(sent.googleKey, KEYS.google);
  assert.equal(sent.googleRevision, "2026-05-20");
  assert.equal(sent.body.model, "lyria-3.5");
  assert.equal(sent.body.input.startsWith("创作一首"), true);
  assert.equal("response_format" in sent.body, false);
  assert.equal(result.status, "completed");
  assert.equal(result.provider, "google");
  assert.equal(result.file.endsWith(".wav"), true, "假服务商返回的是 WAV");
  assert.equal(result.lyrics_sections, 0);
  assert.equal(result.lyrics_text.includes("别怕天黑我陪你走"), true);
  assert.ok(result.notes.some((note) => note.includes("没有可识别的段落时间戳")));
  assert.equal(result.cost_note.includes("$0.08"), true);
  const record = JSON.parse(await readFile(result.take_json, "utf8"));
  assert.equal(record.provider, "google");
  assert.equal(record.model, "lyria-3.5");
  assert.equal(record.lyrics_text.includes("便利店的灯替你留") === false, true);

  const direct = parse(
    await ok("generate_music", { provider: "google", prompt: "Create a dreamy indie pop song.", lyrics: "[Verse 1]\nWalking through the neon glow\n", model: "lyria-3-clip-preview", format: "wav", project_dir: "ai-music/song" }),
  );
  const body = lastCall("POST /google/v1beta/interactions").body;
  assert.equal(body.model, "lyria-3-clip-preview");
  assert.equal(body.input, "Create a dreamy indie pop song.\n\n[Verse 1]\nWalking through the neon glow");
  assert.deepEqual(body.response_format, { type: "audio" });
  assert.equal(direct.take_id.length > 0, true);
  assert.ok((await fails("generate_music", { provider: "google" })).includes("需要输入"));
  assert.ok((await fails("generate_music", { provider: "google", prompt: "x", model: "lyria-99" })).includes("model 只能是"));
});

test("google: 返回的文字是结构 JSON 时解析出带时间戳的段落", async () => {
  mock.state.googleText = JSON.stringify({
    sections: [
      { name: "verse", start_ms: 1000, end_ms: 9000, lines: [{ start: 1000, end: 4500, text: "晚风吹过便利店" }] },
      { name: "chorus", start_ms: 9000, end_ms: 20000, lines: [{ start: 9000, end: 14000, text: "别怕天黑我陪你走" }, { start: 15000, end: 19000, text: "便利店的灯替你留" }] },
    ],
  });
  const result = parse(await ok("generate_music", { provider: "google", prompt: "一首歌" }));
  assert.equal(result.lyrics_sections, 2);
  assert.equal(result.hook_text, null);
  const record = JSON.parse(await readFile(result.take_json, "utf8"));
  assert.deepEqual(
    record.lyrics_sections.map((section) => [section.type, section.start, section.end, section.lines.length]),
    [["verse", 1000, 9000, 1], ["chorus", 9000, 20000, 2]],
  );
  // 包在代码块里的 JSON 也认
  mock.state.googleText = "结构如下：\n```json\n" + JSON.stringify([{ section: "chorus", start: 0, end: 5000, lines: [] }]) + "\n```";
  const fenced = parse(await ok("generate_music", { provider: "google", prompt: "一首歌" }));
  assert.equal(fenced.lyrics_sections, 1);
  mock.state.googleText = "[Verse 1]\n晚风吹过便利店";
});

test("google: 错误翻译", async () => {
  const args = { provider: "google", prompt: "a song" };
  injected("POST /google/v1beta/interactions", 429, { error: { code: 429, message: "Resource has been exhausted", status: "RESOURCE_EXHAUSTED" } });
  assert.ok((await fails("generate_music", args)).includes("额度"));
  injected("POST /google/v1beta/interactions", 403, { error: { code: 403, message: "denied", status: "PERMISSION_DENIED" } });
  assert.ok((await fails("generate_music", args)).includes("没有权限"));
  injected("POST /google/v1beta/interactions", 400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } });
  const invalid = await fails("generate_music", args);
  assert.ok(invalid.includes("API Key 无效") || invalid.includes("参数不对"));
  injected("POST /google/v1beta/interactions", 404, { error: { code: 404, message: "models/lyria-x is not found", status: "NOT_FOUND" } });
  assert.ok((await fails("generate_music", args)).includes("找不到模型"));
  injected("POST /google/v1beta/interactions", 500, { error: { message: "boom" } });
  assert.ok((await fails("generate_music", args)).includes("HTTP 500"));
  const noKey = await anotherClient({ AI_MUSIC_GOOGLE_API_KEY: "" });
  assert.ok(textOf((await noKey.rpc("tools/call", { name: "generate_music", arguments: { provider: "google", prompt: "x" } })).result).includes("没有配置 Google Lyria"));
  const wrongKey = await anotherClient({ AI_MUSIC_GOOGLE_API_KEY: "nope" });
  assert.ok(textOf((await wrongKey.rpc("tools/call", { name: "generate_music", arguments: { provider: "google", prompt: "x" } })).result).includes("API Key"));
});

test("elevenlabs: plan 模式（v1 的 sections 和 v2 的 chunks）与直接传参", async () => {
  const v1 = parse(await ok("generate_music", { provider: "elevenlabs", plan: "ai-music/song/prompts.json" }));
  const sent = lastCall("POST /elevenlabs/v1/music");
  assert.equal(sent.elevenKey, KEYS.elevenlabs);
  assert.equal(sent.body.model_id, "music_v1");
  assert.equal(sent.body.composition_plan.sections.length, 9);
  assert.equal("chunks" in sent.body.composition_plan, false);
  assert.equal(v1.status, "completed");
  assert.equal(v1.file.endsWith(".mp3"), true);
  assert.equal(v1.model, "music_v1");
  assert.equal(v1.lyrics_sections, 0);
  assert.equal(JSON.parse(await readFile(v1.take_json, "utf8")).request_id, "req-11");

  await writeFile(join(ws.dir, "ai-music", "song", "brief.json"), JSON.stringify({ ...GOOD_BRIEF, providers: { elevenlabs: { model: "music_v2_5" } } }));
  assert.equal(cli(["prompt-build", "ai-music/song"], ws.dir).code, 0);
  const v2 = parse(await ok("generate_music", { provider: "elevenlabs", plan: "ai-music/song/prompts.json" }));
  const chunks = lastCall("POST /elevenlabs/v1/music").body.composition_plan.chunks;
  assert.equal(chunks.length, 9);
  assert.equal(v2.model, "music_v2_5");
  await writeFile(join(ws.dir, "ai-music", "song", "brief.json"), JSON.stringify(GOOD_BRIEF));
  assert.equal(cli(["prompt-build", "ai-music/song"], ws.dir).code, 0);

  const prompt = parse(await ok("generate_music", { provider: "elevenlabs", prompt: "A bright summer love song", instrumental: true, duration_seconds: 125.4 }));
  const body = lastCall("POST /elevenlabs/v1/music").body;
  assert.deepEqual(body, { model_id: "music_v1", prompt: "A bright summer love song", force_instrumental: true, music_length_ms: 125400 });
  assert.equal(prompt.status, "completed");

  const plan = { positive_global_styles: ["pop"], negative_global_styles: [], sections: [{ section_name: "Chorus", positive_local_styles: [], negative_local_styles: [], duration_ms: 4000, lines: ["别怕天黑我陪你走"] }] };
  const own = parse(await ok("generate_music", { provider: "elevenlabs", composition_plan: plan }));
  const sentPlan = lastCall("POST /elevenlabs/v1/music").body;
  assert.deepEqual(sentPlan, { model_id: "music_v1", composition_plan: plan });
  assert.equal(own.notes.length, 0);
});

test("elevenlabs: 校验错误说清楚是哪里不对", async () => {
  const before = callsOf("POST /elevenlabs/v1/music").length;
  const section = (extra) => ({ section_name: "Chorus", positive_local_styles: [], negative_local_styles: [], duration_ms: 4000, lines: ["一行"], ...extra });
  const plan = (sections) => ({ composition_plan: { positive_global_styles: [], negative_global_styles: [], sections }, provider: "elevenlabs" });
  assert.ok((await fails("generate_music", { provider: "elevenlabs" })).includes("要么给 prompt"));
  assert.ok((await fails("generate_music", { provider: "elevenlabs", prompt: "x", composition_plan: { sections: [section({})] } })).includes("只能给一个"));
  assert.ok((await fails("generate_music", plan([section({ lines: Array.from({ length: 31 }, () => "行") })]))).includes("超过每段 30 行"));
  assert.ok((await fails("generate_music", plan([section({ lines: ["字".repeat(201)] })]))).includes("超过 200 字符"));
  assert.ok((await fails("generate_music", plan([section({ duration_ms: 2000 })]))).includes("duration_ms"));
  assert.ok((await fails("generate_music", plan([section({ duration_ms: 120001 })]))).includes("duration_ms"));
  assert.ok((await fails("generate_music", plan([section({ duration_ms: 4000.5 })]))).includes("整数"));
  assert.ok((await fails("generate_music", plan([section({ section_name: "" })]))).includes("section_name"));
  assert.ok((await fails("generate_music", plan([section({ positive_local_styles: "pop" })]))).includes("字符串数组"));
  assert.ok((await fails("generate_music", plan([]))).includes("至少一个 section"));
  assert.ok((await fails("generate_music", { provider: "elevenlabs", model: "music_v2", composition_plan: { sections: [section({})] } })).includes("music_v2 / music_v2_5 要用"));
  assert.ok((await fails("generate_music", { provider: "elevenlabs", model: "music_v2", composition_plan: { chunks: [{ text: "", duration_ms: 4000 }] } })).includes("需要文字 text"));
  assert.ok((await fails("generate_music", { provider: "elevenlabs", model: "music_v2", composition_plan: { chunks: [{ text: "一行\n二行", duration_ms: 500 }] } })).includes("duration_ms"));
  assert.ok((await fails("generate_music", { provider: "elevenlabs", model: "music_v2", composition_plan: { chunks: [{ text: Array.from({ length: 31 }, (_, i) => `第${i}行`).join("\n"), duration_ms: 4000 }] } })).includes("超过每段 30 行"));
  assert.ok((await fails("generate_music", { provider: "elevenlabs", prompt: "x", duration_seconds: 1 })).includes("3000–600000"));
  assert.ok((await fails("generate_music", { provider: "elevenlabs", prompt: "x", model: "music_v9" })).includes("model_id"));
  assert.equal(callsOf("POST /elevenlabs/v1/music").length, before, "校验没过就不该发请求");
  // 段长的边界：2999 毫秒不行，3000 和 120000 可以，120001 不行
  assert.ok((await fails("generate_music", plan([section({ duration_ms: 2999 })]))).includes("duration_ms"));
  await ok("generate_music", plan([section({ duration_ms: 3000 })]));
  await ok("generate_music", plan([section({ duration_ms: 120000 })]));
  await ok("generate_music", plan([section({ lines: Array.from({ length: 30 }, () => "行") })]));
  await ok("generate_music", plan([section({ lines: ["字".repeat(200)] })]));
  // 纯音乐时长的边界：3 秒和 600 秒可以，600.001 秒不行
  await ok("generate_music", { provider: "elevenlabs", prompt: "x", duration_seconds: 3 });
  await ok("generate_music", { provider: "elevenlabs", prompt: "x", duration_seconds: 600 });
  assert.ok((await fails("generate_music", { provider: "elevenlabs", prompt: "x", duration_seconds: 600.001 })).includes("3000–600000"));

  injected("POST /elevenlabs/v1/music", 422, { detail: [{ loc: ["body", "composition_plan"], msg: "Input should be a valid dictionary", type: "model_type" }] });
  assert.ok((await fails("generate_music", { provider: "elevenlabs", prompt: "x" })).includes("参数不对"));
  injected("POST /elevenlabs/v1/music", 401, { detail: { status: "invalid_api_key", message: "Invalid API key provided" } });
  assert.ok((await fails("generate_music", { provider: "elevenlabs", prompt: "x" })).includes("API Key 无效"));
  injected("POST /elevenlabs/v1/music", 402, { detail: { status: "quota_exceeded", message: "Quota exceeds, please ensure you have enough credits" } });
  assert.ok((await fails("generate_music", { provider: "elevenlabs", prompt: "x" })).includes("积分或余额不足"));
  injected("POST /elevenlabs/v1/music", 429, { detail: { status: "too_many_requests", message: "slow down" } });
  assert.ok((await fails("generate_music", { provider: "elevenlabs", prompt: "x" })).includes("并发超限"));
  const noKey = await anotherClient({ AI_MUSIC_ELEVENLABS_API_KEY: "" });
  assert.ok(textOf((await noKey.rpc("tools/call", { name: "generate_music", arguments: { provider: "elevenlabs", prompt: "x" } })).result).includes("没有配置 ElevenLabs Music"));
});

// ── 音频检测、取消、辅助函数 ──

test("probe_audio: 工作区内的音频、越界和不存在的文件", { skip: FFMPEG ? false : "本机没有 ffmpeg" }, async () => {
  const generated = parse(await ok("generate_music", { provider: "elevenlabs", prompt: "A short tune" }));
  const probe = parse(await ok("probe_audio", { file: generated.file }));
  assert.ok(Math.abs(probe.durationMs - 12000) < 300, `时长 ${probe.durationMs}`);
  assert.equal(probe.sampleRate, 44100);
  assert.equal(typeof probe.lufs, "number");
  assert.equal(typeof probe.truePeakDb, "number");
  assert.ok(Array.isArray(probe.notes) && probe.notes.length > 0);
  // 登记时已经量过时长，写在 take 的登记文件里
  assert.equal(JSON.parse(await readFile(generated.take_json, "utf8")).duration_ms !== null, true);
  assert.ok((await fails("probe_audio", {})).includes("音频路径"));
  assert.ok((await fails("probe_audio", { file: "ai-music/nope.mp3" })).includes("不存在"));
  assert.ok((await fails("probe_audio", { file: join(tmpdir(), "x.mp3") })).includes("工作区"));
});

test("取消在途的调用：不回结果，服务端继续可用", async () => {
  mock.state.murekaStatuses = ["running"];
  const running = client.start("tools/call", {
    name: "generate_music",
    arguments: { provider: "mureka", lyrics: GOOD_LYRICS, prompt: "pop", poll_seconds: 60 },
  });
  await sleep(600);
  client.notify("notifications/cancelled", { requestId: running.id });
  let answered = false;
  // 服务端退出时客户端会让所有没等到响应的请求报错：这里只关心有没有收到结果，报错本身忽略
  running.promise.then(
    () => {
      answered = true;
    },
    () => {},
  );
  await sleep(6500);
  assert.equal(answered, false, "取消后不应再回结果");
  assert.equal((await client.rpc("ping", {})).result !== undefined, true);
  mock.state.murekaStatuses = ["running", "succeeded"];
});

test("取消落在保存阶段（打断不了的那一段）：音频照常保存，但结果不再回给客户端", { skip: FFMPEG ? false : "本机没有 ffmpeg" }, async () => {
  mock.state.elevenDelayMs = 400;
  const jsonCount = async () => (await readdir(join(ws.dir, "ai-music", "_takes", "takes")).catch(() => [])).filter((name) => name.endsWith(".json")).length;
  const before = await jsonCount();
  const running = client.start("tools/call", { name: "generate_music", arguments: { provider: "elevenlabs", prompt: "A slow save" } });
  // 等假服务商把音频给完（400 毫秒）：这时工具正在量时长、写登记文件，是取消不了的那一段
  await sleep(440);
  client.notify("notifications/cancelled", { requestId: running.id });
  let answered = false;
  running.promise.then(
    () => {
      answered = true;
    },
    () => {},
  );
  // 保存做完的标志：登记文件多了一个。最多等 6 秒
  let saved = 0;
  for (let i = 0; i < 30 && saved !== before + 1; i += 1) {
    await sleep(200);
    saved = await jsonCount();
  }
  assert.equal(saved, before + 1, "取消不应该丢掉已经生成的音频");
  await sleep(400);
  assert.equal(answered, false, "取消之后才完成的结果不应该再回给客户端");
  assert.equal((await client.rpc("ping", {})).result !== undefined, true);
  mock.state.elevenDelayMs = 0;
});

test("辅助函数：文本折叠、音频格式判断、Lyria 响应解析", () => {
  assert.equal(serverText("  a\u200bb\u001f c  "), "a b c");
  assert.equal(serverText("“引号”"), '"引号"');
  assert.equal(serverText("x".repeat(400), 5), "xxxxx…");
  assert.equal(serverText({ a: 1 }), "");
  assert.equal(serverToken("task/../../etc\n"), "task_.._.._etc");
  assert.equal(wellFormed("a\uD800b"), "a\uFFFDb");

  assert.equal(sniffExtension(Buffer.from("ID3" + "\0".repeat(12))), ".mp3");
  assert.equal(sniffExtension(Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0xc0]), Buffer.alloc(12)])), ".mp3");
  assert.equal(sniffExtension(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE"), Buffer.alloc(4)])), ".wav");
  assert.equal(sniffExtension(Buffer.from("fLaC" + "\0".repeat(12))), ".flac");
  assert.equal(sniffExtension(Buffer.from("OggS" + "\0".repeat(12))), ".ogg");
  assert.equal(sniffExtension(Buffer.alloc(4)), null);
  assert.equal(audioExtension({ bytes: Buffer.alloc(20), contentType: "audio/mpeg" }), ".mp3");
  assert.equal(audioExtension({ bytes: Buffer.alloc(20), contentType: "audio/x-wav; charset=binary" }), ".wav");
  assert.equal(audioExtension({ bytes: Buffer.alloc(20), contentType: "application/octet-stream", mimeType: "audio/flac" }), ".flac");
  assert.equal(audioExtension({ bytes: Buffer.alloc(20), contentType: "text/html" }), null);
  // 文件头优先于响应头
  assert.equal(audioExtension({ bytes: Buffer.from("ID3" + "\0".repeat(12)), contentType: "audio/wav" }), ".mp3");

  const output = extractOutput({ steps: [{ type: "model_output", content: [{ type: "text", text: "词一" }, { type: "audio", data: "QUJD" }, { type: "text", text: "词二" }] }] });
  assert.deepEqual([output.audio.data, output.text], ["QUJD", "词一\n词二"]);
  assert.deepEqual(extractOutput({ steps: [{ type: "other", content: [{ type: "audio", data: "x" }] }] }), { audio: null, text: "" });
  assert.equal(extractOutput({ output_audio: { data: "YQ==" }, output_text: "词" }).audio.data, "YQ==");
  assert.deepEqual(extractOutput(null), { audio: null, text: "" });

  // 轮询间隔：默认 5 秒，环境变量只在 100 毫秒到 60 秒之间才采用
  assert.equal(pollInterval({}), 5000);
  assert.equal(pollInterval({ AI_MUSIC_POLL_INTERVAL_MS: "300" }), 300);
  assert.equal(pollInterval({ AI_MUSIC_POLL_INTERVAL_MS: "50" }), 5000);
  assert.equal(pollInterval({ AI_MUSIC_POLL_INTERVAL_MS: "999999" }), 5000);
  assert.equal(pollInterval({ AI_MUSIC_POLL_INTERVAL_MS: "很快" }), 5000);
  assert.equal(pollInterval({ AI_MUSIC_POLL_INTERVAL_MS: "${user_config.poll}" }), 5000);
});

test("服务端没有往 stdout 写协议以外的东西，也没有多余的响应", async () => {
  assert.deepEqual(client.problems.filter((problem) => problem.trim()), []);
  assert.deepEqual(client.stray, []);
});
