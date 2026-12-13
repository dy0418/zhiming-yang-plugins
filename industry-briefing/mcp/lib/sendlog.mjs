// 已发送记录：定时任务重跑、或者一次发送超时后 Agent 想再发一次时，靠它避免同一条内参
// 在同一个通道上重复出现。只记「去重键 + 通道 + 时间 + 结果」，不记正文，也不含凭证。
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const HOUR = 60 * 60 * 1000;
/** 发送成功后，同一个去重键在这个时长内不再重发：覆盖「每天同一时间」的节奏。 */
export const SENT_TTL_MS = 20 * HOUR;
/** 发送结果不明（超时、连接中断）后的冷静期：留出确认的时间，又不会挡住当天的补发。 */
export const UNCERTAIN_TTL_MS = 10 * 60 * 1000;
const TTL = { sent: SENT_TTL_MS, uncertain: UNCERTAIN_TTL_MS };
const KEEP_MS = 30 * 24 * HOUR;

export function createSendLog(file) {
  let queue = Promise.resolve();

  /** 读不到或已损坏时当作没有记录：宁可可能重复，也不因为一个日志文件挡住发送。 */
  async function read() {
    try {
      const parsed = JSON.parse(await readFile(file, "utf8"));
      return Array.isArray(parsed?.entries)
        ? parsed.entries.filter(
            (entry) => entry && typeof entry.key === "string" && typeof entry.channel === "string" && Number.isFinite(entry.at),
          )
        : [];
    } catch {
      return [];
    }
  }

  async function write(entries, now) {
    const fresh = entries.filter((entry) => now - entry.at < KEEP_MS);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify({ version: 1, entries: fresh })}\n`);
  }

  /** 读写排成一队，并发的两次发送不会互相覆盖记录。 */
  function exclusive(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  return {
    file,
    /** 这个去重键在该通道上最近的有效记录：{ state, at } 或 undefined。 */
    recent(key, channel, now = Date.now()) {
      return exclusive(async () => {
        const entry = (await read()).find(
          (item) => item.key === key && item.channel === channel && now - item.at < (TTL[item.state] ?? 0),
        );
        return entry ? { state: entry.state, at: entry.at } : undefined;
      });
    },
    /** 记一次结果。写不进去不算发送失败，由调用方降级成提醒。 */
    add(key, channel, state, now = Date.now()) {
      return exclusive(async () => {
        await write([...(await read()), { key, channel, state, at: now }], now);
      });
    },
  };
}
