// 文档与代码同步测试：文档里写的工具、参数、格式必须和代码里的定义一致。
// 运行：npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createJobs } from "../mcp/lib/jobs.mjs";
import { createTools } from "../mcp/lib/tools.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = async (relative) => readFile(join(root, relative), "utf8");
const quoted = (text) => [...text.matchAll(/"([a-z0-9_]+)"/g)].map((match) => match[1]);

const toolsSource = await read("mcp/lib/tools.mjs");
const EXPORT_FORMATS = quoted(/const EXPORT_FORMATS = \[([^\]]+)\]/.exec(toolsSource)[1]);
const TRAIN_OVERRIDES = quoted(/const TRAIN_OVERRIDES = \[([^\]]+)\]/.exec(toolsSource)[1]);

const plugin = JSON.parse(await read(".zcode-plugin/plugin.json"));
const mcpConfig = JSON.parse(await read(".mcp.json"));
const readme = await read("README.md");
const skill = await read("skills/vision-studio/SKILL.md");
const referenceNames = (await readdir(join(root, "skills/vision-studio/references"))).filter((name) => name.endsWith(".md")).sort();
const references = Object.fromEntries(await Promise.all(referenceNames.map(async (name) => [name, await read(`skills/vision-studio/references/${name}`)])));

async function toolNames() {
  const sandbox = await mkdtemp(join(tmpdir(), "vision-docs-test-"));
  try {
    return createTools({ jobs: createJobs({ dataDir: sandbox }), assets: {}, pyenv: {}, runner: {}, workspace: sandbox, dataDir: sandbox, env: {} }).list.map((tool) => tool.name);
  } finally {
    rmSync(sandbox, { recursive: true, force: true }); // 同步删除，异步的 rm 在测试进程退出时来不及执行
  }
}
const TOOLS = await toolNames();

// 文档里出现的 snake_case 标识符如果不是工具名，就必须是这里的参数名或文件名（防止把工具名写错）。
const KNOWN = new Set([
  "job_id", "authorized", "allow_multiple", "max_seconds", "sample_fps", "save_crops", "det_side_len", "det_limit_type", "text_score", "max_side",
  "val_split", "test_split", "background_ratio", "class_file", "output_dir", "ready_for_training", "per_class", "max_det", "max_frames", "check_accuracy",
  "best.pt", "last.pt", "result.json", "data.yaml", "labels.txt", "requirements.txt", "readme.md", "all_text.txt", "dataset_report.json", "results.png",
  "confusion_matrix.png", "boxpr_curve.png", "yolo_infer.py", "python_path", "manage_env", "use_gpu", "pip_index", "torch_index", "mirror_prefixes",
  "same_person", "min_score", ...EXPORT_FORMATS, ...TRAIN_OVERRIDES,
]);

test("文档里提到的每个工具都存在，每个工具都在技能文档里被提到，没有写错的标识符", () => {
  const mentioned = new Set();
  for (const [name, text] of Object.entries({ "SKILL.md": skill, ...references })) {
    for (const [, token] of text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) {
      if (TOOLS.includes(token)) mentioned.add(token);
      else assert.ok(KNOWN.has(token), `${name} 里的 \`${token}\` 既不是工具名、格式名，也不在已知的参数和文件名里（工具名写错了？）`);
    }
  }
  for (const name of TOOLS) assert.ok(mentioned.has(name), `工具 ${name} 没有在技能文档里出现`);
});

test("技能入口引用的参考文件都存在，没有多余的参考文件", () => {
  const linked = [...new Set([...skill.matchAll(/`references\/([\w-]+\.md)`/g)].map((match) => match[1]))].sort();
  assert.deepEqual(linked, referenceNames);
  for (const name of referenceNames) assert.ok(skill.includes(`references/${name}`));
});

test("README 的工具表和实际工具表一致", () => {
  const listed = [...readme.matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1]).sort();
  assert.deepEqual(listed, [...TOOLS].sort());
});

