// 后台任务：批量识别、训练、导出、装环境这类可能跑很久的工作都放这里。
//
// 状态落在 <dataDir>/jobs/<id>/job.json，日志在同目录 log.txt。Python 进程的输出直接写进日志文件（不经过管道），
// 所以即使 MCP 服务重启，训练进程也不受影响，新进程按 job.json 里记的 pid 重新接管，等它跑完再取结果。
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorInfo, ToolError } from "./errors.mjs";
import { foldText, stamp } from "./text.mjs";

const TERMINAL = new Set(["done", "failed", "cancelled"]);
const LOG_TAIL_BYTES = 48 * 1024;
const SAFE_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function killTree(pid, platform) {
  if (!pid) return;
  try {
    if (platform === "win32") {
      spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).unref();
    } else {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        process.kill(pid, "SIGKILL");
      }
    }
  } catch {
    // 进程已经不在了
  }
}

export function createJobs({ dataDir, platform = process.platform }) {
  const dir = join(dataDir, "jobs");
  const records = new Map();
  const listeners = new Map();
  let loading = null;

  const jobDir = (id) => join(dir, id);
  const fileOf = (id) => join(dir, id, "job.json");
  const logOf = (id) => join(dir, id, "log.txt");
  const responseOf = (id) => join(dir, id, "response.json");
  const progressOf = (id) => join(dir, id, "progress.json");

  function notify(record) {
    const waiters = listeners.get(record.id);
    if (!waiters) return;
    listeners.delete(record.id);
    for (const resolve of waiters) resolve();
  }

  async function persist(record) {
    const plain = Object.fromEntries(Object.entries(record).filter(([key, value]) => !key.startsWith("_") && typeof value !== "function"));
    try {
      const file = fileOf(record.id);
      await writeFile(`${file}.tmp`, JSON.stringify(plain), "utf8");
      await rename(`${file}.tmp`, file);
    } catch {
      // 状态文件写不进去不影响任务本身
    }
  }

  function settle(record, outcome) {
    if (TERMINAL.has(record.status)) return;
    clearInterval(record._poll);
    Object.assign(record, outcome, { status: outcome.status, finished_at: new Date().toISOString() });
    if (outcome.status === "done") record.progress = { ...record.progress, percent: 100 };
    void persist(record);
    notify(record);
  }

  function finishFromDisk(record) {
    const response = record._response ?? null;
    if (response?.ok) settle(record, { status: "done", result: response.data ?? null });
    else if (response) settle(record, { status: "failed", error: response.error ?? { message: "运行时返回了错误。", hint: null } });
    else if (record.cancel_requested) settle(record, { status: "cancelled", error: { message: "任务已取消。", hint: null } });
    else settle(record, { status: "failed", error: { message: "进程已经结束，但没有留下结果。", hint: "看日志末尾确认原因；训练任务可以用 resume=true 从上一轮继续。" } });
  }

  // 盯着一个 Python 进程：读进度文件，等它退出后读结果文件。
  function watch(record) {
    let lastProgress = 0;
    const tick = async () => {
      const running = alive(record.pid);
      const now = Date.now();
      if (running && now - lastProgress >= 1000) {
        lastProgress = now;
        const progress = await readJson(progressOf(record.id));
        if (progress && JSON.stringify(progress) !== JSON.stringify(record.progress)) record.progress = progress;
      }
      if (!running || (await readJson(responseOf(record.id)))) {
        clearInterval(record._poll);
        const response = await readJson(responseOf(record.id));
        record._response = response;
        if (!response && record.cancel_requested) killTree(record.pid, platform);
        finishFromDisk(record);
      }
    };
    return setInterval(() => void tick(), 1000);
  }

  function reattach(record) {
    if (record.runner !== "python") {
      settle(record, {
        status: "failed",
        error: { message: "MCP 服务重启导致任务中断。", hint: "装环境、安装依赖这类任务需要重新运行；训练任务重新发起时可用 resume=true 接着上次的轮次。" },
      });
      return;
    }
    if (alive(record.pid)) record._poll = watch(record);
    else void (async () => {
      record._response = await readJson(responseOf(record.id));
      finishFromDisk(record);
    })();
  }

  function load() {
    if (loading) return loading;
    loading = (async () => {
      let names = [];
      try {
        names = await readdir(dir);
      } catch {
        return;
      }
      for (const id of names) {
        if (records.has(id) || !SAFE_ID.test(id)) continue;
        const saved = await readJson(fileOf(id));
        if (!saved) continue;
        const record = { ...saved, progress: saved.progress ?? {}, result: saved.result ?? null, error: saved.error ?? null };
        records.set(id, record);
        if (record.status === "running") reattach(record);
      }
    })();
    return loading;
  }

  function appendLog(record, text) {
    const line = foldText(text);
    if (!line) return;
    record._logChain = (record._logChain ?? Promise.resolve()).then(() => writeFile(logOf(record.id), `${line}\n`, { flag: "a" }).catch(() => {}));
  }

  function updateProgress(record, value) {
    // 只更新和落盘，不通知等待方：wait() 只在任务结束时才返回，否则调用方会把进行中的任务当成结果。
    record.progress = { ...record.progress, ...value, updated_at: new Date().toISOString() };
    const now = Date.now();
    if (value.stage || !record._lastPersist || now - record._lastPersist > 2000) {
      record._lastPersist = now;
      void persist(record);
    }
  }

  async function start({ kind, title, runner = "python", run }) {
    await load();
    const id = `${stamp()}-${randomBytes(3).toString("hex")}`;
    await mkdir(jobDir(id), { recursive: true });
    const now = new Date().toISOString();
    const record = {
      id, kind, title, runner, status: "running", created_at: now, started_at: now, finished_at: null,
      pid: null, progress: {}, result: null, error: null, cancel_requested: false,
      _controller: new AbortController(), _cancelHook: null, _poll: null, _settle: null,
    };
    records.set(id, record);
    const context = {
      id,
      dir: jobDir(id),
      logPath: logOf(id),
      requestPath: join(jobDir(id), "request.json"),
      responsePath: responseOf(id),
      progressPath: progressOf(id),
      signal: record._controller.signal,
      log: (text) => appendLog(record, text),
      progress: (value) => updateProgress(record, value),
      setPid: (pid) => {
        record.pid = pid;
        return persist(record);
      },
      watchProcess: () => {
        if (!record._poll) record._poll = watch(record);
      },
      onCancel: (hook) => {
        record._cancelHook = hook;
      },
    };
    record._settle = (async () => {
      try {
        const result = await run(context);
        if (record._controller.signal.aborted) settle(record, { status: "cancelled", error: { message: "任务已取消。", hint: null } });
        else settle(record, { status: "done", result: result ?? null });
      } catch (error) {
        if (record._controller.signal.aborted) settle(record, { status: "cancelled", error: { message: "任务已取消。", hint: null } });
        else settle(record, { status: "failed", error: errorInfo(error) });
      }
    })();
    await persist(record);
    return record;
  }

  function get(id) {
    const record = records.get(id);
    if (!record) throw new ToolError(`没有这个任务：${id}`, "不带 job_id 调用 vision_job 可以列出最近的任务。");
    return record;
  }

  function snapshot(record) {
    const started = Date.parse(record.started_at);
    const ended = record.finished_at ? Date.parse(record.finished_at) : Date.now();
    const progress = record.progress ?? {};
    const detail = [progress.stage, progress.detail].filter(Boolean).join("：");
    return {
      id: record.id,
      kind: record.kind,
      title: record.title,
      status: record.status,
      created_at: record.created_at,
      elapsed_seconds: Math.max(0, Math.round((ended - started) / 1000)),
      progress: {
        stage: progress.stage ?? null,
        detail: progress.detail ?? null,
        percent: typeof progress.percent === "number" ? progress.percent : null,
        ...(progress.epoch ? { epoch: progress.epoch, epochs: progress.epochs } : {}),
        ...(progress.map50 != null ? { map50: progress.map50, map50_95: progress.map50_95 ?? null } : {}),
      },
      detail: detail || null,
      error: record.error ?? null,
      log_file: logOf(record.id),
    };
  }

  function wait(record, ms) {
    if (TERMINAL.has(record.status) || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        listeners.delete(record.id);
        resolve();
      }, ms);
      const waiters = listeners.get(record.id) ?? new Set();
      waiters.add(() => {
        clearTimeout(timer);
        resolve();
      });
      listeners.set(record.id, waiters);
    });
  }

  async function cancel(record) {
    if (TERMINAL.has(record.status)) throw new ToolError(`任务已经是「${record.status}」状态，不能再取消。`);
    record.cancel_requested = true;
    record._controller.abort();
    if (record._cancelHook) record._cancelHook();
    killTree(record.pid, platform);
    await persist(record);
    // 远程接管的任务没有本地钩子，靠轮询发现进程退出；这里等它收尾。
    await Promise.race([wait(record, 5000), new Promise((resolve) => setTimeout(resolve, 5000))]);
    return snapshot(record);
  }

  async function tail(record, lines = 30) {
    const path = logOf(record.id);
    let text = "";
    try {
      const info = await stat(path);
      const handle = await open(path, "r");
      try {
        const length = Math.min(LOG_TAIL_BYTES, info.size);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, info.size - length);
        text = buffer.toString("utf8");
      } finally {
        await handle.close();
      }
    } catch {
      return [];
    }
    const all = text.split(/\r?\n/).map((line) => foldText(line)).filter(Boolean);
    return all.slice(-lines);
  }

  function list(limit = 10) {
    return [...records.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit).map(snapshot);
  }

  /** 任务的最终结果：Node 任务存在 job.json 里，Python 任务在 response.json 里。 */
  async function result(record) {
    if (record.runner === "python") return (await readJson(responseOf(record.id)))?.data ?? record.result ?? null;
    return record.result ?? null;
  }

  return { dir, load, start, get, list, snapshot, wait, cancel, tail, result, isTerminal: (record) => TERMINAL.has(record.status) };
}
