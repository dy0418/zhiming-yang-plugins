// 自测用的辅助：临时工作区、命令行调用、本地假服务商（按三家官方接口契约实现）、stdio MCP 客户端。
// 假服务商只用来验证插件发出的请求形状和对响应的解析，不代表服务商的真实行为。
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasFfmpeg } from "../skills/ai-music-hit-pipeline/scripts/lib/audio.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const CLI = join(here, "..", "skills", "ai-music-hit-pipeline", "scripts", "music.mjs");
export const SERVER = join(here, "..", "mcp", "server.mjs");
export const FFMPEG = hasFfmpeg();

export const KEYS = { mureka: "mk-test-key", google: "gg-test-key", elevenlabs: "el-test-key" };

// 测试建过的临时目录：进程退出时同步删一遍兜底（exit 里跑不了异步清理；被强杀时仍然会留下）
const created = [];
process.on("exit", () => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

export async function tempDir(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

export async function workspace() {
  const dir = await tempDir("ai-music-test-");
  return {
    dir,
    clean: () => rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {}),
  };
}

/** 跑命令行：路径按「相对工作区根目录」解析，和工作区里的调用方式一致。 */
export function cli(args, cwd, extraEnv = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 26,
    env: { ...process.env, ZCODE_PROJECT_DIR: cwd, CLAUDE_PROJECT_DIR: cwd, ...extraEnv },
  });
  return { code: result.status, out: result.stdout ?? "", err: result.stderr ?? "" };
}

export function ffmpeg(args, cwd) {
  const result = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`ffmpeg 失败：${result.stderr}`);
}

/** 用 ffmpeg 造一段真实的测试音频：正弦波（源信号振幅是满幅的 1/8），开头留 silence 秒静音。gain 是之后的放大量。 */
export function makeAudio(file, { seconds = 20, silence = 0, format = "mp3", frequency = 440, gain = 0.4 } = {}) {
  const filter = silence ? `adelay=${silence * 1000}|${silence * 1000},volume=${gain}` : `volume=${gain}`;
  const codec = format === "wav" ? ["-c:a", "pcm_s16le"] : ["-c:a", "libmp3lame", "-b:a", "128k"];
  ffmpeg(["-f", "lavfi", "-i", `sine=frequency=${frequency}:duration=${seconds}`, "-af", filter, "-ar", "44100", ...codec, file]);
}

/** 标准的 44 字节文件头 + 静音采样的单声道 16 位 PCM。 */
export function wavBytes({ seconds = 1, sampleRate = 44100, channels = 1 } = {}) {
  const dataSize = Math.round(seconds * sampleRate) * channels * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8, "latin1");
  header.write("fmt ", 12, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, Buffer.alloc(dataSize)]);
}

/** 固定码率的 MP3 帧：MPEG-1 Layer III，44100 Hz，128 kbps，单声道，每帧 417 字节、约 26.1 毫秒。 */
export function mp3Bytes({ seconds = 12 } = {}) {
  const frames = Math.ceil((seconds * 44100) / 1152);
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0xc0]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function sendJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

function sendBytes(res, bytes, contentType, headers = {}) {
  res.writeHead(200, { "Content-Type": contentType, ...headers });
  res.end(bytes);
}

export const LYRICS_SECTIONS = [
  { section_type: "intro", start: 0, end: 9000, lines: [] },
  { section_type: "verse", start: 9000, end: 31000, lines: [{ start: 9000, end: 13500, text: "晚风吹过便利店" }, { start: 14000, end: 18500, text: "关东煮还冒着烟" }] },
  {
    section_type: "chorus",
    start: 56000,
    end: 81000,
    lines: [
      { start: 56000, end: 62000, text: "别怕天黑我陪你走" },
      { start: 62500, end: 68000, text: "便利店的灯替你留" },
      { start: 68500, end: 74000, text: "一碗热汤一句问候" },
      { start: 74500, end: 80500, text: "就是我能给的所有" },
    ],
  },
  { section_type: "chorus", start: 158000, end: 183000, lines: [{ start: 158000, end: 164000, text: "别怕天黑我陪你走" }] },
];

export const GOOD_LYRICS = `[Intro]

[Verse 1]
晚风吹过便利店 #ian
关东煮还冒着烟 #an
你说加班到十点 #ian
我就站在路灯下面 #ian

[Verse 2]
塑料袋装着热汤
你抱怨老板的脸
我笑你像个孩子
没忍住揉了揉你的头发

[Pre-Chorus]
城市把灯都点亮
我们把它走成长巷

[Chorus]
别怕天黑我陪你走
便利店的灯替你留
一碗热汤一句问候
就是我能给的所有

[Interlude]

[Verse 3]
后来我们搬了家
那家店换成了酒吧
你说有点想念它
想念那碗热汤啊

[Chorus]
别怕天黑我陪你走
便利店的灯替你留
一碗热汤一句问候
就是我能给的所有

[Outro]
`;

