// 网页查证工具的回归测试。在插件目录下运行：
//   node --test "test/*.test.mjs"
// 只有 fetch 用例会起一个本机的临时 HTTP 服务，其余全程离线。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "../skills/xhs-note/scripts/lib/web-core.mjs";

const execFileP = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(here, "..", "skills", "xhs-note", "scripts");
const temps = [];
const servers = [];
after(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
function tmp() {
  const dir = mkdtempSync(join(tmpdir(), "xhs-web-test-"));
  temps.push(dir);
  return dir;
}
async function run(args, env = {}) {
  try {
    const r = await execFileP(process.execPath, [join(SCRIPTS, "web.mjs"), ...args], { encoding: "utf8", timeout: 60000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, CLAUDE_PROJECT_DIR: tmp(), ...env } });
    return { status: 0, out: r.stdout, err: r.stderr };
  } catch (e) {
    return { status: e.code, out: e.stdout, err: e.stderr };
  }
}

const PAGE = `<!doctype html><html lang="zh"><head><title>GPT&#8206;6.3 &amp; Astra</title><style>body{color:red}</style>
<script>var ignored = "脚本里的字不算";</script></head><body>
<header><nav><a href="/news">News</a> <a href="#top">顶部</a> <a href="//example.com/a?x=1">同名</a> <a href="//example.com/a?x=1">同名</a></nav></header>
<h1>Introducing GPT-6.3 Astra</h1>
<p>First paragraph with&nbsp;nbsp and &lt;tag&gt;.</p>
<table><tr><td>Model</td><td>Score</td></tr><tr><td>Astra</td><td>67.3%</td></tr></table>
<ul><li>one</li><li>two</li></ul>
<!-- comment --><div>last line</div></body></html>`;

const BAIDU_PAGE = `<html><body><div id="wrapper"><div class="result-op c-container" mu="https://baike.baidu.com/item/GPT-6.3Astra" data-tool='{"title":"百科","url":"https://baike.baidu.com/item/GPT-6.3Astra"}'>
<h3 class="t"><a href="http://www.baidu.com/link?url=abc">GPT-6.3 Astra<em>百度百科</em></a></h3>
<div class="c-abstract">GPT-6.3 Astra是于当地时间2026年12月11日&#8230;发布的模型。</div></div>
<div class="result" mu="https://openai.com/index/introducing-gpt-6-3-astra/"><h3><a href="/link?url=def">Introducing GPT&#8209;6.3 Astra</a></h3><span class="content-right_8Zs40">The new flagship model.</span></div>
<h3></h3></div></body></html>`;

const FLIGHT = `<script>self.__next_f.push([1,"3:{\\"title\\":\\"Model\\",\\"layer\\":[{\\"data\\":{\\"values\\":[{\\"model\\":\\"A\\",\\"value\\":57.2},{\\"model\\":\\"B\\",\\"value\\":54.9}]}},{\\"mark\\":{\\"type\\":\\"text\\"},\\"encoding\\":{\\"text\\":{\\"field\\":\\"value\\"}}}],\\"title\\":\\"LVBench\\"}"])</script>`;

test("htmlToText 去掉脚本和样式，解实体，块级换行，表格用竖线", () => {
  const text = core.htmlToText(PAGE);
  assert.equal(text.includes("脚本里的字不算"), false);
  assert.equal(text.includes("color:red"), false);
  assert.match(text, /^### Introducing GPT-6\.3 Astra$/m);
  assert.match(text, /First paragraph with nbsp and <tag>\./);
  // 每个单元格前面加一个竖线，所以行尾没有竖线
  assert.match(text, /\| Model \| Score/);
  assert.match(text, /\| Astra \| 67\.3%/);
  assert.match(text, /\nlast line$/);
  // 8206 号实体是从左到右标记，肉眼看不见
  assert.equal(core.pageTitle(PAGE), "GPT" + String.fromCodePoint(8206) + "6.3 & Astra");
});

test("extractLinks 补全地址、丢掉锚点和空链接、去重", () => {
  const links = core.extractLinks(PAGE, "https://openai.com/index/x/");
  assert.deepEqual(links, [
    { href: "https://openai.com/news", text: "News" },
    { href: "https://example.com/a?x=1", text: "同名" },
  ]);
  assert.deepEqual(core.extractLinks("<a href='mailto:a@b.c'>写信</a>", "https://x.y/"), [{ href: "mailto:a@b.c", text: "写信" }]);
});

test("parseBaiduSearch 读出标题、摘要和藏在 mu 属性里的真实网址", () => {
  const rows = core.parseBaiduSearch(BAIDU_PAGE);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, "GPT-6.3 Astra 百度百科");
  assert.equal(rows[0].url, "https://baike.baidu.com/item/GPT-6.3Astra");
  assert.match(rows[0].snippet, /^GPT-6\.3 Astra是于当地时间2026年12月11日/);
  assert.equal(rows[1].title, "Introducing GPT\u20116.3 Astra");
  assert.equal(rows[1].url, "https://openai.com/index/introducing-gpt-6-3-astra/");
  assert.equal(core.parseBaiduSearch("<html><body>没有结果</body></html>").length, 0);
});

