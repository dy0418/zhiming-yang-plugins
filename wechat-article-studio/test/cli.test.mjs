import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { candidateBrowsers } from "../skills/wechat-article-studio/scripts/lib/browser.mjs";
import { fixture, gradientPng, run, workspace, write } from "./helpers.mjs";

const noBrowser = candidateBrowsers().length ? false : "没有找到 Chromium 内核浏览器";

function project() {
  const dir = workspace();
  const root = join(dir, "gzh", "after-hours");
  write(join(root, "article.md"), fixture("article-clean.md"));
  write(join(root, "titles.txt"), fixture("titles.txt"));
  write(join(root, "cover.json"), fixture("cover.json"));
  gradientPng(join(root, "city.png"));
  return { dir, root };
}

test("help 输出用法；未知命令、缺参数、坏参数退出码 2", () => {
  const help = run(["help"]);
  assert.equal(help.code, 0);
  assert.match(help.json.usage, /cover build/u);
  for (const args of [["nope"], ["titles"], ["format", "x.md", "--theme"], ["corpus"], ["cover"], ["titles", "a.txt", "--nope", "1"]]) {
    const result = run(args);
    assert.equal(result.code, 2, args.join(" "));
    assert.equal(result.json.ok, false);
  }
  assert.match(run(["format", "x.md", "--theme"]).json.error, /缺少值/u);
  assert.match(run(["titles", "a.txt", "--nope", "1"]).json.error, /未知参数/u);
});

