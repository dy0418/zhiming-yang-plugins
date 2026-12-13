// 变异验证：把插件复制到临时目录，每次故意弄坏一处代码，确认测试能抓到。
// 证明「测试通过」不是因为测试本身没在测东西。运行：
//   node test/mutation.mjs [装好依赖的 python.exe]
// 不给 python 时只验证 Node 这一半（Python 那几条变异会被跳过）。
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const python = process.argv[2] ?? null;
const run = promisify(execFile);
const ignore = (source) => !source.includes("__pycache__") && !source.endsWith(".pyc");

// 每条：文件、原文（必须恰好出现一次）、替换成的代码、说明。
const MUTATIONS = [
  ["mcp/lib/assets.mjs", "if (bytes !== spec.bytes || digest !== spec.sha256) {", "if (bytes !== spec.bytes) {", "下载后不核对 SHA-256"],
  ["mcp/lib/assets.mjs", 'if (!out.write(value)) await Promise.race([new Promise((resolve) => out.once("drain", resolve)), failed, idle]);', 'if (!out.write(value)) await Promise.race([new Promise((resolve, reject) => out.once("drain", resolve).once("error", reject)), idle]);', "背压等待时重复挂错误监听器"],
  ["mcp/lib/jobs.mjs", "      void persist(record);\n    }\n  }\n\n  async function start(", "      void persist(record);\n      notify(record);\n    }\n  }\n\n  async function start(", "进度更新时提前唤醒等待方"],
  ["mcp/lib/fsx.mjs", "if (escapes(root, real) || real === root) {", "if (false) {", "输出路径可以逃出工作区"],
  ["mcp/lib/tools.mjs", "if (args.authorized !== true) {", "if (false) {", "登记人脸不检查授权"],
  ["mcp/lib/tools.mjs", "if (PYTHON_TOOLS.includes(name)) await requireReady();", "", "环境没装好也放行"],
  ["mcp/lib/format.mjs", "const fileLine = (label, path) => (path ? `- ${label}：${path}` : null);", "const fileLine = (label, path) => `- ${label}：${path}`;", "结果文字里出现缺失字段的 undefined"],
  ["mcp/lib/text.mjs", "return !text || /^\\$\\{[^}]*\\}$/.test(text) ? undefined : text;", "return !text ? undefined : text;", "没被替换的模板被当成配置值"],
  ["mcp/lib/tools.mjs", "if (progress.planned && progress.done >= progress.planned) {", "if (false) {", "已完成的训练也允许续训"],
  ["mcp/lib/pyenv.mjs", "await mkdir(tmpDir, { recursive: true });\n    return new Promise((resolve, reject) => {", "return new Promise((resolve, reject) => {", "全新安装时 pip 的工作目录不存在"],
  ["runtime/vision/dataset.py", "x1, y1, x2, y2 = cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2", "x1, y1, x2, y2 = cx, cy, cx + w, cy + h", "把中心点坐标当成左上角"],
  ["runtime/vision/dataset.py", "n_val = round(len(backgrounds) * val_split)", "n_val = round(len(backgrounds) * 1.0)", "背景图全部划进验证集"],
  ["runtime/vision/dataset.py", "        if x2 <= 0 or y2 <= 0 or x1 >= 1 or y1 >= 1:\n            issues[\"warnings\"].append(f\"框完全落在图片外，已丢弃：{where} 第 {number} 行\")\n            continue", "        if False:\n            continue", "完全在图外的框不被丢弃"],
  ["runtime/vision/train.py", "        deduped[epoch] = row\n        epoch_numbers.append(epoch)", "        deduped[f\"{epoch}-{len(deduped)}\"] = row\n        epoch_numbers.append(epoch)", "续训后重复的轮次不去重"],
  ["runtime/kit/yolo_infer.py", "offset = class_ids * (boxes[:, :4].max() + 1)", "offset = 0 * class_ids", "NMS 跨类别互相压制"],
  ["runtime/kit/yolo_infer.py", "boxes[:, :4] /= ratio", "boxes[:, :4] /= ratio * 0 + 1", "坐标不还原缩放"],
  ["runtime/kit/yolo_infer.py", "rows = out[out[:, 4] >= conf]", "rows = out", "端到端输出不按置信度筛选"],
  ["runtime/vision/common.py", "    if code == 6:\n        return cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)", "    if code == 6:\n        return cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)", "EXIF 方向转错"],
  ["runtime/vision/common.py", "img = cv2.imdecode(data, cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)", "img = cv2.imdecode(data, cv2.IMREAD_COLOR)", "EXIF 方向被应用两次"],
  ["runtime/vision/export.py", "keep, keep_ref = scores >= STRONG_CONF, ref_scores >= STRONG_CONF", "keep, keep_ref = scores >= -1, ref_scores >= -1", "导出前后的比较不看置信度"],
  ["runtime/vision/face.py", "if best_name is None or best < threshold:", "if best_name is None or best < -1:", "低于阈值也算匹配"],
];