test("chartValues 读出页面数据里嵌着的图表数值", () => {
  const hits = core.chartValues(FLIGHT);
  // 数据块前面的标题和紧随其后的标题都会各带出一次同一组数值，这是这种页面格式的特点
  assert.deepEqual(hits.map((h) => h.title), ["Model", "LVBench"]);
  assert.equal(hits[0].title, "Model");
  assert.equal(hits[0].values.length, 1);
  assert.match(hits[0].values[0], /"model":"A","value":57\.2/);
  assert.deepEqual(core.chartValues("<html><body>没有数据</body></html>"), []);
});

test("grepContext 带出命中行和后面的几行，并受 max 限制", () => {
  const text = ["alpha", "price is $8", "beta", "gamma", "price is $40", "delta"].join("\n");
  const blocks = core.grepContext(text, "price", { after: 1 });
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].line, 2);
  assert.equal(blocks[0].text, "> price is $8\n  beta");
  assert.equal(blocks[1].text, "> price is $40\n  delta");
  assert.equal(core.grepContext(text, "price", { max: 1 }).length, 1);
  assert.equal(core.grepContext(text, "nothing").length, 0);
  assert.equal(core.grepContext(text, "BETA").length, 1);
  assert.throws(() => core.grepContext(text, "("), SyntaxError);
});

test("fetchPage 带上浏览器标识，超时和错误有中文说明", async () => {
  const seen = [];
  const fake = async (url, init) => { seen.push({ url, ua: init.headers["user-agent"], lang: init.headers["accept-language"] }); return { ok: true, text: async () => "<html></html>" }; };
  await core.fetchPage(fake, "https://example.invalid/a", { timeoutMs: 1000 });
  assert.equal(seen[0].url, "https://example.invalid/a");
  assert.match(seen[0].ua, /Mozilla\/5\.0/);
  assert.match(seen[0].lang, /zh-CN/);
  assert.equal(core.errorText(Object.assign(new Error("x"), { name: "AbortError" })), "超时");
  assert.equal(core.errorText(new Error("HTTP 404")), "HTTP 404");
});

test("web.mjs fetch 抓本机页面并写出三个文件", async () => {
  const server = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(PAGE); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const out = tmp();
  const r = await run(["fetch", "http://127.0.0.1:" + server.address().port + "/index/x?from=test", "--out", out]);
  assert.equal(r.status, 0, r.err);
  const report = JSON.parse(r.out);
  assert.equal(report.title, "GPT" + String.fromCodePoint(8206) + "6.3 & Astra");
  assert.equal(report.links, 2);
  assert.deepEqual(readdirSync(out).sort(), ["links.txt", "page.html", "text.txt"]);
  assert.match(readFileSync(join(out, "text.txt"), "utf8"), /last line/);
  assert.match(readFileSync(join(out, "links.txt"), "utf8"), /\/news\tNews/);
});

test("web.mjs fetch 对抓不到的地址给出退出码 3", async () => {
  const r = await run(["fetch", "http://127.0.0.1:9/nothing", "--timeout", "2000", "--out", tmp()]);
  assert.equal(r.status, 3);
  assert.match(r.err, /抓取失败/);
});

