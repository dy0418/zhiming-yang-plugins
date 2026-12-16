#!/usr/bin/env node
// AI 穿搭图文出片工坊 · 命令行入口。运行 `node ootd.mjs help` 查看全部命令。
import { dispatch } from "./lib/cli.mjs";
import { GateError } from "./lib/issue.mjs";
import { EXIT, InputError } from "./lib/store.mjs";

const print = (data) => process.stdout.write(JSON.stringify(data, null, 1) + "\n");

try {
  const result = dispatch(process.argv.slice(2));
  if (typeof result.help === "string" && Object.keys(result).length === 2) process.stdout.write(result.help + "\n");
  else print(result);
} catch (error) {
  if (error instanceof GateError) {
    print({ ok: false, gate: error.message, ...error.details });
    process.exitCode = EXIT.gate;
  } else if (error instanceof InputError) {
    print({ ok: false, usage: error.message, help: "运行 node ootd.mjs help 查看用法。" });
    process.exitCode = EXIT.usage;
  } else {
    process.stderr.write(`${error?.stack || error}\n`);
    process.exitCode = EXIT.unexpected;
  }
}
