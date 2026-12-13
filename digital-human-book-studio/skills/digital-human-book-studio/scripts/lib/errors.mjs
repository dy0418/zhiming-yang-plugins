// 命令行里可以预期的错误：把原因和下一步直接打印给用户，不带调用栈。
export class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = "CliError";
  }
}