// 这些行为只有真实安装环境才能验证（要联网装依赖），由 test/smoke-setup.mjs 负责，不算单元测试的漏洞。
const COVERED_BY_SETUP_SMOKE = new Set(["全新安装时 pip 的工作目录不存在"]);

async function syntaxOk(file) {
  if (file.endsWith(".mjs")) await run(process.execPath, ["--check", file]);
  else if (python) await run(python, ["-B", "-c", "import ast,sys;ast.parse(open(sys.argv[1],encoding='utf-8').read(),sys.argv[1])", file]);
}

async function nodeTest(dir) {
  let failures = 0;
  for (const name of (await readdir(join(dir, "test"))).filter((n) => n.endsWith(".test.mjs"))) {
    try {
      await run(process.execPath, ["--test", join(dir, "test", name)], { env: { ...process.env, FORCE_COLOR: "0" }, maxBuffer: 64 * 1024 * 1024 });
    } catch (error) {
      failures += Number(/ℹ fail (\d+)/.exec(`${error.stdout ?? ""}`)?.[1] ?? 0);
    }
  }
  return failures;
}

async function pythonTest(dir) {
  if (!python) return null;
  try {
    await run(python, ["-B", join(dir, "test", "runtime_test.py")], { env: { ...process.env, PYTHONUTF8: "1" }, maxBuffer: 64 * 1024 * 1024 });
    return 0;
  } catch (error) {
    return Number(/FAILED: (\d+)\/(\d+)/.exec(`${error.stdout ?? ""}`)?.[1] ?? -1);
  }
}

let caught = 0;
const missed = [];
const invalid = [];
const skipped = [];
const bySmoke = [];
const baseDir = await mkdtemp(join(tmpdir(), "vision-mutation-"));
try {
  await cp(root, baseDir, { recursive: true, filter: ignore });
  const baseNode = await nodeTest(baseDir);
  const basePython = await pythonTest(baseDir);
  console.log(`基线：Node 失败 ${baseNode}，Python 失败 ${basePython ?? "未运行"}`);
  if (baseNode !== 0 || basePython === -1) throw new Error("基线本身没有通过，先让测试全绿");

  for (const [file, from, to, label] of MUTATIONS) {
    const isPython = file.endsWith(".py");
    if (isPython && !python) {
      skipped.push(label);
      continue;
    }
    const dir = join(baseDir, "mutant");
    await cp(root, dir, { recursive: true, filter: ignore });
    try {
      const target = join(dir, file);
      const text = await readFile(target, "utf8");
      const occurrences = text.split(from).length - 1;
      if (occurrences !== 1) {
        invalid.push(`${label}（原文出现 ${occurrences} 次，应恰好 1 次）`);
        continue;
      }
      await writeFile(target, text.replace(from, to), "utf8");
      try {
        await syntaxOk(target);
      } catch {
        invalid.push(`${label}（改完语法不成立，不算有效变异）`);
        continue;
      }
      const nodeFailures = await nodeTest(dir);
      const pythonFailures = await pythonTest(dir);
      const detected = nodeFailures > 0 || pythonFailures > 0;
      if (detected) caught += 1;
      else if (COVERED_BY_SETUP_SMOKE.has(label)) bySmoke.push(label);
      else missed.push(label);
      console.log(`  ${detected ? "抓到" : COVERED_BY_SETUP_SMOKE.has(label) ? "由安装冒烟负责" : "漏掉"}  ${label}  → Node 失败 ${nodeFailures}，Python 失败 ${pythonFailures ?? "未运行"}`);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
} finally {
  await rm(baseDir, { recursive: true, force: true }).catch(() => {});
}

const total = caught + missed.length;
console.log(`\n单元测试负责的行为变异 ${total} 个，抓到 ${caught} 个；无效 ${invalid.length} 个；未运行 ${skipped.length} 个；由安装冒烟负责 ${bySmoke.length} 个。`);
for (const label of missed) console.log(`  漏掉：${label}`);
for (const label of invalid) console.log(`  无效：${label}`);
for (const label of skipped) console.log(`  未运行：${label}`);
for (const label of bySmoke) console.log(`  由安装冒烟负责：${label}`);
process.exit(missed.length || invalid.length ? 1 : 0);
