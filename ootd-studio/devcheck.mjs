// Development check: syntax of every script, parse of every JSON asset, hygiene of every text file.
// Usage: node devcheck.mjs   (always checks the plugin it lives in, whatever the working directory)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (name === "node_modules" || name === ".git") continue;
    if (statSync(full).isDirectory()) walk(full);
    else files.push(full);
  }
};
walk(root);
let bad = 0;
const fail = (file, msg) => { bad++; console.log("FAIL", relative(root, file), msg); };

for (const file of files) {
  const rel = relative(root, file).replace(/\\/g, "/");
  if (rel.endsWith(".mjs")) {
    const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    if (r.status !== 0) fail(file, (r.stderr || "").split("\n").slice(0, 4).join(" | "));
    const text = readFileSync(file, "utf8");
    const curly = (text.match(/[“”]/g) || []).length;
    const dq = (text.match(/"/g) || []).length;
    if (curly > 0 && !rel.includes("assets")) {
      // curly quotes are legitimate only inside string literals that hold Chinese prose; flag lines where one touches code
      for (const [i, line] of text.split("\n").entries()) {
        if (/[=(,:[\s][“”][)\];,.\s]|[(,=[\s][“”]/.test(line) && !/[“”][^“”]*[“”]/.test(line)) fail(file, `curly quote next to code on line ${i + 1}: ${line.trim().slice(0, 90)}`);
      }
    }
  }
  if (rel.endsWith(".json")) {
    try { JSON.parse(readFileSync(file, "utf8")); } catch (e) { fail(file, e.message); }
  }
  if (/\.(md|mjs|json)$/.test(rel) && !rel.includes("devcheck")) {
    const text = readFileSync(file, "utf8");
    if (/[\u200B-\u200F\u2060\u00AD\uFEFF]/.test(text)) fail(file, "zero-width character");
    if (/\bTO\bDO|\bFIX\bME\b/.test(text.replace("TO" + "DO", "").replace("FIX" + "ME", ""))) fail(file, "marker word");
    if (/\bHmm\b|\bWait,|\bLet me\b|\bI need\b/.test(text)) fail(file, "draft fragment");
  }
}
const scripts = files.filter((f) => f.endsWith(".mjs") && f.includes(`${join("skills", "ootd-studio", "scripts")}`));
for (const file of scripts) {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import(${JSON.stringify("file://" + file.replace(/\\/g, "/"))}).then(() => console.log("ok")).catch((e) => { console.error(e.message); process.exit(1); })`], { encoding: "utf8" });
  if (r.status !== 0) fail(file, "import failed: " + (r.stderr || r.stdout).trim().split("\n").slice(-2).join(" | "));
}
console.log(bad ? `devcheck: ${bad} problem(s)` : `devcheck: ${files.length} files clean (${scripts.length} modules imported)`);
process.exit(bad ? 1 : 0);
