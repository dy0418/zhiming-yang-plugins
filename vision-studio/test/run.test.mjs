// 自测（不依赖 Python 和网络）：模型下载与校验、后台任务、参数校验、结果格式化、路径规则。
// 运行：npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COCO_NAMES, createAssets, DEFAULT_WEIGHT, FACE_MODELS, mirrorPrefixes, WEIGHTS } from "../mcp/lib/assets.mjs";
import { Cancelled, ToolError, errorText } from "../mcp/lib/errors.mjs";
import * as fmt from "../mcp/lib/format.mjs";
import { isEmptyDir, resolveInput, resolveInside } from "../mcp/lib/fsx.mjs";
import { createJobs } from "../mcp/lib/jobs.mjs";
import { cleanEnv, foldText, relativePath, serverText, slug, wellFormed } from "../mcp/lib/text.mjs";
import { createTools } from "../mcp/lib/tools.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const created = [];
// 退出时必须同步删除：异步的 rm 还没执行完进程就结束了，每跑一次就会漏下几十个临时目录。
process.on("exit", () => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

async function temp(prefix) {
  const dir = await mkdtemp(join(tmpdir(), `vision-test-${prefix}-`));
  created.push(dir);
  return dir;
}

async function sandbox() {
  const root = await temp("ws");
  const workspace = join(root, "workspace");
  const dataDir = join(root, "data");
  await mkdir(workspace, { recursive: true });
  return { root, workspace, dataDir };
}

const UNFINISHED = new RegExp(["TO" + "DO", "FIX" + "ME", "TBD"].join("|"));
const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

// ══════════ 文本工具 ══════════

test("foldText 折叠控制符、ANSI 和零宽字符，弯引号换成直引号", () => {
  assert.equal(foldText("\u001b[31mred\u001b[0m text"), "red text");
  assert.equal(foldText("a\u200b\u202e\u200d b"), "a b");
  assert.equal(foldText("说“你好” ‘OK’"), '说"你好" \'OK\'');
  assert.equal(serverText("abcdef", 3), "abc…");
  assert.equal(serverText("汉字汉字汉", 3), "汉字汉…");
});

test("cleanEnv 把空串和没被替换的模板当作未配置", () => {
  assert.equal(cleanEnv(""), undefined);
  assert.equal(cleanEnv("  "), undefined);
  assert.equal(cleanEnv("${user_config.python_path}"), undefined);
  assert.equal(cleanEnv(" C:\\py\\python.exe "), "C:\\py\\python.exe");
});

test("relativePath 只对工作区内的路径给相对路径", () => {
  assert.equal(relativePath(join("C:", "w", "a", "b.txt"), join("C:", "w")), "a/b.txt");
  assert.equal(relativePath("C:\\other\\b.txt", join("C:", "w")), null);
  assert.equal(relativePath("C:\\other\\..\\w2\\b.txt", join("C:", "w")), null);
});

test("slug 保留中英文数字，去掉路径分隔符和特殊符号", () => {
  assert.equal(slug("公交车 测试"), "公交车-测试");
  assert.equal(slug("a/b\\c:d?.pt"), "a-b-c-d-pt");
  assert.equal(slug("???"), "item");
});

test("mirrorPrefixes 解析镜像列表，none 表示不用镜像", () => {
  assert.deepEqual(mirrorPrefixes(undefined).length, 2);
  assert.deepEqual(mirrorPrefixes("https://a.test, https://b.test/"), ["https://a.test/", "https://b.test/"]);
  assert.deepEqual(mirrorPrefixes("none"), []);
});

test("errorText 让原因和下一步各出现一次", () => {
  assert.equal(errorText(new ToolError("出错了。", "这样做。")), "出错了。\n这样做。");
  assert.equal(errorText(new ToolError("只有原因。")), "只有原因。");
  assert.equal(errorText(new Error("boom")), "工具执行出错：boom");
  assert.match(errorText(Object.assign(new Error("x"), { code: "ENOENT", path: "C:\\nope" })), /找不到文件或目录/);
});

// ══════════ 路径规则 ══════════

test("resolveInside 只接受工作区内的子目录，符号链接和 .. 都带不出去", async () => {
  const { workspace } = await sandbox();
  assert.equal(await resolveInside("vision-out/a", "output_dir", workspace), join(workspace, "vision-out", "a"));
  await assert.rejects(resolveInside("../escape", "output_dir", workspace), /工作区内/);
  await assert.rejects(resolveInside(".", "output_dir", workspace), /工作区内/);
  await assert.rejects(resolveInside(".hidden", "output_dir", workspace), /点开头/);
  assert.equal(await isEmptyDir(join(workspace, "not-yet")), true);
  assert.equal(await isEmptyDir(workspace), true);
  await writeFile(join(workspace, "x.txt"), "x");
  assert.equal(await isEmptyDir(workspace), false);
  assert.equal(await isEmptyDir(join(workspace, "x.txt")), false);
});

test("resolveInput 解析相对工作区的路径，不存在的路径报错", async () => {
  const { workspace } = await sandbox();
  await mkdir(join(workspace, "sub"), { recursive: true });
  await writeFile(join(workspace, "sub", "图片.jpg"), "x");
  assert.equal(await resolveInput("sub/图片.jpg", "source", workspace), join(workspace, "sub", "图片.jpg"));
  assert.equal(await resolveInput(join(workspace, "sub"), "source", workspace), join(workspace, "sub"));
  await assert.rejects(resolveInput("nope.jpg", "source", workspace), /不存在或无法访问/);
  await assert.rejects(resolveInput("", "source", workspace), /不能为空/);
  await assert.rejects(resolveInput("~/x.jpg", "source", workspace), /~/);
});

// ══════════ 模型下载与校验 ══════════

const GOOD = Buffer.from("vision-studio test model payload: tiny but verified");
const TAMPERED = Buffer.from("vision-studio test model payload: tiny but verifieD");
const OFFICIAL = "https://official.test/tiny.pt";
const MIRROR = "https://mirror.test/https://official.test/tiny.pt";

function specOf(body, name = "tiny.pt", url = OFFICIAL) {
  return { file: name, bytes: body.length, sha256: sha256(body), urls: [url] };
}

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const route = routes[url];
    if (!route) throw Object.assign(new Error("timeout"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
    if (route.status) return new Response("nope", { status: route.status });
    if (route.hang) return new Response(new ReadableStream({ start(controller) { controller.enqueue(GOOD.subarray(0, 4)); } }));
    return new Response(route.body, { headers: route.headers ?? {} });
  };
  fn.calls = calls;
  return fn;
}

function assetsIn(dataDir, routes) {
  const fetchImpl = fakeFetch(routes);
  const assets = createAssets({ dataDir, env: { VISION_MIRRORS: "https://mirror.test" }, fetchImpl, weights: { yolo26n: specOf(GOOD) }, face: { yunet: specOf(GOOD, "yunet.onnx", "https://official.test/yunet.onnx"), sface: specOf(GOOD, "sface.onnx", "https://official.test/sface.onnx") } });
  return { assets, fetchImpl };
}

test("从官方地址下载，校验通过后落盘", async () => {
  const { dataDir } = await sandbox();
  const { assets } = assetsIn(dataDir, { [OFFICIAL]: { body: GOOD } });
  const result = await assets.weight("yolo26n");
  assert.equal(result.downloaded, true);
  assert.equal(result.fromMirror, false);
  assert.deepEqual(await readFile(result.path), GOOD);
});

test("官方地址连不上时自动走镜像", async () => {
  const { dataDir } = await sandbox();
  const { assets } = assetsIn(dataDir, { [MIRROR]: { body: GOOD } });
  const result = await assets.weight("yolo26n");
  assert.equal(result.fromMirror, true);
  assert.deepEqual(await readFile(result.path), GOOD);
});

test("内容被篡改（长度相同）时拒收，不留下任何文件", async () => {
  const { dataDir } = await sandbox();
  const { assets } = assetsIn(dataDir, { [OFFICIAL]: { body: TAMPERED }, [MIRROR]: { body: TAMPERED } });
  await assert.rejects(assets.weight("yolo26n"), (error) => error instanceof ToolError && /下载失败/.test(error.message) && /SHA-256/.test(error.hint));
  assert.deepEqual(await readdir(join(dataDir, "weights")), []);
});

test("大小不符、HTTP 出错、传到一半断掉的来源都会被跳过", async () => {
  const { dataDir } = await sandbox();
  const { assets } = assetsIn(dataDir, {
    [OFFICIAL]: { body: GOOD, headers: { "content-length": String(GOOD.length + 1) } },
    "https://mirrorx.test/https://official.test/tiny.pt": { status: 404 },
    [MIRROR]: { hang: true },
  });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  await assert.rejects(assets.weight("yolo26n", { signal: controller.signal }));
  assert.deepEqual(await readdir(join(dataDir, "weights")), []);
});

test("已校验的文件直接复用，不再联网；被改动后重新下载", async () => {
  const { dataDir } = await sandbox();
  const { assets, fetchImpl } = assetsIn(dataDir, { [OFFICIAL]: { body: GOOD } });
  const first = await assets.weight("yolo26n");
  assert.equal(fetchImpl.calls.length, 1);
  const second = await assets.weight("yolo26n");
  assert.equal(second.downloaded, false);
  assert.equal(fetchImpl.calls.length, 1);
  await writeFile(first.path, TAMPERED);
  await assets.weight("yolo26n");
  assert.equal(fetchImpl.calls.length, 2);
  assert.deepEqual(await readFile(first.path), GOOD);
});

test("同时请求同一个文件只下载一次", async () => {
  const { dataDir } = await sandbox();
  const { assets, fetchImpl } = assetsIn(dataDir, { [OFFICIAL]: { body: GOOD } });
  const [a, b] = await Promise.all([assets.weight("yolo26n"), assets.weight("yolo26n")]);
  assert.equal(a.path, b.path);
  assert.equal(fetchImpl.calls.length, 1);
});

test("大文件下载反复遇到背压时，不会往写流上堆积监听器", async () => {
  const { dataDir } = await sandbox();
  const body = Buffer.alloc(24 * 1024 * 1024, 7); // 24 MB，足够把写缓冲区写满很多次
  const spec = { file: "big.pt", bytes: body.length, sha256: sha256(body), urls: [OFFICIAL] };
  const warnings = [];
  const onWarning = (warning) => warnings.push(warning);
  process.on("warning", onWarning);
  try {
    const chunk = 64 * 1024;
    const fetchImpl = async () =>
      new Response(
        new ReadableStream({
          async start(controller) {
            for (let offset = 0; offset < body.length; offset += chunk) {
              controller.enqueue(body.subarray(offset, offset + chunk));
              await new Promise((resolve) => setImmediate(resolve));
            }
            controller.close();
          },
        }),
      );
    const assets = createAssets({ dataDir, env: {}, fetchImpl, weights: { yolo26n: spec }, face: { yunet: spec, sface: spec } });
    const result = await assets.weight("yolo26n");
    assert.deepEqual(await readFile(result.path), body);
  } finally {
    process.off("warning", onWarning);
  }
  assert.deepEqual(
    warnings.filter((warning) => warning.name === "MaxListenersExceededWarning"),
    [],
    "下载过程中不应出现监听器堆积的警告",
  );
});

test("内置模型表完整：15 个权重都有校验值，人脸模型两个", () => {
  assert.equal(Object.keys(WEIGHTS).length, 15);
  for (const [name, spec] of Object.entries(WEIGHTS)) {
    assert.equal(spec.file, `${name}.pt`);
    assert.match(spec.sha256, /^[0-9a-f]{64}$/);
    assert.ok(spec.bytes > 1_000_000, name);
    assert.ok(spec.urls[0].startsWith("https://github.com/ultralytics/assets/"), name);
  }
  assert.equal(DEFAULT_WEIGHT, "yolo26n");
  assert.equal(FACE_MODELS.yunet.sha256.length, 64);
  assert.equal(FACE_MODELS.sface.bytes, 38696353);
  assert.equal(COCO_NAMES.length, 80);
  assert.equal(new Set(COCO_NAMES).size, 80);
  assert.equal(COCO_NAMES[0], "person");
});

// ══════════ 后台任务 ══════════

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("任务完成、失败、等待和状态快照", async () => {
  const { dataDir } = await sandbox();
  const jobs = createJobs({ dataDir });
  const done = await jobs.start({ kind: "detect", title: "ok", runner: "node", run: async () => ({ hello: 1 }) });
  await done._settle;
  assert.equal(jobs.snapshot(done).status, "done");
  assert.deepEqual(await jobs.result(done), { hello: 1 });
  assert.match(jobs.snapshot(done).id, /^\d{8}-\d{6}-[0-9a-f]{6}$/);

  const failed = await jobs.start({ kind: "detect", title: "bad", runner: "node", run: async () => { throw new ToolError("模型加载失败。", "换一个模型。"); } });
  await failed._settle;
  assert.equal(jobs.snapshot(failed).status, "failed");
  assert.equal(failed.error.message, "模型加载失败。");
  assert.equal(failed.error.hint, "换一个模型。");

  const slow = await jobs.start({ kind: "train", title: "slow", runner: "node", run: async (ctx) => { await sleep(250); ctx.progress({ stage: "训练中", percent: 50 }); await sleep(250); return { epochs: 2 }; } });
  await jobs.wait(slow, 50);
  assert.equal(slow.status, "running", "wait 超时后任务应仍在进行");
  const started = Date.now();
  await jobs.wait(slow, 5000);
  assert.ok(Date.now() - started >= 400, "进度更新不能让 wait 提前返回");
  assert.equal(slow.status, "done");
  assert.equal(jobs.snapshot(slow).progress.percent, 100);

  assert.deepEqual(jobs.list().map((job) => job.title), ["slow", "bad", "ok"]);
  const saved = JSON.parse(await readFile(join(dataDir, "jobs", done.id, "job.json"), "utf8"));
  assert.equal(saved.status, "done");
  assert.equal(Object.keys(saved).some((key) => key.startsWith("_")), false);
  assert.throws(() => jobs.get("nope"), /没有这个任务/);
});

test("取消任务：触发钩子，状态变为 cancelled", async () => {
  const { dataDir } = await sandbox();
  const jobs = createJobs({ dataDir });
  let hooked = false;
  const job = await jobs.start({ kind: "train", title: "long", runner: "node", run: (ctx) => new Promise((resolve, reject) => { ctx.onCancel(() => { hooked = true; }); ctx.signal.addEventListener("abort", () => reject(new Cancelled())); }) });
  await sleep(20);
  const snapshot = await jobs.cancel(job);
  assert.equal(hooked, true);
  assert.equal(snapshot.status, "cancelled");
  await assert.rejects(jobs.cancel(job), /不能再取消/);
});

test("服务重启后：已完成的任务能读回结果，中断的任务被标记为失败", async () => {
  const { dataDir } = await sandbox();
  const first = createJobs({ dataDir });
  const done = await first.start({ kind: "setup", title: "finished", runner: "node", run: async () => ({ python: "x" }) });
  await done._settle;
  const interrupted = await first.start({ kind: "setup", title: "interrupted", runner: "node", run: () => new Promise(() => {}) });
  await writeFile(join(dataDir, "jobs", interrupted.id, "job.json"), JSON.stringify({ ...interrupted, _poll: undefined, _settle: undefined, _controller: undefined, _cancelHook: undefined, _logChain: undefined }));
  await sleep(50);

  const second = createJobs({ dataDir });
  await second.load();
  await sleep(50);
  assert.equal(second.get(done.id).status, "done");
  assert.deepEqual(await second.result(second.get(done.id)), { python: "x" });
  assert.equal(second.get(interrupted.id).status, "failed");
  assert.match(second.get(interrupted.id).error.message, /重启/);
});

test("Python 任务的进度文件和结果文件由轮询接管；进程已结束就按落盘结果收尾", async () => {
  const { dataDir } = await sandbox();
  const jobs = createJobs({ dataDir });
  // 模拟一个由别的服务进程启动、现在已经结束的 Python 任务：job.json 里是 running，response.json 已写好。
  const record = { id: "20260101-000000-abcdef", kind: "detect", title: "remote", runner: "python", status: "running", created_at: new Date().toISOString(), started_at: new Date().toISOString(), finished_at: null, pid: null, progress: {}, result: null, error: null, cancel_requested: false };
  await mkdir(join(dataDir, "jobs", record.id), { recursive: true });
  await writeFile(join(dataDir, "jobs", record.id, "job.json"), JSON.stringify(record));
  await writeFile(join(dataDir, "jobs", record.id, "response.json"), JSON.stringify({ ok: true, data: { summary: { images: 1 } } }));
  await writeFile(join(dataDir, "jobs", record.id, "log.txt"), "line one\nline two\n");
  await jobs.load();
  await sleep(50);
  const reattached = jobs.get(record.id);
  assert.equal(reattached.status, "done");
  assert.deepEqual(await jobs.result(reattached), { summary: { images: 1 } });
  assert.deepEqual(await jobs.tail(reattached, 5), ["line one", "line two"]);
  assert.deepEqual(await jobs.tail(reattached, 1), ["line two"]);
});

// ══════════ 工具层 ══════════

function fakePyenv(state) {
  return { status: async () => state, notReadyError: (current) => new ToolError(`视觉识别环境还没有安装（${current.reason}）。`, "先调用 vision_setup。"), gpuInfo: () => [], invalidate() {} };
}

function fakeRunner(handlers = {}) {
  const calls = [];
  return {
    calls,
    async run(command, args, { context, meta }, ctx) {
      calls.push({ command, args, context, meta });
      await writeFile(ctx.requestPath, JSON.stringify({ command, args }), "utf8");
      // 和真实运行时一样往输出目录里落一个结果文件，这样目录不再是空的。
      if (args.out_dir) await writeFile(join(args.out_dir, "result.json"), "{}");
      const handler = handlers[command] ?? (() => ({ command }));
      const data = await handler(args, ctx);
      await writeFile(ctx.responsePath, JSON.stringify({ ok: true, data }), "utf8");
      return data;
    },
  };
}

async function toolsIn(handlers, state) {
  const { workspace, dataDir } = await sandbox();
  const jobs = createJobs({ dataDir });
  const fetchImpl = fakeFetch({});
  const assets = createAssets({ dataDir, env: {}, fetchImpl, weights: { yolo26n: specOf(GOOD) }, face: { yunet: specOf(GOOD, "yunet.onnx"), sface: specOf(GOOD, "sface.onnx") } });
  await mkdir(join(dataDir, "weights"), { recursive: true });
  await mkdir(join(dataDir, "models"), { recursive: true });
  await writeFile(join(dataDir, "weights", "tiny.pt"), GOOD);
  await writeFile(join(dataDir, "models", "yunet.onnx"), GOOD);
  await writeFile(join(dataDir, "models", "sface.onnx"), GOOD);
  const ready = { ready: true, reason: null, missing: [], packages: { ultralytics: "8.4.235" }, cuda: false, mode: "managed", python: "py", base: { exe: "py" } };
  const runner = fakeRunner(handlers);
  const tools = createTools({ jobs, assets, pyenv: fakePyenv(state ?? ready), runner, workspace, dataDir, env: {} });
  const call = async (name, args) => {
    try {
      return await tools.call(name, args);
    } catch (error) {
      if (error instanceof ToolError) return { isError: true, text: errorText(error) };
      throw error;
    }
  };
  return { tools, call, jobs, runner, workspace, dataDir, fetchImpl };
}

test("工具表：15 个工具，名字唯一，都有说明、标题和封闭的参数定义", async () => {
  const { tools } = await toolsIn({});
  const names = tools.list.map((tool) => tool.name);
  assert.equal(names.length, 15);
  assert.equal(new Set(names).size, 15);
  for (const tool of tools.list) {
    assert.ok(tool.description.length > 40, `${tool.name} 的说明太短`);
    assert.ok(tool.annotations.title, `${tool.name} 缺标题`);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} 必须拒绝未知参数`);
    for (const key of tool.inputSchema.required ?? []) assert.ok(tool.inputSchema.properties[key], `${tool.name} 的必填参数 ${key} 没有定义`);
    for (const [key, property] of Object.entries(tool.inputSchema.properties)) assert.ok(property.description, `${tool.name}.${key} 缺说明`);
    assert.ok(!UNFINISHED.test(JSON.stringify(tool)), `${tool.name} 里有未完成的标记`);
  }
  assert.equal(tools.get("nope"), undefined);
});

test("环境没就绪时所有识别类工具都给出安装指引，不启动任务，也不创建输出目录", async () => {
  const { call, runner, workspace } = await toolsIn({}, { ready: false, reason: "not_set_up", missing: ["torch"], packages: {} });
  await writeFile(join(workspace, "a.jpg"), "x");
  await writeFile(join(workspace, "d.yaml"), "x");
  await mkdir(join(workspace, "ds"), { recursive: true });
  const cases = [
    ["detect_objects", { source: "a.jpg" }],
    ["read_text", { source: "a.jpg" }],
    ["detect_faces", { source: "a.jpg" }],
    ["enroll_face", { name: "甲", source: "a.jpg", authorized: true }],
    ["recognize_faces", { source: "a.jpg" }],
    ["verify_face", { image_a: "a.jpg", image_b: "a.jpg" }],
    ["forget_face", { name: "甲" }],
    ["prepare_dataset", { source: "ds" }],
    ["train_detector", { data: "d.yaml" }],
    ["evaluate_detector", { model: "yolo26n", data: "d.yaml" }],
    ["export_model", { model: "yolo26n", format: "onnx" }],
    ["benchmark_model", { model: "yolo26n" }],
  ];
  for (const [name, args] of cases) {
    const outcome = await call(name, args);
    assert.equal(outcome.isError, true, `${name} 在环境未就绪时应该报错`);
    assert.match(outcome.text, /vision_setup/, name);
    assert.doesNotMatch(outcome.text, /vision_setup[\s\S]*vision_setup/, `${name} 的安装提示只应出现一次`);
  }
  assert.equal(runner.calls.length, 0);
  assert.deepEqual((await readdir(workspace)).sort(), ["a.jpg", "d.yaml", "ds"], "环境未就绪时不应创建任何输出目录");
});

test("detect_objects：解析预训练模型、生成输出目录、把绝对路径交给运行时", async () => {
  const { call, runner, workspace, dataDir, fetchImpl } = await toolsIn({ detect: () => ({ ...FIXTURES.detect, result_file: "vision-output/x/result.json" }) });
  await mkdir(join(workspace, "images"), { recursive: true });
  await writeFile(join(workspace, "images", "公交车.jpg"), "x");
  const outcome = await call("detect_objects", { source: "images/公交车.jpg", save_crops: true });
  assert.notEqual(outcome.isError, true, outcome.text);
  const sent = runner.calls[0];
  assert.equal(sent.command, "detect");
  assert.equal(sent.args.source, join(workspace, "images", "公交车.jpg"));
  assert.equal(sent.args.model, join(dataDir, "weights", "tiny.pt"));
  assert.ok(sent.args.out_dir.startsWith(join(workspace, "vision-output", "detect-")), sent.args.out_dir);
  assert.equal(sent.meta.crops_dir, join(sent.args.out_dir, "crops"));
  assert.equal(fetchImpl.calls.length, 0, "权重已校验过，不应再联网");
  assert.match(outcome.content[0].text, /识别完成：1 张图片/);
  await call("detect_objects", { source: "images/公交车.jpg" });
  const second = runner.calls[1].args.out_dir;
  assert.notEqual(second, sent.args.out_dir, "重名时输出目录要加序号");
  assert.match(second, /-2$/);
});

test("参数校验：未知参数、类型、取值范围、互斥参数都在启动任务前拦下，且不留空目录", async () => {
  const { call, runner, workspace } = await toolsIn({});
  await writeFile(join(workspace, "a.jpg"), "x");
  await writeFile(join(workspace, "v.mp4"), "x");
  await writeFile(join(workspace, "d.yaml"), "x");
  await mkdir(join(workspace, "ds"), { recursive: true });
  const cases = [
    ["detect_objects", { source: "a.jpg", nope: 1 }, /不支持的参数/],
    ["detect_objects", { source: "a.jpg", conf: 2 }, /conf 需在/],
    ["detect_objects", { source: "a.jpg", imgsz: 100.5 }, /imgsz 必须是整数/],
    ["detect_objects", { source: "a.jpg", classes: [""] }, /classes 的第 1 项/],
    ["detect_objects", { source: "v.mp4", track: true, sample_fps: 2 }, /track 和 sample_fps/],
    ["detect_objects", { source: "a.jpg", model: "yolo99x" }, /不存在或无法访问/],
    ["detect_objects", {}, /source 不能为空/],
    ["read_text", { source: "a.jpg", det_limit_type: "avg" }, /det_limit_type/],
    ["read_text", { source: "a.jpg", pages: "all pages!" }, /pages 写法不对/],
    ["enroll_face", { name: "甲", source: "a.jpg" }, /authorized/],
    ["enroll_face", { name: "甲", source: "a.jpg", authorized: "yes" }, /单独同意/],
    ["verify_face", { image_a: "a.jpg" }, /image_b 不能为空/],
    ["prepare_dataset", { source: "a.jpg" }, /数据集目录/],
    ["prepare_dataset", { source: "ds", val_split: 0.5, test_split: 0.2 }, /不能超过 0.6/],
    ["prepare_dataset", { source: "ds", format: "xml" }, /format 只支持/],
    ["prepare_dataset", { source: "ds", classes: [""] }, /classes 的第 1 项/],
    ["train_detector", { data: "nope.yaml" }, /不存在或无法访问/],
    ["train_detector", { data: "d.yaml", extra: { tile: 2 } }, /不支持的训练参数/],
    ["train_detector", { data: "d.yaml", name: "../x" }, /不能带路径/],
    ["train_detector", { data: "d.yaml", batch: 0 }, /batch 需在/],
    ["export_model", { model: "yolo26n", format: "mp3" }, /不支持的导出格式/],
    ["export_model", { model: "yolo26n", format: "onnx", quantize: "int4" }, /quantize 只支持/],
    ["export_model", { model: "yolo26n", format: "onnx", nms: "maybe" }, /nms 只支持/],
    ["export_model", { model: "yolo26n", format: "onnx", quantize: "int8" }, /校准数据/],
    ["export_model", { model: "yolo26n", format: "onnx", data: "nope.yaml" }, /不存在或无法访问/],
    ["evaluate_detector", { model: "yolo26n", data: "d.yaml", split: "dev" }, /split 只支持/],
    ["evaluate_detector", { model: "yolo26n", data: "d.yaml", batch: 0 }, /batch 需在/],
    ["benchmark_model", { model: "yolo26n", runs: 1 }, /runs 需在/],
    ["vision_job", { action: "logs" }, /必须给 job_id/],
    ["vision_job", { job_id: "20260101-000000-abcdef", action: "restart" }, /action 只支持/],
    ["vision_status", { deep: true }, /不支持的参数/],
  ];
  for (const [name, args, pattern] of cases) {
    const outcome = await call(name, args);
    assert.equal(outcome.isError, true, `${name} ${JSON.stringify(args)} 应该被拦下`);
    assert.match(outcome.text, pattern, `${name} ${JSON.stringify(args)}`);
  }
  assert.equal(runner.calls.length, 0, "校验失败不应启动任何运行时任务");
  assert.deepEqual((await readdir(workspace)).sort(), ["a.jpg", "d.yaml", "ds", "v.mp4"], "校验失败不应留下输出目录");
});

test("输出目录只能是工作区内的位置", async () => {
  const { call, workspace } = await toolsIn({});
  await mkdir(join(workspace, "ds"), { recursive: true });
  const outcome = await call("prepare_dataset", { source: "ds", output_dir: "../outside" });
  assert.match(outcome.text, /工作区内/);
});

test("vision_setup：包名以外的写法被拒绝；gpu 默认关闭；没跑完先返回任务 ID", async () => {
  const { workspace, dataDir } = await sandbox();
  const jobs = createJobs({ dataDir });
  const assets = createAssets({ dataDir, env: {}, fetchImpl: fakeFetch({}) });
  let setupArgs = null;
  const pyenv = { ...fakePyenv({ ready: false, reason: "not_set_up", missing: [] }), setup: async (options) => { setupArgs = options; await sleep(300); return { torch: "CPU 版", packages: { torch: "2.15.0" }, cuda: false, gpu: [], env_dir: "env" }; } };
  const tools = createTools({ jobs, assets, pyenv, runner: fakeRunner(), workspace, dataDir, env: {} });
  await assert.rejects(tools.call("vision_setup", { packages: ["--index-url http://evil.test"] }), /只能写包名/);
  await assert.rejects(tools.call("vision_setup", { packages: ["torch", "C:\\evil\\x.whl"] }), /只能写包名/);
  assert.equal(setupArgs, null);
  const first = await tools.call("vision_setup", { packages: ["ncnn", "pnnx==20260526"] });
  assert.match(first.content[0].text, /任务还在后台运行/);
  assert.deepEqual(setupArgs.packages, ["ncnn", "pnnx==20260526"]);
  assert.equal(setupArgs.gpu, false);
  const second = await tools.call("vision_setup", { gpu: true, wait: 5 });
  assert.match(second.content[0].text, /装环境的任务已经在跑了/);
  const jobId = first.structuredContent.job_id;
  let done = null;
  for (let i = 0; i < 20 && !done; i += 1) {
    const response = await tools.call("vision_job", { job_id: jobId, wait: 60 });
    if (response.structuredContent?.status === "done") done = response;
  }
  assert.match(done.content[0].text, /环境安装完成：CPU 版 PyTorch/);
  const list = await tools.call("vision_job", {});
  assert.match(list.content[0].text, /已完成：安装视觉识别环境（CPU 版）/);
});

test("后台任务：超时先返回任务 ID；完成后 vision_job 给出同样格式的结果", async () => {
  const { call, jobs, workspace } = await toolsIn({
    detect: async (args, ctx) => {
      ctx.progress({ stage: "识别图片", percent: 10 });
      await sleep(400);
      return { ...FIXTURES.detect, result_file: "r.json" };
    },
  });
  await mkdir(join(workspace, "images"), { recursive: true });
  await writeFile(join(workspace, "images", "bus.jpg"), "x");
  const pending = await call("detect_objects", { source: "images/bus.jpg", wait: 0 });
  assert.match(pending.content[0].text, /任务还在后台运行/);
  assert.equal(pending.structuredContent.status, "running");
  const jobId = pending.structuredContent.job_id;
  assert.equal(jobs.get(jobId).kind, "detect");
  await sleep(80); // 进度要等任务真正跑起来才会写进来
  const early = await call("vision_job", { job_id: jobId, wait: 0 });
  assert.equal(early.structuredContent.status, "running");
  assert.match(early.content[0].text, /识别图片/, "应带上当前进度");
  const done = await call("vision_job", { job_id: jobId, wait: 300 });
  assert.equal(done.structuredContent.status, "done");
  assert.match(done.content[0].text, /识别完成：1 张图片/);
});

test("运行时报错时，原因和下一步原样转述，且各只出现一次", async () => {
  const { call, jobs, workspace } = await toolsIn({
    ocr: async () => {
      throw new ToolError("不支持的输入：x.txt", "source 可以是一张图片。");
    },
    detect: async () => {
      throw new Error("unexpected low-level failure");
    },
  });
  await writeFile(join(workspace, "x.txt"), "x");
  const failure = await call("read_text", { source: "x.txt" });
  assert.equal(failure.isError, true);
  assert.equal(failure.text, "不支持的输入：x.txt\nsource 可以是一张图片。");
  const again = await call("vision_job", { job_id: jobs.list(1)[0].id });
  assert.equal(again.text, "不支持的输入：x.txt\nsource 可以是一张图片。", "再次查询应得到同样的错误文本");
  await mkdir(join(workspace, "images"), { recursive: true });
  await writeFile(join(workspace, "images", "a.jpg"), "x");
  const crash = await call("detect_objects", { source: "images/a.jpg" });
  assert.match(crash.text, /工具执行出错：unexpected low-level failure/);
});

test("每个识别类工具的成功路径都能跑通：参数被正确转换并交给运行时", async () => {
  const fixtureOf = { detect: "detect", ocr: "ocr", face_detect: "face-detect", face_enroll: "face-enroll", face_recognize: "face-recognize", face_verify: "face-verify", face_forget: "face-forget", dataset_prepare: "dataset", train: "train", evaluate: "evaluate", export: "export", benchmark: "benchmark" };
  const handlers = Object.fromEntries(Object.entries(fixtureOf).map(([command, key]) => [command, () => ({ ...FIXTURES[key], result_file: "r.json" })]));
  const { call, runner, workspace, dataDir } = await toolsIn(handlers);
  for (const dir of ["images", "faces/B", "ds"]) await mkdir(join(workspace, dir), { recursive: true });
  for (const name of ["images/bus.jpg", "faces/A.jpg", "faces/A2.jpg", "faces/B/B.jpg", "ds/img.jpg", "d.yaml"]) await writeFile(join(workspace, name), "x");
  const cases = [
    ["detect_objects", { source: "images/bus.jpg", save_crops: true, classes: ["person", 0], conf: 0.4, imgsz: 320 }, "detect"],
    ["read_text", { source: "images/bus.jpg", lang: "ko", text_score: 0.4, det_side_len: 960, pages: "1-2" }, "ocr"],
    ["detect_faces", { source: "faces", recursive: true, min_score: 0.7 }, "face_detect"],
    ["enroll_face", { name: "测试甲", source: "faces/A.jpg", authorized: true }, "face_enroll"],
    ["recognize_faces", { source: "faces", threshold: 0.4 }, "face_recognize"],
    ["verify_face", { image_a: "faces/A.jpg", image_b: "faces/A2.jpg" }, "face_verify"],
    ["forget_face", { name: "测试甲" }, "face_forget"],
    ["prepare_dataset", { source: "ds", val_split: 0.2, test_split: 0.1, classes: ["a", "b"], seed: 3 }, "dataset_prepare"],
    ["train_detector", { data: "d.yaml", model: "yolo26n", epochs: 5, imgsz: 320, batch: 2, extra: { mosaic: 0.5 } }, "train"],
    ["evaluate_detector", { model: "yolo26n", data: "d.yaml", split: "test", batch: 4 }, "evaluate"],
    ["export_model", { model: "yolo26n", format: "onnx", quantize: "int8", data: "d.yaml", nms: "false", imgsz: 320 }, "export"],
    ["benchmark_model", { model: "yolo26n", imgsz: 320, runs: 4, warmup: 1 }, "benchmark"],
  ];
  const acceptsWait = new Set(["detect_objects", "read_text", "detect_faces", "recognize_faces", "prepare_dataset", "train_detector", "evaluate_detector", "export_model", "benchmark_model"]);
  for (const [name, args, command] of cases) {
    const outcome = await call(name, acceptsWait.has(name) ? { ...args, wait: 60 } : args);
    assert.notEqual(outcome.isError, true, `${name}: ${outcome.text ?? ""}`);
    const sent = runner.calls.at(-1);
    assert.equal(sent.command, command, name);
    // 登记和删除人脸只改人脸库文件，不产生输出目录。
    if (!["enroll_face", "forget_face"].includes(name)) assert.ok(sent.args.out_dir || sent.args.run_dir, `${name} 没有输出目录`);
  }
  const sent = Object.fromEntries(runner.calls.map((entry) => [entry.command, entry.args]));
  assert.equal(sent.detect.model, join(dataDir, "weights", "tiny.pt"));
  assert.deepEqual(sent.detect.classes, ["person", 0]);
  assert.equal(sent.detect.conf, 0.4);
  assert.equal(sent.detect.imgsz, 320);
  assert.equal(sent.detect.save_crops, true);
  assert.match(sent.detect.out_dir, /detect-bus$/);
  assert.equal(sent.ocr.lang, "ko");
  assert.equal(sent.ocr.pages, "1-2");
  assert.equal(sent.face_detect.models.yunet, join(dataDir, "models", "yunet.onnx"));
  assert.equal(sent.face_enroll.models.sface, join(dataDir, "models", "sface.onnx"));
  assert.equal(sent.face_verify.image_b, join(workspace, "faces", "A2.jpg"));
  assert.deepEqual(sent.dataset_prepare.classes, ["a", "b"]);
  assert.equal(sent.dataset_prepare.seed, 3);
  assert.equal(sent.train.extra.mosaic, 0.5);
  assert.ok(!sent.train.resume, "没传 resume 时不应是续训");
  assert.equal(sent.train.epochs, 5);
  assert.match(sent.train.run_dir, /vision-runs[\\/]workspace-yolo26n$/, "默认目录名是「数据集所在目录名-模型名」");
  assert.equal(sent.evaluate.split, "test");
  assert.equal(sent.export.quantize, "int8");
  assert.equal(sent.export.nms, "false");
  assert.equal(sent.benchmark.runs, 4);
});

test("续训保护：已完成的训练目录在启动任务前就被拒绝，没跑完的才启动续训", async () => {
  const { call, runner, workspace } = await toolsIn({ train: () => ({ ...FIXTURES.train }) });
  await writeFile(join(workspace, "d.yaml"), "x");
  const runDir = join(workspace, "vision-runs", "exp");
  await mkdir(join(runDir, "weights"), { recursive: true });
  await writeFile(join(runDir, "weights", "last.pt"), "x");
  await writeFile(join(runDir, "weights", "best.pt"), "x");
  await writeFile(join(runDir, "args.yaml"), "epochs: 5\nmodel: yolo26n.pt\n");
  const noName = await call("train_detector", { data: "d.yaml", resume: true });
  assert.match(noName.text, /name 指向上次的训练目录名/);
  const started = await call("train_detector", { data: "d.yaml", name: "exp", resume: true, wait: 60 });
  assert.notEqual(started.isError, true, started.text);
  assert.equal(runner.calls.length, 1);
  assert.equal(runner.calls[0].args.resume, true);
  assert.equal(runner.calls[0].args.run_dir, runDir);
  assert.equal(runner.calls[0].args.model, undefined, "续训不需要起点模型");
  await writeFile(join(runDir, "results.csv"), "epoch,time\n1,1\n2,2\n3,3\r\n4,4\r\n"); // 记录到第 4 轮，计划 5 轮
  const partial = await call("train_detector", { data: "d.yaml", name: "exp", resume: true, wait: 60 });
  assert.notEqual(partial.isError, true, partial.text);
  assert.equal(runner.calls.length, 2, "没跑完的训练可以续训");
  await writeFile(join(runDir, "results.csv"), "epoch,time\n1,1\n2,2\n3,3\n4,4\n5,5\n");
  const refused = await call("train_detector", { data: "d.yaml", name: "exp", resume: true });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /已经完成（5\/5 轮）/);
  assert.match(refused.text, /不要带 resume/);
  assert.match(refused.text, /vision-runs[\\/]exp[\\/]weights[\\/]best\.pt/);
  assert.equal(runner.calls.length, 2, "已完成的训练不应启动任务");
});

// ══════════ 结果格式化（用真实运行结果做夹具） ══════════

const FIXTURES = JSON.parse(await readFile(join(here, "fixtures", "responses.json"), "utf8"));

test("夹具覆盖了全部 12 类命令结果", () => {
  for (const key of ["detect", "detect-video", "ocr", "face-detect", "face-enroll", "face-recognize", "face-verify", "face-forget", "dataset", "train", "evaluate", "benchmark"]) assert.ok(FIXTURES[key], `夹具缺 ${key}`);
});

test("每类结果都能整理成文字：不含 undefined / NaN / [object Object]，首句是结论", () => {
  const cases = [
    ["detect", fmt.detect, /识别完成：1 张图片，共 \d+ 个目标/],
    ["detect-video", fmt.detect, /视频识别完成/],
    ["ocr", fmt.ocr, /文字识别完成/],
    ["face-detect", fmt.faceDetect, /人脸检测完成/],
    ["face-enroll", fmt.faceEnroll, /已登记/],
    ["face-recognize", fmt.faceRecognize, /人脸辨识完成/],
    ["face-verify", fmt.faceVerify, /比对结果/],
    ["face-forget", fmt.faceForget, /已从人脸库删除/],
    ["dataset", fmt.dataset, /数据集已整理/],
    ["train", fmt.train, /训练完成：2\/2 轮/],
    ["evaluate", fmt.evaluate, /评估完成/],
    ["benchmark", fmt.benchmark, /测速完成/],
  ];
  for (const [key, formatter, pattern] of cases) {
    const text = formatter(FIXTURES[key]);
    assert.match(text, pattern, key);
    assert.doesNotMatch(text, /undefined|NaN|\[object Object\]|Infinity/, key);
  }
});

test("格式化的边界情况：空结果、截断说明、任务进行中", () => {
  const none = fmt.detect({ summary: { images: 3, detections: 0, images_with_detections: 0, classes: [] }, images: [{ file: "a.jpg", detections: [], count: 0 }] });
  assert.match(none, /没有检测到目标/);
  assert.match(none, /a.jpg：没有目标/);
  const ocrNone = fmt.ocr({ summary: { items: 1, lines: 0, chars: 0, avg_score: null, language: "自带多语言模型" } });
  assert.match(ocrNone, /没有识别到文字/);
  const faceNone = fmt.faceDetect({ summary: { images: 1, faces: 0, images_with_faces: 0 }, images: [{ file: "a.jpg", faces: [], count: 0 }] });
  assert.match(faceNone, /没有检测到人脸/);
  const long = fmt.ocr({ summary: { items: 1, lines: 900, chars: 90000, avg_score: 0.9, language: "x" }, text: "字".repeat(9000), all_text_file: "all.txt" });
  assert.match(long, /已截断/);
  const verify = fmt.faceVerify({ similarity: 0.4, threshold: 0.363, same_person: true, warnings: [], advice: null });
  assert.match(verify, /0\.400/);
  assert.match(verify, /没有活体检测/);
  const pending = fmt.pending({ id: "20260101-000000-abcdef", title: "训练 x", detail: "训练中：第 3/100 轮", progress: { percent: 3 } });
  assert.match(pending, /任务还在后台运行：训练 x/);
  assert.match(pending, /vision_job\(job_id="20260101-000000-abcdef"/);
  assert.equal(fmt.notes([]), "");
  assert.match(fmt.notes(["一", "二"]), /提示：\n- 一\n- 二/);
});

test("结果里缺少可选字段（没有标注图、没有结果文件、没有曲线图、没有诊断）时，文字里不出现 undefined / null 字样", () => {
  // 每个格式化函数配一个「运行时一定会返回的字段齐全、可选字段全部没有」的结果。
  const detection = { class_name: "person", confidence: 0.9, box: [1, 1, 20, 20] };
  const cases = [
    [fmt.detect, { summary: { images: 2, detections: 1, images_with_detections: 1, classes: [{ class_name: "person", detections: 1, images: 1 }] }, images: [{ file: "a.jpg", count: 1, detections: [detection] }, { file: "b.jpg", count: 0, detections: [] }] }],
    [fmt.detect, { summary: { frames_processed: 10, sampled_fps: 5, seconds_covered: 2, classes: [{ class_name: "person", detections: 9, frames: 9 }] }, frames: [] }],
    [fmt.ocr, { summary: { items: 1, lines: 1, chars: 3, avg_score: 0.9, language: "自带多语言模型" }, text: "张三", items: [] }],
    [fmt.faceDetect, { summary: { images: 1, faces: 1, images_with_faces: 1 }, images: [{ file: "a.jpg", count: 1, faces: [{ box: [1, 1, 9, 9], score: 0.95 }] }] }],
    [fmt.faceEnroll, { name: "测试甲", samples: 1, used_files: ["a.jpg"], skipped: [], gallery: [] }],
    [fmt.faceRecognize, { summary: { images: 1, faces: 2, recognized_faces: 1, people: [{ name: "测试甲", faces: 1, images: 1 }, { name: null, faces: 1, images: 1 }], gallery_size: 1, threshold: 0.363 }, images: [{ file: "a.jpg", faces: [] }] }],
    [fmt.faceVerify, { similarity: 0.5, threshold: 0.363, same_person: true }],
    [fmt.faceForget, { removed: ["测试甲"], gallery: [] }],
    [fmt.dataset, { format_detected: "yolo", classes: ["a"], splits: { train: { images: 3, instances: 4 }, val: { images: 1, instances: 1 }, test: { images: 0, instances: 0 } }, per_class: { a: { train: 3, val: 1, test: 0 } }, ready_for_training: true, data_yaml: "d.yaml" }],
    [fmt.train, { epochs_completed: 10, epochs_requested: 10, stopped_early: false, resumed: false, device: "cpu", imgsz: 640, seconds: 600, weights: { best: "best.pt", last: null }, history: null, metrics: null, classes: ["a"] }],
    [fmt.evaluate, { model: "best.pt", split: "val", device: "cpu", metrics: { per_class: [] } }],
    [fmt.exportModel, { format: "onnx", target: "通用", options: { quantize_label: "fp32" }, outputs: [], model_info: {}, classes: [], export_seconds: 3 }],
    [fmt.benchmark, { model: "m", imgsz: 640, device: "cpu", end_to_end: {} }],
    [fmt.setup, { torch: "CPU 版", packages: {}, cuda: false, gpu: [] }],
  ];
  for (const [formatter, sample] of cases) {
    let text;
    try {
      text = formatter(sample);
    } catch (error) {
      assert.fail(`${formatter.name} 在缺少可选字段时不应抛错：${error.message}`);
    }
    assert.ok(text.length > 0, `${formatter.name} 不应返回空文本`);
    assert.doesNotMatch(text, /undefined|NaN|\[object Object\]|^- null/m, `${formatter.name} 的输出里有缺失字段的痕迹：\n${text}`);
  }
});

test("structuredContent 是合法 JSON：落单的代理字符不会弄坏 JSON，完整 emoji 不受影响", () => {
  const payload = { text: "a\uD83Db", ok: true };
  assert.deepEqual(JSON.parse(wellFormed(JSON.stringify(payload))), payload);
  assert.equal(wellFormed("x\uD83Dy"), "x\uFFFDy");
  assert.equal(wellFormed("汉字\ud83d\ude00 emoji"), "汉字\ud83d\ude00 emoji");
});

test("大结果瘦身：structuredContent 只保留前面的明细并标注总数，原始数据不被改写", async () => {
  const images = Array.from({ length: 80 }, (_, index) => ({ file: `${index}.jpg`, count: 1, detections: [{ class_name: "person", confidence: 0.9, box: [1, 2, 3, 4] }] }));
  const { call, workspace } = await toolsIn({ detect: () => ({ summary: { images: 80, detections: 80, classes: [] }, images }) });
  await writeFile(join(workspace, "a.jpg"), "x");
  const outcome = await call("detect_objects", { source: "a.jpg", wait: 60 });
  assert.equal(outcome.structuredContent.images.length, 50);
  assert.equal(outcome.structuredContent.images_truncated, 80);
  assert.equal(images.length, 80, "原始数据不能被改写");
  assert.match(outcome.content[0].text, /其余 60 张没有逐张列出/);
});

test("中文弯引号只成对出现在说明文字里", async () => {
  for (const name of await readdir(join(here, "..", "mcp", "lib"))) {
    if (!name.endsWith(".mjs")) continue;
    const source = await readFile(join(here, "..", "mcp", "lib", name), "utf8");
    const open = source.split("\u201c").length - 1;
    const close = source.split("\u201d").length - 1;
    assert.equal(open, close, `${name} 里的中文引号不成对，可能有代码引号被替换成了弯引号`);
  }
});
