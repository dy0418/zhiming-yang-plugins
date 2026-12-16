// 服务商注册表。顺序即默认服务商的选择顺序：没指定时取第一个配置了密钥的。
// MiniMax 的音乐生成接口自 2026-08-20 起不再面向新用户开放，Suno 的 API 文档在登录墙后，所以都未接入。
import { ToolError } from "../errors.mjs";
import { serverToken } from "../text.mjs";
import { createElevenLabs } from "./elevenlabs.mjs";
import { createGoogle } from "./google.mjs";
import { createMureka } from "./mureka.mjs";

export function buildProviders({ env, http }) {
  // Mureka 国内可直连、有商用授权说明，排第一；ElevenLabs 最贵，排最后。
  const list = [createMureka({ env, http }), createGoogle({ env, http }), createElevenLabs({ env, http })];
  const byId = new Map(list.map((provider) => [provider.id, provider]));

  function get(id) {
    const provider = typeof id === "string" ? byId.get(id.trim().toLowerCase()) : undefined;
    if (!provider) {
      throw new ToolError(`未知服务商「${serverToken(id, 32) || "空"}」。可选：${list.map((p) => `${p.id}（${p.label}）`).join("、")}。`);
    }
    return provider;
  }

  function defaultId() {
    const chosen = env.AI_MUSIC_DEFAULT_PROVIDER?.trim().toLowerCase();
    // auto（配置项的默认值）表示按顺序取第一个配置了密钥的
    if (chosen && chosen !== "auto" && !chosen.startsWith("${")) return get(chosen).id;
    return (list.find((provider) => provider.configured()) ?? list[0]).id;
  }

  return { list, get, defaultId };
}