test("清单、MCP 声明、README 里的配置项互相对得上", async () => {
  const configKeys = Object.keys(plugin.userConfig);
  const server = mcpConfig.mcpServers.vision_studio;
  const wired = Object.entries(server.env).filter(([, value]) => value.startsWith("${user_config.")).map(([name, value]) => [name, value.slice("${user_config.".length, -1)]);
  assert.deepEqual(wired.map(([, key]) => key).sort(), configKeys.sort(), "每个配置项都应通过 .mcp.json 注入，且不多不少");
  for (const [envName, key] of wired) assert.ok(envName.startsWith("VISION_"), `${key} 应注入到 VISION_ 开头的环境变量`);
  for (const key of configKeys) {
    const entry = plugin.userConfig[key];
    assert.equal(typeof entry.default, "string", `${key} 的默认值应是字符串（模板校验需要 default）`);
    assert.ok(entry.title && entry.description, `配置 ${key} 缺标题或说明`);
    assert.ok(readme.includes(entry.title), `README 的配置表没有提到「${entry.title}」`);
  }
  assert.equal(server.env.VISION_DATA_DIR, "${CLAUDE_PLUGIN_DATA}");
  assert.equal(server.args[0], "${CLAUDE_PLUGIN_ROOT}/mcp/server.mjs");
  assert.equal(server.type, "stdio");
  assert.equal(plugin.mcpServers, "./.mcp.json");
  assert.equal(plugin.skills, "./skills");
  assert.equal(plugin.name, "vision-studio");
  assert.equal(JSON.parse(await read("package.json")).version, plugin.version);
});

test("MCP 声明里的每个环境变量都被代码读取", async () => {
  const sources = await readdir(join(root, "mcp", "lib"));
  const code = [await read("mcp/server.mjs"), ...(await Promise.all(sources.filter((name) => name.endsWith(".mjs")).map((name) => read(`mcp/lib/${name}`))))].join("\n");
  for (const name of Object.keys(mcpConfig.mcpServers.vision_studio.env)) {
    assert.ok(code.includes(name), `环境变量 ${name} 没有被任何代码读取`);
  }
});

