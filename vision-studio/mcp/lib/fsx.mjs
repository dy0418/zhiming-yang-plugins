// 路径处理：输入（图片、数据集、权重）只读、可以来自任何位置；所有会写文件的位置都必须在工作区内。
// 判断一律按真实路径（符号链接不能把写入带出去）。
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { ToolError } from "./errors.mjs";

export function projectDir(env = process.env) {
  return env.ZCODE_PROJECT_DIR || env.CLAUDE_PROJECT_DIR || process.cwd();
}

async function realpathOfNearest(path) {
  const missing = [];
  for (let current = path; ; current = dirname(current)) {
    try {
      return resolve(await realpath(current), ...missing.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT" || dirname(current) === current) throw error;
      missing.push(basename(current));
    }
  }
}

function escapes(root, target) {
  const rel = relative(root, target);
  return !rel || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/** 输入路径：相对路径按工作区解析；必须已存在。返回真实的绝对路径。 */
export async function resolveInput(value, label, base) {
  if (typeof value !== "string" || !value.trim()) throw new ToolError(`${label} 不能为空。`);
  const absolute = isAbsolute(value) ? resolve(value) : resolve(base, value);
  let real;
  try {
    real = await realpath(absolute);
  } catch {
    throw new ToolError(`${label} 不存在或无法访问：${value}`, value.startsWith("~") ? "路径开头的 ~ 不会自动展开，请写完整路径。" : null);
  }
  return real;
}

/** 工作区内的位置：用于所有输出。目标还不存在时取最近的已存在祖先判断。 */
export async function resolveInside(value, label, base) {
  if (typeof value !== "string" || !value.trim()) throw new ToolError(`${label} 不能为空。`);
  const absolute = isAbsolute(value) ? resolve(value) : resolve(base, value);
  if (basename(absolute).startsWith(".")) throw new ToolError(`${label} 不能以点开头（隐藏文件或只有扩展名）：${value}`);
  let root;
  let real;
  try {
    root = await realpath(base);
    real = await realpathOfNearest(absolute);
  } catch {
    throw new ToolError(`${label} 无法访问：${value}`);
  }
  if (escapes(root, real) || real === root) {
    throw new ToolError(`${label} 必须是工作区内的一个子目录：${value}`, "输出只写进工作区；工作区外的数据可以读，结果请保存到工作区里。");
  }
  return real;
}

export async function pathInfo(path) {
  try {
    const info = await lstat(path);
    return { exists: true, isFile: info.isFile(), isDir: info.isDirectory(), size: info.size };
  } catch {
    return { exists: false, isFile: false, isDir: false, size: 0 };
  }
}

/** 目录不存在或是空目录时才算「空」。 */
export async function isEmptyDir(path) {
  const info = await pathInfo(path);
  if (!info.exists) return true;
  if (!info.isDir) return false;
  try {
    return (await readdir(path)).length === 0;
  } catch {
    return false;
  }
}
