// Python 环境：找到基础解释器，给插件建一个独立的 venv 并按固定版本装依赖；或者直接用用户在配置里指定的现成环境。
// 插件自己的东西不往系统 Python 里装，也不改用户已有的环境。
import { spawn, spawnSync } from "node:child_process";
import { access, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Cancelled, ToolError } from "./errors.mjs";
import { cleanEnv } from "./text.mjs";

// torch / torchvision 单独装：CPU 版来自 PyPI，CUDA 版来自 PyTorch 官方的 cu134 索引（GTX 16 系及更新，计算能力 ≥ 7.5）。
export const TORCH = { torch: "2.15.0", torchvision: "0.29.2", cuda: "https://download.pytorch.org/whl/cu134", minCompute: 7.5 };
const MIN_MINOR = 11;
const INDEXES = { pypi: "https://pypi.org/simple", tsinghua: "https://pypi.tuna.tsinghua.edu.cn/simple", aliyun: "https://mirrors.aliyun.com/pypi/simple/" };
// 运行时缺一不可的包；其余（openvino、nncf、onnxslim）只在对应功能用到时才检查。
export const REQUIRED = ["ultralytics", "torch", "onnx", "onnxruntime", "cv2", "rapidocr", "pypdfium2", "lap"];
const PACKAGES = ["ultralytics", "torch", "torchvision", "onnx", "onnxslim", "onnxruntime", "openvino", "nncf", "cv2", "rapidocr", "numpy", "pypdfium2", "lap"];

const PROBE = "import json,sys;print(json.dumps({'v':list(sys.version_info[:2]),'exe':sys.executable}))";
const PACKAGE_PROBE = `
import importlib, json, sys
out = {"python": "%d.%d.%d" % sys.version_info[:3], "executable": sys.executable, "packages": {}}
for name in ${JSON.stringify(PACKAGES)}:
    try:
        module = importlib.import_module(name)
        out["packages"][name] = str(getattr(module, "__version__", "ok"))
    except BaseException:
        out["packages"][name] = None
try:
    import torch
    (torch.ones((64, 64)) @ torch.ones((64, 64))).sum().item()
    out["cuda"] = torch.cuda.is_available()
    out["gpu"] = [torch.cuda.get_device_name(i) for i in range(torch.cuda.device_count())]
except BaseException:
    out["cuda"] = False
    out["gpu"] = []
print("@@" + json.dumps(out))
`;

function parseInterpreter(text) {
  for (const line of String(text ?? "").trim().split(/\r?\n/).reverse()) {
    try {
      const value = JSON.parse(line);
      if (Array.isArray(value.v) && value.exe) return value;
    } catch {
      // 不是探针输出的行
    }
  }
  return null;
}

function capture(cmd, args, { cwd, env, timeoutMs = 20_000 } = {}) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      resolve({ code, stdout, stderr });
    };
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      resolve({ code: -1, stdout: "", stderr: String(error?.message ?? error) });
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish(-1);
    }, timeoutMs);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      stderr += String(error?.message ?? error);
      finish(-1);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish(code);
    });
  });
}

function killTree(pid, platform) {
  if (!pid) return;
  try {
    if (platform === "win32") spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).unref();
    else {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        process.kill(pid, "SIGKILL");
      }
    }
  } catch {
    // 已经退出
  }
}

