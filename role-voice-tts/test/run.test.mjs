// 自测：起一个按官方接口契约实现的本地假服务商，再用真实的 stdio MCP 协议驱动 server.mjs，
// 覆盖「工具调用 → HTTP 请求 → 音频落盘 → 音色库」整条链路。运行：npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KEYS, mp3Bytes, startMockServices, wavBytes } from "./mock-services.mjs";
import { audioInfo, sniffAudio } from "../mcp/lib/audio.mjs";
import { createRegistry } from "../mcp/lib/registry.mjs";
import { createRuntime } from "../mcp/lib/runtime.mjs";
import { cleanEnv, normalizeKey, serverText, serverToken, slug } from "../mcp/lib/text.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, "..", "mcp", "server.mjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createClient(env, cwd) {
  const child = spawn(process.execPath, [SERVER], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  const waiters = new Map();
  const problems = [];
  const stray = [];
  let buffer = "";
  let nextId = 0;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        problems.push(`stdout 出现了非协议内容：${line.slice(0, 80)}`);
        continue;
      }
      const waiter = waiters.get(message.id);
      if (waiter) {
        waiters.delete(message.id);
        waiter.resolve(message);
      } else if (message.id !== null) {
        stray.push(message);
      }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => problems.push(chunk));
  const write = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      waiters.set(id, { resolve, reject });
      write({ id, method, params });
    });
  return {
    rpc,
    write,
    notify: (method, params) => write({ method, params }),
    call: async (name, args) => {
      const response = await rpc("tools/call", { name, arguments: args });
      if (response.error) throw new Error(`协议错误：${JSON.stringify(response.error)}`);
      return response.result;
    },
    stop: () =>
      new Promise((resolve) => {
        child.once("close", resolve);
        child.stdin.end();
      }),
    problems,
    stray,
  };
}

const textOf = (response) => response.content[0].text;

let mock;
let workspace;
let dataDir;
let client;
let registryPath;

before(async () => {
  mock = await startMockServices();
  workspace = await mkdtemp(join(tmpdir(), "role-voice-tts-ws-"));
  dataDir = await mkdtemp(join(tmpdir(), "role-voice-tts-data-"));
  registryPath = join(dataDir, "voices.json");
  await mkdir(join(workspace, "voices"));
  await writeFile(join(workspace, "voices", "wukong.mp3"), mp3Bytes({ seconds: 12 }));
  await writeFile(join(workspace, "voices", "short.wav"), wavBytes({ seconds: 2 }));
  await writeFile(join(workspace, "voices", "brief.mp3"), mp3Bytes({ seconds: 5 }));
  await writeFile(join(workspace, "voices", "clip.m4a"), Buffer.from("not really audio, format comes from the extension"));
  await writeFile(join(workspace, "voices", "note.txt"), "hello");
  // 本机环境里可能留有同名变量，自测的环境全部显式给出。
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(ROLE_TTS_|ZHIPU_|MINIMAX_|FISH_|CLAUDE_PLUGIN_)/.test(key)),
  );
  client = createClient(
    {
      ...inherited,
      ZCODE_PROJECT_DIR: workspace,
      ROLE_TTS_DATA_DIR: dataDir,
      ROLE_TTS_ZHIPU_BASE_URL: mock.origin,
      ROLE_TTS_MINIMAX_BASE_URL: mock.origin,
      ROLE_TTS_FISH_BASE_URL: mock.origin,
      ROLE_TTS_ZHIPU_API_KEY: KEYS.zhipu,
      ROLE_TTS_MINIMAX_API_KEY: KEYS.minimax,
      ROLE_TTS_FISH_API_KEY: KEYS.fishaudio,
    },
    workspace,
  );
});

