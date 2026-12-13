// 端到端冒烟：在临时工作区里把 corpus、titles、format、audit、cover、status 各跑一遍。
// 工作区固定在系统临时目录的 gzh-smoke 下，每次重跑都会重建，跑完保留，方便看产物。
// 用法：node test/smoke.mjs [--verbose]
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURES, gradientPng, run, write } from "./helpers.mjs";

const verbose = process.argv.includes("--verbose");
const dir = join(tmpdir(), "gzh-smoke");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const project = join(dir, "gzh", "after-hours");
const results = [];

function step(name, outcome, check) {
  const passed = Boolean(check);
  results.push({ name, passed, code: outcome.code });
  if (verbose || !passed) console.log(`\n== ${name}（退出码 ${outcome.code}）\n${outcome.stdout.slice(0, 2600)}${outcome.stderr ? `\n[stderr] ${outcome.stderr.slice(0, 600)}` : ""}`);
}

for (const name of ["titles.txt", "cover.json"]) {
  write(join(project, name), readFileSync(join(FIXTURES, name), "utf8"));
}
write(join(project, "article.md"), readFileSync(join(FIXTURES, "article-clean.md"), "utf8"));
gradientPng(join(project, "city.png"));
write(join(project, "ai", "article.md"), readFileSync(join(FIXTURES, "article-ai.md"), "utf8"));

const corpusFile = join(project, "corpus.md");
write(corpusFile, readFileSync(join(FIXTURES, "corpus.md"), "utf8"));

let outcome = run(["corpus", "add-file", corpusFile], { cwd: dir });
step("corpus add-file", outcome, outcome.json && outcome.json.ok && outcome.json.added === 12);

outcome = run(["corpus", "stats", "--category", "职场"], { cwd: dir });
step("corpus stats", outcome, outcome.json && outcome.json.counts.viral === 4 && outcome.json.profile && outcome.json.profile.n === 4);

outcome = run(["titles", join(project, "titles.txt"), "--category", "职场", "--out", join(project, "titles.md"), "--topic", "下班后的2小时"], { cwd: dir });
step(
  "titles",
  outcome,
  outcome.json &&
    outcome.json.titles.length === 14 &&
    outcome.json.titles[0].rank === 1 &&
    outcome.json.titles[0].adjusted >= outcome.json.titles[13].adjusted &&
    existsSync(join(project, "titles.md")),
);

outcome = run(["format", join(project, "article.md"), "--theme", "warm"], { cwd: dir });
const html = existsSync(join(project, "article.html")) ? readFileSync(join(project, "article.html"), "utf8") : "";
step("format", outcome, outcome.json && outcome.json.stats.images === 1 && outcome.json.stats.embedded === 1 && html.includes("data:image/png;base64,") && !/class="/.test(html));

outcome = run(["audit", join(project, "article.md"), "--type", "emotion"], { cwd: dir });
step("audit clean", outcome, outcome.code === 0 && outcome.json && outcome.json.verdict === "pass" && existsSync(join(project, "audit-machine.md")));

outcome = run(["audit", join(project, "ai", "article.md"), "--type", "emotion"], { cwd: dir });
step("audit ai", outcome, outcome.code === 3 && outcome.json && outcome.json.verdict === "revise" && outcome.json.hits.some((group) => group.level === "block"));

outcome = run(["cover", "build", join(project, "cover.json")], { cwd: dir });
step(
  "cover build",
  outcome,
  outcome.code === 0 &&
    outcome.json &&
    outcome.json.ok &&
    outcome.json.covers.length === 8 &&
    outcome.json.covers.every((cover) => !cover.error && cover.overflow === false) &&
    outcome.json.covers.find((cover) => cover.id === "H").k < 0.85 &&
    outcome.json.warnings.some((warning) => warning.includes("封面 H")) &&
    existsSync(join(project, "preview.html")),
);

outcome = run(["status", project], { cwd: dir });
step("status", outcome, outcome.json && outcome.json.done.includes("标题") && outcome.json.next === "审核");

outcome = run(["status"], { cwd: dir });
step("status all", outcome, outcome.json && outcome.json.projects.length === 1 && outcome.json.corpus.total === 12);

outcome = run(["nope"], { cwd: dir });
step("unknown command", outcome, outcome.code === 2 && outcome.json && outcome.json.ok === false);

const failed = results.filter((item) => !item.passed);
console.log(results.map((item) => `${item.passed ? "PASS" : "FAIL"}  ${item.name}  (exit ${item.code})`).join("\n"));
console.log(`\n${results.length - failed.length}/${results.length} passed　临时工作区：${dir}`);
process.exitCode = failed.length ? 1 : 0;
