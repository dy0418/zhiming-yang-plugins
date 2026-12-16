// 装配：http、服务商、工具。入口和自测都用它，自测时用环境变量把请求指到本地假服务商。
import { join } from "node:path";
import { projectDir } from "./fsx.mjs";
import { createHttp } from "./http.mjs";
import { buildProviders } from "./providers/index.mjs";
import { cleanEnv } from "./text.mjs";
import { DEFAULT_POLL_INTERVAL_MS, createTools } from "./tools.mjs";

/** 两次查询之间的间隔：默认 5 秒；环境变量给的值只在 100 毫秒到 60 秒之间才采用（自测用它调短）。 */
export function pollInterval(env) {
  const value = Number(cleanEnv(env.AI_MUSIC_POLL_INTERVAL_MS));
  return Number.isFinite(value) && value >= 100 && value <= 60_000 ? Math.round(value) : DEFAULT_POLL_INTERVAL_MS;
}

export function createRuntime({ env = process.env, fetchImpl, workspace = projectDir(env) } = {}) {
  const http = createHttp(fetchImpl ? { fetchImpl } : {});
  const providers = buildProviders({ env, http });
  // 任务登记放在插件数据目录；宿主没有注入时退到工作区的 .zcode/ 下（随项目走）。
  const dataDir =
    cleanEnv(env.AI_MUSIC_DATA_DIR) ?? cleanEnv(env.CLAUDE_PLUGIN_DATA) ?? join(workspace, ".zcode", "ai-music-hit-pipeline");
  const tools = createTools({ providers, workspace, dataDir, pollIntervalMs: pollInterval(env) });
  return { http, providers, tools, workspace, dataDir };
}
