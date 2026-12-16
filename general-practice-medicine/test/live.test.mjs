// 联网测试：检查 lookup-evidence.mjs 对真实接口（PubMed、Europe PMC、Crossref）是否还能用。默认跳过，
// 只有设置了环境变量 GP_LIVE=1 才运行：
//   Git Bash：GP_LIVE=1 node --test "test/live.test.mjs"
//   Windows 命令行：set "GP_LIVE=1" && node --test "test/live.test.mjs"
// 用到的几条文献都是 2026-12-13 核对过的真实记录；接口改版或这些记录被更正时，这个文件要跟着改。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "general-practice-medicine", "scripts", "lookup-evidence.mjs");
const skip = process.env.GP_LIVE === "1" ? false : "联网测试，设置环境变量 GP_LIVE=1 才运行";
const options = { skip, timeout: 240000 };
// 一律不用缓存：测的是“现在、真实的接口返回什么”，缓存里可能还是旧版本脚本解析出来的记录
const run = (...args) => {
  const r = spawnSync(process.execPath, [script, ...args, "--no-cache"], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test("按 PMID 取规范记录", options, () => {
  const r = run("pmid", "34554658");
  assert.equal(r.code, 0);
  assert.match(r.out, /PMID 34554658/);
  assert.match(r.out, /Estimate GFR without Race/);
  assert.match(r.out, /Inker LA, Eneanya ND, Coresh J/);
  assert.match(r.out, /N Engl J Med/);
});

test("按 DOI 取规范记录，几家接口互相补充", options, () => {
  const r = run("doi", "https://doi.org/10.1056/NEJMoa2102953");
  assert.equal(r.code, 0);
  assert.match(r.out, /PMID 34554658/);
  assert.match(r.out, /来源\s+PubMed/);
});

test("不存在的 DOI：三家都答复才下“没有收录”的结论，有一家不可用时说下不了结论", options, () => {
  const missing = run("doi", "10.9999/this-doi-does-not-exist-000000");
  assert.ok(missing.code === 2 || missing.code === 3, `退出码 ${missing.code}：${missing.out}`);
  if (missing.code === 3) assert.match(missing.out, /三家数据库都没有收录这个 DOI/);
  else assert.match(missing.out, /没能完成核对/);
});

test("按题名检索：题名里记错一个词时，放宽检索能把真正的文献找出来", options, () => {
  const r = run("title", "Translating the A1C assay into estimated mean glucose values");
  assert.equal(r.code, 0);
  assert.match(r.out, /estimated average glucose values/);
  assert.match(r.out, /PMID 18540046/);
  assert.match(r.out, /题名里有词记错了/);
});

test("按字段检索式找文献，第一条就是目标（防止检索结果被丢头截尾）", options, () => {
  const r = run("search", "10.1056/nejmoa2102953[doi]", "--source", "pubmed", "--rows", "3");
  assert.equal(r.code, 0);
  assert.match(r.out, /PMID 34554658/);
  assert.match(r.out, /Estimate GFR without Race/);
});

test("图书和文档类的记录：WHO 的高血压指南在 PubMed 里是这一类，题录接口取不到", options, () => {
  const r = run("pmid", "34495610");
  assert.equal(r.code, 0);
  assert.match(r.out, /Guideline for the pharmacological treatment of hypertension in adults/);
  assert.match(r.out, /World Health Organization，Geneva　2021/);
  assert.match(r.out, /Practice Guideline/);
  const t = run("title", "Guideline for the pharmacological treatment of hypertension in adults", "--rows", "1");
  assert.equal(t.code, 0);
  assert.match(t.out, /〔[^〕]*指南[^〕]*〕/);
  assert.match(t.out, /Europe PMC[、；]PubMed/, "Europe PMC 找到的记录应由 PubMed 补全，来源里要有 PubMed");
  assert.match(t.out, /Practice Guideline/);
});

test("取摘要；在开放全文里找原句", options, () => {
  const a = run("abstract", "18540046");
  assert.equal(a.code, 0);
  assert.match(a.out, /出处\s+Diabetes Care　2008;31\(8\):1473-8/);
  assert.match(a.out, /〔OBJECTIVE〕.*average glucose \(AG\) levels/);
  assert.match(a.out, /〔RESULTS〕.*28\.7 x A1C - 46\.7/);
  // 这篇在 PubMed 里标有勘误，摘要命令要把勘误的出处带出来
  assert.match(a.out, /注意\s+该文献有勘误（ErratumIn：[^）]+）。引用前必须查清/);
  const g = run("grep", "18540046", "28\\.7", "--max", "1");
  assert.equal(g.code, 0);
  assert.match(g.out, /【28\.7】 × A1C − 46\.7/);
});
