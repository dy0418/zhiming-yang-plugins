// 装配：任务、下载、Python 环境、工具。入口和自测都用它，自测时替换 fetch、数据目录和 Python 配置。
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAssets } from "./assets.mjs";
import { projectDir } from "./fsx.mjs";
import { createJobs } from "./jobs.mjs";
import { createPyEnv } from "./pyenv.mjs";
import { createPyRunner } from "./pyrun.mjs";
import { cleanEnv } from "./text.mjs";
import { createTools } from "./tools.mjs";

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function createRuntime({ env = process.env, fetchImpl, workspace = projectDir(env), pluginRoot = PLUGIN_ROOT, platform = process.platform, log = (text) => process.stderr.write(`${text}\n`) } = {}) {
  const dataDir = cleanEnv(env.VISION_DATA_DIR) ?? cleanEnv(env.CLAUDE_PLUGIN_DATA) ?? join(workspace, ".zcode", "vision-studio");
  const jobs = createJobs({ dataDir, platform });
  const assets = createAssets({ dataDir, env, fetchImpl: fetchImpl ?? fetch, log });
  const pyenv = createPyEnv({ env, dataDir, pluginRoot, platform });
  const runner = createPyRunner({ pyenv, pluginRoot });
  const tools = createTools({ jobs, assets, pyenv, runner, workspace, dataDir, env });
  return { dataDir, workspace, pluginRoot, jobs, assets, pyenv, runner, tools };
}
