// 工作区内的路径处理：读取限定在工作区内（按真实路径判断，符号链接不能带出去）。
import { lstat, realpath, readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ToolError } from "./errors.mjs";

export function projectDir(env = process.env) {
  return env.ZCODE_PROJECT_DIR || env.CLAUDE_PROJECT_DIR || process.cwd();
}

async function realpathOfNearest(path) {
  const missing = [];
  for (let current = path; ; current = dirname(current)) {
    try {
      return join(await realpath(current), ...missing.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT" || dirname(current) === current) throw error;
      missing.push(basename(current));
    }
  }
}

/** 工作区内的绝对真实路径。目标还不存在时取最近的已存在祖先来判断。 */
export async function resolveInWorkspace(value, label, base) {
  const absolute = isAbsolute(value) ? value : resolve(base, value);
  let root;
  let real;
  try {
    root = await realpath(base);
    real = await realpathOfNearest(absolute);
  } catch {
    throw new ToolError(`${label} 无法访问：${value}`);
  }
  const rel = relative(root, real);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new ToolError(`${label} 必须在工作区内：${value}`);
  }
  return real;
}

/** 读取工作区里的普通文本文件，超过 maxBytes 的不读进内存。 */
export async function readWorkspaceFile(value, label, maxBytes, base) {
  const absolute = await resolveInWorkspace(value, label, base);
  let info;
  try {
    info = await lstat(absolute);
  } catch {
    throw new ToolError(`${label} 读不到：${value}`);
  }
  if (!info.isFile()) throw new ToolError(`${label} 不是普通文件：${value}`);
  if (info.size > maxBytes) throw new ToolError(`${label} 超过 ${Math.round(maxBytes / 1024)} KB 上限：${value}`);
  return readFile(absolute, "utf8");
}