export const GOOD_BRIEF = {
  title: "晚风吹过便利店",
  language: "zh",
  use: "short-video",
  audience: "一二线城市加班后独自吃宵夜的年轻人",
  scenario: "晚上十点下班的路上",
  selling_point: "一句「别怕天黑我陪你走」替沉默的人说出陪伴",
  duration_seconds: 170,
  style: {
    genre: "mandopop",
    subgenres: ["city pop"],
    mood: ["warm"],
    tempo: 88,
    instruments: ["acoustic guitar"],
    vocals: { gender: "male", description: "soft breathy male vocal" },
    production: "clean 2020s pop production",
    chorus: "full arrangement, layered backing vocals",
    avoid: ["edm"],
  },
  providers: { mureka: { model: "mureka-9.5", region: "cn" } },
};

/** 在工作区里建一个项目并写好歌词和立项。 */
export async function seedProject(fs, dir, { lyrics = GOOD_LYRICS, brief = GOOD_BRIEF } = {}) {
  const { writeFile, mkdir } = await import("node:fs/promises");
  const run = cli(["init", dir, "--title", "晚风吹过便利店"], fs);
  if (run.code !== 0) throw new Error(`init 失败：${run.err}`);
  await writeFile(join(fs, dir, "lyrics.md"), lyrics);
  await writeFile(join(fs, dir, "brief.json"), JSON.stringify(brief, null, 2));
  await mkdir(join(fs, dir, "takes"), { recursive: true });
  return join(fs, dir);
}