test("导出格式：工具层白名单与运行时的两张表一致，部署指南里写到的格式都存在", async () => {
  const exporter = await read("runtime/vision/export.py");
  const runtimeFormats = new Set();
  for (const block of ["ATTEMPTABLE", "ELSEWHERE"]) {
    const start = exporter.indexOf(`${block} = {`);
    assert.ok(start > 0, `运行时里找不到 ${block}`);
    const body = exporter.slice(start, exporter.indexOf("\n}\n", start));
    for (const [, name] of body.matchAll(/^    "([a-z0-9_]+)": [{(]/gm)) runtimeFormats.add(name);
  }
  assert.equal(runtimeFormats.size, 24, "运行时的导出格式表应覆盖库里的全部 24 种格式");
  assert.deepEqual([...EXPORT_FORMATS].sort(), [...runtimeFormats].sort());
  const guide = references["deployment-guide.md"];
  const written = new Set([...guide.matchAll(/format=["`](?:\(`)?([a-z0-9_]+)["`]/g)].map((match) => match[1]));
  assert.ok(written.size >= 8, "部署指南应至少写到 8 种格式的导出写法");
  for (const name of written) assert.ok(EXPORT_FORMATS.includes(name), `部署指南里的格式 ${name} 不存在`);
  assert.ok(/name: "export_model"[\s\S]*?enum: EXPORT_FORMATS/.test(toolsSource), "export_model 的 format 应直接用格式白名单");
  assert.ok(readme.includes("ONNX、OpenVINO、TorchScript"), "README 应说明本机能导出的格式");
});

test("训练参数：工具层白名单与运行时一致，且不包含会让推理卡死的参数", async () => {
  const trainer = await read("runtime/vision/train.py");
  const start = trainer.indexOf("OVERRIDES = {");
  const runtimeOverrides = [...trainer.slice(start, trainer.indexOf("\n}\n", start)).matchAll(/"([a-z0-9_]+)": (?:int|float|bool|str)/g)].map((match) => match[1]);
  assert.equal(new Set(runtimeOverrides).size, runtimeOverrides.length, "运行时的训练参数表有重复项");
  assert.deepEqual([...TRAIN_OVERRIDES].sort(), runtimeOverrides.sort());
  for (const banned of ["tile", "model", "data", "project", "name", "device"]) assert.ok(!TRAIN_OVERRIDES.includes(banned), `${banned} 不应能通过 extra 传入`);
});

test("运行时命令表完整：12 个命令都有实现，也都被某个工具调用", async () => {
  const init = await read("runtime/vision/__init__.py");
  const start = init.indexOf("COMMANDS = {");
  const entries = [...init.slice(start, init.indexOf("\n}\n", start)).matchAll(/^    "([a-z_]+)": \("(\w+)", "(\w+)"\)/gm)];
  assert.equal(entries.length, 12);
  for (const [, command, moduleName, functionName] of entries) {
    const source = await readFile(join(root, "runtime/vision", `${moduleName}.py`), "utf8");
    assert.ok(new RegExp(`^def ${functionName}\\(`, "m").test(source), `vision/${moduleName}.py 里没有 ${functionName}()`);
    assert.ok(toolsSource.includes(`runPython("${command}"`), `命令 ${command} 没有对应的工具调用`);
  }
});

test("依赖清单固定了版本，README 的说明与清单一致", async () => {
  const lines = (await read("requirements.txt")).split(/\r?\n/).filter((line) => line && !line.startsWith("#"));
  assert.ok(lines.length >= 10);
  for (const line of lines) assert.match(line, /^[a-z0-9_\-\[\]]+==[\w.]+$/i, `依赖应固定版本：${line}`);
  const names = lines.map((line) => line.split("==")[0].toLowerCase());
  for (const required of ["ultralytics", "onnx", "onnxruntime", "openvino", "nncf", "rapidocr", "pypdfium2", "lap"]) assert.ok(names.includes(required), `依赖清单缺 ${required}`);
  assert.ok(!names.includes("torch"), "torch 由 vision_setup 按设备单独安装");
});

test("部署包里的推理脚本是独立的：只依赖 numpy、opencv 和推理运行库，不引用 Ultralytics 和 PyTorch", async () => {
  const kit = await read("runtime/kit/yolo_infer.py");
  const imported = new Set();
  for (const [, names] of kit.matchAll(/^\s*import (.+?)\r?$/gm)) for (const name of names.replace(/\s+as\s+\w+/g, "").split(",")) imported.add(name.trim().split(".")[0]);
  for (const [, name] of kit.matchAll(/^\s*from ([\w.]+) import/gm)) imported.add(name.split(".")[0]);
  for (const forbidden of ["ultralytics", "torch", "torchvision", "rapidocr", "vision"]) assert.ok(!imported.has(forbidden), `部署脚本不应依赖 ${forbidden}`);
  for (const needed of ["numpy", "cv2", "argparse", "pathlib"]) assert.ok(imported.has(needed), `部署脚本应包含 ${needed}`);
  // 导出时复制进部署包的就是这一份
  assert.ok((await read("runtime/vision/export.py")).includes('KIT_DIR / "yolo_infer.py"'), "导出应复制这份脚本");
  const guide = references["deployment-guide.md"];
  assert.ok(guide.includes("yolo_infer.py") && guide.includes("不依赖 Ultralytics"));
});

test("没有未完成的标记，也没有不该留下的文件", async () => {
  const walk = async (relative) => {
    const found = [];
    for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) found.push(...(await walk(path)));
      else found.push(path);
    }
    return found;
  };
  const files = await walk("");
  assert.ok(files.length > 20, "插件文件太少");
  for (const file of files) {
    assert.ok(!file.includes("__pycache__"), `不该留下的缓存目录：${file}`);
    assert.ok(!/\.(pyc|part|tmp|log)$/.test(file), `不该留下的临时文件：${file}`);
    assert.ok(!/(^|\/)\.?(debug|tmp|scratch)[\w.-]*\.(json|mjs|py|txt)$/.test(file), `调试文件没有清理：${file}`);
    const text = await readFile(join(root, file), "utf8");
    assert.ok(!/\b(TO|FIX)(DO|ME)\b/.test(text), `${file} 里有未完成的标记`);
  }
});
