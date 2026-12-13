/** 调用方改一下参数就能解决的失败（参数不合法、标的不存在、数据源明确拒绝）：文案会原样返回给模型。 */
export class ToolError extends Error {}

/** 宿主取消了在途请求。 */
export class Cancelled extends Error {}
