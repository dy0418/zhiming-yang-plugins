// 工具层：参数校验 → 解析模型和路径 → 起后台任务跑运行时 → 整理给 Agent 看的结果。
// 能在本地拦下的问题（越界的输出路径、不存在的文件、拼错的类别名、不支持的平台）都在启动 Python 之前拦下。
import { mkdir, readFile, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DEFAULT_WEIGHT, WEIGHTS } from "./assets.mjs";
import { Cancelled, ToolError } from "./errors.mjs";
import { isEmptyDir, pathInfo, resolveInput, resolveInside } from "./fsx.mjs";
import * as fmt from "./format.mjs";
import { cleanEnv, relativePath, serverText, serverToken, slug, wellFormed } from "./text.mjs";

const MAX_WAIT = 300;
const FORMATTERS = {
  detect: fmt.detect,
  ocr: fmt.ocr,
  face_detect: fmt.faceDetect,
  face_enroll: fmt.faceEnroll,
  face_recognize: fmt.faceRecognize,
  face_verify: fmt.faceVerify,
  face_forget: fmt.faceForget,
  dataset: fmt.dataset,
  train: fmt.train,
  evaluate: fmt.evaluate,
  export: fmt.exportModel,
  benchmark: fmt.benchmark,
  setup: fmt.setup,
};
const TRAIN_OVERRIDES = ["amp", "batch", "bgr", "cache", "close_mosaic", "copy_paste", "cos_lr", "degrees", "deterministic", "epochs", "fliplr", "flipud", "fraction", "freeze", "hsv_h", "hsv_s", "hsv_v", "imgsz", "lr0", "lrf", "mixup", "momentum", "mosaic", "multi_scale", "optimizer", "patience", "perspective", "plots", "rect", "save_period", "scale", "seed", "shear", "translate", "val", "warmup_epochs", "weight_decay", "workers"];
// 与运行时 export.ATTEMPTABLE / ELSEWHERE 两张表一致。
const EXPORT_FORMATS = ["onnx", "openvino", "torchscript", "stedgeai", "engine", "ascend", "coreml", "litert", "edgetpu", "ncnn", "mnn", "rknn", "imx", "executorch", "paddle", "qnn", "hailo", "axelera", "xilinx", "deepx", "coreai", "nxp", "saved_model", "pb"];
// 需要先确认环境就绪的工具；环境、任务、安装这三个不需要。
const PYTHON_TOOLS = ["detect_objects", "read_text", "detect_faces", "enroll_face", "recognize_faces", "verify_face", "forget_face", "prepare_dataset", "train_detector", "evaluate_detector", "export_model", "benchmark_model"];

function codePointCount(text) {
  return text.length - (text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);
}

