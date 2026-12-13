// 官方模型文件的来源与校验值。GitHub 在国内经常连不上，所以每个文件都可以走镜像；
// 无论是哪个来源下回来的，都必须和这里记录的 SHA-256 完全一致才会被使用。
//
// 校验值来源（2026-12-13 核对）：
//  - yolo26* / yolo11*：GitHub release v8.4.0 的字节与 Ultralytics 官方 Hugging Face 仓库里记录的 LFS 校验值一致（两个独立来源互证）。
//  - yolov8*：GitHub release 与 HF 上的不是同一份文件，这里记的是 GitHub release 的（Ultralytics 自己下载的也是它）；
//             经两个互相独立的镜像分别下载比对一致。
//  - YuNet / SFace：与 OpenCV Zoo 仓库里 Git LFS 指针记录的校验值一致。
//  - coco8：两个独立镜像下载比对一致。
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ToolError } from "./errors.mjs";
import { serverText } from "./text.mjs";

const YOLO_RELEASE = "https://github.com/ultralytics/assets/releases/download/v8.4.0";
const ZOO = "https://github.com/opencv/opencv_zoo/raw/main/models";

const yolo = (file, bytes, sha256, map, params, cpuMs) => ({ file, bytes, sha256, urls: [`${YOLO_RELEASE}/${file}`], label: file.replace(".pt", ""), map, params, cpuMs, license: "AGPL-3.0 / 企业授权" });

/** 预训练检测权重（COCO 80 类）。mAP 为 COCO val 50-95，CPU 延迟为官方公布的 ONNX 640 毫秒数，仅供横向比较。 */
export const WEIGHTS = {
  yolo26n: yolo("yolo26n.pt", 5544453, "9b09cc8bf347f0fc8a5f7657480587f25db09b34bf33b0652110fb03a8ad4fef", 40.9, "2.4M", 38.9),
  yolo26s: yolo("yolo26s.pt", 20422725, "646f8bc3fe0a656803d95c294f7852321748cb29d13466a1af8862e2db384a1b", 48.6, "9.5M", 87.2),
  yolo26m: yolo("yolo26m.pt", 44255705, "401cea9ab23ad19246ff7744859816bc599f350e93c9dd30367b6f0a0745d0b7", 53.1, "20.4M", 220.0),
  yolo26l: yolo("yolo26l.pt", 53211173, "9fe3c544f2b19bebad7ea41e76d7ad3d88b7c2f10d11d24430c5311f6b32db26", 55.0, "24.8M", 286.2),
  yolo26x: yolo("yolo26x.pt", 118667365, "9fdd44a31c504547ffb81d2c6d9e6dac3493c8eaa8b0398d3f43bae6c7003e92", 57.5, "55.7M", 525.8),
  yolo11n: yolo("yolo11n.pt", 5613764, "0ebbc80d4a7680d14987a577cd21342b65ecfd94632bd9a8da63ae6417644ee1", 39.5, "2.6M", 56.1),
  yolo11s: yolo("yolo11s.pt", 19313732, "85a76fe86dd8afe384648546b56a7a78580c7cb7b404fc595f97969322d502d5", 47.0, "9.4M", 90.0),
  yolo11m: yolo("yolo11m.pt", 40684120, "d5ffc1a674953a08e11a8d21e022781b1b23a19b730afc309290bd9fb5305b95", 51.5, "20.1M", 183.2),
  yolo11l: yolo("yolo11l.pt", 51387343, "9ebd0e09d59811db4b1d61e2bc6730649608b1ac47f8dd01e2da6bca7c20023f", 53.4, "25.3M", 238.6),
  yolo11x: yolo("yolo11x.pt", 114636239, "7bc158aa95c0ebfdd87f70f01653c1131b93e92522dbe15c228bcd742e773a24", 54.7, "56.9M", 462.8),
  yolov8n: yolo("yolov8n.pt", 6549796, "f59b3d833e2ff32e194b5bb8e08d211dc7c5bdf144b90d2c8412c47ccfc83b36", 37.3, "3.2M", 80.4),
  yolov8s: yolo("yolov8s.pt", 22588772, "1f47a78bf100391c2a140b7ac73a1caae18c32779be7d310658112f7ac9aa78a", 44.9, "11.2M", 128.4),
  yolov8m: yolo("yolov8m.pt", 52136884, "5d4a90cdc7a21786cc59cd19778e9eafff836df9e2da32524737c7ee6efe4fe5", 50.2, "25.9M", 234.7),
  yolov8l: yolo("yolov8l.pt", 87792836, "64c9115303f6a25575f82200d1b22ec409fa6bd7d08d0313884fc20d919478cd", 52.9, "43.7M", 375.2),
  yolov8x: yolo("yolov8x.pt", 136890692, "3df4ada6b4dad6d657868f2fdf7faecfb34dcfccf3a25c4b82079064718524c8", 53.9, "68.2M", 479.1),
};