export function createPyEnv({ env = process.env, dataDir, pluginRoot, platform = process.platform }) {
  const managed = cleanEnv(env.VISION_MANAGE_ENV)?.toLowerCase() !== "false";
  const envDir = join(dataDir, "env");
  const venvPython = platform === "win32" ? join(envDir, "Scripts", "python.exe") : join(envDir, "bin", "python");
  const tmpDir = join(dataDir, "tmp");
  const requirements = join(pluginRoot, "requirements.txt");
  let cache = null;

  const exists = (path) => access(path).then(() => true, () => false);

  function which(name) {
    const result = spawnSync(platform === "win32" ? "where" : "which", [name], { encoding: "utf8", timeout: 10_000, windowsHide: true });
    return result.status === 0 ? (result.stdout || "").split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? null : null;
  }

  async function interpreterOf(value) {
    // 配置里可以填解释器的完整路径，也可以填一个环境目录（venv / conda）。
    if (/\.(exe|py|bat|cmd)$/i.test(value) || value.includes("/") || value.includes("\\")) {
      if (await exists(value)) return value;
      for (const suffix of [["python.exe"], ["Scripts", "python.exe"], ["bin", "python"], ["python"]]) {
        if (await exists(join(value, ...suffix))) return join(value, ...suffix);
      }
    }
    return null;
  }

  function candidates() {
    const list = [];
    const external = cleanEnv(env.VISION_PYTHON);
    if (external) list.push({ value: external, pre: [], source: "配置里指定的 Python", required: true });
    const home = env.USERPROFILE || env.HOME || homedir();
    list.push({ value: join(home, ".zcode", "preinstalled-tools", "production", "bin", platform === "win32" ? "zcode-python.exe" : "zcode-python"), pre: [], source: "ZCode 自带的 Python" });
    list.push({ value: "zcode-python", pre: [], source: "ZCode 自带的 Python" });
    const system = which("python");
    // Windows 应用商店的 python.exe 只是个占位程序，真正运行会报错或弹出商店。
    if (system && !/WindowsApps/i.test(system)) list.push({ value: system, pre: [], source: "系统里的 Python" });
    list.push({ value: "py", pre: ["-3"], source: "Python 启动器" });
    const python3 = which("python3");
    if (python3) list.push({ value: python3, pre: [], source: "系统里的 Python" });
    return list;
  }

  async function findBase() {
    let outdated = null;
    for (const candidate of candidates()) {
      const exe = isAbsolute(candidate.value) || /[\\/]/.test(candidate.value) ? await interpreterOf(candidate.value) : candidate.value;
      if (!exe) {
        if (candidate.required) return { error: `配置里指定的 Python 找不到：${candidate.value}`, hint: "在「设置 → 插件 → 视觉识别工作台」里把 python_path 改成 python.exe 的完整路径，或清空后自动查找。" };
        continue;
      }
      const found = parseInterpreter((await capture(exe, [...candidate.pre, "-I", "-c", PROBE], { env, timeoutMs: 20_000 })).stdout);
      if (!found) {
        if (candidate.required) return { error: `配置里指定的 Python 无法运行：${candidate.value}`, hint: "确认路径指向 python.exe（或一个 venv / conda 环境目录）。" };
        continue;
      }
      const [major, minor] = found.v;
      if (major > 3 || (major === 3 && minor >= MIN_MINOR)) return { exe, pre: candidate.pre, version: found.v, source: candidate.source };
      outdated ??= { version: found.v, source: candidate.source };
    }
    return {
      error: outdated
        ? `找到的 Python 是 ${outdated.version.join(".")}（来自${outdated.source}），这个插件需要 3.${MIN_MINOR} 或更新的版本。`
        : "没有找到可用的 Python。",
      hint: "安装 Python 3.12（python.org 或微软商店），或在插件配置的 python_path 里填一个已有环境的路径。",
    };
  }

  function childEnv() {
    return {
      ...env,
      YOLO_CONFIG_DIR: join(dataDir, "ultralytics"), // 配置和字体收进插件数据目录
      YOLO_AUTOINSTALL: "false", // 缺依赖时直接报错，由 vision_setup 决定装什么
      YOLO_OFFLINE: "true", // 运行时不联网
      ULTRALYTICS_SAFE_LOAD: "1", // .pt 只按白名单方式加载
      PYTHONIOENCODING: "utf-8",
    };
  }

  async function probePackages(python) {
    await mkdir(tmpDir, { recursive: true });
    const out = await capture(python, ["-I", "-c", PACKAGE_PROBE], { cwd: tmpDir, env: childEnv(), timeoutMs: 120_000 });
    const line = out.stdout.split(/\r?\n/).find((text) => text.startsWith("@@"));
    if (!line) return null;
    try {
      return JSON.parse(line.slice(2));
    } catch {
      return null;
    }
  }

  function gpuInfo() {
    const result = spawnSync("nvidia-smi", ["--query-gpu=name,compute_cap,memory.total,driver_version", "--format=csv,noheader"], { encoding: "utf8", timeout: 15_000, windowsHide: true });
    if (result.status !== 0 || !result.stdout?.trim()) return [];
    return result.stdout.trim().split(/\r?\n/).map((line) => {
      const [name, cap, memory, driver] = line.split(",").map((part) => part.trim());
      return { name, compute_cap: cap, memory: memory.replace(/\s+/g, " "), driver, supported: Number(cap) >= TORCH.minCompute };
    });
  }

  async function status({ refresh = false } = {}) {
    if (cache && !refresh && Date.now() - cache.at < 10 * 60_000) return cache.value;
    const base = await findBase();
    const external = cleanEnv(env.VISION_PYTHON);
    let python = null;
    if (managed) python = (await exists(venvPython)) ? venvPython : null;
    else if (base.exe) python = base.exe;
    const value = { mode: managed ? "managed" : "external", base, python, env_dir: managed ? envDir : null, data_dir: dataDir };
    if (!python || !base.exe) Object.assign(value, { ready: false, reason: managed ? "not_set_up" : "no_python", missing: [...REQUIRED], packages: {}, cuda: false, gpu: [], gpus: gpuInfo() });
    else {
      const probe = await probePackages(python);
      const missing = probe ? REQUIRED.filter((name) => !probe.packages[name]) : [...REQUIRED];
      Object.assign(value, {
        ready: Boolean(probe) && missing.length === 0,
        reason: !probe ? "probe_failed" : missing.length ? "missing_packages" : null,
        missing,
        packages: probe?.packages ?? {},
        cuda: Boolean(probe?.cuda),
        gpu: probe?.gpu ?? [],
        python_version: probe?.python ?? null,
        gpus: gpuInfo(),
      });
    }
    cache = { at: Date.now(), value };
    return value;
  }

  function pipIndex() {
    const explicit = cleanEnv(env.VISION_PIP_INDEX);
    if (explicit) return INDEXES[explicit] ?? explicit;
    const locale = env.ZCODE_CLIENT_LANGUAGE || env.LANG || env.LC_ALL || "";
    // 国内网络从官方源下载大包非常慢（实测几十 KB/s），中文环境默认走清华镜像。
    return /^zh/i.test(locale) ? INDEXES.tsinghua : INDEXES.pypi;
  }

  function altIndex(url) {
    return url === INDEXES.tsinghua ? INDEXES.pypi : INDEXES.tsinghua;
  }

  async function runPip(python, args, ctx) {
    // 全新安装时 tmp 目录还不存在，而工作目录不存在会让 spawn 直接报 ENOENT。
    await mkdir(tmpDir, { recursive: true });
    return new Promise((resolve, reject) => {
      const command = [python, "-I", "-m", "pip", "install", "--disable-pip-version-check", "--progress-bar", "on", "--retries", "2", "--timeout", "30", ...args];
      ctx.log(`$ pip ${args.filter((a) => !a.includes("://")).join(" ")}`);
      let child;
      try {
        child = spawn(command[0], command.slice(1), { cwd: tmpDir, env: childEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      } catch (error) {
        reject(new ToolError("启动 pip 失败。", String(error?.message ?? error)));
        return;
      }
      ctx.setPid?.(child.pid);
      let buffer = "";
      let stage = "安装依赖";
      const onAbort = () => {
        killTree(child.pid, platform);
        reject(new Cancelled());
      };
      ctx.signal?.addEventListener("abort", onAbort, { once: true });
      const consume = (chunk) => {
        buffer += chunk.toString("utf8");
        const parts = buffer.split(/[\r\n]+/);
        buffer = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").trim();
          if (!line) continue;
          ctx.log(line);
          if (/^Collecting /.test(line)) stage = "解析依赖";
          else if (/^Installing collected/.test(line)) stage = "安装";
          else if (/^Successfully /.test(line)) stage = "安装完成";
        }
        // 进度条用回车刷新，留在 buffer 的最后一段里。
        if (/(\d+)%/.test(buffer)) stage = "下载安装包";
        const percent = /(\d+)%/.exec(buffer);
        ctx.progress({ stage, detail: buffer.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").trim().slice(-120) || null, percent: percent ? Number(percent[1]) : null });
      };
      child.stdout.on("data", consume);
      child.stderr.on("data", consume);
      const timer = setTimeout(() => {
        killTree(child.pid, platform);
        reject(new ToolError("pip 安装超时（60 分钟没有结束）。", "看任务日志确认卡在哪一步；网络慢时可以重试，已下载的包会复用。"));
      }, 60 * 60_000);
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error?.code === "ENOENT" ? new ToolError(`找不到解释器：${python}`, "独立环境可能不完整。重新调用 vision_setup 会重建它。") : new ToolError("运行 pip 失败。", String(error?.message ?? error)));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        ctx.signal?.removeEventListener("abort", onAbort);
        if (ctx.signal?.aborted) {
          reject(new Cancelled());
          return;
        }
        resolve(code === 0);
      });
    });
  }

  /** 装环境。在后台任务里调用，ctx 提供 log / progress / signal。返回给用户看的摘要。 */
  async function setup({ gpu = false, packages = [], ctx }) {
    const base = await findBase();
    if (base.error) throw new ToolError(base.error, base.hint);
    const gpus = gpuInfo();
    if (gpu && !gpus.length) throw new ToolError("选择了 GPU 版，但没有检测到 NVIDIA 显卡或驱动。", "确认 nvidia-smi 能正常输出；只用 CPU 就不要传 gpu=true。");
    if (gpu && !gpus[0].supported) {
      throw new ToolError(
        `显卡「${gpus[0].name}」的计算能力是 ${gpus[0].compute_cap}，低于 ${TORCH.minCompute}，当前的 CUDA 版 PyTorch 已不支持它。`,
        "请用 CPU 版（不传 gpu），或在插件配置里把 torch_index 指向仍支持它的旧版索引（如 https://download.pytorch.org/whl/cu126，torch 需降到 2.14.1 及以下）。",
      );
    }
    if (!managed) {
      const state = await status({ refresh: true });
      if (!state.python) throw new ToolError("外部环境模式下没有可用的 Python。", "在插件配置的 python_path 里填一个已有环境的路径。");
      if (state.ready) return { mode: "external", python: state.python, packages: state.packages, cuda: state.cuda, gpu: state.gpu, already_ready: true };
      throw new ToolError(
        `外部环境 ${state.python} 缺少依赖：${state.missing.join("、")}`,
        `这是你自己维护的环境，插件不会改动它。可以手动执行：\n"${state.python}" -m pip install -r "${requirements}"`,
      );
    }

    // 1. 独立环境
    let python = (await exists(venvPython)) ? venvPython : null;
    if (python && !parseInterpreter((await capture(python, ["-I", "-c", PROBE], { env })).stdout)) python = null; // 坏了就重建
    if (!python) {
      ctx.progress({ stage: "创建独立环境", detail: base.source, percent: 2 });
      await rm(envDir, { recursive: true, force: true }).catch(() => {});
      const made = await capture(base.exe, [...base.pre, "-m", "venv", envDir], { env, timeoutMs: 300_000 });
      if (!(await exists(venvPython))) {
        throw new ToolError("创建独立环境失败。", `用 ${base.exe} 创建 venv 没有成功：${(made.stderr || made.stdout).trim().slice(-300) || "没有输出"}\n也可以在插件配置里把 manage_env 设为 false，并在 python_path 里填一个已装好依赖的环境。`);
      }
      python = venvPython;
    }

    // 2. 依赖：先 torch（决定 CPU / CUDA 版本），再其余。失败时换一个软件源重试一次。
    const index = cleanEnv(env.VISION_TORCH_INDEX) || pipIndex();
    const steps = [
      gpu
        ? { label: `PyTorch ${TORCH.torch}（CUDA 版）`, args: ["--index-url", TORCH.cuda, `torch==${TORCH.torch}`, `torchvision==${TORCH.torchvision}`] }
        : { label: `PyTorch ${TORCH.torch}（CPU 版）`, args: [`torch==${TORCH.torch}`, `torchvision==${TORCH.torchvision}`, "--index-url", index] },
      { label: "识别、OCR、导出等依赖", args: ["--index-url", index, "-r", requirements, ...packages] },
    ];
    for (const step of steps) {
      ctx.progress({ stage: step.label, percent: null });
      let ok = await runPip(python, step.args, ctx);
      if (!ok && !gpu) {
        const alternative = altIndex(step.args[step.args.indexOf("--index-url") + 1]);
        ctx.log(`换一个软件源重试：${alternative}`);
        ok = await runPip(python, step.args.map((arg, i) => (step.args[i - 1] === "--index-url" ? alternative : arg)), ctx);
      }
      if (!ok) throw new ToolError(`安装「${step.label}」没有成功。`, "看任务日志末尾的 pip 报错（vision_job 的 action=logs）。多半是网络问题：重试一次，或在插件配置里换一个 pip_index。");
    }

    // 3. 体检
    cache = null;
    const state = await status({ refresh: true });
    if (!state.ready) throw new ToolError(`环境装好了，但还缺依赖：${state.missing.join("、")}。`, "看任务日志末尾的 pip 报错（vision_job 的 action=logs）。");
    return {
      mode: "managed",
      python,
      env_dir: envDir,
      packages: state.packages,
      cuda: state.cuda,
      gpu: state.gpu,
      torch: gpu ? "CUDA 版" : "CPU 版",
      hardware_gpu: gpus[0] ? { name: gpus[0].name, memory: gpus[0].memory } : null,
    };
  }

  async function ensureTmp() {
    await mkdir(tmpDir, { recursive: true });
    return tmpDir;
  }

  /** 环境没就绪时给出下一步该怎么做。 */
  function notReadyError(state) {
    if (state.mode === "external" && state.base?.error) return new ToolError(state.base.error, state.base.hint);
    if (state.reason === "not_set_up") {
      return new ToolError("视觉识别环境还没有安装。", '先调用 vision_setup（会下载约 1 GB 的依赖，装进插件自己的独立环境，不动系统 Python）。有 NVIDIA 显卡且需要训练时传 gpu=true。');
    }
    if (state.reason === "no_python") return new ToolError(state.base.error, state.base.hint);
    if (state.reason === "probe_failed") return new ToolError("Python 环境无法启动。", "重新调用 vision_setup 修复；仍然失败时看任务日志。");
    return new ToolError(`视觉识别环境缺少依赖：${state.missing.join("、")}。`, "调用 vision_setup 补齐（已装好的部分会跳过）。");
  }

  /** 当前应该用来跑命令的解释器路径；环境没装好时返回 null。 */
  async function activePython() {
    return (await status()).python;
  }

  return { status, setup, findBase, activePython, childEnv, ensureTmp, venvPython, envDir, tmpDir, managed, gpuInfo, notReadyError, invalidate: () => (cache = null) };
}