test("titles：打分排序并写出 titles.md", () => {
  const { dir, root } = project();
  const result = run(["titles", join(root, "titles.txt"), "--out", join(root, "titles.md"), "--topic", "下班后的2小时"], { cwd: dir });
  assert.equal(result.code, 0);
  assert.equal(result.json.titles.length, 14);
  assert.equal(result.json.duplicates, 1);
  assert.equal(result.json.titles[0].rank, 1);
  assert.ok(result.json.titles[0].adjusted >= result.json.titles[13].adjusted);
  assert.equal(result.json.corpus.exists, false);
  assert.equal(result.json.out, "gzh/after-hours/titles.md");
  const markdown = readFileSync(join(root, "titles.md"), "utf8");
  assert.match(markdown, /# 标题评分｜下班后的2小时/u);
  assert.equal(
    markdown.split("\n").filter((line) => /^\| \d+ \|/u.test(line)).length,
    14,
  );
});

test("titles：读不到文件或文件里没标题时退出码 2", () => {
  const dir = workspace();
  assert.equal(run(["titles", join(dir, "nope.txt")]).code, 2);
  write(join(dir, "empty.txt"), "\n\n# 只有标题行\n");
  assert.match(run(["titles", join(dir, "empty.txt")]).json.error, /没有读到标题/u);
});

test("corpus：add 不重复入库，stats 和 list 能查到", () => {
  const { dir } = project();
  const first = run(
    ["corpus", "add", "--title", "1. 「下班后的2小时，决定你5年后的样子」", "--category", "职场", "--reads", "10w+", "--account", "某号", "--source", "测试"],
    { cwd: dir },
  );
  assert.equal(first.code, 0);
  assert.equal(first.json.added, true);
  assert.equal(first.json.sample.title, "下班后的2小时，决定你5年后的样子");
  assert.equal(first.json.sample.reads, 100000);
  assert.equal(first.json.sample.id, "c0001");
  const again = run(["corpus", "add", "--title", "下班后的2小时，决定你5年后的样子", "--reads", "10w+"], { cwd: dir });
  assert.equal(again.json.added, false);
  assert.match(again.json.reason, /已经有这条/u);
  const stats = run(["corpus", "stats"], { cwd: dir });
  assert.equal(stats.json.total, 1);
  assert.equal(stats.json.counts.viral, 1);
  const list = run(["corpus", "list", "--category", "职场"], { cwd: dir });
  assert.equal(list.json.samples.length, 1);
  assert.equal(list.json.samples[0].account, "某号");
  assert.equal(run(["corpus", "list", "--mine"], { cwd: dir }).json.samples.length, 0);
});

test("corpus：add 缺标题报错；add-file --dry-run 不写文件；--viral --mine 生效", () => {
  const { dir, root } = project();
  assert.equal(run(["corpus", "add"], { cwd: dir }).code, 2);
  const file = join(root, "corpus.md");
  write(file, fixture("corpus.md"));
  const dry = run(["corpus", "add-file", file, "--dry-run"], { cwd: dir });
  assert.equal(dry.code, 0);
  assert.equal(dry.json.added, 0);
  assert.equal(dry.json.wouldAdd, 12);
  assert.ok(!existsSync(join(dir, "gzh", "corpus.jsonl")));
  const real = run(["corpus", "add-file", file, "--viral", "--mine", "--source", "测试来源"], { cwd: dir });
  assert.equal(real.code, 0);
  assert.equal(real.json.added, 12);
  const lines = readFileSync(join(dir, "gzh", "corpus.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 12);
  assert.ok(lines.every((line) => line.mine && line.source === "测试来源"));
  assert.deepEqual(
    lines.map((line) => line.id),
    lines.map((line, index) => `c${String(index + 1).padStart(4, "0")}`),
  );
  assert.deepEqual(run(["corpus", "stats", "--mine"], { cwd: dir }).json.counts, { matched: 12, viral: 9, sub: 3, unknown: 0 });
  const repeat = run(["corpus", "add-file", file, "--viral"], { cwd: dir });
  assert.equal(repeat.json.added, 0);
  assert.equal(repeat.json.skipped, 12);
  assert.equal(run(["corpus", "add-file", join(root, "nope.md")]).code, 2);
});

test("format：写出 article.html，默认落在正文旁边", () => {
  const { dir, root } = project();
  const result = run(["format", join(root, "article.md"), "--theme", "warm"], { cwd: dir });
  assert.equal(result.code, 0);
  assert.equal(result.json.out, "gzh/after-hours/article.html");
  assert.equal(result.json.themeName, "暖橙");
  assert.equal(result.json.title, "下班后的2小时，决定你5年后的样子");
  assert.equal(result.json.stats.embedded, 1);
  const html = readFileSync(join(root, "article.html"), "utf8");
  assert.ok(html.includes("data:image/png;base64,"));
  assert.ok(!/class="/u.test(html));
  assert.equal(run(["format", join(root, "article.md"), "--theme", "nope"], { cwd: dir }).code, 2);
  assert.equal(run(["format", join(root, "nope.md")]).code, 2);
});

test("audit：通过返回 0，需修改返回 3，并写出两份报告", () => {
  const { dir, root } = project();
  const pass = run(["audit", join(root, "article.md"), "--type", "emotion"], { cwd: dir });
  assert.equal(pass.code, 0);
  assert.equal(pass.json.verdict, "pass");
  assert.equal(pass.json.report, "audit-machine.md");
  assert.ok(existsSync(join(root, "audit-machine.md")));
  assert.ok(existsSync(join(root, "audit.json")));
  assert.match(readFileSync(join(root, "audit-machine.md"), "utf8"), /通过机审/u);
  write(join(root, "ai.md"), fixture("article-ai.md"));
  const revise = run(["audit", join(root, "ai.md"), "--type", "emotion", "--out-dir", join(root, "ai")], { cwd: dir });
  assert.equal(revise.code, 3);
  assert.equal(revise.json.verdict, "revise");
  assert.ok(existsSync(join(root, "ai", "audit-machine.md")));
  const against = run(["audit", join(root, "article.md"), "--against", join(root, "article.md")], { cwd: dir });
  assert.equal(against.code, 3);
  assert.equal(against.json.overlap.percent, 100);
  assert.equal(run(["audit", join(root, "article.md"), "--type", "nope"], { cwd: dir }).code, 2);
  assert.equal(run(["audit", join(root, "nope.md")]).code, 2);
});

test("cover：list 列出内置风格；build --only 只渲染一张", { skip: noBrowser }, () => {
  const { dir, root } = project();
  const list = run(["cover", "list"], { cwd: dir });
  assert.equal(list.code, 0);
  assert.equal(list.json.styles.length, 10);
  const built = run(["cover", "build", join(root, "cover.json"), "--only", "A", "--scale", "0.5", "--out", join(root, "covers")], { cwd: dir });
  assert.equal(built.code, 0);
  assert.equal(built.json.covers.length, 1);
  assert.ok(built.json.covers[0].k >= 0.9);
  assert.equal(built.json.out, "gzh/after-hours/covers");
  assert.ok(existsSync(join(root, "covers", "A-big-text.png")));
  assert.equal(run(["cover", "build", join(root, "cover.json"), "--scale", "9"], { cwd: dir }).code, 2);
  assert.equal(run(["cover", "build", join(root, "nope.json")]).code, 2);
});

test("status：项目进度和样本库概况", () => {
  const { dir, root } = project();
  const before = run(["status"], { cwd: dir });
  assert.equal(before.json.projects.length, 1);
  assert.equal(before.json.corpus.exists, false);
  assert.deepEqual(run(["status", root], { cwd: dir }).json.done, ["正文"]);
  assert.equal(run(["status", root], { cwd: dir }).json.next, "排版");
  write(join(root, "article.html"), "<p>x</p>");
  write(join(root, "audit-report.md"), "# 审核报告");
  const later = run(["status", root], { cwd: dir }).json;
  assert.deepEqual(later.done, ["正文", "排版", "审核"]);
  assert.equal(later.next, "封面");
  assert.equal(later.stages.find((stage) => stage.id === "cover").done, false);
  assert.equal(run(["status", join(dir, "nope")], { cwd: dir }).code, 2);
});

test("样本库落在 CLAUDE_PROJECT_DIR 指向的工作区，不是当前目录", () => {
  const dir = workspace();
  const other = workspace();
  const result = run(["corpus", "add", "--title", "一个标题", "--reads", "10w+"], { cwd: dir, env: { CLAUDE_PROJECT_DIR: other } });
  assert.equal(result.code, 0);
  assert.equal(result.json.corpus, "gzh/corpus.jsonl");
  assert.ok(existsSync(join(other, "gzh", "corpus.jsonl")));
  assert.ok(!existsSync(join(dir, "gzh")));
});
