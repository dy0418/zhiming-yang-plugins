// 工具注册表：把各模块的工具定义汇总，供服务层的 tools/list 与 tools/call 使用。
// 每个工具是 { name, description, inputSchema, run }，run 的签名统一是 run(ctx, args, signal)。
import expectations from "./expectations.mjs";
import financials from "./financials.mjs";
import models from "./models.mjs";
import news from "./news.mjs";
import ownership from "./ownership.mjs";
import plan from "./plan.mjs";
import quotes from "./quotes.mjs";
import snapshot from "./snapshot.mjs";
import valuation from "./valuation.mjs";

const MODULES = [snapshot, quotes, financials, valuation, expectations, ownership, news, models, plan];
const DEFINITIONS = MODULES.flat();

export const TOOL_NAMES = DEFINITIONS.map((tool) => tool.name);

export function toolsList() {
  return DEFINITIONS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

export function toolNamed(name) {
  return DEFINITIONS.find((tool) => tool.name === name) ?? null;
}
