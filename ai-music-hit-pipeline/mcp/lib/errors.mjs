/** 已经写成「原因 + 下一步」的错误：原样作为工具错误文本返回给 Agent。 */
export class ToolError extends Error {
  constructor(message) {
    super(message);
    this.name = "ToolError";
  }
}

/** 宿主取消了这次调用（notifications/cancelled）：不再发请求，也不回结果。 */
export class Cancelled extends Error {
  constructor(message = "cancelled") {
    super(message);
    this.name = "Cancelled";
  }
}