export function createTools({ jobs, assets, pyenv, runner, workspace, dataDir, env }) {
  let statePromise = null;
  // 环境状态每个进程只探一次（要启动一次 Python，几秒钟）；vision_setup 之后清掉重来。
  const state = () => (statePromise ??= pyenv.status().catch(() => ({ ready: false, reason: "probe_failed", missing: [] })));
  const resetState = () => {
    statePromise = null;
    pyenv.invalidate();
  };

  // ── 参数读取 ──

  function rejectUnknown(args, allowed) {
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new ToolError("参数必须是对象。");
    const unknown = Object.keys(args).filter((key) => !allowed.includes(key));
    if (unknown.length) {
      throw new ToolError(`不支持的参数：${unknown.slice(0, 5).map((key) => serverToken(key, 32) || "?").join("、")}。只支持 ${allowed.join("、")}。`);
    }
  }

  function stringArg(args, key, { required, max } = {}) {
    const value = args[key];
    if (value === undefined || value === null || value === "") {
      if (required) throw new ToolError(`${key} 不能为空。`);
      return undefined;
    }
    if (typeof value !== "string") throw new ToolError(`${key} 必须是字符串。`);
    const trimmed = value.trim();
    if (!trimmed) {
      if (required) throw new ToolError(`${key} 不能为空。`);
      return undefined;
    }
    if (trimmed.length > max && codePointCount(trimmed) > max) throw new ToolError(`${key} 超过 ${max} 字的上限。`);
    return trimmed;
  }

  function numberArg(args, key, { min, max, integer, label } = {}) {
    const value = args[key];
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value !== "number" || !Number.isFinite(value)) throw new ToolError(`${label ?? key} 必须是数字。`);
    if (integer && !Number.isInteger(value)) throw new ToolError(`${label ?? key} 必须是整数。`);
    if (value < min || value > max) throw new ToolError(`${label ?? key} 需在 ${min} 到 ${max} 之间。`);
    return value;
  }

  function booleanArg(args, key, label) {
    const value = args[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "boolean") throw new ToolError(`${label ?? key} 必须是布尔值。`);
    return value;
  }

  function listArg(args, key, { maxItems = 50, maxLength = 80, numbers = false } = {}) {
    const value = args[key];
    if (value === undefined || value === null || value === "") return undefined;
    if (!Array.isArray(value)) throw new ToolError(`${key} 必须是数组。`);
    if (value.length > maxItems) throw new ToolError(`${key} 最多 ${maxItems} 项。`);
    return value.map((item, index) => {
      const ok = typeof item === "string" ? item.trim().length > 0 && codePointCount(item.trim()) <= maxLength : numbers && typeof item === "number" && Number.isInteger(item);
      if (!ok) throw new ToolError(`${key} 的第 ${index + 1} 项${numbers ? "必须是类别序号（整数）或类别名" : "必须是非空字符串"}。`);
      return typeof item === "string" ? item.trim() : item;
    });
  }

  function waitArg(args, fallback) {
    const value = numberArg(args, "wait", { min: 0, max: MAX_WAIT, label: "wait（秒）" });
    return value === undefined ? fallback : value;
  }

  // ── 路径与任务 ──

  const rel = (path) => relativePath(path, workspace) ?? String(path);
  const context = () => ({
    workspace,
    data_dir: dataDir,
    tmp_dir: join(dataDir, "tmp"),
    weights_dir: join(dataDir, "weights"),
    models_dir: join(dataDir, "models"),
  });
  const roots = {
    output: join(workspace, "vision-output"),
    runs: join(workspace, "vision-runs"),
    exports: join(workspace, "vision-exports"),
    datasets: join(workspace, "vision-datasets"),
  };

  /** 新建一个输出目录：名字好认（类型-来源），重名时加 -2、-3。 */
  async function uniqueDir(root, kind, label) {
    const base = label ? `${kind}-${label}` : kind;
    for (let n = 1; ; n += 1) {
      const candidate = join(root, n === 1 ? base : `${base}-${n}`);
      if (await isEmptyDir(candidate)) {
        await mkdir(candidate, { recursive: true });
        return candidate;
      }
      if (n >= 99) throw new ToolError(`输出目录重名太多：${rel(join(root, base))}`, "把旧的输出目录挪走或改名再试。");
    }
  }

  async function outputDirArg(args, fallback) {
    const requested = stringArg(args, "output_dir", { max: 1024 });
    if (requested) return resolveInside(requested, "output_dir", workspace);
    return fallback();
  }

  async function waitOrAbort(job, seconds, signal) {
    if (!seconds || jobs.isTerminal(job)) return;
    let onAbort;
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(new Cancelled());
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
    try {
      await Promise.race([jobs.wait(job, seconds * 1000), aborted]);
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /** 环境没就绪时给出下一步该怎么做。 */
  async function requireReady() {
    const ready = await state();
    if (!ready.ready) throw pyenv.notReadyError(ready);
    return ready;
  }

  /** 起一个后台任务跑运行时命令；wait 秒内没跑完就先把任务 ID 返回。 */
  async function runPython(command, args, { title, wait = 90, signal, meta, dir }) {
    await requireReady();
    // 参数都已校验完、环境也就绪了，到这里才创建输出目录：参数错误不会留下空目录。
    if (dir) args.out_dir = await dir();
    const extra = typeof meta === "function" ? meta(args.out_dir) : meta;
    const job = await jobs.start({ kind: command, title, run: (ctx) => runner.run(command, args, { context: context(), meta: extra }, ctx) });
    await waitOrAbort(job, wait, signal);
    if (!jobs.isTerminal(job)) return { job, data: null };
    if (job.status !== "done") throw new ToolError(job.error?.message ?? "任务没有完成。", job.error?.hint ?? null);
    return { job, data: job.result };
  }

  function result(text, data) {
    return { content: [{ type: "text", text }], structuredContent: JSON.parse(wellFormed(JSON.stringify(data ?? {}))) };
  }

  function pendingResult(job, hint) {
    return result(fmt.pending(jobs.snapshot(job), hint), { job_id: job.id, status: "running", progress: jobs.snapshot(job).progress });
  }

  function sourceName(path) {
    return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  }

  /** 输出目录名用的标签：文件取不带扩展名的名字，目录取目录名。 */
  function labelOf(path) {
    return slug(sourceName(path).replace(/\.[A-Za-z0-9]{1,5}$/, ""));
  }

  // ── 模型文件 ──

  function presetOf(value) {
    const key = String(value ?? "").trim().toLowerCase().replace(/\.pt$/, "");
    return WEIGHTS[key] ? key : null;
  }

  /** model 参数：预训练模型名，或权重 / 导出模型文件（OpenVINO 目录也行）的路径。返回给运行时的参数。 */
  async function resolveModel(args, signal) {
    const value = stringArg(args, "model", { max: 4096 });
    const preset = presetOf(value ?? DEFAULT_WEIGHT);
    if (preset) {
      const weight = await assets.weight(preset, { signal });
      return {
        model: weight.path,
        name: preset,
        preset,
        spec: WEIGHTS[preset],
        notes: weight.downloaded ? [`已下载预训练权重 ${WEIGHTS[preset].file}（${weight.fromMirror ? "经镜像" : "从官方地址"}，SHA-256 校验通过）。`] : [],
      };
    }
    const path = await resolveInput(value, "model", workspace);
    const info = await pathInfo(path);
    if (info.isDir) {
      const hasXml = (await readdir(path)).some((name) => name.toLowerCase().endsWith(".xml"));
      if (!hasXml) throw new ToolError(`model 指向的目录里没有模型文件：${value}`, "OpenVINO 导出目录里有 .xml 和 .bin；其它情况请指向 .pt / .onnx 等文件。");
      return { model: path, name: sourceName(path), preset: null, notes: [] };
    }
    return { model: path, name: basename(path).replace(/\.pt$/i, ""), preset: null, notes: [] };
  }

  function modelDescription() {
    return `预训练模型名：yolo26n / yolo26s / yolo26m / yolo26l / yolo26x、yolo11n–x、yolov8n–x（识别 COCO 80 类，默认 yolo26n），或自训权重的 .pt 路径、导出模型（.onnx、OpenVINO 目录等）的路径。`;
  }

  function metaOf(...parts) {
    const notes = parts.flatMap((part) => part?.notes ?? []);
    return notes.length ? { notes } : {};
  }
  // ── 结果瘦身 ──

  /** structuredContent 里只放摘要和前面一部分明细，完整结果在 result.json 里。 */
  function trim(data, { listKey, item = (value) => value, max = 50 } = {}) {
    const out = { ...data };
    if (Array.isArray(out[listKey])) {
      out[listKey] = out[listKey].slice(0, max).map(item);
      if (data[listKey].length > max) out[`${listKey}_truncated`] = data[listKey].length;
    }
    if (Array.isArray(out.frames)) {
      out.frames = out.frames.slice(0, 200);
    }
    if (typeof out.text === "string" && out.text.length > 20000) out.text = `${out.text.slice(0, 20000)}…`;
    if (out.classes && Array.isArray(out.classes) && out.classes.length > 120) out.classes = out.classes.slice(0, 120);
    return out;
  }

  // ══════════ 环境与任务 ══════════

  async function visionStatus(args) {
    rejectUnknown(args, []);
    const [ready, weights, faceModels] = await Promise.all([state(), assets.cachedWeights(), assets.faceModelsCached()]);
    const gpus = pyenv.gpuInfo();
    const v = ready.packages ?? {};
    const lines = [];
    if (ready.base?.error) lines.push(`Python：${ready.base.error}`, `→ ${ready.base.hint}`);
    else lines.push(`Python：${ready.python ?? `还没有创建独立环境（将基于 ${ready.base?.exe} 创建）`}`);
    if (ready.ready) lines.push(`依赖：齐全（ultralytics ${v.ultralytics ?? "?"}、torch ${v.torch ?? "?"}、onnxruntime ${v.onnxruntime ?? "?"}、openvino ${v.openvino ?? "未装"}、rapidocr ${v.rapidocr ?? "?"}）。`);
    else if (ready.missing?.length) lines.push(`依赖：缺少 ${ready.missing.join("、")}。`);
    lines.push(gpus.length ? `显卡：${gpus.map((g) => `${g.name}，显存 ${g.memory}，计算能力 ${g.compute_cap}${g.supported ? "" : "（CUDA 版 PyTorch 已不支持）"}`).join("；")}。当前 PyTorch：${ready.cuda ? "CUDA 可用" : "CPU 版"}。` : "显卡：没有检测到 NVIDIA 显卡，训练和推理都用 CPU。");
    const cached = weights.filter((w) => w.present).map((w) => w.name);
    lines.push(`已缓存的预训练权重：${cached.length ? cached.join("、") : "无（第一次用到时自动下载并校验）"}。`);
    lines.push(`人脸模型：${faceModels.yunet && faceModels.sface ? "已就绪" : "第一次用到时自动下载并校验"}。`);
    const active = jobs.list(5).filter((job) => job.status === "running");
    if (active.length) lines.push(`进行中的任务：${active.map((job) => `${job.title}（${job.id}）`).join("；")}。`);
    if (!ready.ready) lines.push(`→ 下一步：调用 vision_setup${gpus.some((g) => g.supported) ? "（有 NVIDIA 显卡，需要训练时传 gpu=true）" : ""}。`);
    else lines.push("环境就绪，可以直接调用识别类工具。");
    return result(lines.join("\n"), {
      ready: Boolean(ready.ready),
      mode: ready.mode,
      python: ready.python ?? null,
      env_dir: ready.env_dir ?? null,
      missing: ready.missing ?? [],
      packages: v,
      cuda: Boolean(ready.cuda),
      gpus,
      cached_weights: cached,
      face_models: { yunet: faceModels.yunet, sface: faceModels.sface },
      data_dir: dataDir,
      output_dirs: Object.fromEntries(Object.entries(roots).map(([key, path]) => [key, rel(path)])),
    });
  }

  async function visionSetup(args, signal) {
    rejectUnknown(args, ["gpu", "packages", "wait"]);
    const packages = listArg(args, "packages", { maxItems: 30, maxLength: 120 }) ?? [];
    for (const spec of packages) {
      // 只收「包名[==版本]」这种写法：不许出现空格、路径、pip 选项，免得借它往安装命令里塞东西。
      if (!/^[A-Za-z0-9][A-Za-z0-9._\-\[\]<>=,!~;+]*$/.test(spec)) {
        throw new ToolError(`packages 里只能写包名和版本，例如 "ncnn" 或 "pnnx==20260526"：${serverText(spec, 60)}`);
      }
    }
    const gpu = booleanArg(args, "gpu", "gpu") ?? cleanEnv(env.VISION_GPU)?.toLowerCase() === "true";
    const running = jobs.list(5).find((job) => job.kind === "setup" && job.status === "running");
    if (running) return pendingResult(jobs.get(running.id), "装环境的任务已经在跑了，等它结束。");
    const job = await jobs.start({
      kind: "setup",
      title: gpu ? "安装视觉识别环境（CUDA 版）" : "安装视觉识别环境（CPU 版）",
      runner: "node",
      run: (ctx) => pyenv.setup({ gpu, packages, ctx }),
    });
    await waitOrAbort(job, waitArg(args, 0), signal);
    resetState();
    if (!jobs.isTerminal(job)) return pendingResult(job, "首次安装要下载约 1 GB（CUDA 版约 3 GB），通常几分钟。");
    if (job.status !== "done") throw new ToolError(job.error?.message ?? "安装没有完成。", job.error?.hint ?? null);
    return result(fmt.setup(job.result), { ...trim(job.result), job_id: job.id });
  }

  async function visionJob(args, signal) {
    rejectUnknown(args, ["job_id", "action", "wait", "lines"]);
    const id = stringArg(args, "job_id", { max: 80 });
    const action = stringArg(args, "action", { max: 10 }) ?? "status";
    if (!["status", "logs", "cancel"].includes(action)) throw new ToolError(`action 只支持 status、logs、cancel：${action}`);
    if (!id) {
      if (action !== "status") throw new ToolError("action=cancel / logs 时必须给 job_id。");
      const list = jobs.list(10);
      const lines = list.length ? list.map((job) => `- ${job.status === "running" ? "进行中" : job.status === "done" ? "已完成" : job.status === "cancelled" ? "已取消" : "失败"}：${job.title}（${job.id}）${job.detail ? `，${job.detail}` : ""}${job.error ? `，错误：${job.error.message}` : ""}`) : ["还没有任务。"];
      return result(list.length ? `最近的任务：\n${lines.join("\n")}` : lines[0], { jobs: list });
    }
    let record;
    try {
      record = jobs.get(id);
    } catch (error) {
      if (action === "status") {
        const list = jobs.list(10);
        throw new ToolError(`没有这个任务：${id}`, list.length ? `最近的任务 ID：${list.map((job) => `${job.id}（${job.title}）`).join("、")}。` : "目前没有任何任务。");
      }
      throw error;
    }
    if (action === "logs") {
      const lines = numberArg(args, "lines", { min: 1, max: 300, integer: true }) ?? 40;
      const tail = await jobs.tail(record, lines);
      return result(tail.length ? tail.join("\n") : "日志还是空的。", { job_id: id, lines: tail });
    }
    if (action === "cancel") {
      const snapshot = await jobs.cancel(record);
      return result(`已取消：${snapshot.title}。训练任务可以用 resume=true 从上一轮接着训。`, { job_id: id, status: snapshot.status });
    }
    await waitOrAbort(record, waitArg(args, 0), signal);
    const snapshot = jobs.snapshot(record);
    if (!jobs.isTerminal(record)) return result(fmt.pending(snapshot), { job_id: id, status: "running", progress: snapshot.progress });
    if (record.status !== "done") throw new ToolError(record.error?.message ?? "任务没有完成。", record.error?.hint ?? null);
    const data = await jobs.result(record);
    const text = FORMATTERS[record.kind]?.(data) ?? `任务完成。\n${serverText(JSON.stringify(data), 3000)}`;
    return result(text, { ...trim(data ?? {}), job_id: id, status: "done" });
  }

  // ══════════ 识别 ══════════

  async function detectObjects(args, signal) {
    rejectUnknown(args, ["source", "model", "conf", "iou", "imgsz", "classes", "max_det", "device", "save_crops", "annotate", "recursive", "limit", "sample_fps", "max_seconds", "max_frames", "track", "save_video", "wait"]);
    const sourcePath = stringArg(args, "source", { required: true, max: 4096 });
    const source = await resolveInput(sourcePath, "source", workspace);
    const model = await resolveModel(args, signal);
    const track = booleanArg(args, "track", "track");
    const sampleFps = numberArg(args, "sample_fps", { min: 0.1, max: 120 });
    if (track && sampleFps) throw new ToolError("track 和 sample_fps 不能同时用。", "跟踪要逐帧处理，抽样会让轨迹断开；用 max_seconds 控制处理的时长。");
    const pyArgs = {
      model: model.model,
      source,
      conf: numberArg(args, "conf", { min: 0.01, max: 1 }),
      iou: numberArg(args, "iou", { min: 0.1, max: 0.95 }),
      imgsz: numberArg(args, "imgsz", { min: 32, max: 4096, integer: true }),
      classes: listArg(args, "classes", { maxItems: 100, maxLength: 60, numbers: true }),
      max_det: numberArg(args, "max_det", { min: 1, max: 1000, integer: true }),
      device: stringArg(args, "device", { max: 16 }),
      save_crops: booleanArg(args, "save_crops", "save_crops"),
      annotate: booleanArg(args, "annotate", "annotate"),
      recursive: booleanArg(args, "recursive", "recursive"),
      limit: numberArg(args, "limit", { min: 1, max: 5000, integer: true }),
      sample_fps: sampleFps,
      max_seconds: numberArg(args, "max_seconds", { min: 1, max: 36000 }),
      max_frames: numberArg(args, "max_frames", { min: 1, max: 100000, integer: true }),
      track,
      save_video: booleanArg(args, "save_video", "save_video"),
    };
    const meta = (dir) => ({ notes: model.notes, crops_dir: pyArgs.save_crops ? join(dir, "crops") : undefined });
    const { job, data } = await runPython("detect", pyArgs, { dir: () => uniqueDir(roots.output, "detect", labelOf(source)), title: `识别 ${sourceName(source)}`, wait: waitArg(args, 90), signal, meta });
    if (!data) return pendingResult(job);
    return result(fmt.detect(data), trim(data, { listKey: "images", item: (value) => ({ ...value, detections: value.detections.slice(0, 60) }) }));
  }

  async function readText(args, signal) {
    rejectUnknown(args, ["source", "lang", "text_score", "det_side_len", "det_limit_type", "max_side", "pages", "max_pages", "limit", "recursive", "annotate", "wait"]);
    const sourcePath = stringArg(args, "source", { required: true, max: 4096 });
    const source = await resolveInput(sourcePath, "source", workspace);
    const limitType = stringArg(args, "det_limit_type", { max: 8 })?.toLowerCase();
    if (limitType && !["min", "max"].includes(limitType)) throw new ToolError("det_limit_type 只支持 min 或 max。");
    const pages = stringArg(args, "pages", { max: 200 });
    if (pages && !/^\d[\d,\s-]*$/.test(pages)) throw new ToolError(`pages 写法不对：${pages}`, '页码可以写 "1-3"、"1,3,5"，不填为全部。');
    const pyArgs = {
      source,
      lang: stringArg(args, "lang", { max: 24 }),
      text_score: numberArg(args, "text_score", { min: 0.1, max: 0.95 }),
      det_side_len: numberArg(args, "det_side_len", { min: 320, max: 4096, integer: true }),
      det_limit_type: limitType,
      max_side: numberArg(args, "max_side", { min: 400, max: 12000, integer: true }),
      pages,
      max_pages: numberArg(args, "max_pages", { min: 1, max: 2000, integer: true }),
      limit: numberArg(args, "limit", { min: 1, max: 3000, integer: true }),
      recursive: booleanArg(args, "recursive", "recursive"),
      annotate: booleanArg(args, "annotate", "annotate"),
    };
    const { job, data } = await runPython("ocr", pyArgs, { dir: () => uniqueDir(roots.output, "ocr", labelOf(source)), title: `识别文字 ${sourceName(source)}`, wait: waitArg(args, 90), signal, meta: {} });
    if (!data) return pendingResult(job);
    return result(fmt.ocr(data), trim(data, { listKey: "items", item: (value) => ({ ...value, lines: value.lines.slice(0, 200) }) }));
  }

  // ══════════ 人脸 ══════════

  async function faceAssets(signal) {
    const models = await assets.faceModels({ signal });
    return { models: { yunet: models.yunet, sface: models.sface }, notes: models.downloaded ? ["已下载人脸模型（YuNet 检测 + SFace 特征），SHA-256 校验通过。"] : [] };
  }

  async function detectFaces(args, signal) {
    rejectUnknown(args, ["source", "min_score", "recursive", "limit", "annotate", "wait"]);
    const sourcePath = stringArg(args, "source", { required: true, max: 4096 });
    const source = await resolveInput(sourcePath, "source", workspace);
    const assetsNow = await faceAssets(signal);
    const pyArgs = { source, models: assetsNow.models, min_score: numberArg(args, "min_score", { min: 0.1, max: 1 }), recursive: booleanArg(args, "recursive", "recursive"), limit: numberArg(args, "limit", { min: 1, max: 5000, integer: true }), annotate: booleanArg(args, "annotate", "annotate") };
    const { job, data } = await runPython("face_detect", pyArgs, { dir: () => uniqueDir(roots.output, "faces", labelOf(source)), title: `检测人脸 ${sourceName(source)}`, wait: waitArg(args, 90), signal, meta: metaOf(assetsNow) });
    if (!data) return pendingResult(job);
    return result(fmt.faceDetect(data), trim(data, { listKey: "images", item: (value) => ({ ...value, faces: value.faces.slice(0, 50) }) }));
  }

  async function enrollFace(args, signal) {
    rejectUnknown(args, ["name", "source", "min_score", "allow_multiple", "note", "authorized"]);
    if (args.authorized !== true) {
      throw new ToolError("登记人脸特征前需要确认授权：先向用户确认已获得本人（未成年人还需其监护人）的单独同意、并说明了用途，再带 authorized=true 调用。用户没有明确同意时不要登记。");
    }
    const name = stringArg(args, "name", { required: true, max: 60 });
    const sourcePath = stringArg(args, "source", { required: true, max: 4096 });
    const source = await resolveInput(sourcePath, "source", workspace);
    const assetsNow = await faceAssets(signal);
    const pyArgs = { name, source, models: assetsNow.models, min_score: numberArg(args, "min_score", { min: 0.1, max: 1 }), allow_multiple: booleanArg(args, "allow_multiple", "allow_multiple"), note: stringArg(args, "note", { max: 300 }) };
    const { job, data } = await runPython("face_enroll", pyArgs, { title: `登记人脸 ${name}`, wait: 120, signal, meta: metaOf(assetsNow) });
    if (!data) return pendingResult(job);
    return result(fmt.faceEnroll(data), trim(data));
  }

  async function recognizeFaces(args, signal) {
    rejectUnknown(args, ["source", "min_score", "threshold", "recursive", "limit", "annotate", "wait"]);
    const sourcePath = stringArg(args, "source", { required: true, max: 4096 });
    const source = await resolveInput(sourcePath, "source", workspace);
    const assetsNow = await faceAssets(signal);
    const pyArgs = { source, models: assetsNow.models, min_score: numberArg(args, "min_score", { min: 0.1, max: 1 }), threshold: numberArg(args, "threshold", { min: -1, max: 1 }), recursive: booleanArg(args, "recursive", "recursive"), limit: numberArg(args, "limit", { min: 1, max: 5000, integer: true }), annotate: booleanArg(args, "annotate", "annotate") };
    const { job, data } = await runPython("face_recognize", pyArgs, { dir: () => uniqueDir(roots.output, "face-match", labelOf(source)), title: `辨识人脸 ${sourceName(source)}`, wait: waitArg(args, 90), signal, meta: metaOf(assetsNow) });
    if (!data) return pendingResult(job);
    return result(fmt.faceRecognize(data), trim(data, { listKey: "images", item: (value) => ({ ...value, faces: value.faces.slice(0, 50) }) }));
  }

  async function verifyFace(args, signal) {
    rejectUnknown(args, ["image_a", "image_b", "min_score", "threshold", "allow_multiple", "annotate"]);
    const imageA = await resolveInput(stringArg(args, "image_a", { required: true, max: 4096 }), "image_a", workspace);
    const imageB = await resolveInput(stringArg(args, "image_b", { required: true, max: 4096 }), "image_b", workspace);
    const assetsNow = await faceAssets(signal);
    const pyArgs = { image_a: imageA, image_b: imageB, models: assetsNow.models, min_score: numberArg(args, "min_score", { min: 0.1, max: 1 }), threshold: numberArg(args, "threshold", { min: -1, max: 1 }), allow_multiple: booleanArg(args, "allow_multiple", "allow_multiple"), annotate: booleanArg(args, "annotate", "annotate") };
    const { job, data } = await runPython("face_verify", pyArgs, { dir: () => uniqueDir(roots.output, "face-verify"), title: "比对两张人脸", wait: 120, signal, meta: metaOf(assetsNow) });
    if (!data) return pendingResult(job);
    return result(fmt.faceVerify(data), trim(data));
  }

  async function forgetFace(args, signal) {
    rejectUnknown(args, ["name"]);
    const name = stringArg(args, "name", { required: true, max: 60 });
    const { job, data } = await runPython("face_forget", { name }, { title: `删除人脸 ${name}`, wait: 60, signal, meta: {} });
    if (!data) return pendingResult(job);
    return result(fmt.faceForget(data), trim(data));
  }

  // ══════════ 数据集与训练 ══════════

  async function prepareDataset(args, signal) {
    rejectUnknown(args, ["source", "output_dir", "classes", "class_file", "format", "val_split", "test_split", "seed", "background_ratio", "wait"]);
    const sourcePath = stringArg(args, "source", { required: true, max: 4096 });
    const source = await resolveInput(sourcePath, "source", workspace);
    if (!(await pathInfo(source)).isDir) throw new ToolError("source 需要是数据集目录（或里面有 data.yaml 的目录）。", "把图片和标注整理到一个目录里再传进来。");
    const valSplit = numberArg(args, "val_split", { min: 0.05, max: 0.5, label: "val_split" });
    const testSplit = numberArg(args, "test_split", { min: 0, max: 0.5, label: "test_split" });
    if ((valSplit ?? 0.15) + (testSplit ?? 0) > 0.6) throw new ToolError("val_split 与 test_split 之和不能超过 0.6。", "留足够的图片给训练集。");
    const format = stringArg(args, "format", { max: 12 })?.toLowerCase();
    if (format && !["auto", "yolo", "voc", "coco"].includes(format)) throw new ToolError("format 只支持 auto、yolo、voc、coco。");
    const classFile = stringArg(args, "class_file", { max: 4096 });
    const pyArgs = {
      source,
      classes: listArg(args, "classes", { maxItems: 2000, maxLength: 80 }),
      class_file: classFile ? await resolveInput(classFile, "class_file", workspace) : undefined,
      format,
      val_split: valSplit,
      test_split: testSplit,
      seed: numberArg(args, "seed", { min: 0, max: 2 ** 31 - 1, integer: true }),
      background_ratio: numberArg(args, "background_ratio", { min: 0, max: 1 }),
    };
    const { job, data } = await runPython("dataset_prepare", pyArgs, { dir: () => outputDirArg(args, () => uniqueDir(roots.datasets, labelOf(source))), title: `整理数据集 ${sourceName(source)}`, wait: waitArg(args, 120), signal, meta: {} });
    if (!data) return pendingResult(job);
    return result(fmt.dataset(data), trim(data));
  }

  /** 训练目录的进度：（计划的轮数, 已完成的轮数）。计划轮数读 args.yaml，已完成轮数是 results.csv 的行数。 */
  async function runProgress(runDir) {
    let planned = null;
    try {
      planned = Number(/^\s*epochs:\s*(\d+)\s*$/m.exec(await readFile(join(runDir, "args.yaml"), "utf8"))?.[1]) || null;
    } catch {
      // 还没有 args.yaml
    }
    let done = 0;
    try {
      done = Math.max(0, (await readFile(join(runDir, "results.csv"), "utf8")).split(/\r?\n/).filter((line) => line.trim()).length - 1);
    } catch {
      // 还没有 results.csv
    }
    return { planned, done };
  }

  async function trainDetector(args, signal) {
    rejectUnknown(args, ["data", "model", "name", "resume", "device", "epochs", "imgsz", "batch", "patience", "workers", "seed", "extra", "wait"]);
    const dataPath = stringArg(args, "data", { required: true, max: 4096 });
    const data = await resolveInput(dataPath, "data", workspace);
    const resume = booleanArg(args, "resume", "resume");
    const name = stringArg(args, "name", { max: 60 });
    if (name && /[\\/]|\.\.|:/.test(name)) throw new ToolError("name 只能是一个目录名，不能带路径。", "训练目录统一放在工作区的 vision-runs/ 下。");
    const model = resume ? null : await resolveModel(args, signal);
    // 先把所有参数校验完，再创建目录：参数错误不应留下空的训练目录。
    const extra = args.extra ?? {};
    if (typeof extra !== "object" || Array.isArray(extra)) throw new ToolError("extra 必须是对象（训练参数名到数值）。");
    for (const key of Object.keys(extra)) {
      if (!TRAIN_OVERRIDES.includes(key)) throw new ToolError(`不支持的训练参数：${serverToken(key, 40)}`, `extra 只接受这些：${TRAIN_OVERRIDES.join("、")}。`);
    }
    const pyArgs = {
      data,
      model: model?.model,
      resume,
      device: stringArg(args, "device", { max: 16 }),
      epochs: numberArg(args, "epochs", { min: 1, max: 10000, integer: true }),
      imgsz: numberArg(args, "imgsz", { min: 32, max: 4096, integer: true }),
      batch: numberArg(args, "batch", { min: -1, max: 1024, integer: true }),
      patience: numberArg(args, "patience", { min: 0, max: 10000, integer: true }),
      workers: numberArg(args, "workers", { min: 0, max: 64, integer: true }),
      seed: numberArg(args, "seed", { min: 0, max: 2 ** 31 - 1, integer: true }),
      extra,
    };
    if (pyArgs.batch === 0) throw new ToolError("batch 需在 -1（自动）或 1 到 1024 之间，不能是 0。");
    // 训练目录：续训时必须指向已有目录；否则新建，重名时加 -2、-3。
    let runDir;
    if (resume) {
      if (!name) throw new ToolError("resume=true 时需要用 name 指向上次的训练目录名。", "训练目录在工作区的 vision-runs/ 下；不确定名字就先看一下那个目录。");
      runDir = join(roots.runs, name);
      if (!(await pathInfo(join(runDir, "weights", "last.pt"))).exists) {
        throw new ToolError(`训练目录里没有可续训的权重：${rel(join(runDir, "weights", "last.pt"))}`, "续训需要上次训练留下的 weights/last.pt（至少训练完一轮才会有）。");
      }
      // 训练是后台任务、会立即返回任务 ID，所以这道检查必须在启动任务之前做。
      const progress = await runProgress(runDir);
      if (progress.planned && progress.done >= progress.planned) {
        throw new ToolError(
          `这次训练已经完成（${progress.done}/${progress.planned} 轮），没有可以续训的内容。`,
          `想在它的基础上继续训练：不要带 resume，把 model 设为 ${rel(join(runDir, "weights", "best.pt"))}，重新设置 epochs，作为新一轮训练。`,
        );
      }
    } else {
      const defaultName = `${slug(sourceName(dirname(data)), 20)}-${model.name}`;
      runDir = join(roots.runs, name ?? defaultName);
      if (!(await isEmptyDir(runDir))) {
        if (name) throw new ToolError(`训练目录已经存在且不是空的：${rel(runDir)}`, "换一个 name，或用 resume=true 接着上次的训练。");
        runDir = await uniqueDir(roots.runs, defaultName);
      } else {
        await mkdir(runDir, { recursive: true });
      }
    }
    pyArgs.run_dir = runDir;
    const { job, data: outcome } = await runPython("train", pyArgs, { title: `训练 ${sourceName(runDir)}`, wait: waitArg(args, 0), signal, meta: metaOf(model) });
    if (!outcome) return pendingResult(job, "训练通常要几分钟到几小时；用 vision_job(job_id, wait=300) 查进度（按轮次汇报）。");
    return result(fmt.train(outcome), trim(outcome));
  }

  async function evaluateDetector(args, signal) {
    rejectUnknown(args, ["model", "data", "split", "imgsz", "batch", "device", "wait"]);
    const data = await resolveInput(stringArg(args, "data", { required: true, max: 4096 }), "data", workspace);
    const model = await resolveModel(args, signal);
    const split = stringArg(args, "split", { max: 8 }) ?? "val";
    if (!["val", "test", "train"].includes(split)) throw new ToolError("split 只支持 val、test、train。");
    const pyArgs = { model: model.model, data, split, imgsz: numberArg(args, "imgsz", { min: 32, max: 4096, integer: true }), batch: numberArg(args, "batch", { min: 1, max: 256, integer: true }), device: stringArg(args, "device", { max: 16 }) };
    const { job, data: outcome } = await runPython("evaluate", pyArgs, { dir: () => uniqueDir(roots.output, "eval", slug(model.name)), title: `评估 ${model.name}`, wait: waitArg(args, 120), signal, meta: metaOf(model) });
    if (!outcome) return pendingResult(job);
    return result(fmt.evaluate(outcome), trim(outcome));
  }

  async function exportModel(args, signal) {
    rejectUnknown(args, ["model", "format", "output_dir", "quantize", "nms", "imgsz", "dynamic", "simplify", "opset", "batch", "data", "name", "device", "verify", "check_accuracy", "force", "wait"]);
    const model = await resolveModel(args, signal);
    const format = stringArg(args, "format", { required: true, max: 16 })?.toLowerCase();
    if (!EXPORT_FORMATS.includes(format)) throw new ToolError(`不支持的导出格式：${format}`, `可选：${EXPORT_FORMATS.join("、")}。`);
    const quantize = (stringArg(args, "quantize", { max: 8 }) ?? "fp32").toLowerCase();
    if (!["fp32", "fp16", "int8", "w8a16", "w8a32"].includes(quantize)) throw new ToolError("quantize 只支持 fp32、fp16、int8、w8a16、w8a32。");
    const nms = (stringArg(args, "nms", { max: 8 }) ?? "raw").toLowerCase();
    if (!["raw", "true", "false"].includes(nms)) throw new ToolError('nms 只支持 raw（默认，需要 NMS）、true（内嵌 NMS）、false（免 NMS 的端到端输出，YOLO26）。');
    const dataPath = stringArg(args, "data", { max: 4096 });
    if ((quantize === "int8" || quantize.startsWith("w8a")) && !dataPath) {
      throw new ToolError("INT8 量化导出需要校准数据，但没有给 data。", "传 data=<prepare_dataset 生成的 data.yaml>：会用验证集图片统计数值范围。没有校准数据时库会联网下载一个通用数据集，和你的场景对不上。");
    }
    const pyArgs = {
      model: model.model,
      format,
      quantize,
      nms,
      imgsz: numberArg(args, "imgsz", { min: 32, max: 4096, integer: true }),
      dynamic: booleanArg(args, "dynamic", "dynamic"),
      simplify: booleanArg(args, "simplify", "simplify"),
      opset: numberArg(args, "opset", { min: 9, max: 30, integer: true }),
      batch: numberArg(args, "batch", { min: 1, max: 64, integer: true }),
      data: dataPath ? await resolveInput(dataPath, "data", workspace) : undefined,
      name: stringArg(args, "name", { max: 40 }),
      device: stringArg(args, "device", { max: 16 }),
      verify: booleanArg(args, "verify", "verify"),
      check_accuracy: booleanArg(args, "check_accuracy", "check_accuracy"),
      force: booleanArg(args, "force", "force"),
    };
    const { job, data: outcome } = await runPython("export", pyArgs, { dir: () => outputDirArg(args, () => uniqueDir(roots.exports, `${slug(model.name, 32)}-${format}${quantize !== "fp32" ? `-${quantize}` : ""}${nms !== "raw" ? `-nms-${nms}` : ""}`)), title: `导出 ${model.name} → ${format}`, wait: waitArg(args, 120), signal, meta: metaOf(model) });
    if (!outcome) return pendingResult(job);
    return result(fmt.exportModel(outcome), trim(outcome));
  }

  async function benchmarkModel(args, signal) {
    rejectUnknown(args, ["model", "imgsz", "warmup", "runs", "device", "wait"]);
    const model = await resolveModel(args, signal);
    const pyArgs = { model: model.model, imgsz: numberArg(args, "imgsz", { min: 32, max: 4096, integer: true }), warmup: numberArg(args, "warmup", { min: 1, max: 100, integer: true }), runs: numberArg(args, "runs", { min: 3, max: 1000, integer: true }), device: stringArg(args, "device", { max: 16 }) };
    const { job, data: outcome } = await runPython("benchmark", pyArgs, { dir: () => uniqueDir(roots.output, "bench", slug(model.name)), title: `测速 ${model.name}`, wait: waitArg(args, 120), signal, meta: metaOf(model) });
    if (!outcome) return pendingResult(job);
    return result(fmt.benchmark(outcome), trim(outcome));
  }

  // ══════════ 工具定义 ══════════

  const source = {
    type: "string",
    description: "要处理的图片路径、装图片的文件夹路径，或视频路径。相对路径按工作区解析。",
  };
  const wait = { type: "number", description: `可选，最多等多少秒拿结果（0–${MAX_WAIT}，默认 90）。没跑完会先返回任务 ID，之后用 vision_job 取结果。` };
  const faceConsent = { type: "boolean", description: "必须为 true：确认已获得本人（或其监护人）的单独同意，并已告知用途。用户没有明确同意时不要传 true。" };
  const list = [
    {
      name: "vision_status",
      description: "查看视觉识别环境是否就绪：Python 与依赖、显卡（能否用 GPU 训练）、已缓存的模型、进行中的任务。调用识别类工具之前、或工具报「环境没有安装」时先调用它。不联网。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { title: "查看视觉识别环境", readOnlyHint: true, openWorldHint: false },
    },
    {
      name: "vision_setup",
      description:
        "安装或修复视觉识别环境：在插件数据目录里创建独立的 Python 环境并装好依赖（Ultralytics、PyTorch、OCR、人脸模型运行库等），不改动系统 Python。" +
        "首次安装要下载约 1 GB，本机有 NVIDIA 显卡且需要训练时传 gpu=true 装 CUDA 版（约 3 GB）。先向用户说明下载量再调用。可能要几分钟，没跑完会返回任务 ID。",
      inputSchema: {
        type: "object",
        properties: {
          gpu: { type: "boolean", description: "可选，装 CUDA 版 PyTorch（需要 NVIDIA 显卡，GTX 16 系及更新）。默认 false，装 CPU 版。" },
          packages: { type: "array", items: { type: "string" }, description: '可选，额外要装的 pip 包，只写包名和版本，例如 ["ncnn", "pnnx==20260526"]。导出 NCNN、MNN、TensorRT 等格式缺依赖时用它补。' },
          wait: { type: "number", description: "可选，最多等多少秒（0–300，默认 0，立即返回任务 ID）。" },
        },
        additionalProperties: false,
      },
      annotations: { title: "安装视觉识别环境", readOnlyHint: false, openWorldHint: true },
    },
    {
      name: "vision_job",
      description:
        "查看、等待或取消后台任务。识别 / 训练 / 导出 / 装环境这类可能跑很久的工作都是任务：调用工具返回了 job_id 时，用本工具等结果。" +
        "不带 job_id 时列出最近的任务。训练进度按轮次汇报；任务落盘保存，即使对话中断，新任务里也能接着查。",
      inputSchema: {
        type: "object",
        properties: {
          job_id: { type: "string", description: "任务 ID。不填则列出最近的任务。" },
          action: { type: "string", enum: ["status", "logs", "cancel"], description: "可选，status（默认）：查看并在 wait 秒内等待结果；logs：看任务日志末尾；cancel：取消任务。" },
          wait: { type: "number", description: "可选，最多等多少秒（0–300）。训练建议 wait=300。" },
          lines: { type: "number", description: "可选，action=logs 时看最后多少行，默认 40。" },
        },
        additionalProperties: false,
      },
      annotations: { title: "查看后台任务", readOnlyHint: false, openWorldHint: false },
    },
    {
      name: "detect_objects",
      description:
        "目标物识别：用 YOLO 检测模型找出图片 / 文件夹 / 视频里的目标，给出类别、置信度和位置框，并把画了框的图存进工作区。" +
        `预训练模型认识 COCO 80 类（人、车、动物、手机、椅子等）；识别自己定义的目标时 model 传自训权重或导出模型。视频默认逐帧处理，用 max_seconds、sample_fps 控制；track=true 时统计去重后的目标数量。`,
      inputSchema: {
        type: "object",
        properties: {
          source: { ...source, description: `${source.description}支持 JPG / PNG / BMP / WebP / TIFF、MP4 / AVI / MOV / MKV。` },
          model: { type: "string", description: `可选，${modelDescription()}` },
          conf: { type: "number", description: "可选，置信度阈值 0.01–1，默认 0.25。误检多就调高，漏检多就调低。" },
          iou: { type: "number", description: "可选，NMS 的 IoU 阈值 0.1–0.95，默认 0.7。" },
          imgsz: { type: "integer", description: "可选，输入尺寸（32 的倍数），默认 640 或模型的训练尺寸。目标很小时调大。" },
          classes: { type: "array", items: {}, description: "可选，只保留这些类别：类别名（如 [\"person\", \"car\"]）或序号（[0, 2]）。" },
          max_det: { type: "integer", description: "可选，每张图最多保留多少个目标，默认 300。" },
          device: { type: "string", description: '可选，cpu 或 cuda。不填时自动。' },
          save_crops: { type: "boolean", description: "可选，把每个目标裁成小图另存。默认 false。" },
          annotate: { type: "boolean", description: "可选，是否保存画了框的图，默认 true。" },
          recursive: { type: "boolean", description: "可选，文件夹是否包含子文件夹，默认 false。" },
          limit: { type: "integer", description: "可选，文件夹最多处理多少张，默认 500，最多 5000。" },
          sample_fps: { type: "number", description: "可选，视频每秒取多少帧识别，默认全部帧。" },
          max_seconds: { type: "number", description: "可选，视频从开头最多处理多少秒。不填则整段。" },
          max_frames: { type: "integer", description: "可选，视频最多处理多少帧，默认 10000。" },
          track: { type: "boolean", description: "可选，视频目标跟踪：统计去重后的目标数量（逐帧处理，不能和 sample_fps 同用）。" },
          save_video: { type: "boolean", description: "可选，保存画了框的视频。默认 false。" },
          wait,
        },
        required: ["source"],
        additionalProperties: false,
      },
      annotations: { title: "目标物识别", readOnlyHint: false, openWorldHint: false },
    },
    {
      name: "read_text",
      description:
        "文字识别（OCR）：提取图片、文件夹或 PDF 里的文字，给出每行文字、位置和置信度，保存带框标注图和文本文件。" +
        "默认模型覆盖简体中文、繁体中文、英文、日文和拉丁语系；韩文、阿拉伯文、俄文等用 lang 指定（首次使用会下载对应的识别模型）。适合票据、单据、截图、扫描件、招牌。",
      inputSchema: {
        type: "object",
        properties: {
          source: { ...source, description: `${source.description}支持 JPG / PNG / BMP / WebP / TIFF、PDF。` },
          lang: { type: "string", description: "可选，文字类型。中英日及拉丁语系不填即可；其它可选 ko（韩文）、ar（阿拉伯文）、ru（西里尔文）、th（泰文）、hi（天城文）、ta、te、el、eslav、ka。" },
          text_score: { type: "number", description: "可选，识别置信度阈值 0.1–0.95，默认 0.5。" },
          det_side_len: { type: "integer", description: "可选，检测时的缩放边长 320–4096，默认 736。小字多、密集文字调大（如 1280）。" },
          det_limit_type: { type: "string", enum: ["min", "max"], description: "可选，det_side_len 是长边下限（min，默认）还是上限（max）。" },
          max_side: { type: "integer", description: "可选，送入引擎前图片长边的上限，默认 4000。超大图会先缩小。" },
          pages: { type: "string", description: '可选，PDF 的页码："1-3"、"1,3,5"，不填为全部。' },
          max_pages: { type: "integer", description: "可选，PDF 最多处理多少页，默认 200。" },
          limit: { type: "integer", description: "可选，文件夹最多处理多少个文件，默认 300。" },
          recursive: { type: "boolean", description: "可选，文件夹是否包含子文件夹。" },
          annotate: { type: "boolean", description: "可选，是否保存带框标注图，默认 true。" },
          wait,
        },
        required: ["source"],
        additionalProperties: false,
      },
      annotations: { title: "文字识别", readOnlyHint: false, openWorldHint: false },
    },
    {
      name: "detect_faces",
      description:
        "人脸检测：找出图片或文件夹里的人脸，给出位置框、5 个关键点和置信度，保存标注图。只检测不辨认身份，也不提取身份特征。" +
        "需要知道「谁在画面里」时用 recognize_faces。",
      inputSchema: {
        type: "object",
        properties: {
          source,
          min_score: { type: "number", description: "可选，检测置信度阈值 0.1–1，默认 0.8。遮挡、侧脸漏检时调低，但误检会增多。" },
          recursive: { type: "boolean", description: "可选，文件夹是否包含子文件夹。" },
          limit: { type: "integer", description: "可选，文件夹最多处理多少张，默认 500。" },
          annotate: { type: "boolean", description: "可选，是否保存标注图，默认 true。" },
          wait,
        },
        required: ["source"],
        additionalProperties: false,
      },
      annotations: { title: "人脸检测", readOnlyHint: false, openWorldHint: false },
    },
    {
      name: "enroll_face",
      description:
        "把一个人登记进本地人脸库：从 1–30 张单人照片里提取 128 维人脸特征并与名字关联，之后 recognize_faces 能认出这个人。" +
        "人脸库只存特征不存照片，保存在插件数据目录，用 forget_face 可随时删除。调用前必须向用户确认已获得本人（未成年人还需监护人）的单独同意，并带 authorized=true。" +
        "不要在未告知本人的情况下登记。",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "这个人的称呼，之后辨识结果里显示它。" },
          source: { type: "string", description: "单人照片，或一个装单人照片的文件夹。建议 3–10 张清晰的正面照；合影请先裁成单人照。" },
          min_score: { type: "number", description: "可选，检测置信度阈值，默认 0.8。" },
          allow_multiple: { type: "boolean", description: "可选，照片里有多张人脸时取最大的一张。默认遇到多人照片会跳过。" },
          note: { type: "string", description: "可选，备注（用途、同意时间等），最多 300 字。" },
          authorized: faceConsent,
        },
        required: ["name", "source", "authorized"],
        additionalProperties: false,
      },
      annotations: { title: "登记人脸", readOnlyHint: false, openWorldHint: false, destructiveHint: true },
    },
    {
      name: "recognize_faces",
      description:
        "人脸辨识：在图片或文件夹里检测人脸，并与人脸库里已登记的人逐一比对，给出最相似的人名和相似度；低于阈值的标为未登记。保存标注图。" +
        "只适合登记人数不多的场景（门禁、考勤、相册整理），不适合在人群画面里大规模追踪身份。" +
        "相似度低不等于「确定不是某人」；结果不含活体检测。",
      inputSchema: {
        type: "object",
        properties: {
          source,
          min_score: { type: "number", description: "可选，检测置信度阈值，默认 0.8。" },
          threshold: { type: "number", description: "可选，判定为同一人的余弦相似度阈值，默认 0.363（OpenCV 官方推荐值）。误认多就调高。" },
          recursive: { type: "boolean", description: "可选，文件夹是否包含子文件夹。" },
          limit: { type: "integer", description: "可选，文件夹最多处理多少张，默认 500。" },
          annotate: { type: "boolean", description: "可选，是否保存标注图，默认 true。" },
          wait,
        },
        required: ["source"],
        additionalProperties: false,
      },
      annotations: { title: "人脸辨识", readOnlyHint: false, openWorldHint: false },
    },
    {
      name: "verify_face",
      description:
        "人脸 1:1 比对：判断两张单人照片里的人是不是同一个，给出余弦相似度和阈值判定。常用于核对证件照与现场照。" +
        "结论只是特征相似度比对，没有活体检测，照片或屏幕翻拍也会被当成一张人脸；不要单独用它做自动放行或拒绝。",
      inputSchema: {
        type: "object",
        properties: {
          image_a: { type: "string", description: "第一张单人照片的路径。" },
          image_b: { type: "string", description: "第二张单人照片的路径。" },
          min_score: { type: "number", description: "可选，检测置信度阈值，默认 0.8。" },
          threshold: { type: "number", description: "可选，判定阈值，默认 0.363。" },
          allow_multiple: { type: "boolean", description: "可选，照片里有多张人脸时取最大的一张。" },
          annotate: { type: "boolean", description: "可选，是否保存标注图，默认 true。" },
        },
        required: ["image_a", "image_b"],
        additionalProperties: false,
      },
      annotations: { title: "人脸 1:1 比对", readOnlyHint: false, openWorldHint: false },
    },
    {
      name: "forget_face",
      description: "把一个人从本地人脸库里删除：之后不再能辨识出这个人。只删特征记录，不影响任何照片。当事人撤回同意时调用。",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string", description: "要删除的人名。" } },
        required: ["name"],
        additionalProperties: false,
      },
      annotations: { title: "删除人脸登记", readOnlyHint: false, openWorldHint: false, destructiveHint: true },
    },
    {
      name: "prepare_dataset",
      description:
        "训练前的数据集整理与体检：识别已有的标注格式（YOLO 的 txt、Pascal VOC 的 XML、COCO 的 JSON），检查标注错误，划分训练 / 验证 / 测试集，" +
        "转换成标准 YOLO 布局并生成 data.yaml，同时给出每个类别的图片数、问题和建议，还有一张标注预览图。" +
        "只读源目录，结果写到新目录。训练自定义检测模型的第一步。",
      inputSchema: {
        type: "object",
        properties: {
          source: { type: "string", description: "数据集目录：图片和标注放在一起、分 images / labels 两个目录、或已分好 train / val 都可以。" },
          output_dir: { type: "string", description: "可选，输出目录（工作区内，需要是空的）。默认 vision-datasets/<源目录名>。" },
          classes: { type: "array", items: { type: "string" }, description: "可选，按序号排列的类别名列表。标注里没有类别名时必须给，否则结果里的类别名没有意义。" },
          class_file: { type: "string", description: "可选，类别名文件的路径（classes.txt、obj.names 或 data.yaml）。" },
          format: { type: "string", enum: ["auto", "yolo", "voc", "coco"], description: "可选，标注格式。默认自动识别。" },
          val_split: { type: "number", description: "可选，验证集比例 0.05–0.5，默认 0.15。" },
          test_split: { type: "number", description: "可选，测试集比例 0–0.5，默认 0（不划测试集）。" },
          background_ratio: { type: "number", description: "可选，没有目标的背景图最多占多少（相对有目标的图片数），默认 0.1。" },
          seed: { type: "integer", description: "可选，划分用的随机种子，默认 0；同一个种子划分结果相同。" },
          wait: { type: "number", description: "可选，最多等多少秒，默认 120。" },
        },
        required: ["source"],
        additionalProperties: false,
      },
      annotations: { title: "整理数据集", readOnlyHint: false, openWorldHint: false },
    },
    {
      name: "train_detector",
      description:
        "训练自定义目标检测模型：以预训练权重（或已有权重）为起点，在自己的数据集上训练，保存最佳权重 best.pt、训练曲线和混淆矩阵，训练结束后自动在验证集上评估并给出诊断。" +
        "训练是后台任务：本工具立即返回 job_id，用 vision_job(job_id, wait=300) 查看进度和结果。中断后可以用 resume=true 接着训。" +
        "开始前先向用户确认：数据集、基础模型、轮数和预计耗时（有 NVIDIA 显卡快很多）。",
      inputSchema: {
        type: "object",
        properties: {
          data: { type: "string", description: "prepare_dataset 生成的 data.yaml 路径（或包含它的目录）。" },
          model: { type: "string", description: `可选，起点：预训练模型名（yolo26n / yolo26s / yolo11n / …，默认 yolo26n），或已有权重的 .pt 路径。` },
          name: { type: "string", description: "可选，训练目录名（在工作区 vision-runs/ 下）。默认「数据集名-模型名」。resume 时用它指向上次的目录。" },
          resume: { type: "boolean", description: "可选，从 name 指向的训练目录里上次中断的地方接着训。默认 false。" },
          epochs: { type: "integer", description: "可选，训练轮数 1–10000，默认 100（连续 30 轮没提升会提前停止）。" },
          imgsz: { type: "integer", description: "可选，输入尺寸（32 的倍数），默认 640。目标很小时用 960 或 1280，但更慢、更吃显存。" },
          batch: { type: "integer", description: "可选，每批图片数。-1 为自动（按显存大小），GPU 默认 -1，CPU 默认 8。显存不够就调小。" },
          patience: { type: "integer", description: "可选，连续多少轮没有提升就提前停止，默认 30。" },
          workers: { type: "integer", description: "可选，数据加载进程数。Windows 默认 0，其它系统默认 8。" },
          seed: { type: "integer", description: "可选，随机种子，默认 0。" },
          device: { type: "string", description: '可选，cpu 或 cuda。不填时自动（有可用的 CUDA 就用 GPU）。' },
          extra: {
            type: "object",
            description: `可选，进阶训练参数：${TRAIN_OVERRIDES.slice(0, 12).join("、")} 等。不确定就不要传，用默认值。`,
          },
          wait: { type: "number", description: "可选，最多等多少秒，默认 0（立即返回任务 ID）。" },
        },
        required: ["data"],
        additionalProperties: false,
      },
      annotations: { title: "训练检测模型", readOnlyHint: false, openWorldHint: false },
    },
    {
      name: "evaluate_detector",
      description:
        "评估检测模型：在验证集 / 测试集上计算 mAP50、mAP50-95、精确率、召回率，以及每个类别的 AP、漏检数和误检数，保存混淆矩阵和 PR 曲线。" +
        "自训权重（.pt）和导出后的模型（.onnx、OpenVINO 目录等）都能评估，所以量化导出后用它复测精度。",
      inputSchema: {
        type: "object",
        properties: {
          model: { type: "string", description: `要评估的模型：${modelDescription()}` },
          data: { type: "string", description: "数据集的 data.yaml 路径。" },
          split: { type: "string", enum: ["val", "test", "train"], description: "可选，在哪个集合上评估，默认 val。" },
          imgsz: { type: "integer", description: "可选，输入尺寸，默认用模型的训练尺寸。" },
          batch: { type: "integer", description: "可选，每批图片数，默认 8。" },
          device: { type: "string", description: '可选，cpu 或 cuda。' },
          wait: { type: "number", description: "可选，最多等多少秒，默认 120。" },
        },
        required: ["model", "data"],
        additionalProperties: false,
      },
      annotations: { title: "评估检测模型", readOnlyHint: false, openWorldHint: false },
    },
    {
      name: "export_model",
      description:
        "把检测模型导出成端侧部署需要的格式，并生成不依赖 Ultralytics 的部署包（推理脚本、类别表、说明文档），自动做一致性验证；" +
        "给了 data 时还在验证集上复测导出前后的精度。ONNX 是通用中间格式，其它芯片平台（RKNN、CoreML、TFLite、NCNN 等）需要特定系统，" +
        "本机导不了时会给出该在哪里、用什么命令导出的说明。部署到 Jetson、瑞芯微、安卓、iOS 等平台前，先看技能里的部署指南。",
      inputSchema: {
        type: "object",
        properties: {
          model: { type: "string", description: `要导出的模型：${modelDescription()}` },
          format: {
            type: "string",
            enum: EXPORT_FORMATS,
            description: "目标格式。本机可直接导出 onnx、openvino、torchscript、stedgeai（engine 需 GPU 环境 + tensorrt，ascend 需 CANN 工具包）；其它格式会说明去哪里导。",
          },
          output_dir: { type: "string", description: "可选，输出目录（工作区内）。默认 vision-exports/<模型名>-<格式>。" },
          quantize: { type: "string", enum: ["fp32", "fp16", "int8", "w8a16", "w8a32"], description: "可选，精度。默认 fp32；int8 体积最小、最快，但需要 data 做校准，且必须复测精度。" },
          nms: { type: "string", enum: ["raw", "true", "false"], description: '可选，后处理方式：raw（默认）设备端自己做 NMS；false 导出免 NMS 的端到端模型（YOLO26，部署最简单，精度略低）；true 把 NMS 固化进模型。' },
          imgsz: { type: "integer", description: "可选，输入尺寸，默认沿用训练尺寸。" },
          dynamic: { type: "boolean", description: "可选，允许输入尺寸变化（onnx、openvino、torchscript 支持）。默认固定尺寸，多数端侧平台要求固定。" },
          simplify: { type: "boolean", description: "可选，是否简化 ONNX 计算图，默认 true。" },
          opset: { type: "integer", description: "可选，ONNX opset 版本 9–30，默认由库决定（当前为 18）。老设备_runtime 不支持新算子时调低。" },
          batch: { type: "integer", description: "可选，导出的 batch 大小，默认 1。" },
          data: { type: "string", description: "数据集的 data.yaml。int8 / w8a* 量化必须给（用作校准集）；给了也会做导出前后的精度复测。" },
          name: { type: "string", description: '可选，硬件目标名：rknn 用 rk3588 / rk3576 / rv1106 等，ascend 用 Ascend310B4，hailo 用 hailo8l，qnn 用 v73 等。' },
          device: { type: "string", description: '可选，导出设备，如 cpu、0。' },
          verify: { type: "boolean", description: "可选，是否用部署包脚本对导出模型做一致性验证，默认 true。" },
          check_accuracy: { type: "boolean", description: "可选，给了 data 时是否复测精度，默认 true。" },
          force: { type: "boolean", description: "可选，强制尝试本机不支持导出的格式（默认会拦下并说明去哪里导）。" },
          wait: { type: "number", description: "可选，最多等多少秒，默认 120。" },
        },
        required: ["model", "format"],
        additionalProperties: false,
      },
      annotations: { title: "导出部署模型", readOnlyHint: false, openWorldHint: false },
    },
    {
      name: "benchmark_model",
      description:
        "测速：在本机测模型的延迟和帧率（端到端，以及 ONNX / OpenVINO 模型的纯前向耗时）。用于比较模型大小、量化前后的速度。" +
        "数字只代表本机；目标设备上请用部署包里的 yolo_infer.py --runs 实测。",
      inputSchema: {
        type: "object",
        properties: {
          model: { type: "string", description: `要测的模型：${modelDescription()}` },
          imgsz: { type: "integer", description: "可选，输入尺寸，默认 640。" },
          warmup: { type: "integer", description: "可选，预热次数，默认 10。" },
          runs: { type: "integer", description: "可选，计时次数，默认 50。" },
          device: { type: "string", description: '可选，cpu 或 cuda。' },
          wait: { type: "number", description: "可选，最多等多少秒，默认 120。" },
        },
        required: ["model"],
        additionalProperties: false,
      },
      annotations: { title: "模型测速", readOnlyHint: false, openWorldHint: false },
    },
  ];

  const handlers = {
    vision_status: visionStatus,
    vision_setup: visionSetup,
    vision_job: visionJob,
    detect_objects: detectObjects,
    read_text: readText,
    detect_faces: detectFaces,
    enroll_face: enrollFace,
    recognize_faces: recognizeFaces,
    verify_face: verifyFace,
    forget_face: forgetFace,
    prepare_dataset: prepareDataset,
    train_detector: trainDetector,
    evaluate_detector: evaluateDetector,
    export_model: exportModel,
    benchmark_model: benchmarkModel,
  };

  return {
    list,
    get: (name) => list.find((definition) => definition.name === name),
    call: async (name, args, signal) => {
      await jobs.load();
      // 环境没就绪时，先说清楚怎么装，而不是等到参数或路径出错之后。
      if (PYTHON_TOOLS.includes(name)) await requireReady();
      return handlers[name](args ?? {}, signal);
    },
    workspace,
    dataDir,
    roots,
    resetState,
  };
}
