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

/**
 * 一条消息没发成。delivered 说明它算不算送到了：
 * no（平台明确拒绝、或根本没连上，确定没送达，可以排除原因后重发）
 * unknown（超时、连接中断，可能已经送达，不要盲目重发）。
 */
export class SendError extends Error {
  constructor(message, delivered = "no") {
    super(message);
    this.name = "SendError";
    this.delivered = delivered;
  }
}
