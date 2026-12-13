// 工具层：参数校验 → 读取正文 → 给每个通道做本地准备（全部通过才发）→ 逐通道发送 → 组织给 Agent 看的结果。
import { prepareDelivery, runDelivery } from "./delivery.mjs";
import { ToolError } from "./errors.mjs";
import { readWorkspaceFile } from "./fsx.mjs";
import { extractTitle } from "./markdown.mjs";
import { cleanBody, wellFormed } from "./text.mjs";

const MAX_CONTENT_CHARS = 100_000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_CHANNELS = 12;
const SEND_ARGS = ["title", "content", "file_path", "digest", "channels", "link_url", "dedupe_key", "dry_run"];
const FORMATS = {
  markdown: "支持 Markdown 的标题、加粗、链接、列表",
  card: "以卡片显示，标题会转成加粗行",
  text: "只能发纯文本，长内容需要另给精华版（digest）",
};
const NO_CHANNEL =
  "到「设置 → 插件 → 行业内参」的配置区填写要用的通道（发到群只需要一个 Webhook 地址；发给个人要先建应用），保存后新建任务再试。各通道的取值步骤见插件的 README。";

function toolDefinitions() {
  return [
    {
      name: "list_channels",
      description:
        "查看行业内参插件配置了哪些推送通道（钉钉、飞书、企业微信、Server酱、PushPlus），哪些可用、哪些还缺配置。" +
        "不联网。发内参之前先用它确认通道名；用户说「发到钉钉」而没说具体哪个通道时，按这里的结果选。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { title: "查看推送通道", readOnlyHint: true, openWorldHint: false },
    },
    {
      name: "send_briefing",
      description:
        "把一份内参推送到已配置的通道：钉钉群机器人、钉钉机器人单聊、飞书群机器人、飞书机器人私聊、企业微信群机器人、" +
        "企业微信应用消息（对方关注「微信插件」后可在个人微信里收到）、Server酱、PushPlus。" +
        "工具会按各通道的格式和长度上限自动转换、分段，带 dedupe_key 时不会重复发送。" +
        "只有用户要求发送时才调用：当场要求发，或者已设置的定时任务。发到群和老板账号的消息撤不回，拿不准先确认；" +
        "想先看效果用 dry_run=true。",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "标题。用 file_path 且正文第一行是「# 标题」时可以不填。" },
          content: { type: "string", description: "正文（Markdown），与 file_path 二选一。" },
          file_path: {
            type: "string",
            description: "工作区里的 Markdown 文件路径，与 content 二选一。推送已经落盘的内参文件时用它，不必把正文再贴一遍。",
          },
          digest: {
            type: "string",
            description:
              "可选，精华版（建议 300 到 600 字）。只有「企业微信应用消息」这类放不下长文的纯文本通道使用；" +
              "不填时把正文转成纯文本，放不下会报错。",
          },
          channels: {
            type: "array",
            items: { type: "string" },
            description: "可选，通道 id（见 list_channels），多个会逐个发送。不填时用插件配置里的默认通道。",
          },
          link_url: {
            type: "string",
            description: "可选，全文链接。提供时在每个通道最后一条消息的末尾附上「全文：链接」。",
          },
          dedupe_key: {
            type: "string",
            description:
              "可选，去重键，如 2026-12-13-ai-daily。同一个键在同一个通道 20 小时内不会重复发送；" +
              "上一次只发出一部分时，只补发剩下的部分。定时任务里必填；一天发几期就用不同的键。",
          },
          dry_run: {
            type: "boolean",
            description: "可选，默认 false。true 时只做转换和分段，返回每个通道将要发送的内容预览，不发送。",
          },
        },
        additionalProperties: false,
      },
      annotations: { title: "推送内参", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
  ];
}