test("web.mjs grep、charts、search 在离线样本上跑通", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "text.txt"), "alpha\nprice is $8\nbeta\n", "utf8");
  const g = await run(["grep", join(dir, "text.txt"), "price", "--after", "1"]);
  assert.equal(g.status, 0, g.err);
  assert.match(g.out, /--- 第 2 行\n> price is \$8\n  beta/);
  const g0 = await run(["grep", join(dir, "text.txt"), "zzz"]);
  assert.match(g0.out, /没有匹配/);
  const gbad = await run(["grep", join(dir, "text.txt"), "("]);
  assert.equal(gbad.status, 2);
  assert.match(gbad.err, /正则写得不对/);

  writeFileSync(join(dir, "flight.html"), FLIGHT, "utf8");
  const c = await run(["charts", join(dir, "flight.html")]);
  assert.equal(c.status, 0, c.err);
  assert.match(c.out, /### Model\n   \{"model":"A","value":57\.2\}/);

  writeFileSync(join(dir, "baidu.html"), BAIDU_PAGE, "utf8");
  const s = await run(["search", "GPT-6.3 Astra 发布", "--fixture", join(dir, "baidu.html"), "--max", "1"]);
  assert.equal(s.status, 0, s.err);
  assert.match(s.out, /1\. GPT-6\.3 Astra 百度百科\n   https:\/\/baike\.baidu\.com\/item\/GPT-6\.3Astra/);
  assert.match(s.out, /共 2 条结果/);

  writeFileSync(join(dir, "empty.html"), "<html></html>", "utf8");
  const s0 = await run(["search", "任意词", "--fixture", join(dir, "empty.html")]);
  assert.equal(s0.status, 3);
});

test("web.mjs search 默认把结果页存在工作区的 xhs-notes/_research 下", async () => {
  const ws = tmp();
  const fixture = join(tmp(), "baidu.html");
  writeFileSync(fixture, BAIDU_PAGE, "utf8");
  const r = await run(["search", "GPT-6.3", "--fixture", fixture], { CLAUDE_PROJECT_DIR: ws });
  assert.equal(r.status, 0, r.err);
  const day = readdirSync(join(ws, "xhs-notes", "_research", "baidu-search"));
  assert.equal(day.length, 1);
  assert.ok(readdirSync(join(ws, "xhs-notes", "_research", "baidu-search", day[0])).includes("page.html"));
});

test("参数错误时退出码是 2", async () => {
  assert.equal((await run(["nope"])).status, 2);
  assert.equal((await run([])).status, 2);
  assert.equal((await run(["fetch", "不是一个网址"])).status, 2);
  assert.equal((await run(["fetch", "ftp://example.com/a"])).status, 2);
  assert.equal((await run(["grep"]).catch(() => ({ status: 2 }))).status, 2);
  const h = await run(["--help"]);
  assert.equal(h.status, 0);
  assert.match(h.out, /用法/);
});

test("looksBlocked 认出验证码页和拒绝访问页", () => {
  assert.equal(core.looksBlocked("<html><head><title>安全验证码-独立验证</title></head><body></body></html>"), true);
  assert.equal(core.looksBlocked("<html><head><title>403 Forbidden</title></head><body></body></html>"), true);
  assert.equal(core.looksBlocked("<html><head><title>Just a moment...</title></head><body></body></html>"), true);
  assert.equal(core.looksBlocked(PAGE), false);
  assert.equal(core.looksBlocked(BAIDU_PAGE), false);
  // 讲“怎么收验证码”的帮助文章不是拦截页
  assert.equal(core.looksBlocked("<html><head><title>收不到登录验证码怎么办</title></head><body></body></html>"), false);
});

test("web.mjs search 遇到验证码页时退出码 3，并说明是请求太频繁", async () => {
  const dir = tmp();
  const fixture = join(dir, "captcha.html");
  writeFileSync(fixture, "<html><head><title>安全验证码-独立验证</title></head><body>请完成验证</body></html>", "utf8");
  const r = await run(["search", "任意词", "--fixture", fixture]);
  assert.equal(r.status, 3);
  assert.match(r.err, /安全验证页/);
  assert.match(r.err, /请求太多/);
});

test("web.mjs fetch 抓到验证码页时在结果里标出来", async () => {
  const server = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end("<html><head><title>Access Denied</title></head><body>no</body></html>"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const r = await run(["fetch", "http://127.0.0.1:" + server.address().port + "/x", "--out", tmp()]);
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.out).blocked, true);
  assert.match(r.err, /验证码或拒绝访问页/);
});
