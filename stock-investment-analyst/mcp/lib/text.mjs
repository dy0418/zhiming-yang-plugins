// 错误信息里的自由文本：外部输入和上游报错都可能带控制字符或超长内容，进日志、回模型之前先收敛。
const clean = (value) => String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/** 限长的单行文本，超长部分用省略号收尾。 */
export function safeText(value, max = 200) {
  const text = clean(value);
  return text.length > max ? `${text.slice(0, max - 1)}...` : text;
}

/** 会被拼进报错模板的短标识（工具名、代码），去掉空白防止换行注入。 */
export function safeToken(value, max = 64) {
  return clean(value).replace(/\s+/g, "_").slice(0, max) || "unknown";
}
