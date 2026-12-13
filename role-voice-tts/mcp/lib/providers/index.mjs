// 服务商注册表。顺序即默认服务商的选择顺序：没指定、也没在角色上登记时，取第一个配置了密钥的。
import { ToolError } from "../errors.mjs";
import { cleanEnv, serverToken } from "../text.mjs";
import { createFishAudio } from "./fishaudio.mjs";
import { createMinimax } from "./minimax.mjs";
import { createZhipu } from "./zhipu.mjs";

export function buildProviders({ env, http }) {
  // Fish Audio 在国内通常要靠代理才能连上，所以排在最后：只有前两家都没配置时才作为默认。
  const list = [createZhipu({ env, http }), createMinimax({ env, http }), createFishAudio({ env, http })];
  const byId = new Map(list.map((provider) => [provider.id, provider]));

  function get(id) {
    const provider = typeof id === "string" ? byId.get(id.trim().toLowerCase()) : undefined;
    if (!provider) {
      throw new ToolError(
        `未知服务商「${serverToken(id, 32) || "空"}」。可选：${list.map((p) => `${p.id}（${p.label}）`).join("、")}。`,
      );
    }
    return provider;
  }

  function defaultId() {
    // auto（配置项的默认值）表示按顺序取第一个配置了密钥的。
    const chosen = cleanEnv(env.ROLE_TTS_PROVIDER);
    if (chosen && chosen.toLowerCase() !== "auto") return get(chosen).id;
    return (list.find((provider) => provider.configured()) ?? list[0]).id;
  }

  return { list, get, defaultId };
}
