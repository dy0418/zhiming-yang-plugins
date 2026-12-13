// 首次安装冒烟：走用户第一次使用时的真实路径——自动查找 Python、创建独立环境、联网安装依赖，然后做一次识别。
// 会下载约 1 GB 的依赖和模型权重，需要几分钟。运行：
//   node test/smoke-setup.mjs <素材目录> [--gpu] [--keep]
// 素材目录里要有 images/bus.jpg。不要同时跑别的冒烟。加 --keep 保留装好的环境（默认跑完删掉）。
import assert from "node:assert/strict";
import { cp, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, "..", "mcp", "server.mjs");
const [fixtures, ...flags] = process.argv.slice(2);
const gpu = flags.includes("--gpu");
if (!fixtures) {
  console.error("用法：node test/smoke-setup.mjs <素材目录> [--gpu] [--keep]");
  process.exit(2);
}
let client = null;
let root = null;

function createClient(env, cwd) {
  const child = spawn(process.execPath, [SERVER], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  const waiters = new Map();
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
        continue;
      }
      const waiter = waiters.get(message.id);
      if (waiter) {
        waiters.delete(message.id);
        waiter.resolve(message);
      }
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
    async call(name, args) {
      const response = await rpc("tools/call", { name, arguments: args });
      if (response.error) throw new Error(`协议错误：${JSON.stringify(response.error)}`);
      return response.result;
    },
    stderr: () => stderr,
    stop: () =>
      new Promise((resolve) => {
        child.once("close", resolve);
        child.stdin.end();
      }),
  };
}

async function main() {
  root = await mkdtemp(join(tmpdir(), "vision-setup-smoke-"));
  const workspace = join(root, "workspace");
  await cp(join(fixtures, "images"), join(workspace, "images"), { recursive: true });
  // 和真实安装一样：不指定 Python、不关掉自管环境，只给数据目录和工作区。
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VISION_|YOLO_|ULTRALYTICS_)/.test(key)));
  client = createClient({ ...inherited, ZCODE_PROJECT_DIR: workspace, VISION_DATA_DIR: join(root, "data") }, workspace);
  const text = (response) => response.content[0].text;
  const data = (response) => response.structuredContent ?? {};
  const ok = async (name, args) => {
    const response = await client.call(name, args);
    assert.notEqual(response.isError, true, `${name}: ${text(response)}`);
    return response;
  };
  await client.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "setup-smoke", version: "0" } });

  const before = await ok("vision_status", {});
  assert.equal(data(before).ready, false, "干净的数据目录下环境不应是就绪的");
  assert.equal(data(before).mode, "managed");
  console.log(`  ok  vision_status（安装前）：${text(before).split("\n")[0]}`);

  const refused = await client.call("detect_objects", { source: "images/bus.jpg" });
  assert.equal(refused.isError, true);
  assert.match(text(refused), /vision_setup/);
  console.log("  ok  环境没装好时识别类工具给出安装指引");

  const started = Date.now();
  const setup = await ok("vision_setup", gpu ? { gpu: true } : {});
  assert.match(text(setup), /任务还在后台运行/);
  const jobId = data(setup).job_id;
  let done = null;
  let lastStage = "";
  for (let i = 0; i < 240 && !done; i += 1) {
    const response = await ok("vision_job", { job_id: jobId, wait: 30 });
    const stage = `${data(response).progress?.stage ?? ""} ${data(response).progress?.detail ?? ""}`.slice(0, 90);
    if (stage !== lastStage && stage.trim()) {
      console.log(`      ${(i * 30 + "s").padStart(5)} ${stage}`);
      lastStage = stage;
    }
    if (data(response).status === "done") done = response;
    if (data(response).status === "failed" || data(response).status === "cancelled") {
      const logs = await ok("vision_job", { job_id: jobId, action: "logs", lines: 30 });
      throw new Error(`安装失败：${text(response)}\n${text(logs)}`);
    }
  }
  assert.ok(done, "安装没有在 2 小时内结束");
  console.log(`  ok  vision_setup 完成（${Math.round((Date.now() - started) / 1000)} 秒，${gpu ? "CUDA 版" : "CPU 版"}）：${text(done).split("\n").join(" | ")}`);

  const after = await ok("vision_status", {});
  assert.equal(data(after).ready, true, text(after));
  console.log(`  ok  vision_status（安装后）：${text(after).split("\n").slice(0, 2).join(" | ")}`);
  if (gpu) assert.equal(data(after).cuda, true, "装了 CUDA 版但 vision_status 显示不可用");

  const detect = await ok("detect_objects", { source: "images/bus.jpg", wait: 300 });
  assert.match(text(detect), /识别完成：1 张图片/);
  assert.ok(data(detect).images[0].detections.length >= 3, text(detect));
  console.log(`  ok  detect_objects：${text(detect).split("\n")[0]}`);

  console.log(`\n全部通过。数据目录：${join(root, "data")}`);
}

try {
  await main();
} catch (error) {
  console.error(`\n失败：${error?.stack ?? error}`);
  if (client?.stderr()) console.error(client.stderr().slice(-2000));
  process.exitCode = 1;
  if (root) console.error(`现场保留在：${root}`);
} finally {
  await client?.stop();
  // 默认清掉装好的环境（约 1.5 GB）；加 --keep 保留下来查看。
  // 刚跑完的 Python 进程可能还没退出，环境里的 DLL 仍被占用：带重试地删，删不掉就报出来并让这次运行算失败。
  if (root && !flags.includes("--keep")) {
    const target = root;
    root = null;
    await rm(target, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }).catch((error) => {
      console.error(`临时目录没有删干净，请手动删除：${error.path ?? target}（${error.code}）`);
      process.exitCode = 1;
    });
  }
}
