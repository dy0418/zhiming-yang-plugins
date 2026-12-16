// 测试辅助：spawnSync 驱动脚本真实入口 + 临时目录管理。
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

export const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "intelligent-driving-expert", "scripts");
export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

const cleanup = [];
export function tempDir(prefix = "zhidrive-test-") {
  const d = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(d);
  return d;
}
process.on("exit", () => {
  for (const d of cleanup.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // 清理失败不影响测试结果
    }
  }
});

// 运行脚本，返回 {status, stdout, stderr}。
export function run(script, args = [], opts = {}) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, script), ...args], {
    encoding: "utf8",
    timeout: 60000,
    ...opts,
  });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

export function ok(cond, msg) {
  assert.ok(cond, msg);
}

export function eq(actual, expected, msg) {
  assert.equal(actual, expected, msg);
}
