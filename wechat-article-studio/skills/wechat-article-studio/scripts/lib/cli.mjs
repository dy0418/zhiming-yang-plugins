// 命令行公共部分：参数解析、读写文件、定位技能目录、统一输出 JSON。
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 用法或环境错误：消息直接给操作的人看，退出码 2。 */
export class CliError extends Error {}

export function fail(message) {
  throw new CliError(message);
}

const HERE = dirname(fileURLToPath(import.meta.url));
export const SKILL_DIR = resolve(HERE, "..", "..");
export const ASSETS = join(SKILL_DIR, "assets");

export function asset(name) {
  return join(ASSETS, name);
}

function splitList(value) {
  return String(value)
    .split(/[,，]/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * 解析 --key value / --key=value。flags 形如 { category: "string", json: "boolean", reads: "number" }。
 * 类型为 list 的参数可以重复出现，也接受逗号分隔。
 */
export function parseArgs(argv, { flags = {}, minPositionals = 0, maxPositionals = Infinity, usage = "" } = {}) {
  const values = {};
  const positionals = [];
  const usageError = (message) => fail([message, usage].filter(Boolean).join("\n\n"));
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h" || arg === "--help") {
      values.help = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const key = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
      let value = eq > 0 ? arg.slice(eq + 1) : null;
      if (!(key in flags)) usageError(`未知参数 --${key}`);
      const type = flags[key];
      if (type === "boolean") {
        if (value === null) value = true;
        else if (value === "true" || value === "false") value = value === "true";
        else usageError(`--${key} 不需要值`);
      } else {
        if (value === null) {
          i += 1;
          value = argv[i];
        }
        if (value === undefined || value === "") usageError(`--${key} 缺少值`);
        if (type === "number") {
          const num = Number(value);
          if (!Number.isFinite(num)) usageError(`--${key} 需要数字，收到「${value}」`);
          value = num;
        }
      }
      if (type === "list") values[key] = [...(values[key] || []), ...splitList(value)];
      else values[key] = value;
    } else {
      positionals.push(arg);
    }
  }
  if (positionals.length < minPositionals || positionals.length > maxPositionals) usageError("参数数量不对");
  return { values, positionals };
}

export function readText(path) {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/u, "");
  } catch (error) {
    return fail(`无法读取 ${path}：${error.message}`);
  }
}

export function readJson(path, what = path) {
  const text = readText(path);
  try {
    return JSON.parse(text);
  } catch (error) {
    return fail(`${what} 不是合法 JSON：${error.message}（注意：不能有注释和多余的逗号）`);
  }
}

export function writeText(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
}

export function appendText(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { encoding: "utf8", flag: "a" });
}

export function isDirectory(path) {
  return existsSync(path) && statSync(path).isDirectory();
}

export function listDir(path) {
  return isDirectory(path) ? readdirSync(path) : [];
}

/** 工作区根目录：优先用宿主传入的 CLAUDE_PROJECT_DIR，否则用当前目录。 */
export function workspaceRoot() {
  return process.env.CLAUDE_PROJECT_DIR || process.cwd();
}

/** 样本库默认位置：<工作区>/gzh/corpus.jsonl，同一工作区的所有文章共用。 */
export function defaultCorpusPath() {
  return join(workspaceRoot(), "gzh", "corpus.jsonl");
}

/** 报告里的路径：在工作区内就显示相对路径，否则显示原路径。 */
export function displayPath(path) {
  const value = relative(workspaceRoot(), path);
  return value.startsWith("..") || value === "" ? path : value.split("\\").join("/");
}

export function print(result) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

/** 统一的入口包装：CliError 只打印消息，其它错误带上堆栈；两者退出码都是 2。 */
export function runMain(main) {
  main().then(
    (code) => {
      process.exitCode = code || 0;
    },
    (error) => {
      const known = error instanceof CliError;
      const payload = { ok: false, error: known ? error.message : `${error.name}: ${error.message}` };
      if (!known) payload.stack = error.stack;
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      process.exitCode = 2;
    },
  );
}
