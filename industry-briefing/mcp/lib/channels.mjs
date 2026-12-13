// 通道登记：把环境变量里的配置整理成「可用通道」清单。凭证只留在通道对象里，
// 对外（list_channels 的结果、错误信息）只说哪一项配了、哪一项没配，不带值。
import { ToolError } from "./errors.mjs";
import { providerOf, providers } from "./providers/index.mjs";
import { cleanEnv, serverToken } from "./text.mjs";

const BUILTIN_IDS = new Set(providers.map((provider) => provider.type));
// 通道 id 只用小写字母、数字、连字符和下划线，和内置通道（dingtalk_group）保持同一套写法。
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;

function describe(id, provider, values) {
  const channel = { id, type: provider.type, label: provider.label, where: provider.where, format: provider.format, provider };
  const missing = [];
  const collected = {};
  for (const [name, field] of Object.entries(provider.fields)) {
    const value = cleanEnv(values[field.env]);
    if (value) collected[name] = value;
    else if (!field.optional) missing.push(field.title);
  }
  if (missing.length) return { ...channel, ready: false, missing, problem: "", config: undefined };
  try {
    return { ...channel, ready: true, missing: [], problem: "", config: provider.prepare(collected) };
  } catch (error) {
    // 配置项填了但格式不对：标成不可用，并带上原因，发消息之前就让人知道哪里填错了。
    return {
      ...channel,
      ready: false,
      missing: [],
      problem: error instanceof ToolError ? error.message : `配置无法解析：${serverToken(error?.message, 80)}`,
      config: undefined,
    };
  }
}

/** extra_channels：JSON 数组，每项 { id, type, ...该通道的配置项 }，用来加第二个群、另一位收件人。 */
function parseExtra(raw) {
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ToolError("「额外通道」不是合法的 JSON：应是一个数组，每项形如 {\"id\":\"boss-group\",\"type\":\"dingtalk_group\",\"webhook\":\"https://…\"}。");
  }
  if (!Array.isArray(parsed)) throw new ToolError("「额外通道」应是一个数组，每项一个通道对象。");
  return parsed.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new ToolError(`「额外通道」第 ${index + 1} 项不是对象。`);
    if (typeof item.id !== "string" || !ID_PATTERN.test(item.id)) {
      throw new ToolError(`「额外通道」第 ${index + 1} 项的 id 只能用小写字母、数字、连字符和下划线，且以字母或数字开头。`);
    }
    if (BUILTIN_IDS.has(item.id)) throw new ToolError(`「额外通道」的 id「${item.id}」和内置通道重名，换一个名字。`);
    const provider = providerOf(item.type);
    if (!provider) throw new ToolError(`「额外通道」第 ${index + 1} 项的 type 不认识：只能是 ${providers.map((p) => p.type).join("、")}。`);
    const values = {};
    for (const [name, field] of Object.entries(provider.fields)) values[field.env] = typeof item[name] === "string" ? item[name] : "";
    return describe(item.id, provider, values);
  });
}

export function buildChannels(env) {
  const channels = providers.map((provider) => describe(provider.type, provider, env));
  for (const extra of parseExtra(cleanEnv(env.BRIEF_EXTRA_CHANNELS))) {
    if (channels.some((channel) => channel.id === extra.id)) throw new ToolError(`「额外通道」的 id「${extra.id}」重复了。`);
    channels.push(extra);
  }
  // 默认通道：插件配置里写的那几个；一个都没写时取第一个可用的。
  const configured = (cleanEnv(env.BRIEF_DEFAULT_CHANNELS) ?? "")
    .split(/[|,，\s]+/)
    .filter(Boolean);
  const defaults = [];
  for (const id of configured) {
    const channel = channels.find((item) => item.id === id);
    if (!channel) throw new ToolError(`「默认推送通道」里的 ${id} 不是已登记的通道名。可用：${channels.map((item) => item.id).join("、")}。`);
    if (!defaults.includes(id)) defaults.push(id);
  }
  const usable = channels.filter((channel) => channel.ready);

  function get(id) {
    const channel = channels.find((item) => item.id === id);
    if (!channel) {
      const known = channels.map((item) => item.id);
      throw new ToolError(
        known.length
          ? `没有叫「${serverToken(id, 40)}」的通道。可用：${known.join("、")}。`
          : "还没有登记任何通道。",
      );
    }
    if (!channel.ready) {
      throw new ToolError(
        channel.missing.length
          ? `通道「${channel.label}」还没配置：缺 ${channel.missing.join("、")}。到「设置 → 插件 → 行业内参」的配置区填写，保存后新建任务再试。`
          : `通道「${channel.label}」的配置有问题：${channel.problem}`,
      );
    }
    return channel;
  }

  return {
    list: channels,
    get,
    /** 不指定通道时用的那几个：配置里写了就用配置的，否则取第一个可用的；一个都没有时返回空数组。 */
    defaults: () => (defaults.length ? defaults.map(get) : usable.slice(0, 1)),
    defaultIds: () => defaults,
  };
}