export const DEFAULT_WEIGHT = "yolo26n";

/** 人脸模型（OpenCV Zoo）。YuNet 检测框和 5 个关键点，SFace 提取 128 维特征。 */
export const FACE_MODELS = {
  yunet: { file: "face_detection_yunet_2023mar.onnx", bytes: 232589, sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4", urls: [`${ZOO}/face_detection_yunet/face_detection_yunet_2023mar.onnx`], license: "MIT" },
  sface: { file: "face_recognition_sface_2021dec.onnx", bytes: 38696353, sha256: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79", urls: [`${ZOO}/face_recognition_sface/face_recognition_sface_2021dec.onnx`], license: "Apache-2.0" },
};

/** COCO 80 类的类名，与预训练权重的类别序号一一对应。 */
export const COCO_NAMES = [
  "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light", "fire hydrant", "stop sign",
  "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella",
  "handbag", "tie", "suitcase", "frisbee", "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard",
  "surfboard", "tennis racket", "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
  "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch", "potted plant", "bed", "dining table", "toilet", "tv",
  "laptop", "mouse", "remote", "keyboard", "cell phone", "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase",
  "scissors", "teddy bear", "hair drier", "toothbrush",
];

const DEFAULT_MIRRORS = ["https://gh-proxy.com/", "https://ghproxy.net/"];
const CONNECT_TIMEOUT_MS = 20_000;
const IDLE_TIMEOUT_MS = 60_000;
const verifiedCache = new Map();

export function mirrorPrefixes(value) {
  if (value === undefined) return DEFAULT_MIRRORS;
  const list = value.split(/[\s,]+/).map((item) => item.trim()).filter((item) => item && item.toLowerCase() !== "none");
  return list.map((item) => (/[/=]$/.test(item) ? item : `${item}/`));
}

async function sha256Of(path) {
  const hash = createHash("sha256");
  const body = await readFile(path);
  hash.update(body);
  return hash.digest("hex");
}

/** 文件在且大小、校验值都对才算已有。
 *
 * memo=false 时每次都实际算一遍哈希：模型文件在使用前必须这样核对，因为「大小 + 修改时间」在文件刚被改写的那一瞬间可能还没变。
 * memo=true 只用于展示（状态查询里列出哪些模型已缓存），按大小和修改时间记住算过的结果。
 */
async function isVerified(path, spec, { memo = true } = {}) {
  let info;
  try {
    info = await stat(path);
  } catch {
    return false;
  }
  if (!info.isFile() || info.size !== spec.bytes) return false;
  const key = cacheKey(path, info);
  if (memo && verifiedCache.get(path) === key) return true;
  if ((await sha256Of(path)) !== spec.sha256) return false;
  verifiedCache.set(path, key);
  return true;
}

function candidates(spec, mirrors) {
  return [...spec.urls, ...spec.urls.flatMap((url) => mirrors.map((prefix) => `${prefix}${url}`))];
}

/** 把响应体写进临时文件并算摘要。取消、长时间收不到数据、写入出错都在这里抛出来，临时文件由调用方清理。 */
async function drain(response, part, spec, signal) {
  const reader = response.body.getReader();
  const hash = createHash("sha256");
  const out = createWriteStream(part);
  let bytes = 0;
  let idleHandle;
  let rejectIdle;
  const idle = new Promise((_, reject) => (rejectIdle = reject));
  const armIdle = () => {
    clearTimeout(idleHandle);
    idleHandle = setTimeout(() => rejectIdle(new Error(`${IDLE_TIMEOUT_MS / 1000} 秒没有收到数据`)), IDLE_TIMEOUT_MS);
  };
  const onAbort = () => rejectIdle(signal?.reason instanceof Error ? signal.reason : new Error("下载已取消"));
  signal?.addEventListener("abort", onAbort);
  const failed = new Promise((_, reject) => out.once("error", reject)); // 只挂一次；每次等 drain 时复用它，不重复挂监听器
  failed.catch(() => {});
  const written = new Promise((resolve, reject) => {
    out.once("finish", resolve);
    out.once("error", reject);
  });
  try {
    armIdle();
    for (;;) {
      const { value, done } = await Promise.race([reader.read(), idle]);
      if (done) break;
      clearTimeout(idleHandle);
      hash.update(value);
      bytes += value.length;
      if (bytes > spec.bytes) throw new Error(`文件比预期大（已收到 ${bytes} 字节，应为 ${spec.bytes}），来源不可信`);
      // 写不进缓冲区时等 drain：大文件会等很多次，这里不能每次都新挂一个 error 监听器。
      if (!out.write(value)) await Promise.race([new Promise((resolve) => out.once("drain", resolve)), failed, idle]);
      armIdle();
    }
    out.end();
    await Promise.race([written, idle]);
    return { bytes, digest: hash.digest("hex") };
  } finally {
    clearTimeout(idleHandle);
    signal?.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => {});
    out.destroy();
  }
}

/** 下载一个文件：逐个来源尝试，每个来源下完都先核对大小和 SHA-256，不对就删掉换下一个。 */
async function download(spec, target, { mirrors, fetchImpl, signal, log }) {
  const failures = [];
  for (const url of candidates(spec, mirrors)) {
    signal?.throwIfAborted();
    const part = `${target}.part`;
    await rm(part, { force: true });
    try {
      const response = await fetchImpl(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]) : AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
      if (!response.ok) {
        failures.push(`${url} → HTTP ${response.status}`);
        continue;
      }
      const declared = Number(response.headers.get("content-length"));
      if (declared && declared !== spec.bytes) {
        failures.push(`${url} → 文件大小 ${declared}，应为 ${spec.bytes}`);
        continue;
      }
      await mkdir(dirname(target), { recursive: true });
      const { bytes, digest } = await drain(response, part, spec, signal);
      if (bytes !== spec.bytes || digest !== spec.sha256) {
        failures.push(`${url} → 校验值不符（${bytes} 字节，SHA-256 ${digest.slice(0, 12)}…）`);
        await rm(part, { force: true });
        continue;
      }
      await rename(part, target);
      verifiedCache.set(target, cacheKey(target, await stat(target)));
      return { url, fromMirror: !spec.urls.includes(url) };
    } catch (error) {
      if (signal?.aborted) {
        await rm(part, { force: true }).catch(() => {});
        throw error;
      }
      failures.push(`${url} → ${serverText(error?.cause?.code ?? error?.message ?? error?.name ?? "错误", 120)}`);
      await rm(part, { force: true }).catch(() => {});
    }
  }
  await mkdir(dirname(target), { recursive: true });
  log?.(`下载失败：${spec.file}\n${failures.join("\n")}`);
  throw new ToolError(
    `模型文件下载失败：${spec.file}（${(spec.bytes / 1048576).toFixed(1)} MB）。`,
    `请手动下载 ${spec.urls[0]}（国内可用镜像 ${mirrors[0] ?? "无"}）后放到：${target}\n文件大小应为 ${spec.bytes} 字节，SHA-256 为 ${spec.sha256}。放好后重新调用即可。`,
  );
}

