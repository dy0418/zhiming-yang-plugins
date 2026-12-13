// 端到端冒烟：用真实的 MCP stdio 协议驱动 server.mjs，背后是装好全部依赖的 Python 环境。
// 不需要 API Key；第一次运行会从官方地址或镜像下载模型权重。运行：
//   node test/smoke-real.mjs <装好依赖的 python.exe> <素材目录> [--keep]
// 素材目录里要有：images/（bus.jpg、发票.png 等）、视频/、docs/、faces/、ds-flat/（扁平的 YOLO 标注）。
// 加 --keep 保留本次的工作区和数据目录；默认跑完就删。
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, "..", "mcp", "server.mjs");
const FIXTURES = ["images", "视频", "docs", "faces", "ds-flat"];
const args = process.argv.slice(2);
const keep = args.includes("--keep");
const [python, fixtures] = args.filter((arg) => !arg.startsWith("--"));
if (!python || !fixtures) {
  console.error(`用法：node test/smoke-real.mjs <装好依赖的 python.exe> <素材目录> [--keep]\n素材目录里要有：${FIXTURES.join("、")}`);
  process.exit(2);
}
let client = null;
let root = null;
// 兜底：进程没走到 finally 就退出时同步删除。异步的 rm 在退出前执行不完，会漏下几百 MB 的临时目录。
process.on("exit", () => {
  if (!root) return;
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch (error) {
    console.error(`临时目录没有删干净，请手动删除：${root}（${error.code}）`);
    process.exitCode = 1;
  }
});

async function removeRoot() {
  const target = root;
  root = null;
  // 刚跑完的 Python 进程可能还没退出，环境里的 DLL 仍被占用，所以带重试地删；删不掉就报出来，不悄悄留下。
  await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  console.log(`临时目录已清理：${target}`);
}

function createClient(env, cwd) {
  const child = spawn(process.execPath, [SERVER], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  const waiters = new Map();
  const problems = [];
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
      } else if (message.id !== null) problems.push(`多出来的响应：${line.slice(0, 80)}`);
    }
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      waiters.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  return {
    rpc,
    call: async (name, args) => {
      const response = await rpc("tools/call", { name, arguments: args });
      if (response.error) throw new Error(`协议错误：${JSON.stringify(response.error)}`);
      return response.result;
    },
    async ok(name, args) {
      const response = await this.call(name, args);
      assert.notEqual(response.isError, true, `${name}: ${response.content[0].text}`);
      return response;
    },
    async fails(name, args, pattern) {
      const response = await this.call(name, args);
      assert.equal(response.isError, true, `${name} 应该失败，却成功了：${response.content[0].text}`);
      assert.match(response.content[0].text, pattern);
      return response.content[0].text;
    },
    stop: () =>
      new Promise((resolve) => {
        child.once("close", resolve);
        child.stdin.end();
      }),
    problems,
    stderr: () => stderr,
  };
}

