// 发布步骤库里纯函数的回归测试，外加一次“模块在普通 Node 里能导入”的检查。在插件目录下运行：
//   node --test "test/*.test.mjs"
// 真正点页面的步骤要在 ZCode 的浏览器控制环境里实测，见 references/publish.md。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as lib from "../skills/xhs-note/scripts/xhs-publish.mjs";

const temps = [];
after(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
function tmp() {
  const dir = mkdtempSync(join(tmpdir(), "xhs-publish-test-"));
  temps.push(dir);
  return dir;
}

test("模块导入时不执行任何操作，并导出全部步骤", () => {
  for (const name of ["openCreatorHome", "loginState", "openUploadPage", "uploadImages", "fillTitle", "typeBody", "addTopics", "inspectForm", "clickPublish", "saveDraft"]) {
    assert.equal(typeof lib[name], "function", name + " 应该是函数");
  }
  assert.equal(lib.CREATOR_HOME, "https://creator.xiaohongshu.com/");
});

test("imageType 只认平台支持的四种图片格式", () => {
  assert.equal(lib.imageType("01-封面.png"), "image/png");
  assert.equal(lib.imageType("a.JPG"), "image/jpeg");
  assert.equal(lib.imageType("a.jpeg"), "image/jpeg");
  assert.equal(lib.imageType("a.webp"), "image/webp");
  assert.equal(lib.imageType("a.gif"), "");
  assert.equal(lib.imageType("a.mp4"), "");
});

test("checkImages 报出不存在、空文件、格式不对的图片", () => {
  const dir = tmp();
  writeFileSync(join(dir, "ok.png"), "x");
  writeFileSync(join(dir, "empty.png"), "");
  assert.deepEqual(lib.checkImages([join(dir, "ok.png")]), []);
  assert.deepEqual(lib.checkImages([join(dir, "nope.png")]), ["nope.png：文件不存在"]);
  assert.deepEqual(lib.checkImages([join(dir, "empty.png")]), ["empty.png：空文件"]);
  assert.deepEqual(lib.checkImages([join(dir, "clip.gif")]), ["clip.gif：格式不支持（只收 png、jpg、jpeg、webp）"]);
  // 传对象时可以用指定的名字上传
  assert.deepEqual(lib.checkImages([{ path: join(dir, "ok.png"), name: "封面.png" }]), []);
});

test("chunkText 按字符数切段，不切开代理对", () => {
  assert.deepEqual(lib.chunkText("一二三四五", 2), ["一二", "三四", "五"]);
  assert.deepEqual(lib.chunkText("", 2), []);
  assert.deepEqual(lib.chunkText("ab\u{1F600}c", 2), ["ab", "\u{1F600}c"]);
  assert.equal(lib.chunkText("x".repeat(100)).length, 3);
});

test("parseImageCount 读出图片数，读不出来给 null", () => {
  assert.equal(lib.parseImageCount("1/18"), 1);
  assert.equal(lib.parseImageCount(" 7 / 18 "), 7);
  assert.equal(lib.parseImageCount("59"), null);
  assert.equal(lib.parseImageCount(null), null);
});

test("pickTopicRow 先找完全同名，再找只差大小写的，都没有就放弃", () => {
  const rows = [{ idx: 0, name: "#OpenAI", views: "2亿" }, { idx: 1, name: "#OpenAI", views: "96.2万" }, { idx: 2, name: "#OpenAI面试", views: "" }, { idx: 3, name: "#chatgpt", views: "" }];
  assert.equal(lib.pickTopicRow(rows, "OpenAI").idx, 0);
  assert.equal(lib.pickTopicRow(rows, "#OpenAI").idx, 0);
  assert.equal(lib.pickTopicRow(rows, "ChatGPT").idx, 3);
  assert.equal(lib.pickTopicRow(rows, "OpenAI面"), null);
  assert.equal(lib.pickTopicRow([], "OpenAI"), null);
});

test("detectPublishResult 认出成功、审核中、失败和跳转", () => {
  assert.equal(lib.detectPublishResult("发布成功", "a", "a").outcome, "success");
  assert.equal(lib.detectPublishResult("笔记审核中", "b", "a").outcome, "reviewing");
  assert.equal(lib.detectPublishResult("发布失败，请重试", "a", "a").outcome, "failed");
  assert.equal(lib.detectPublishResult("", "https://creator.xiaohongshu.com/publish/result", "a").outcome, "navigated");
  // 还停在编辑界面、地址没变，就不能当成成功，哪怕文字里有“发布成功”
  assert.equal(lib.detectPublishResult("图片编辑 1/18 内容设置", "a", "a"), null);
  assert.equal(lib.detectPublishResult("点击发布成功后有奖励 图片编辑 内容设置", "a", "a"), null);
  assert.equal(lib.detectPublishResult("点击发布成功后有奖励", "b", "a").outcome, "success");
});

test("diffForm 核对标题、正文、话题和图片数", () => {
  const form = { title: "T", paragraphs: ["第一段", "", "第二段", "", "#A #B"], topics: ["A", "B"], imageCount: 7 };
  assert.deepEqual(lib.diffForm(form, { title: "T", bodyLines: ["第一段", "", "第二段"], topics: ["A", "B"], imageCount: 7 }), []);
  assert.deepEqual(lib.diffForm(form, { title: "别的" }), ["标题不一致：页面是「T」"]);
  assert.deepEqual(lib.diffForm(form, { bodyLines: ["第一段", "第二段"] }), ["正文和文案不一致"]);
  assert.deepEqual(lib.diffForm(form, { topics: ["A"] }), ["话题不一致：页面是 A、B"]);
  assert.deepEqual(lib.diffForm(form, { imageCount: 6 }), ["图片数量不一致：页面是 7"]);
  // 话题紧跟在正文后面（没有空行）也算对
  const tight = { title: "T", paragraphs: ["第一段", "#A"], topics: ["A"], imageCount: 1 };
  assert.deepEqual(lib.diffForm(tight, { bodyLines: ["第一段"], topics: ["A"], imageCount: 1 }), []);
  // 正文后面多了文案里没有的话
  const extra = { title: "T", paragraphs: ["第一段", "", "多出来的一句", "#A"], topics: ["A"], imageCount: 1 };
  assert.deepEqual(lib.diffForm(extra, { bodyLines: ["第一段"], topics: ["A"] }), ["正文后面有文案之外的内容： / 多出来的一句 / #A"]);
  // 只多一句话和一个话题（一共两段）也不行
  const extra2 = { title: "T", paragraphs: ["第一段", "多出来的一句", "#A"], topics: ["A"], imageCount: 1 };
  assert.deepEqual(lib.diffForm(extra2, { bodyLines: ["第一段"], topics: ["A"] }), ["正文后面有文案之外的内容：多出来的一句 / #A"]);
  // 末尾的不换行空格不该造成误报
  const spaced = { title: "T", paragraphs: ["第一段\u00a0", "", "#A\u00a0#B "], topics: ["A", "B"], imageCount: 1 };
  assert.deepEqual(lib.diffForm(spaced, { bodyLines: ["第一段", "", "第二段"], topics: ["A", "B"] }), ["正文和文案不一致"]);
  assert.deepEqual(lib.diffForm(spaced, { bodyLines: ["第一段"], topics: ["A", "B"] }), []);
});
