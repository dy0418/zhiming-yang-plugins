// 启动运行时：一次调用对应一个 Python 进程。进程的输出直接写进任务日志文件（不经过管道），
// 所以 MCP 服务重启不影响正在跑的训练，新进程按 job.json 里记的 pid 接着等结果。
import { spawn } from "node:child_process";
import { open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Cancelled, errorInfo, ToolError } from "./errors.mjs";
import { foldText } from "./text.mjs";

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

export function createPyRunner({ pyenv, pluginRoot }) {
  const cli = join(pluginRoot, "runtime", "cli.py");

  /** 执行一条命令：ctx 是任务上下文（日志、进度文件、pid）。完成时返回 data；失败抛 ToolError。 */
  async function run(command, args, { context, meta } = {}, ctx) {
    const python = await pyenv.activePython();
    if (!python) throw new ToolError("视觉识别环境还没有安装。", "先调用 vision_setup。");
    const cwd = await pyenv.ensureTmp();
    await writeFile(ctx.requestPath, JSON.stringify({ command, args, context, meta }), "utf8");
    await writeFile(ctx.responsePath, "", "utf8").catch(() => {}); // 清掉上次残留的响应，免得把旧结果当成本次结果
    const log = await open(ctx.logPath, "a");
    let child;
    try {
      child = spawn(python, ["-I", "-B", "-u", cli, "--request", ctx.requestPath, "--response", ctx.responsePath, "--progress", ctx.progressPath], {
        cwd,
        env: pyenv.childEnv(),
        stdio: ["ignore", log.fd, log.fd],
        detached: true, // 独立于 MCP 服务：服务退出后训练照常进行
        windowsHide: true,
      });
    } finally {
      await log.close();
    }
    await ctx.setPid(child.pid);
    child.unref();
    ctx.watchProcess(); // 取消时由 jobs.cancel 统一结束进程树
    const exitCode = await new Promise((resolve, reject) => {
      child.once("error", (error) => reject(new ToolError("启动运行时失败。", errorInfo(error).message)));
      child.once("close", (code) => resolve(code));
    });
    if (ctx.signal?.aborted) throw new Cancelled();
    const response = await readJson(ctx.responsePath);
    if (!response) {
      const tail = (await readFile(ctx.logPath, "utf8").catch(() => "")).split(/\r?\n/).map((line) => foldText(line)).filter(Boolean).slice(-12).join("\n");
      throw new ToolError(`运行时异常退出（退出码 ${exitCode ?? "未知"}），没有留下结果。`, tail ? `日志末尾：\n${tail}` : "看任务日志（vision_job 的 action=logs）。");
    }
    if (!response.ok) throw new ToolError(response.error?.message ?? "运行时返回了错误。", response.error?.hint ?? null);
    return response.data;
  }

  return { run };
}
