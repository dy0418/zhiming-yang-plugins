import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { makeProfile } from "./helpers.mjs";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const script = join(root, "skills", "thinker-os", "scripts", "profile.mjs");
const builtinDir = join(root, "skills", "thinker-os", "references", "builtin-profiles");
const scratch = mkdtempSync(join(tmpdir(), "thinker-os-cli-"));

// 跑脚本时去掉代理设置（否则脚本会带着代理开关重启自己），并把缓存放进临时目录。
// 必须异步等待：同步等待会堵住本进程，下面起的网页服务就没人应答了。
const run = async (args) => {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/proxy|NODE_USE_ENV_PROXY|THINKER_OS_PROXY_CHILD/i.test(key)));
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...clean, THINKER_OS_CACHE_DIR: join(scratch, "cache") } });
    return { status: 0, stdout, stderr };
  } catch (error) {
    return { status: error.code, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
  }
};

test.after(() => rmSync(scratch, { recursive: true, force: true }));

test("命令行：list 和 find 能找到内置画像", async () => {
  const files = readdirSync(builtinDir).filter((name) => name.endsWith(".md") && !/template/.test(name));
  assert.ok(files.length >= 1, "内置画像目录里应当有画像");
  const list = await run(["list"]);
  assert.equal(list.status, 0, list.stderr);
  assert.ok(list.stdout.includes("内置画像"));
  for (const name of files) {
    const slug = name.replace(/\.md$/, "");
    const found = await run(["find", slug]);
    assert.equal(found.status, 0, found.stderr);
    assert.ok(found.stdout.includes(name), `find ${slug} 应当列出 ${name}`);
  }
  const none = await run(["find", "没有这个人物xyz"]);
  assert.equal(none.status, 3);
  assert.ok(none.stdout.includes("没有「没有这个人物xyz」的画像"));
});

test("命令行：check 的退出码和写回", async () => {
  const file = join(scratch, "broken.md");
  writeFileSync(file, "---\nname: 缺小节的人\n---\n\n# 缺小节的人 · 思维操作系统\n", "utf8");
  const broken = await run(["check", file, "--write"]);
  assert.equal(broken.status, 1);
  assert.ok(broken.stdout.includes("缺少小节"));
  assert.ok(broken.stderr.includes("有错误时不写回"), broken.stderr);
  assert.equal(readFileSync(file, "utf8").includes("grade:"), false);

  const help = await run(["--help"]);
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes("verify"));
  const unknown = await run(["no-such-command"]);
  assert.equal(unknown.status, 1);
  assert.ok(unknown.stderr.includes("不认识的命令"));
});

test("命令行：对着本机的网页服务读页面、核对引语、用缓存、存文件", async () => {
  const html = "<html><head><title>t</title><style>p{}</style></head><body><h1>演讲稿</h1><p>In a bull market, one must avoid the error of the preening duck.</p><p>这是中文的一句原话。</p></body></html>";
  const server = createServer((request, response) => {
    if (request.url.startsWith("/duck")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(html);
    } else if (request.url.startsWith("/forbidden")) {
      response.writeHead(403, { "content-type": "text/html" });
      response.end("<p>no</p>");
    } else {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(Buffer.from("%PDF-1.4 not really a pdf"));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const read = await run(["page", `${base}/duck`, "--find", "preening duck,中文"]);
    assert.equal(read.status, 0, read.stderr);
    assert.ok(read.stdout.includes("取到") && read.stdout.includes("HTML") && !read.stdout.includes("缓存"), read.stdout);
    assert.ok(read.stdout.includes("must avoid the error of the preening duck"), read.stdout);
    assert.ok(read.stdout.includes("这是中文的一句原话"), read.stdout);
    assert.ok(!read.stdout.includes("{color"), "样式表的内容不应出现在正文里");

    const quotes = join(scratch, "quotes.txt");
    writeFileSync(quotes, "# 注释行\nIn a bull market, one must avoid the error of the preening duck.\n这是中文的一句原话。\nA sentence that is not on the page.\n", "utf8");
    const check = await run(["quote", `${base}/duck`, "--file", quotes]);
    assert.equal(check.status, 2, "有一句没对上时退出码是 2");
    assert.ok(check.stdout.includes("缓存"), "第二次读同一个链接应当用缓存");
    assert.equal((check.stdout.match(/已核对原文/g) || []).length, 2, check.stdout);
    assert.ok(check.stdout.includes("未匹配") && check.stdout.includes("A sentence that is not on the page."), check.stdout);

    const blocked = await run(["quote", `${base}/forbidden`, "--text", "no"]);
    assert.equal(blocked.status, 2);
    assert.ok(blocked.stdout.includes("HTTP 403"), blocked.stdout);

    // verify --write：出处取不到的句子不会被写成「今天核对过」；出处都读得到的才写核对日期。
    const blockedProfile = join(scratch, "blocked.md");
    writeFileSync(blockedProfile, makeProfile({ quoteStatus: "未核对" }).replace(/https:\/\/example\.com\/source\/\d+/g, `${base}/forbidden`), "utf8");
    const blockedRun = await run(["verify", blockedProfile, "--write", "--quiet"]);
    assert.equal(blockedRun.status, 2);
    assert.ok(blockedRun.stdout.includes("核对日期没有更新"), blockedRun.stdout);
    assert.equal(readFileSync(blockedProfile, "utf8").includes("verified:"), false, "出处取不到时不该写核对日期");

    const goodProfile = join(scratch, "good.md");
    let goodText = makeProfile({ quoteStatus: "未核对" }).replace(/https:\/\/example\.com\/source\/\d+/g, `${base}/duck`);
    for (let n = 1; n <= 12; n++) goodText = goodText.replace(`Quote number ${n} in the source.`, "In a bull market, one must avoid the error of the preening duck.");
    writeFileSync(goodProfile, goodText, "utf8");
    const goodRun = await run(["verify", goodProfile, "--write", "--quiet"]);
    assert.equal(goodRun.status, 0, goodRun.stdout + goodRun.stderr);
    assert.ok(goodRun.stdout.includes("已核对原文 12 句"), goodRun.stdout);
    const goodAfter = readFileSync(goodProfile, "utf8");
    assert.match(goodAfter, /verified: \d{4}-\d{2}-\d{2}/);
    assert.match(goodAfter, /grade: A/);

    const save = join(scratch, "saved", "file.bin");
    const saved = await run(["page", `${base}/raw`, "--save", save]);
    assert.equal(saved.status, 2, "读不出文字的 PDF 报取不到");
    assert.ok(saved.stdout.includes("PDF"), saved.stdout);
    assert.ok(existsSync(save), "--save 应当把原始文件存下来");
    assert.equal(readFileSync(save, "latin1"), "%PDF-1.4 not really a pdf");
  } finally {
    server.close();
  }
});