export function createTools({ channels, http, sendlog, workspace, baseUrl, clock = Date.now }) {
  const definitions = toolDefinitions();

  // ── 参数读取 ──

  function rejectUnknown(args, allowed) {
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new ToolError("参数必须是对象。");
    const unknown = Object.keys(args).filter((key) => !allowed.includes(key));
    if (unknown.length) {
      const allowedText = allowed.length ? `只支持 ${allowed.join("、")}。` : "这个工具不接受参数。";
      throw new ToolError(`不支持的参数：${unknown.slice(0, 5).join("、")}。${allowedText}`);
    }
  }

  function stringArg(args, key, { max }) {
    const value = args[key];
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value !== "string") throw new ToolError(`${key} 必须是字符串。`);
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const length = Array.from(trimmed).length;
    if (length > max) throw new ToolError(`${key} 超过 ${max} 字的上限（现在 ${length} 字）。`);
    return trimmed;
  }

  function booleanArg(args, key) {
    const value = args[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "boolean") throw new ToolError(`${key} 必须是布尔值。`);
    return value;
  }

  function listArg(args, key, maxItems, maxLength) {
    const value = args[key];
    if (value === undefined || value === null || value === "") return [];
    if (!Array.isArray(value)) throw new ToolError(`${key} 必须是字符串数组。`);
    if (value.length > maxItems) throw new ToolError(`${key} 最多 ${maxItems} 项。`);
    return value.map((item, index) => {
      if (typeof item !== "string" || !item.trim()) throw new ToolError(`${key} 的第 ${index + 1} 项必须是非空字符串。`);
      if (item.trim().length > maxLength) throw new ToolError(`${key} 的第 ${index + 1} 项超过 ${maxLength} 字。`);
      return item.trim();
    });
  }

  // ── 结果 ──

  function result(text, data, isError = false) {
    return {
      content: [{ type: "text", text }],
      // 落单的代理字符换成替换符：严格的 JSON 解析器不收它。
      structuredContent: JSON.parse(wellFormed(JSON.stringify(data))),
      ...(isError ? { isError: true } : {}),
    };
  }

  /** 一条通道在结果里占的一行。 */
  function lineOf(outcome, dryRun) {
    const name = `${outcome.id}（${outcome.label}）`;
    const skipped = outcome.repeated ? `${outcome.repeated} 条此前已发出、这次跳过` : "";
    if (dryRun) return `${name}：将发送 ${outcome.total} 条${skipped ? `，${skipped}` : ""}`;
    if (!outcome.error) {
      const detail = [outcome.sent ? `发出 ${outcome.sent} 条` : "", skipped].filter(Boolean).join("，");
      const note = outcome.notes.length ? `；${outcome.notes.join("；")}` : "";
      return `${name}：共 ${outcome.total} 条，${detail}${note}`;
    }
    const progress = `共 ${outcome.total} 条，已发出 ${outcome.sent} 条${skipped ? `，${skipped}` : ""}`;
    const which = outcome.error.delivered === "unknown" ? "这一条可能已送达，也可能没有" : "这一条没有送达";
    return `${name}：${progress}；${which}。${outcome.error.message}`;
  }

  // ── list_channels ──

  async function listChannels(args) {
    rejectUnknown(args, []);
    const usable = channels.list.filter((channel) => channel.ready);
    const pending = channels.list.filter((channel) => !channel.ready);
    const lines = [];
    if (usable.length) {
      lines.push(`可用的通道（${usable.length} 个）：`);
      for (const channel of usable) lines.push(`- ${channel.id}：${channel.label}，${channel.where}；${FORMATS[channel.format]}`);
    } else {
      lines.push("还没有配置任何可用的通道。");
    }
    if (pending.length) {
      lines.push("还不能用的通道：");
      for (const channel of pending) {
        const why = channel.missing.length ? `缺：${channel.missing.join("、")}。` : `配置有问题：${channel.problem}`;
        lines.push(`- ${channel.id}：${channel.label}，${channel.where}。${why}`);
      }
    }
    if (!usable.length) lines.push(NO_CHANNEL);
    const defaults = channels.defaultIds();
    if (defaults.length) lines.push(`不指定通道时发到：${defaults.join("、")}。`);
    else if (usable.length) lines.push("不指定通道时发到第一个可用的通道；要固定几个，在插件配置的「默认推送通道」里填。");
    return result(lines.join("\n"), {
      channels: channels.list.map((channel) => ({
        id: channel.id,
        label: channel.label,
        where: channel.where,
        format: channel.format,
        ready: channel.ready,
        missing: channel.missing,
        problem: channel.problem,
      })),
      defaults,
    });
  }

  // ── send_briefing ──

  function readLinkUrl(args) {
    const value = stringArg(args, "link_url", { max: 2000 });
    if (value === undefined) return undefined;
    let url;
    try {
      url = new URL(value);
    } catch {
      url = undefined;
    }
    if (!url || !["http:", "https:"].includes(url.protocol)) throw new ToolError("link_url 必须是完整的 http 或 https 网址。");
    return url.href;
  }

  async function readContent(args) {
    if (typeof args.content === "string" && !args.content.trim()) throw new ToolError("正文是空的。");
    if (typeof args.file_path === "string" && !args.file_path.trim()) throw new ToolError("file_path 不能只有空白。");
    const inline = stringArg(args, "content", { max: MAX_CONTENT_CHARS });
    const filePath = stringArg(args, "file_path", { max: 1024 });
    if (Boolean(inline) === Boolean(filePath)) {
      throw new ToolError("content 和 file_path 必须给其中一个：content 直接给正文；file_path 给工作区里的 Markdown 文件。");
    }
    const text = cleanBody(inline ?? (await readWorkspaceFile(filePath, "file_path", MAX_FILE_BYTES, workspace)));
    if (!text) throw new ToolError("正文是空的。");
    return text;
  }

  async function sendBriefing(args, signal) {
    rejectUnknown(args, SEND_ARGS);
    const content = await readContent(args);
    const title = stringArg(args, "title", { max: 200 }) ?? extractTitle(content);
    if (!title) throw new ToolError("缺少标题：给 title 参数，或让正文的第一行是「# 标题」。");
    const digest = stringArg(args, "digest", { max: 20_000 });
    const linkUrl = readLinkUrl(args);
    const dedupeKey = stringArg(args, "dedupe_key", { max: 120 })?.replace(/\s+/g, "-");
    const dryRun = booleanArg(args, "dry_run") ?? false;

    // 通道在这里就全部解析好：有一个没配置，一条都不发。
    const requested = [...new Set(listArg(args, "channels", MAX_CHANNELS, 64))];
    const ids = requested.length ? requested : channels.defaults().map((channel) => channel.id);
    if (!ids.length) throw new ToolError(NO_CHANNEL);
    const selected = ids.map(channels.get);

    // 先给每个通道做本地准备，全部通过才发：免得发了一半才发现另一个通道放不下。
    const input = { title, content, digest, linkUrl };
    const prepared = selected.map((channel) => ({ channel, ...prepareDelivery({ channel, input }) }));
    const blocked = prepared.filter((item) => !item.ok);
    if (blocked.length) {
      const problems = blocked.map((item) => `- ${item.channel.label}：${item.result.error.message}`).join("\n");
      throw new ToolError(`没有发送任何消息。先解决这些问题再发：\n${problems}`);
    }

    const outcomes = [];
    for (const { channel, plan, result: preparedResult } of prepared) {
      outcomes.push(
        await runDelivery({ channel, plan, result: preparedResult, dryRun, dedupeKey, sendlog, http, baseUrl, signal, now: clock }),
      );
    }

    const failed = outcomes.filter((outcome) => !outcome.ok);
    const lines = [];
    if (dryRun) {
      lines.push(`预演完成，没有发送。标题：${title}`);
      for (const outcome of outcomes) lines.push(`- ${lineOf(outcome, true)}`);
      const first = outcomes[0]?.previews[0];
      if (first) {
        lines.push(`第一个通道第 1 条消息的标题：「${first.title}」，${first.chars} 字（${first.bytes} 字节）。开头：`);
        lines.push(first.text);
      }
    } else if (!failed.length) {
      lines.push(`已推送到 ${outcomes.length} 个通道：`);
      for (const outcome of outcomes) lines.push(`- ${lineOf(outcome, false)}`);
    } else {
      lines.push(`${outcomes.length - failed.length} 个通道已推送，${failed.length} 个没有发完：`);
      for (const outcome of outcomes) lines.push(`- ${lineOf(outcome, false)}`);
      lines.push("带同一个 dedupe_key 再发一次，只会补发没有送达的那几条。标着「可能已送达」的，先确认对方收到没有，不要直接重发。");
    }
    const warnings = [...new Set(outcomes.flatMap((outcome) => outcome.warnings.map((warning) => `${outcome.label}：${warning}`)))];
    if (warnings.length) {
      lines.push("提醒：");
      for (const warning of warnings) lines.push(`- ${warning}`);
    }
    return result(
      lines.join("\n"),
      {
        title,
        dry_run: dryRun,
        dedupe_key: dedupeKey ?? null,
        channels: outcomes.map((outcome) => ({
          id: outcome.id,
          label: outcome.label,
          ok: outcome.ok,
          status: outcome.status,
          total: outcome.total,
          sent: outcome.sent,
          repeated: outcome.repeated,
          warnings: outcome.warnings,
          error: outcome.error,
        })),
      },
      failed.length > 0,
    );
  }

  const handlers = { list_channels: listChannels, send_briefing: sendBriefing };
  return {
    list: definitions,
    get: (name) => definitions.find((definition) => definition.name === name),
    call: (name, args, signal) => handlers[name](args ?? {}, signal),
    workspace,
  };
}