const results = [];
function record(name, detail) {
  results.push({ name, detail });
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function main() {
  root = await mkdtemp(join(tmpdir(), "vision-smoke-"));
  const workspace = join(root, "workspace");
  const dataDir = join(root, "data");
  for (const name of FIXTURES) await cp(join(fixtures, name), join(workspace, name), { recursive: true });
  await writeFile(join(workspace, "empty.txt"), "");
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VISION_|YOLO_|ULTRALYTICS_)/.test(key)));
  client = createClient(
    {
      ...inherited,
      ZCODE_PROJECT_DIR: workspace,
      VISION_DATA_DIR: dataDir,
      VISION_MANAGE_ENV: "false",
      VISION_PYTHON: python,
    },
    workspace,
  );
  const text = (response) => response.content[0].text;
  const data = (response) => response.structuredContent ?? {};
  const exists = async (relative) => (await stat(join(workspace, relative))).isFile();

  const init = await client.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } });
  assert.equal(init.result.serverInfo.name, "vision-studio");
  const listed = await client.rpc("tools/list", {});
  const names = listed.result.tools.map((tool) => tool.name);
  assert.equal(names.length, 15, `工具数量应为 15：${names.join(",")}`);
  for (const tool of listed.result.tools) assert.equal(tool.inputSchema.type, "object", `${tool.name} 的 inputSchema`);
  record("tools/list", `${names.length} 个工具`);

  const status = await client.ok("vision_status", {});
  assert.equal(data(status).ready, true, text(status));
  record("vision_status", text(status).split("\n")[0]);

  await client.fails("detect_objects", { source: "missing.jpg", bogus: 1 }, /不支持的参数|不存在/);
  await client.fails("detect_objects", { source: "missing.jpg" }, /不存在或无法访问/);
  await client.fails("read_text", { source: "empty.txt" }, /不支持的输入/);
  record("参数校验");

  // 预置权重没缓存：这一步会真的联网下载（官方地址不通时自动走镜像），下载后校验 SHA-256。
  const started = Date.now();
  const detect = await client.ok("detect_objects", { source: "images/bus.jpg", save_crops: true });
  assert.match(text(detect), /识别完成：1 张图片，共 \d+ 个目标/);
  assert.ok(data(detect).images[0].detections.length >= 3, text(detect));
  assert.ok(await exists(`${data(detect).annotated_dir}/bus.jpg`), "标注图没有生成");
  record("detect_objects（含首次下载权重）", `${Math.round((Date.now() - started) / 1000)} 秒；${text(detect).split("\n")[1]}`);

  const cn = await client.ok("detect_objects", { source: "images/公交车 测试.jpg", classes: ["person"], conf: 0.5 });
  assert.ok(data(cn).images[0].detections.every((d) => d.class_name === "person"));
  record("中文文件名 + 按类别筛选");

  const video = await client.ok("detect_objects", { source: "视频/监控片段.mp4", sample_fps: 4, save_video: true });
  assert.match(text(video), /视频识别完成/);
  record("视频识别", text(video).split("\n")[0]);

  const track = await client.ok("detect_objects", { source: "视频/监控片段.mp4", track: true, max_seconds: 1.5 });
  assert.match(text(track), /去重后 \d+ 个目标/);
  record("视频跟踪");

  const ocr = await client.ok("read_text", { source: "images/发票.png" });
  assert.match(text(ocr), /视觉识别工作台/);
  record("read_text", text(ocr).split("\n")[0]);

  const pdf = await client.ok("read_text", { source: "docs/报销单据.pdf" });
  assert.match(text(pdf), /2026-12-13/);
  record("read_text（PDF）");

  const face = await client.ok("detect_faces", { source: "images/zidane.jpg" });
  assert.equal(data(face).images[0].count, 2, text(face));
  record("detect_faces", text(face).split("\n")[0]);

  await client.fails("enroll_face", { name: "测试甲", source: "faces/A.jpg" }, /authorized/);
  await client.fails("enroll_face", { name: "测试甲", source: "faces/A.jpg", authorized: false }, /授权|单独同意/);
  record("enroll_face 未授权时拒绝");

  await client.ok("enroll_face", { name: "测试甲", source: "faces/A.jpg", authorized: true });
  await client.ok("enroll_face", { name: "测试乙", source: "faces/B/B.jpg", authorized: true });
  const recognized = await client.ok("recognize_faces", { source: "images/zidane.jpg" });
  const people = data(recognized).summary.people.map((p) => p.name).sort();
  assert.deepEqual(people, [...["测试甲", "测试乙"]].sort(), text(recognized));
  record("enroll_face + recognize_faces", people.join("、"));

  const same = await client.ok("verify_face", { image_a: "faces/A.jpg", image_b: "faces/A2.jpg" });
  assert.equal(data(same).same_person, true, text(same));
  const diff = await client.ok("verify_face", { image_a: "faces/A.jpg", image_b: "faces/B/B.jpg" });
  assert.equal(data(diff).same_person, false, text(diff));
  record("verify_face", `同人 ${data(same).similarity}，不同人 ${data(diff).similarity}`);

  await client.fails("verify_face", { image_a: "images/zidane.jpg", image_b: "faces/A.jpg" }, /检测到 2 张人脸/);
  await client.ok("forget_face", { name: "测试甲" });
  record("verify_face 多人拒绝 + forget_face");

  const dataset = await client.ok("prepare_dataset", { source: "ds-flat", val_split: 0.25 });
  assert.ok(await exists(data(dataset).data_yaml), "data.yaml 没有生成");
  assert.ok(await exists(data(dataset).preview), "预览图没有生成");
  record("prepare_dataset", `${data(dataset).splits.train.images}/${data(dataset).splits.val.images} 张，${data(dataset).classes.length} 类`);

  await client.fails("prepare_dataset", { source: "ds-flat", output_dir: "../outside" }, /工作区内/);
  record("输出路径限制在工作区内");

  // 训练是后台任务：先拿到 job_id，再等待结果。
  const train = await client.ok("train_detector", { data: data(dataset).data_yaml, epochs: 3, imgsz: 64, device: "cpu", batch: 4 });
  assert.match(text(train), /任务还在后台运行/);
  const jobId = data(train).job_id;
  let done = null;
  for (let i = 0; i < 20 && !done; i += 1) {
    const response = await client.ok("vision_job", { job_id: jobId, wait: 60 });
    if (data(response).status === "done") done = response;
    else assert.match(text(response), /后台运行/);
  }
  assert.ok(done, "训练任务没有在限定时间内结束");
  assert.match(text(done), /训练完成：3\/3 轮/);
  const weights = data(done).weights.best;
  assert.ok(await exists(weights), "best.pt 没有生成");
  record("train_detector → vision_job", text(done).split("\n")[2]);

  // 已完成的训练不能续训（库会从头重训并覆盖结果）。
  await client.fails("train_detector", { data: data(dataset).data_yaml, name: data(done).run_dir.split("/").pop(), resume: true }, /已经完成/);
  record("已完成的训练拒绝续训");

  // 取消一个正在跑的训练，再续训到结束。
  const long = await client.ok("train_detector", { data: data(dataset).data_yaml, name: "cancel-me", epochs: 40, imgsz: 64, device: "cpu", batch: 4 });
  const longId = data(long).job_id;
  await new Promise((resolve) => setTimeout(resolve, 12_000));
  const cancelled = await client.ok("vision_job", { job_id: longId, action: "cancel" });
  assert.match(text(cancelled), /已取消/);
  const logs = await client.ok("vision_job", { job_id: longId, action: "logs", lines: 5 });
  assert.ok(Array.isArray(data(logs).lines));
  const resumed = await client.ok("train_detector", { data: data(dataset).data_yaml, name: "cancel-me", resume: true });
  let resumedDone = null;
  for (let i = 0; i < 30 && !resumedDone; i += 1) {
    const response = await client.ok("vision_job", { job_id: data(resumed).job_id, wait: 60 });
    if (data(response).status === "done") resumedDone = response;
  }
  assert.ok(resumedDone, "续训没有结束");
  assert.match(text(resumedDone), /训练完成：40\/40 轮/);
  record("取消训练后续训", text(resumedDone).split("\n")[0]);

  const evaluate = await client.ok("evaluate_detector", { model: weights, data: data(dataset).data_yaml });
  assert.match(text(evaluate), /评估完成/);
  record("evaluate_detector", text(evaluate).split("\n")[0].slice(0, 120));

  const exported = await client.ok("export_model", { model: weights, format: "onnx", data: data(dataset).data_yaml });
  assert.equal(data(exported).verification.kit_vs_ultralytics.passed, true, text(exported));
  assert.equal(data(exported).verification.passed, true, text(exported));
  assert.ok(await exists(`${data(exported).output_dir}/yolo_infer.py`), "部署包脚本没有生成");
  assert.ok(await exists(data(exported).readme), "部署包说明没有生成");
  record("export_model（onnx，自训模型）", text(exported).split("\n")[0]);

  // 预训练模型在样例图上有明确的目标：部署脚本必须和 Ultralytics 逐框一致，导出前后的高置信度目标也要对上。
  const pretrained = await client.ok("export_model", { model: "yolo26n", format: "onnx" });
  const verification = data(pretrained).verification;
  assert.equal(verification.passed, true, text(pretrained));
  assert.equal(verification.kit_vs_ultralytics.matched, 5, `部署脚本应与 Ultralytics 对上 5 个目标：${JSON.stringify(verification)}`);
  assert.ok(verification.export_vs_source.matched >= 4, `导出前后应至少对上 4 个目标：${JSON.stringify(verification.export_vs_source)}`);
  record("export_model（onnx，预训练 yolo26n）", `部署脚本一致 ${verification.kit_vs_ultralytics.matched}/5，导出前后一致 ${verification.export_vs_source.matched} 个`);

  const openvino = await client.ok("export_model", { model: weights, format: "openvino", quantize: "int8", data: data(dataset).data_yaml });
  assert.equal(data(openvino).verification.passed, true, text(openvino));
  assert.ok(data(openvino).model_info.input_shape, `OpenVINO 模型信息没读出来：${JSON.stringify(data(openvino).model_info)}`);
  record("export_model（openvino int8）", text(openvino).split("\n")[0]);

  await client.fails("export_model", { model: weights, format: "onnx", quantize: "int8" }, /校准数据/);
  await client.fails("export_model", { model: weights, format: "rknn" }, /需要在别的环境里导出/);
  await client.fails("export_model", { model: weights, format: "mp3" }, /不支持的|format/);
  await client.fails("export_model", { model: weights, format: "engine" }, /NVIDIA 显卡/);
  record("export_model 的拦截");

  const bench = await client.ok("benchmark_model", { model: `${data(exported).output_dir}/best.onnx`, runs: 5, warmup: 2 });
  assert.match(text(bench), /测速完成/);
  record("benchmark_model", text(bench).split("\n")[1]);

  const custom = await client.ok("detect_objects", { source: "images/bus.jpg", model: weights, imgsz: 64 });
  assert.match(text(custom), /识别完成/);
  record("用自训模型识别");

  const list = await client.ok("vision_job", {});
  assert.match(text(list), /最近的任务/);
  record("vision_job 列表");

  assert.deepEqual(client.problems, [], `协议层问题：${client.problems.join("；")}`);
  const produced = (await readdir(workspace)).filter((name) => name.startsWith("vision-")).join("、");
  console.log(`\n全部通过：${results.length} 项。产物目录：${produced}`);
  if (keep) console.log(`工作区和数据目录保留在：${root}`);
}

try {
  await main();
} catch (error) {
  console.error(`\n失败：${error?.stack ?? error}`);
  process.exitCode = 1;
  if (root) console.error(`现场保留在：${root}`);
} finally {
  await client?.stop?.();
  // 成功时默认删掉临时目录（加 --keep 保留）；失败时保留现场，上面已打印路径。
  if (root && !keep && process.exitCode !== 1) {
    await removeRoot().catch((error) => {
      console.error(`临时目录没有删干净，请手动删除：${error.path ?? root}（${error.code}）`);
      process.exitCode = 1;
    });
  }
}
