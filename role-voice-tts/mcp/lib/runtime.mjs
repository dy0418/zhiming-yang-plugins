// 装配：http、服务商、音色库、工具。入口和自测都用它，自测时换成指向本地假服务商的地址。
import { join } from "node:path";
import { projectDir } from "./fsx.mjs";
import { createHttp } from "./http.mjs";
import { buildProviders } from "./providers/index.mjs";
import { createRegistry } from "./registry.mjs";
import { cleanEnv } from "./text.mjs";
import { createTools } from "./tools.mjs";

export function createRuntime({ env = process.env, fetchImpl, workspace = projectDir(env) } = {}) {
  const http = createHttp(fetchImpl ? { fetchImpl } : {});
  const providers = buildProviders({ env, http });
  // 音色库放在插件数据目录；宿主没有注入时退到工作区的 .zcode/ 下（随项目走）。
  const dataDir =
    cleanEnv(env.ROLE_TTS_DATA_DIR) ?? cleanEnv(env.CLAUDE_PLUGIN_DATA) ?? join(workspace, ".zcode", "role-voice-tts");
  const registry = createRegistry(join(dataDir, "voices.json"));
  const tools = createTools({ http, providers, registry, workspace });
  return { http, providers, registry, tools, workspace, dataDir };
}
