/** 已经写成「原因 + 下一步」的错误。message 是原因，hint 是给 Agent 看的下一步；给 Agent 的完整文本用 errorText()。 */
export class ToolError extends Error {
  constructor(message, hint = null) {
    super(message);
    this.name = "ToolError";
    this.hint = hint;
  }
}

/** 宿主取消了这次调用（notifications/cancelled）：不再等结果，也不回结果。后台任务本身不受影响。 */
export class Cancelled extends Error {
  constructor(message = "cancelled") {
    super(message);
    this.name = "Cancelled";
  }
}

/** 把任意异常整理成结构化的错误：ToolError 保留原因和下一步，其余的收起堆栈只留类型和消息。 */
export function errorInfo(error) {
  if (error instanceof ToolError) return { message: error.message, hint: error.hint };
  if (error?.code === "ENOENT") return { message: `找不到文件或目录：${error.path ?? ""}`, hint: null };
  const text = String(error?.message ?? error ?? "未知错误").replace(/\s+/g, " ").trim();
  return { message: `工具执行出错：${text.slice(0, 400) || error?.name || "未知错误"}`, hint: null };
}

/** 给 Agent 看的错误文本：原因 + 下一步，各出现一次。 */
export function errorText(error) {
  const info = errorInfo(error);
  return info.hint ? `${info.message}\n${info.hint}` : info.message;
}