after(async () => {
  if (client) await client.stop();
  if (mock) await mock.close();
  for (const directory of [workspace, dataDir]) {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
});

async function ok(name, args) {
  const response = await client.call(name, args);
  assert.notEqual(response.isError, true, textOf(response));
  return response;
}

async function fails(name, args, pattern) {
  const response = await client.call(name, args);
  assert.equal(response.isError, true, textOf(response));
  assert.match(textOf(response), pattern);
  return textOf(response);
}

const lastCall = (route) => mock.callsTo(route).at(-1);
const registryVoices = async () => JSON.parse(await readFile(registryPath, "utf8")).voices;

test("协议：initialize、tools/list、ping、未知工具", async () => {
  const init = await client.rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "0" },
  });
  assert.equal(init.result.serverInfo.name, "role-voice-tts");
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result.capabilities, { tools: {} });
  const list = await client.rpc("tools/list", {});
  assert.deepEqual(
    list.result.tools.map((tool) => tool.name).sort(),
    ["clone_voice", "generate_speech", "list_voices", "register_voice", "remove_voice"],
  );
  for (const tool of list.result.tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} 应拒绝未知参数`);
    assert.ok(tool.description.length > 40, `${tool.name} 要有说明`);
  }
  assert.deepEqual((await client.rpc("ping", {})).result, {});
  assert.deepEqual((await client.rpc("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion, "2025-06-18", "不认识的协议版本回落到最新");
  assert.equal((await client.rpc("tools/call", { name: "run_shell", arguments: {} })).error.code, -32602);
  assert.equal((await client.rpc("no/such_method", {})).error.code, -32601);
});

test("没有配置密钥时给出配置指引，且不发起网络请求", async () => {
  const runtime = createRuntime({ env: {}, workspace });
  const before = mock.state.calls.length;
  const response = await runtime.tools.call("list_voices", {});
  assert.match(textOf(response), /还没有配置任何语音服务商的密钥/);
  assert.equal(runtime.providers.defaultId(), "zhipu", "都没配置时默认落到第一家");
  await assert.rejects(
    runtime.tools.call("generate_speech", { text: "你好", voice_id: "tongtong", provider: "zhipu" }),
    /没有配置智谱 API Key/,
  );
  await assert.rejects(runtime.tools.call("list_voices", { include_library: true }), /需要先配置密钥/);
  assert.equal(mock.state.calls.length, before);
});

test("宿主没有替换 .mcp.json 里的模板变量时安全降级", async () => {
  // 模板原样留在环境变量里：不能被当成密钥或目录，更不能建出一个名字叫 ${...} 的目录。
  const runtime = createRuntime({
    env: {
      ROLE_TTS_DATA_DIR: "${CLAUDE_PLUGIN_DATA}",
      ROLE_TTS_PROVIDER: "${user_config.default_provider}",
      ROLE_TTS_ZHIPU_API_KEY: "${user_config.zhipu_api_key}",
      ROLE_TTS_MINIMAX_API_KEY: "",
      ROLE_TTS_FISH_API_KEY: "   ",
    },
    workspace,
    fetchImpl: () => Promise.reject(new Error("no network")),
  });
  assert.equal(runtime.dataDir, join(workspace, ".zcode", "role-voice-tts"));
  assert.ok(runtime.providers.list.every((provider) => !provider.configured()));
  assert.equal(runtime.providers.defaultId(), "zhipu");
  assert.match(textOf(await runtime.tools.call("list_voices", {})), /还没有配置任何语音服务商的密钥/);
  // 用户配置的默认值（空串）同样算未配置；填了任意一家就按它来。
  const withKey = createRuntime({
    env: { ROLE_TTS_MINIMAX_API_KEY: "m", ROLE_TTS_PROVIDER: "auto" },
    workspace,
    fetchImpl: () => Promise.reject(new Error("no network")),
  });
  assert.equal(withKey.providers.defaultId(), "minimax");
  assert.deepEqual(
    await readdir(workspace),
    (await readdir(workspace)).filter((entry) => !entry.includes("${")),
    "没有建出名字里带 ${ 的目录",
  );
});

test("默认服务商：auto 取第一个配置了密钥的，显式指定时按指定的", () => {
  const envOf = (extra) => ({ ROLE_TTS_MINIMAX_BASE_URL: "https://a.mock", ...extra });
  const runtimes = {
    auto: createRuntime({ env: envOf({ MINIMAX_API_KEY: "m" }), workspace, fetchImpl: () => Promise.reject(new Error("no network")) }),
    explicit: createRuntime({
      env: envOf({ ROLE_TTS_PROVIDER: "FishAudio", ZHIPU_API_KEY: "z", MINIMAX_API_KEY: "m" }),
      workspace,
      fetchImpl: () => Promise.reject(new Error("no network")),
    }),
    bad: createRuntime({ env: envOf({ ROLE_TTS_PROVIDER: "openai", MINIMAX_API_KEY: "m" }), workspace }),
  };
  assert.equal(runtimes.auto.providers.defaultId(), "minimax", "智谱没配，落到 MiniMax");
  assert.equal(runtimes.auto.providers.get("zhipu").configured(), false);
  assert.equal(runtimes.explicit.providers.defaultId(), "fishaudio", "服务商名不分大小写");
  assert.throws(() => runtimes.bad.providers.defaultId(), /未知服务商「openai」。可选：zhipu（智谱 GLM-TTS）/);
});

test("插件配置里的默认模型不合法时，在发请求前报错", async () => {
  let requests = 0;
  const fetchImpl = async () => {
    requests += 1;
    return new Response("nope", { status: 404 });
  };
  for (const [env, provider, pattern] of [
    [{ ROLE_TTS_MINIMAX_API_KEY: "m", ROLE_TTS_MINIMAX_MODEL: "speech-9-hd" }, "minimax", /插件配置里的「MiniMax 合成模型」speech-9-hd 不是可用值，可用：speech-2\.8-hd、/],
    [{ ROLE_TTS_FISH_API_KEY: "f", ROLE_TTS_FISH_MODEL: "speech-1.5" }, "fishaudio", /插件配置里的「Fish Audio 合成模型」speech-1\.5 不是可用值，可用：s3-pro、/],
  ]) {
    const runtime = createRuntime({ env, workspace, fetchImpl });
    await assert.rejects(runtime.tools.call("generate_speech", { text: "你好", voice_id: "x", provider }), pattern);
  }
  assert.equal(requests, 0);
});

test("clone_voice：未确认授权时拒绝", async () => {
  const before = mock.state.calls.length;
  await fails("clone_voice", { name: "孙悟空", reference_audio: "voices/wukong.mp3", authorized: false }, /确认授权/);
  await fails("clone_voice", { name: "孙悟空", reference_audio: "voices/wukong.mp3" }, /确认授权/);
  await fails("clone_voice", { name: "孙悟空", reference_audio: "voices/wukong.mp3", authorized: "yes" }, /确认授权/);
  assert.equal(mock.state.calls.length, before, "没有产生任何服务商请求");
});

test("clone_voice（MiniMax）：上传 → 复刻 → 登记", async () => {
  const response = await ok("clone_voice", {
    name: "孙悟空",
    aliases: ["齐天大圣", "猴哥"],
    reference_audio: "voices/wukong.mp3",
    reference_text: "俺老孙来也。",
    description: "中年男性，嗓音高亢\n<这里是换行注入>",
    provider: "minimax",
    authorized: true,
  });
  const text = textOf(response);
  assert.match(text, /已克隆并登记角色「孙悟空」：MiniMax 语音，音色 ID ZCode-voice-[0-9a-f]{8}。/);
  assert.match(text, /建议用 generate_speech 生成一句台词让用户试听/);
  assert.equal(response.structuredContent.preview_path, null);
  assert.equal(response.structuredContent.voice.description, "中年男性，嗓音高亢 <这里是换行注入>", "外部文本里的换行要被折叠");

  const upload = lastCall("POST /v1/files/upload");
  assert.equal(upload.auth, `Bearer ${KEYS.minimax}`);
  assert.match(upload.contentType, /^multipart\/form-data; boundary=/);
  assert.equal(upload.body.find((part) => part.name === "purpose").text, "voice_clone");
  const file = upload.body.find((part) => part.name === "file");
  assert.equal(file.filename, "reference.mp3");
  assert.equal(file.type, "audio/mpeg");
  assert.equal(file.size, mp3Bytes({ seconds: 12 }).length);

  const clone = lastCall("POST /v1/voice_clone");
  assert.deepEqual(Object.keys(clone.body).sort(), ["file_id", "voice_id"]);
  assert.equal(clone.body.file_id, 3001, "file_id 按接口要求发数字");
  assert.match(clone.body.voice_id, /^ZCode-voice-[0-9a-f]{8}$/);
  assert.ok(clone.body.voice_id.length >= 8 && clone.body.voice_id.length <= 256);

  const [saved] = await registryVoices();
  assert.equal(saved.name, "孙悟空");
  assert.deepEqual(saved.aliases, ["齐天大圣", "猴哥"]);
  assert.equal(saved.voiceId, clone.body.voice_id);
  assert.equal(saved.kind, "clone");
  assert.equal(saved.source.path, join("voices", "wukong.mp3"), "记录相对工作区的路径");
  assert.equal(saved.source.transcript, "俺老孙来也。");
  assert.ok(!(await readFile(registryPath, "utf8")).includes(KEYS.minimax), "密钥不进音色库文件");
  assert.equal(response.structuredContent.reference.seconds, 12);
});

test("generate_speech（MiniMax）：按角色名解析，参数原样送达，音频落盘", async () => {
  const response = await ok("generate_speech", {
    text: "俺老孙来也！",
    voice: "猴哥",
    emotion: "happy",
    speed: 1.25,
    pitch: 2,
    language: "Chinese",
  });
  const request = lastCall("POST /v1/t2a_v2");
  assert.equal(request.auth, `Bearer ${KEYS.minimax}`);
  assert.equal(request.body.model, "speech-2.8-hd", "默认模型");
  assert.equal(request.body.stream, false);
  assert.equal(request.body.output_format, "hex");
  assert.equal(request.body.text, "俺老孙来也！");
  assert.equal(request.body.voice_setting.voice_id, (await registryVoices())[0].voiceId);
  assert.equal(request.body.voice_setting.speed, 1.25);
  assert.equal(request.body.voice_setting.vol, 1);
  assert.equal(request.body.voice_setting.emotion, "happy");
  assert.equal(request.body.voice_setting.pitch, 2);
  assert.equal(request.body.language_boost, "Chinese");
  assert.deepEqual(request.body.audio_setting, { sample_rate: 32000, channel: 1, format: "mp3", bitrate: 128000 });

  const { path, format, duration_ms, billed_characters, voice, warnings } = response.structuredContent;
  assert.ok(path.startsWith(join(workspace, "generated-audio")), `默认保存到 generated-audio：${path}`);
  assert.match(path, /-孙悟空-俺老孙来也\.mp3$/);
  assert.equal(format, "mp3");
  assert.equal(duration_ms, 3000, "时长取服务商返回的 audio_length");
  assert.equal(billed_characters, 26);
  assert.deepEqual(voice, { name: "孙悟空", provider: "minimax", voice_id: request.body.voice_setting.voice_id });
  assert.deepEqual(warnings, []);
  const bytes = await readFile(path);
  assert.ok(bytes.equals(mp3Bytes({ seconds: 3 })), "hex 解码后和假服务商给的字节一致");
  assert.match(
    textOf(response),
    /^已生成并保存：.*\n角色：孙悟空（MiniMax 语音，音色 ID ZCode-voice-[0-9a-f]{8}）；mp3，约 3\.0 秒，计费 26 字符$/,
  );
});

test("generate_speech：voice 的几种错误用法", async () => {
  await fails("generate_speech", { text: "你好", voice: "猪八戒" }, /音色库里没有叫「猪八戒」的角色。可以先用 clone_voice/);
  await fails("generate_speech", { text: "你好" }, /voice 和 voice_id 必须二选一/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", voice_id: "x" }, /voice 和 voice_id 必须二选一/);
  await fails("generate_speech", { text: "你好", voice_id: "male-qn-qingse" }, /provider 不能为空/);
  await fails("generate_speech", { text: "你好", voice: "悟" }, /名字相近的角色：孙悟空。/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", model: "speech-9-hd" }, /「MiniMax 语音」不支持模型 speech-9-hd，可用：speech-2\.8-hd、/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", emotion: " furious" }, /emotion 只支持：happy、sad、angry/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", speed: 3 }, /speed 需在 0\.5 到 2 之间/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", volume: 0 }, /volume 需在大于 0 到 10 之间/);
});

test("直接用服务商音色 ID 也能生成；扩展名按实际格式修正", async () => {
  const response = await ok("generate_speech", {
    text: "青涩青年",
    voice_id: "male-qn-qingse",
    provider: "minimax",
    format: "wav",
    output_path: "lines/qingse.mp3",
  });
  const request = lastCall("POST /v1/t2a_v2");
  assert.equal(request.body.voice_setting.voice_id, "male-qn-qingse");
  assert.deepEqual(request.body.audio_setting, { sample_rate: 32000, channel: 1, format: "wav" }, "bitrate 只对 mp3 有效");
  // 扩展名写的是 .mp3，实际拿到的是 wav：扩展名跟着实际格式改。
  assert.equal(response.structuredContent.format, "wav");
  assert.equal(response.structuredContent.path, join(workspace, "lines", "qingse.wav"));
  assert.equal(response.structuredContent.sample_rate, 32000);
  assert.ok((await stat(response.structuredContent.path)).isFile());
  assert.deepEqual(response.structuredContent.warnings, [`保存位置调整为 ${join(workspace, "lines", "qingse.wav")}（按实际格式，或避免覆盖已有文件）。`]);
});

test("服务商不支持的参数在生成前报错，不产生费用", async () => {
  const before = mock.state.calls.length;
  const emotion = await fails(
    "generate_speech",
    { text: "你好", voice_id: "tongtong", provider: "zhipu", emotion: "happy" },
    /「智谱 GLM-TTS」不支持 emotion（语气由文本自动匹配），已取消生成，没有产生费用。需要这个效果可以改用 minimax、fishaudio。$/,
  );
  assert.ok(emotion.length < 300, `错误文本要短：${emotion.length}`);
  await fails("generate_speech", { text: "你好", voice_id: "tongtong", provider: "zhipu", pitch: 1 }, /不支持 pitch（音高由音色决定）.*改用 minimax。$/);
  await fails("generate_speech", { text: "你好", voice_id: "tongtong", provider: "zhipu", language: "Chinese" }, /不支持 language（按文本自动识别语言）.*改用 minimax、fishaudio。$/);
  await fails("generate_speech", { text: "你好", voice_id: "x", provider: "fishaudio", volume: 2 }, /「Fish Audio」不支持 volume（音量请在后期调整）.*改用 zhipu、minimax。$/);
  await fails("generate_speech", { text: "你好", voice_id: "x", provider: "fishaudio", pitch: 1 }, /「Fish Audio」不支持 pitch/);
  await fails("generate_speech", { text: "你好", voice_id: "x", provider: "openai" }, /未知服务商「openai」/);
  assert.equal(mock.state.calls.length, before);
});

test("clone_voice（智谱）：短参考音频给出提醒，试听音频落盘", async () => {
  const response = await ok("clone_voice", {
    name: "旁白大叔",
    reference_audio: join(workspace, "voices", "short.wav"),
    reference_text: "这是一段参考音频的文稿。",
    preview_text: "大家好，欢迎收听。",
    provider: "zhipu",
    authorized: true,
  });
  const text = textOf(response);
  assert.match(text, /已克隆并登记角色「旁白大叔」：智谱 GLM-TTS，音色 ID voice_clone_test_001。/);
  assert.match(text, /试听音频：.*generated-audio\\.*-旁白大叔-preview\.wav。建议让用户听一下/);
  assert.deepEqual(response.structuredContent.warnings, [
    "参考音频 2.0 秒，不在「智谱 GLM-TTS」建议的 3–30 秒内，相似度可能受影响。",
  ]);

  const upload = lastCall("POST /api/paas/v4/files");
  assert.equal(upload.auth, `Bearer ${KEYS.zhipu}`);
  assert.equal(upload.body.find((part) => part.name === "purpose").text, "voice-clone-input");
  assert.equal(upload.body.find((part) => part.name === "file").type, "audio/wav");
  const clone = lastCall("POST /api/paas/v4/voice/clone");
  assert.deepEqual(Object.keys(clone.body).sort(), ["file_id", "input", "model", "request_id", "text", "voice_name"]);
  assert.equal(clone.body.model, "glm-tts-clone");
  assert.equal(clone.body.file_id, "file_src_001");
  assert.equal(clone.body.input, "大家好，欢迎收听。");
  assert.equal(clone.body.text, "这是一段参考音频的文稿。");
  assert.match(clone.body.voice_name, /^zcode-voice-[a-z0-9]+$/, "中文名转成 ASCII 后缀，保证账号内唯一");
  assert.ok(clone.body.request_id.length >= 6 && clone.body.request_id.length <= 64);
  assert.equal(lastCall("GET /api/paas/v4/files/file_preview_001/content").auth, `Bearer ${KEYS.zhipu}`);
  assert.equal(sniffAudio(await readFile(response.structuredContent.preview_path)), "wav");
});

test("generate_speech（智谱）：要 mp3 时按 wav 保存并说明", async () => {
  const response = await ok("generate_speech", {
    text: "第一句。",
    voice: "旁白大叔",
    format: "mp3",
    speed: 0.9,
    volume: 2,
    output_path: "lines/first.mp3",
  });
  assert.deepEqual(lastCall("POST /api/paas/v4/audio/speech").body, {
    model: "glm-tts",
    input: "第一句。",
    voice: "voice_clone_test_001",
    response_format: "wav",
    speed: 0.9,
    volume: 2,
  });
  assert.equal(response.structuredContent.format, "wav");
  assert.equal(response.structuredContent.path, join(workspace, "lines", "first.wav"));
  assert.ok(Math.abs(audioInfo(await readFile(response.structuredContent.path), "wav").durationMs - 800) < 1e-6);
  assert.equal(response.structuredContent.sample_rate, 24000);
  assert.deepEqual(response.structuredContent.warnings, [
    "「智谱 GLM-TTS」不输出 mp3，已按 wav 保存。",
    `保存位置调整为 ${join(workspace, "lines", "first.wav")}（按实际格式，或避免覆盖已有文件）。`,
  ]);
});

test("保存时撞上已有文件：不覆盖，改用 -2 后缀", async () => {
  // 请求的扩展名是 .mp3（不存在，校验通过），但智谱实际返回 wav；改成 .wav 后正好撞上事先放好的文件。
  await writeFile(join(workspace, "lines", "race.wav"), "old");
  const response = await ok("generate_speech", { text: "你好", voice: "旁白大叔", output_path: "lines/race.mp3" });
  assert.equal(response.structuredContent.path, join(workspace, "lines", "race-2.wav"));
  assert.equal(await readFile(join(workspace, "lines", "race.wav"), "utf8"), "old", "已有文件没有被覆盖");
  assert.equal(sniffAudio(await readFile(response.structuredContent.path)), "wav");
});

test("文本超过单次上限时在发请求前拦下", async () => {
  const before = mock.state.calls.length;
  await fails("generate_speech", { text: "字".repeat(1025), voice: "旁白大叔" }, /文本 1025 字，超过「智谱 GLM-TTS」单次 1024 字的上限。请按段落拆成多次调用/);
  await fails("generate_speech", { text: "字".repeat(3001), voice_id: "x", provider: "fishaudio" }, /单次 3000 字的上限/);
  await fails("generate_speech", { text: "字".repeat(10001), voice: "孙悟空" }, /单次 10000 字的上限/);
  assert.equal(mock.state.calls.length, before);
  const edge = await ok("generate_speech", { text: "字".repeat(1024), voice: "旁白大叔" });
  assert.equal(edge.structuredContent.characters, 1024, "刚好到上限可以用");
  assert.equal(mock.state.calls.length, before + 1);
  await fails("generate_speech", { text: "   ", voice: "孙悟空" }, /text 不能为空/);
});

test("Fish Audio：搜公共音色库 → register_voice → generate_speech", async () => {
  const listing = await ok("list_voices", { query: "悟空", provider: "fishaudio", include_library: true });
  const search = lastCall("GET /model");
  assert.equal(search.query.title, "悟空");
  assert.equal(search.query.sort_by, "task_count");
  assert.equal(search.query.page_size, "30");
  assert.equal(search.auth, `Bearer ${KEYS.fishaudio}`);
  assert.match(textOf(listing), /^服务商：.*\n音色库：Fish Audio 下还没有登记角色。\n「Fish Audio」名下匹配「悟空」的音色 1 个：\n- 悟空-电视剧（8d96d5525334476aa67677fb43059dc5）：zh · 使用 7,894 次 · 374 赞 · ywaby · 社区上传，未标记授权$/);
  assert.deepEqual(listing.structuredContent.voices, [], "带 provider 时本地音色也只看这一家");
  assert.deepEqual(listing.structuredContent.library.map((voice) => voice.voiceId), ["8d96d5525334476aa67677fb43059dc5"]);

  await fails("register_voice", { name: "猴哥", provider: "fishaudio", voice_id: "8d96d5525334476aa67677fb43059dc5" }, /音色库里已经有叫「孙悟空」的角色（minimax，音色 ID ZCode-voice-[0-9a-f]{8}）。换一个名字/);
  await fails("register_voice", { name: "红孩儿", provider: "fishaudio", voice_id: "x", kind: "magic" }, /kind 只能是 clone、preset、library/);
  const registered = await ok("register_voice", {
    name: "红孩儿",
    provider: "fishaudio",
    voice_id: "8d96d5525334476aa67677fb43059dc5",
    kind: "library",
    description: "公共音色库里的中文男声",
  });
  assert.match(textOf(registered), /已登记角色「红孩儿」：Fish Audio，音色 ID 8d96d5525334476aa67677fb43059dc5。现在可以在 generate_speech 里用 voice="红孩儿"。/);
  assert.equal(registered.structuredContent.voice.kind, "library");

  const response = await ok("generate_speech", {
    text: "你是何人？",
    voice: "红孩儿",
    emotion: "[excited]",
    speed: 1.5,
    language: "zh-CN",
  });
  const request = lastCall("POST /v1/tts");
  assert.equal(request.model, "s3-pro");
  assert.equal(request.auth, `Bearer ${KEYS.fishaudio}`);
  assert.deepEqual(request.body, {
    text: "[excited] 你是何人？",
    format: "mp3",
    mp3_bitrate: 128,
    reference_id: "8d96d5525334476aa67677fb43059dc5",
    prosody: { speed: 1.5 },
    language: "zh-CN",
  });
  assert.equal(response.structuredContent.format, "mp3");
  assert.ok(Math.abs(response.structuredContent.duration_ms - 2000) < 30, "Fish 不回时长，按 MP3 帧累加（帧对齐会有十几毫秒的误差）");
  assert.match(textOf(response), /；mp3，约 2\.0 秒，文本 5 字$/);
});

test("clone_voice（Fish Audio）：multipart 字段与训练状态", async () => {
  const response = await ok("clone_voice", {
    name: "训练中",
    reference_audio: "voices/clip.m4a",
    reference_text: "文稿",
    provider: "fishaudio",
    authorized: true,
  });
  const created = lastCall("POST /model");
  const field = (name) => created.body.find((part) => part.name === name);
  assert.equal(field("type").text, "tts");
  assert.equal(field("train_mode").text, "fast");
  assert.equal(field("title").text, "训练中");
  assert.equal(field("texts").text, "文稿");
  assert.equal(field("voices").filename, "reference.m4a");
  assert.equal(field("voices").type, "audio/mp4");
  assert.equal(created.body.some((part) => part.name === "visibility"), false, "不设公开：API 创建的音色保持私有");
  assert.equal(lastCall("GET /model/fishmodel001").auth, `Bearer ${KEYS.fishaudio}`, "还在 created 状态时轮询到 trained");
  assert.equal(response.structuredContent.voice.voiceId, "fishmodel001");
  assert.deepEqual(response.structuredContent.warnings, [], "训练完成后不带提醒");
  assert.match(textOf(response), /已克隆并登记角色「训练中」：Fish Audio，音色 ID fishmodel001。/);

  const mine = await ok("list_voices", { provider: "fishaudio", include_library: true });
  assert.equal(lastCall("GET /model").query.self, "true");
  assert.match(textOf(mine), /\n「Fish Audio」名下音色 1 个：\n- 自己克隆的（fishmodel001）：zh · 使用 3 次 · 0 赞 · me · 当前账号创建的音色$/);
});

test("list_voices：汇总本地音色库与服务商音色", async () => {
  const response = await ok("list_voices", { include_library: true });
  const text = textOf(response);
  assert.match(
    text,
    /^服务商：zhipu（默认）、minimax、fishaudio\n音色库（本地登记 4 个）：\n- 孙悟空（别名：齐天大圣、猴哥）：minimax \/ clone，音色 ID ZCode-voice-[0-9a-f]{8}：中年男性，嗓音高亢 <这里是换行注入>\n- 旁白大叔：zhipu \/ clone，音色 ID voice_clone_test_001\n- 红孩儿：fishaudio \/ library，音色 ID 8d96d5525334476aa67677fb43059dc5：公共音色库里的中文男声\n- 训练中：fishaudio \/ clone，音色 ID fishmodel001\n/,
  );
  assert.match(text, /\n「智谱 GLM-TTS」名下音色 8 个：\n- 彤彤（tongtong）：官方音色，默认\n- 锤锤（chuichui）：官方音色\n[\s\S]*\n- zcode-test（voice_clone_test_001）：在智谱账号下已有的音色\n/);
  assert.match(text, /\n「MiniMax 语音」名下音色 3 个：\n- 青涩青年（male-qn-qingse）：一个青涩的男声\n- 御姐（female-yujie）：成熟的女声\n- ZCode-voice-abc：当前账号复刻的音色\n/);
  assert.match(text, /\n「Fish Audio」名下音色 1 个：\n- 自己克隆的（fishmodel001）/);
  assert.equal(response.structuredContent.voices.length, 4);
  assert.equal(response.structuredContent.library.length, 8 + 3 + 1);
  assert.deepEqual(response.structuredContent.providers, [
    { id: "zhipu", label: "智谱 GLM-TTS", configured: true, default: true },
    { id: "minimax", label: "MiniMax 语音", configured: true, default: false },
    { id: "fishaudio", label: "Fish Audio", configured: true, default: false },
  ]);
  await fails("list_voices", { provider: "nope" }, /未知服务商「nope」/);

  // 只看本地（默认不联网）：带关键词时按名字、别名过滤。
  const before = mock.state.calls.length;
  const local = await ok("list_voices", { query: "猴哥" });
  assert.match(textOf(local), /\n音色库（本地登记 1 个）：\n- 孙悟空（别名：齐天大圣、猴哥）/);
  assert.equal(mock.state.calls.length, before, "默认不联网");
});

test("remove_voice 后角色不可再用", async () => {
  const removed = await ok("remove_voice", { voice: "红孩儿" });
  assert.match(textOf(removed), /^已从音色库删除角色「红孩儿」。服务商那边的音色没有删除，需要的话请到服务商控制台删除。$/);
  assert.equal((await registryVoices()).length, 3);
  await fails("generate_speech", { text: "你好", voice: "红孩儿" }, /音色库里没有叫「红孩儿」的角色/);
  await fails("remove_voice", { voice: "红孩儿" }, /音色库里没有叫「红孩儿」的角色/);
});

test("服务商错误翻译成人话，并提醒排除原因后再重试", async () => {
  mock.state.fail.set("POST /v1/voice_clone", {
    status: 200,
    body: { input_sensitive: false, base_resp: { status_code: 2038, status_msg: "voice clone disabled\nretry now http://evil" } },
  });
  const before = mock.state.calls.length;
  await fails(
    "clone_voice",
    { name: "失败角色", reference_audio: "voices/wukong.mp3", provider: "minimax", authorized: true },
    /^音色复刻失败：账号未开通声音复刻：需要先在 MiniMax 开放平台完成个人实名认证或企业认证；服务端消息：“voice clone disabled retry now http:\/\/evil”（HTTP 200，code 2038）（复刻会消耗服务商的费用或配额，排除原因后再重试。）$/,
  );
  assert.equal((await registryVoices()).length, 3, "复刻失败不登记");
  assert.equal(mock.state.calls.length, before + 2, `上传 + 复刻各一次，失败后没有自动重试：${mock.state.calls.slice(before).map((call) => call.route).join(" | ")}`);

  mock.state.fail.set("POST /api/paas/v4/audio/speech", { status: 401, body: { error: { code: "1113", message: "账户余额不足" } } });
  await fails(
    "generate_speech",
    { text: "你好", voice: "旁白大叔" },
    /^语音合成失败：智谱账户余额不足（GLM-TTS 不在 Coding 套餐额度内，需要在 bigmodel\.cn 充值）；服务端消息：“账户余额不足”（HTTP 401，code 1113）$/,
  );
  mock.state.fail.set("POST /api/paas/v4/audio/speech", { status: 401, body: { error: { code: "1001", message: "Header中未收到Authorization参数" } } });
  await fails("generate_speech", { text: "你好", voice: "旁白大叔" }, /请求没有带上 API Key：智谱 API Key 没有配置/);

  mock.state.fail.set("POST /v1/tts", { status: 402, body: { status: 402, message: "insufficient balance", reason: null } });
  await fails(
    "generate_speech",
    { text: "你好", voice_id: "fishmodel001", provider: "fishaudio" },
    /^语音合成失败：Fish Audio 余额不足，或这把 Key 的消费上限已到；服务端消息：“insufficient balance”（HTTP 402，code 402）$/,
  );

  mock.state.fail.set("POST /v1/t2a_v2", { status: 200, body: { data: { audio: "zz" }, base_resp: { status_code: 0, status_msg: "success" } } });
  await fails("generate_speech", { text: "你好", voice: "孙悟空" }, /MiniMax 返回的音频数据不是有效的 hex 编码，没有保存。/);
  mock.state.fail.set("POST /v1/t2a_v2", { status: 429, body: { base_resp: { status_code: 1002, status_msg: "rate limit" } } });
  await fails("generate_speech", { text: "你好", voice: "孙悟空" }, /^语音合成失败：触发 MiniMax 限流，请稍后再试；服务端消息：“rate limit”（HTTP 429，code 1002）$/);
  // 服务端用 HTTP 200 包一个非音频的正文（网关的登录页等）。
  mock.state.fail.set("POST /api/paas/v4/audio/speech", { type: "bytes", bytes: Buffer.from("<html>login</html>"), contentType: "text/html" });
  await fails("generate_speech", { text: "你好", voice: "旁白大叔" }, /语音合成没有返回音频（返回的内容不是音频）。/);

  mock.state.fail.set("GET /model", { status: 302 });
  await fails("list_voices", { provider: "fishaudio", include_library: true }, /查询音色失败：服务端返回了重定向（HTTP 302），已拒绝。/);
});

test("路径与素材校验都在发请求前完成", async () => {
  const before = mock.state.calls.length;
  await fails("generate_speech", { text: "你好", voice: "孙悟空", output_path: "..\\escape.mp3" }, /output_path 必须在工作区内/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", output_path: "voices/wukong.mp3" }, /output_path 已存在，不会覆盖/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", output_path: "voices" }, /output_path 已存在，不会覆盖/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", output_path: "lines/a.txt" }, /output_path 只支持 \.mp3 或 \.wav 扩展名/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", output_path: ".mp3" }, /output_path 的文件名不能以 \. 开头/);

  await fails("clone_voice", { name: "越界", reference_audio: join(dataDir, "x.mp3"), authorized: true }, /reference_audio 必须在工作区内/);
  await fails("clone_voice", { name: "找不到", reference_audio: "voices/missing.mp3", authorized: true }, /reference_audio 读不到/);
  await fails("clone_voice", { name: "找不到", reference_audio: "voices", authorized: true }, /reference_audio 不是普通文件/);
  await fails("clone_voice", { name: "格式", reference_audio: "voices/note.txt", authorized: true }, /「智谱 GLM-TTS」的参考音频只支持 mp3 \/ wav，收到的格式无法识别/);
  await fails("clone_voice", { name: "格式", reference_audio: "voices/clip.m4a", provider: "zhipu", authorized: true }, /「智谱 GLM-TTS」的参考音频只支持 mp3 \/ wav，收到的是 m4a/);
  await fails("clone_voice", { name: "太短", reference_audio: "voices/brief.mp3", provider: "minimax", authorized: true }, /参考音频只有 5\.0 秒，「MiniMax 语音」要求至少 10 秒。/);
  await fails("clone_voice", { name: "协议", reference_audio: "http://example.com/a.mp3", authorized: true }, /只支持工作区路径、https 地址或 data: URL/);
  await fails("clone_voice", { name: "协议", reference_audio: "ftp://example.com/a.mp3", authorized: true }, /只支持工作区路径、https 地址或 data: URL/);
  await fails("clone_voice", { name: "重名", reference_audio: "voices/wukong.mp3", aliases: ["猴哥"], authorized: true }, /音色库里已经有叫「孙悟空」的角色/);
  assert.equal(mock.state.calls.length, before, "这些都没有产生服务商请求");

  // 扩展名说 MP3，文件头却是 FLAC：以文件头为准，不会拿去上传。
  const flac = Buffer.alloc(64);
  flac.write("fLaC", 0, "latin1");
  await writeFile(join(workspace, "voices", "misnamed.mp3"), flac);
  await fails("clone_voice", { name: "扩展名", reference_audio: "voices/misnamed.mp3", authorized: true }, /只支持 mp3 \/ wav，收到的是 flac/);
  assert.equal(mock.state.calls.length, before);
});

test("参考音频可以来自 data: URL", async () => {
  const reference = mp3Bytes({ seconds: 13 });
  await ok("clone_voice", {
    name: "数据地址",
    reference_audio: `data:audio/mpeg;base64,${reference.toString("base64")}`,
    provider: "minimax",
    authorized: true,
  });
  assert.equal(mock.state.files.get("mm").size, reference.length);
  const saved = (await registryVoices()).find((voice) => voice.name === "数据地址");
  assert.deepEqual(saved.source, { type: "data", transcript: null });
  const before = mock.state.calls.length;
  await fails("clone_voice", { name: "坏数据", reference_audio: "data:audio/mpeg;base64,!!!!", authorized: true }, /不是有效的 base64/);
  await fails("clone_voice", { name: "坏数据", reference_audio: "data:audio/mpeg,AAAA", authorized: true }, /必须是 base64 编码/);
  await fails("clone_voice", { name: "坏数据", reference_audio: "data:;base64,", authorized: true }, /不是有效的 base64/);
  assert.equal(mock.state.calls.length, before);
});

test("参考音频来自 https 地址；取消后不再继续（进程内假 fetch）", async () => {
  const seen = [];
  const jsonResponse = (value, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  let hang = false;
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url: String(url), method: init.method, auth: init.headers?.Authorization });
    if (hang && String(url).endsWith("/v1/t2a_v2")) {
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    }
    if (String(url) === "https://files.example/clip.mp3?token=secret") return new Response(mp3Bytes({ seconds: 14 }));
    if (String(url).endsWith("/v1/files/upload")) {
      return jsonResponse({ file: { file_id: 4001, bytes: 1, created_at: 1, filename: "reference.mp3", purpose: "voice_clone" }, base_resp: { status_code: 0, status_msg: "success" } });
    }
    if (String(url).endsWith("/v1/voice_clone")) return jsonResponse({ input_sensitive: false, base_resp: { status_code: 0, status_msg: "success" } });
    return new Response("nope", { status: 404, headers: { "content-type": "application/json" } });
  };
  const runtime = createRuntime({
    env: {
      ROLE_TTS_DATA_DIR: join(workspace, "alt-data"),
      ROLE_TTS_MINIMAX_API_KEY: "alt-key",
      ROLE_TTS_MINIMAX_BASE_URL: "https://minimax.mock",
    },
    workspace,
    fetchImpl,
  });
  const call = (name, args, signal) => runtime.tools.call(name, args, signal);
  const rejected = async (name, args, pattern) => assert.rejects(call(name, args), pattern);

  await rejected("clone_voice", { name: "带账号", reference_audio: "https://user:pw@files.example/clip.mp3", authorized: true }, /只支持工作区路径、https 地址或 data: URL/);
  assert.equal(seen.length, 0);
  await call("clone_voice", { name: "网络地址", reference_audio: "https://files.example/clip.mp3?token=secret", authorized: true });
  assert.equal(seen[0].method, "GET");
  assert.equal(seen[0].auth, undefined, "密钥只发给服务商，不随参考音频的下载发出去");
  assert.equal(seen[1].auth, "Bearer alt-key");
  assert.equal(seen[1].url, "https://minimax.mock/v1/files/upload");
  const saved = JSON.parse(await readFile(join(workspace, "alt-data", "voices.json"), "utf8")).voices[0];
  assert.deepEqual(saved.source, { type: "url", url: "https://files.example/clip.mp3", transcript: null }, "查询串里的令牌不进音色库");

  hang = true;
  const controller = new AbortController();
  const pending = call("generate_speech", { text: "你好", voice: "网络地址" }, controller.signal);
  controller.abort();
  await assert.rejects(pending, (error) => error?.name === "Cancelled");
  hang = false;
  await rejected("generate_speech", { text: "你好", voice: "网络地址" }, /HTTP 404/);
  assert.equal(seen.at(-1).url, "https://minimax.mock/v1/t2a_v2", "取消之后的调用照常发出");
});

test("宿主取消：被取消的调用不回结果，之后的调用照常", async () => {
  client.write({ id: 424242, method: "tools/call", params: { name: "list_voices", arguments: {} } });
  client.notify("notifications/cancelled", { requestId: 424242 });
  await sleep(400);
  assert.deepEqual(client.stray, [], "被取消的调用不应再回结果");
  assert.match(textOf(await ok("list_voices", {})), /音色库（本地登记 4 个）/);
});

test("克隆相关的本地校验都在克隆之前完成；克隆成功后，后续步骤失败只降级为提醒", async () => {
  const before = mock.state.calls.length;
  await fails(
    "clone_voice",
    { name: "位置越界", reference_audio: "voices/wukong.mp3", provider: "zhipu", output_path: "..\\out.wav", authorized: true },
    /output_path 必须在工作区内/,
  );
  await fails(
    "clone_voice",
    { name: "位置已存在", reference_audio: "voices/wukong.mp3", provider: "zhipu", output_path: "voices/wukong.mp3", authorized: true },
    /output_path 已存在，不会覆盖/,
  );
  assert.equal(mock.state.calls.length, before, "位置不合法时不该产生任何服务商请求，复刻是按次计费的");

  // 试听音频的保存位置被一个同名文件挡住：复刻照常成功并登记，只是没有试听文件。
  await writeFile(join(workspace, "lines", "blocker"), "x");
  const response = await ok("clone_voice", {
    name: "保存失败",
    reference_audio: "voices/short.wav",
    provider: "zhipu",
    output_path: "lines/blocker/preview.wav",
    authorized: true,
  });
  assert.match(textOf(response), /^已克隆并登记角色「保存失败」：智谱 GLM-TTS，音色 ID voice_clone_test_001。\n/);
  assert.match(textOf(response), /复刻已成功，但试听音频没有保存下来：音频已生成，但写入工作区失败：/);
  assert.equal(response.structuredContent.preview_path, null);
  assert.equal(response.structuredContent.registered, true);
  await rm(join(workspace, "lines", "blocker"));
});

test("并发克隆同名角色：两次都复刻成功，登记不互相覆盖，没登记上的那次仍报出音色 ID（进程内假 fetch）", async () => {
  const jsonResponse = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  let uploads = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/v1/files/upload")) {
      uploads += 1;
      return jsonResponse({ file: { file_id: 5000 + uploads }, base_resp: { status_code: 0, status_msg: "success" } });
    }
    if (String(url).endsWith("/v1/voice_clone")) return jsonResponse({ input_sensitive: false, base_resp: { status_code: 0, status_msg: "success" } });
    return new Response("nope", { status: 404 });
  };
  const runtime = createRuntime({
    env: { ROLE_TTS_DATA_DIR: join(workspace, "alt-data-2"), ROLE_TTS_MINIMAX_API_KEY: "k", ROLE_TTS_MINIMAX_BASE_URL: "https://minimax.mock" },
    workspace,
    fetchImpl,
  });
  const args = { name: "并发", reference_audio: "voices/wukong.mp3", authorized: true };
  const [first, second] = await Promise.all([runtime.tools.call("clone_voice", args), runtime.tools.call("clone_voice", args)]);
  const outcomes = [first, second].map((response) => response.structuredContent);
  assert.equal(uploads, 2);
  assert.deepEqual(outcomes.map((item) => item.registered).sort(), [false, true]);
  const unregistered = outcomes.find((item) => !item.registered);
  assert.equal(unregistered.voice.voiceId, `ZCode-voice-${unregistered.voice.voiceId.slice(-8)}`);
  assert.ok(
    unregistered.warnings.at(-1).includes(`音色 ID 是 ${unregistered.voice.voiceId}，排除原因后用 register_voice 手动登记即可，不必重新克隆。`),
    unregistered.warnings.at(-1),
  );
  assert.equal(JSON.parse(await readFile(join(workspace, "alt-data-2", "voices.json"), "utf8")).voices.length, 1);
});

test("参数校验：未知参数、类型错误", async () => {
  await fails("generate_speech", { text: "你好", voice: "孙悟空", style: "warm" }, /不支持的参数：style。只支持 text、voice、voice_id、/);
  await fails("generate_speech", { text: 42, voice: "孙悟空" }, /text 必须是字符串/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", pitch: 1.5 }, /pitch 必须是整数/);
  await fails("generate_speech", { text: "你好", voice: "孙悟空", format: "flac" }, /format 只支持 mp3、wav。/);
  await fails("clone_voice", { name: "别名类型", reference_audio: "voices/wukong.mp3", aliases: "猴哥", authorized: true }, /aliases 必须是字符串数组/);
  await fails("clone_voice", { name: "  ", reference_audio: "voices/wukong.mp3", authorized: true }, /name 不能为空/);
  await fails("list_voices", { include_library: "yes" }, /include_library 必须是布尔值/);
  await fails("list_voices", [], /参数必须是对象/);
});

test("stdout 只有协议消息，进程没有异常输出", async () => {
  assert.deepEqual(client.problems, []);
});

test("音频识别：wav / mp3 时长", () => {
  assert.equal(sniffAudio(wavBytes()), "wav");
  assert.equal(sniffAudio(mp3Bytes()), "mp3");
  assert.equal(sniffAudio(Buffer.from('{"error":{"code":"1001"}}')), undefined, "JSON 错误体不是音频");
  assert.equal(sniffAudio(Buffer.from("<html>")), undefined);
  assert.equal(sniffAudio(Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x00])), undefined, "ADTS AAC 不被当成 MP3");
  assert.deepEqual(audioInfo(wavBytes({ seconds: 2.5, sampleRate: 24000 }), "wav"), {
    channels: 1,
    sampleRate: 24000,
    byteRate: 48000,
    bitsPerSample: 16,
    durationMs: 2500,
  });
  const streamed = wavBytes({ seconds: 1 });
  streamed.writeUInt32LE(0, 40);
  assert.equal(Math.round(audioInfo(streamed, "wav").durationMs), 1000, "data 长度为 0 时按实际字节算");
  const withTags = Buffer.concat([Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x0a"), Buffer.alloc(10), mp3Bytes({ seconds: 3 }), Buffer.alloc(128)]);
  withTags.write("TAG", withTags.length - 128, "latin1");
  const info = audioInfo(withTags, "mp3");
  assert.equal(info.sampleRate, 44100);
  assert.equal(info.channels, 1);
  assert.ok(Math.abs(info.durationMs - 3000) < 40, `ID3 前后都要跳过：${info.durationMs}`);
  assert.equal(audioInfo(Buffer.from("fLaC"), "flac"), undefined);
});

test("文本与音色库的基础行为", async () => {
  assert.equal(normalizeKey(" 齐天大圣！"), "齐天大圣");
  assert.equal(normalizeKey("Ｇｏｋｕ"), "goku");
  assert.equal(slug("俺老孙来也！这是第一句。", 6), "俺老孙来也");
  assert.equal(slug("!!!", 6), "audio");
  assert.equal(slug("角色.", 6), "角色");
  assert.equal(cleanEnv("${user_config.zhipu_api_key}"), undefined, "没被替换的模板原文当作没有配置");
  assert.equal(cleanEnv("  "), undefined);
  assert.equal(cleanEnv(" abc "), "abc");
  assert.equal(serverText("a\n\u001b[31mb\u202ec", 40), "a [31mb c", "换行和方向控制符都折成空格");
  assert.equal(serverToken("voice id\n<x>", 32), "voice_id_x");
  assert.equal(serverToken("中文", 32), "");

  const file = join(workspace, "registry-test.json");
  const registry = createRegistry(file);
  assert.deepEqual(await registry.list(), []);
  const record = await registry.add({ name: "孙悟空", aliases: ["猴哥"], provider: "zhipu", voiceId: "v1" });
  assert.equal(record.kind, "clone");
  assert.equal((await registry.find(" 猴哥！")).exact.id, record.id);
  assert.equal((await registry.find("v1")).exact.id, record.id, "音色 ID 也能查");
  assert.deepEqual((await registry.find("悟")).partial.map((voice) => voice.name), ["孙悟空"]);
  await assert.rejects(registry.add({ name: "猴哥", provider: "zhipu", voiceId: "v2" }), /已经有叫「孙悟空」的角色/);
  // 并发登记不互相覆盖。
  const added = await Promise.allSettled(["甲", "乙", "丙", "甲"].map((name) => registry.add({ name, provider: "minimax", voiceId: `v-${name}` })));
  assert.deepEqual(added.map((item) => item.status), ["fulfilled", "fulfilled", "fulfilled", "rejected"]);
  assert.equal((await registry.list()).length, 4);
  assert.equal((await registry.remove("乙")).name, "乙");
  assert.equal(await registry.remove("v-乙"), undefined, "已删除的再删返回空");
  assert.equal(await registry.remove("不存在"), undefined);
  assert.equal((await registry.list()).length, 3);
  await writeFile(file, "{not json");
  await assert.rejects(registry.list(), /不是合法的 JSON/);
  await rm(file, { force: true });
});