function cacheKey(path, info) {
  return `${path}|${info.size}|${info.mtimeMs}`;
}

// weights / face 一般用内置的官方模型表；测试时可以换成很小的自定义条目。
export function createAssets({ dataDir, env = process.env, fetchImpl = fetch, log = () => {}, weights = WEIGHTS, face = FACE_MODELS }) {
  const mirrors = mirrorPrefixes(env.VISION_MIRRORS);
  const inflight = new Map();

  async function ensure(spec, folder, { signal } = {}) {
    const target = join(dataDir, folder, spec.file);
    if (await isVerified(target, spec, { memo: false })) return { path: target, downloaded: false };
    if (!inflight.has(target)) {
      const task = download(spec, target, { mirrors, fetchImpl, signal, log }).finally(() => inflight.delete(target));
      inflight.set(target, task);
    }
    const result = await inflight.get(target);
    return { path: target, downloaded: true, url: result.url, fromMirror: result.fromMirror };
  }

  return {
    mirrors,
    async weight(name, options) {
      const spec = weights[name];
      if (!spec) throw new ToolError(`没有这个预训练模型：${name}`, `可用：${Object.keys(weights).join("、")}。`);
      return ensure(spec, "weights", options);
    },
    async faceModels(options) {
      const [yunet, sface] = await Promise.all([ensure(face.yunet, "models", options), ensure(face.sface, "models", options)]);
      return { yunet: yunet.path, sface: sface.path, downloaded: yunet.downloaded || sface.downloaded, fromMirror: yunet.fromMirror || sface.fromMirror };
    },
    cachedWeights() {
      return Promise.all(Object.entries(weights).map(async ([name, spec]) => ({ name, present: await isVerified(join(dataDir, "weights", spec.file), spec) })));
    },
    async faceModelsCached() {
      const [yunet, sface] = await Promise.all([isVerified(join(dataDir, "models", face.yunet.file), face.yunet), isVerified(join(dataDir, "models", face.sface.file), face.sface)]);
      return { yunet, sface };
    },
  };
}
