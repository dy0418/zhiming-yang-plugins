// 装配：http、通道、防重复记录、工具。入口和自测都用它，自测时换成指向本地假平台的地址。
import { join } from "node:path";
import { buildChannels } from "./channels.mjs";
import { projectDir } from "./fsx.mjs";
import { createHttp } from "./http.mjs";
import { createSendLog } from "./sendlog.mjs";
import { cleanEnv } from "./text.mjs";
import { createTools } from "./tools.mjs";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** 请求超时默认 20 秒；BRIEF_TIMEOUT_MS 只给自测用（比如验证取消和超时），不是给用户配的。 */
function readTimeout(env) {
  const value = Number(cleanEnv(env.BRIEF_TIMEOUT_MS));
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

export function createRuntime({
  env = process.env,
  fetchImpl,
  workspace = projectDir(env),
  clock = Date.now,
  timeoutMs = readTimeout(env),
} = {}) {
  const http = createHttp(fetchImpl ? { fetchImpl, timeoutMs } : { timeoutMs });
  const channels = buildChannels(env);
  // 防重复记录放在插件数据目录；宿主没有注入时退到工作区的 .zcode/ 下（随项目走）。
  const dataDir =
    cleanEnv(env.BRIEF_DATA_DIR) ?? cleanEnv(env.CLAUDE_PLUGIN_DATA) ?? join(workspace, ".zcode", "industry-briefing");
  const sendlog = createSendLog(join(dataDir, "sent-log.json"));
  // 各平台接口地址可以用 BRIEF_<平台>_API_BASE 改写，只给自测用：只认指向本机回环地址的值，
  // 免得一个环境变量就把凭证带到别的机器上去。
  const baseUrl = (name, fallback) => {
    const override = cleanEnv(env[`BRIEF_${name.toUpperCase()}_API_BASE`]);
    if (!override) return fallback;
    try {
      const url = new URL(override);
      return LOOPBACK.has(url.hostname) ? url.origin : fallback;
    } catch {
      return fallback;
    }
  };
  const tools = createTools({ channels, http, sendlog, workspace, baseUrl, clock });
  return { http, channels, sendlog, tools, workspace, dataDir, baseUrl };
}