export async function startMockMusic() {
  // calls：收到的每个请求；fail：按「方法 路径」预置的一次性失败响应；tasks：Mureka 任务及其被查询的次数。
  const state = { calls: [], fail: new Map(), tasks: new Map(), counter: 1436210, murekaStatuses: ["running", "succeeded"], murekaFailReason: "", googleText: "[Verse 1]\\n晚风吹过便利店", audio: { mp3: mp3Bytes(), wav: wavBytes({ seconds: 2 }) }, instrumental: false, audioPath: "/audio/song.mp3", elevenDelayMs: 0 };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const route = `${req.method} ${url.pathname}`;
    const bytes = await readBody(req);
    const call = { route, auth: req.headers.authorization ?? null, googleKey: req.headers["x-goog-api-key"] ?? null, googleRevision: req.headers["api-revision"] ?? null, elevenKey: req.headers["xi-api-key"] ?? null, body: null };
    if ((req.headers["content-type"] ?? "").includes("application/json")) call.body = JSON.parse(bytes.toString("utf8") || "null");
    state.calls.push(call);
    const injected = state.fail.get(route);
    if (injected) {
      state.fail.delete(route);
      return sendJson(res, injected.status, injected.body);
    }

    if (route === "POST /mureka/v1/song/generate" || route === "POST /mureka/v1/instrumental/generate") {
      if (call.auth !== `Bearer ${KEYS.mureka}`) return sendJson(res, 401, { error: { message: "Invalid Authentication" }, trace_id: "tr-auth" });
      state.counter += 1;
      const id = String(state.counter);
      state.tasks.set(id, { queries: 0, body: call.body });
      return sendJson(res, 200, { id, created_at: 1677610602, model: call.body?.model ?? "auto", status: "preparing", trace_id: "tr-new" });
    }
    const query = /^GET \/mureka\/v1\/(song|instrumental)\/query\/([^/]+)$/.exec(route);
    if (query) {
      if (call.auth !== `Bearer ${KEYS.mureka}`) return sendJson(res, 401, { error: { message: "Invalid Authentication" }, trace_id: "tr-q" });
      const task = state.tasks.get(query[2]);
      if (!task) return sendJson(res, 404, { error: { message: "task not found" }, trace_id: "tr-404" });
      task.queries += 1;
      const status = state.murekaStatuses[Math.min(task.queries - 1, state.murekaStatuses.length - 1)];
      const base = { id: query[2], created_at: 1677610602, finished_at: status === "succeeded" ? 1677610652 : null, model: task.body?.model ?? "auto", status, trace_id: "tr-q" };
      if (status === "failed") return sendJson(res, 200, { ...base, failed_reason: state.murekaFailReason || "content policy" });
      if (status !== "succeeded") return sendJson(res, 200, base);
      return sendJson(res, 200, {
        ...base,
        choices: [
          {
            index: 0,
            id: "song-1",
            url: `${state.origin}${state.audioPath}`,
            flac_url: `${state.origin}/audio/song.flac`,
            wav_url: `${state.origin}/audio/song.wav`,
            duration: 186000,
            lyrics_sections: query[1] === "song" ? LYRICS_SECTIONS : [],
          },
          { index: 1, id: "song-2", url: `${state.origin}/audio/song.wav`, flac_url: `${state.origin}/audio/song.flac`, wav_url: `${state.origin}/audio/song.wav`, duration: 180000, lyrics_sections: [] },
        ],
      });
    }
    // 测试用：把音频地址指到这里，服务端应该拒绝跟随重定向
    if (route === "GET /redirect.mp3") {
      res.writeHead(302, { Location: `${state.origin}/audio/song.mp3` });
      return res.end();
    }
    if (route === "GET /audio/song.mp3") return sendBytes(res, state.audio.mp3, "audio/mpeg");
    if (route === "GET /audio/song.wav") return sendBytes(res, state.audio.wav, "audio/wav");
    if (route === "POST /google/v1beta/interactions") {
      if (call.googleKey !== KEYS.google) return sendJson(res, 401, { error: { code: 401, message: "API key not valid. Please pass a valid API key.", status: "UNAUTHENTICATED" } });
      return sendJson(res, 200, {
        id: "int_001",
        steps: [{ type: "model_output", content: [{ type: "text", text: state.googleText }, { type: "audio", data: state.audio.wav.toString("base64") }] }],
      });
    }
    if (route === "POST /elevenlabs/v1/music") {
      if (call.elevenKey !== KEYS.elevenlabs) return sendJson(res, 401, { detail: { status: "invalid_api_key", message: "Invalid API key provided" } });
      const reply = () => sendBytes(res, state.audio.mp3, "audio/mpeg", { "request-id": "req-11" });
      // 测试用：晚一点再给音频，好让取消落在之后的保存阶段
      if (state.elevenDelayMs) return setTimeout(reply, state.elevenDelayMs);
      return reply();
    }
    return sendJson(res, 404, { error: { message: `mock 没有这个路由：${route}` } });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  state.origin = origin;
  return { origin, state, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** 用真实的 stdio MCP 协议驱动 server.mjs。 */
export function createClient(env, cwd) {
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
      } else if (message.id !== null) stray.push(message);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => problems.push(chunk));
  // 服务端提前退出（比如启动时导入失败）：立刻让所有等着的请求报错，而不是干等到超时
  child.on("exit", (code, signal) => {
    for (const waiter of waiters.values()) waiter.reject(new Error(`服务端提前退出（${code ?? signal}）：${problems.join("").slice(0, 600)}`));
    waiters.clear();
  });
  const write = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  // start 返回请求编号：测「取消在途调用」时要拿它去发 notifications/cancelled
  const start = (method, params) => {
    const id = ++nextId;
    const promise = new Promise((resolve, reject) => waiters.set(id, { resolve, reject }));
    write({ id, method, params });
    return { id, promise };
  };
  const rpc = (method, params) => start(method, params).promise;
  return {
    rpc,
    start,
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

/** 自测用的环境：不继承本机可能留有的同名变量，全部显式给出。 */
export function testEnv(workspaceDir, dataDir, origin, overrides = {}) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(AI_MUSIC_|ZCODE_|CLAUDE_PLUGIN_|CLAUDE_PROJECT_DIR)/.test(key)));
  return {
    ...inherited,
    ZCODE_PROJECT_DIR: workspaceDir,
    AI_MUSIC_DATA_DIR: dataDir,
    AI_MUSIC_MUREKA_BASE_URL: `${origin}/mureka`,
    AI_MUSIC_GOOGLE_BASE_URL: `${origin}/google/v1beta`,
    AI_MUSIC_ELEVENLABS_BASE_URL: `${origin}/elevenlabs`,
    AI_MUSIC_MUREKA_API_KEY: KEYS.mureka,
    AI_MUSIC_GOOGLE_API_KEY: KEYS.google,
    AI_MUSIC_ELEVENLABS_API_KEY: KEYS.elevenlabs,
    // 轮询间隔调短：不必每次等 5 秒
    AI_MUSIC_POLL_INTERVAL_MS: "300",
    ...overrides,
  };
}

export { rmSync };
