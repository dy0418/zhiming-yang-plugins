/** 命令行用法或数据错误：直接把原因告诉用户，退出码 2，不打印堆栈。 */
export class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = "CliError";
  }
}
