// 发送流程，分两步：
// 1. prepareDelivery：在本地产出这个通道「将要发出的几条消息」。放不下、缺精华版这类问题在这里就拦下，不发任何请求。
// 2. runDelivery：逐条发送。带去重键时按条记结果——定时任务重跑、或一次发送只成功了一部分时，
//    再发一次只会补发没发出去的那几条；上一条结果不明（超时）时先不重发，免得对方收到两条。
import { measureBytes, measureChars } from "./markdown.mjs";
import { UNCERTAIN_TTL_MS } from "./sendlog.mjs";
import { serverText } from "./text.mjs";
import { Cancelled, SendError, ToolError } from "./errors.mjs";
import { NetworkError } from "./http.mjs";

const PREVIEW_CHARS = 300;

const blank = (channel) => ({
  id: channel.id,
  label: channel.label,
  ok: false,
  // sent：全部发出；skipped：之前已经发过，这次一条没发；partial / failed：有没发成的。
  status: "failed",
  total: 0,
  sent: 0,
  repeated: 0,
  warnings: [],
  notes: [],
  receipt: "",
  error: null,
  previews: [],
});

function failureOf(error) {
  if (error instanceof SendError) return { message: error.message, delivered: error.delivered };
  if (error instanceof NetworkError) {
    if (error.kind === "connect") return { message: "连不上平台接口：检查本机网络后重试。", delivered: "no" };
    if (error.kind === "redirect") return { message: `${error.message}，这一条没有发送。`, delivered: "no" };
    const what = error.kind === "timeout" ? "请求超时" : "连接中断";
    return { message: `${what}，这一条可能已经送达，也可能没有。先确认对方有没有收到，再决定要不要重发。`, delivered: "unknown" };
  }
  if (error instanceof ToolError) return { message: error.message, delivered: "no" };
  // 请求已经发出去了才出的意外：按结果不明处理。
  return { message: `发送时出了意外：${serverText(error?.message, 160) || "未知错误"}`, delivered: "unknown" };
}

function finish(result) {
  if (result.error) result.status = result.sent || result.repeated ? "partial" : "failed";
  else {
    result.status = result.sent ? "sent" : "skipped";
    result.ok = true;
  }
  return result;
}

export function prepareDelivery({ channel, input }) {
  const result = blank(channel);
  let plan;
  try {
    plan = channel.provider.plan(input);
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    result.error = { message: error.message, delivered: "no" };
    return { ok: false, plan: [], result };
  }
  result.total = plan.parts.length;
  result.warnings.push(...plan.warnings);
  return { ok: true, plan: plan.parts, result };
}

export async function runDelivery({ channel, plan, result, dryRun, dedupeKey, sendlog, http, baseUrl, signal, now }) {
  if (dryRun) {
    result.previews = plan.map((part, index) => ({
      index: index + 1,
      title: part.title,
      chars: measureChars(part.text),
      bytes: measureBytes(part.text),
      text: Array.from(part.text).slice(0, PREVIEW_CHARS).join(""),
    }));
    for (let index = 0; dedupeKey && index < plan.length; index += 1) {
      const prior = await sendlog.recent(`${dedupeKey}#${index + 1}`, channel.id, now());
      if (prior?.state === "sent") result.repeated += 1;
      else if (prior?.state === "uncertain") result.notes.push(`第 ${index + 1} 条上一次的结果不明，真正发送时会先跳过它。`);
    }
    result.status = "dry-run";
    result.ok = true;
    return result;
  }

  for (let index = 0; index < plan.length; index += 1) {
    const partKey = dedupeKey ? `${dedupeKey}#${index + 1}` : "";
    if (partKey) {
      const prior = await sendlog.recent(partKey, channel.id, now());
      if (prior?.state === "sent") {
        result.repeated += 1;
        continue;
      }
      if (prior?.state === "uncertain") {
        const minutes = Math.max(1, Math.ceil((prior.at + UNCERTAIN_TTL_MS - now()) / 60_000));
        result.error = {
          message:
            `第 ${index + 1} 条上一次发送的结果不明，${minutes} 分钟内不会重发，免得对方收到两条。` +
            `先在「${channel.label}」里确认这一条到了没有：到了就结束；没到就过了这段时间再发。`,
          delivered: "unknown",
        };
        break;
      }
    }
    try {
      const outcome =
        (await channel.provider.send({ config: channel.config, part: plan[index], http, baseUrl, signal, now })) ?? {};
      result.sent += 1;
      if (outcome.note) result.notes.push(outcome.note);
      if (outcome.receipt) result.receipt = outcome.receipt;
      result.warnings.push(...(outcome.warnings ?? []));
      if (partKey) {
        await sendlog.add(partKey, channel.id, "sent", now()).catch(() => {
          result.warnings.push("防重复记录没有写进去：下次带同一个去重键发送时，这条会再发一遍。");
        });
      }
    } catch (error) {
      if (error instanceof Cancelled) throw error;
      result.error = failureOf(error);
      // 结果不明也记下来：冷静期内同一个键不再重发。
      if (partKey && result.error.delivered === "unknown") await sendlog.add(partKey, channel.id, "uncertain", now()).catch(() => {});
      break;
    }
  }
  return finish(result);
}
