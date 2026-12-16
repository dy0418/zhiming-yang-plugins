// xhs-publish.mjs — 小红书创作服务平台的发布步骤。
// 这些函数在 ZCode 的浏览器控制环境里运行：先按 control-browser 技能完成初始化，再用
//   const lib = await import(pathToFileURL(join(技能目录, 'scripts', 'xhs-publish.mjs')).href);
// 导入本文件。每一步成功时返回结果对象，失败时抛出带中文说明的错误；只有“没找到匹配话题”这类
// 可以继续的情况才写进结果的 failed 里。模块被导入时不执行任何操作。

import { readFileSync, existsSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';

export const CREATOR_HOME = 'https://creator.xiaohongshu.com/';
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

const sleep = (tab, ms) => tab.playwright.waitForTimeout(ms);
const clean = (s) => String(s == null ? '' : s).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\[话题\]#/g, '').replace(/\u00a0/g, ' ').replace(/\s+$/, '').trim();

// ---------------------------------------------------------------- 纯函数（可以在普通 Node 里测试）

export function imageType(name) {
  return TYPES[extname(name).toLowerCase()] || '';
}

/** 发布前检查图片文件：存在、格式受支持、不超过 32MB。返回问题列表，空数组表示没问题。 */
export function checkImages(files) {
  const problems = [];
  for (const f of files) {
    const path = typeof f === 'string' ? f : f.path;
    const name = typeof f === 'string' ? basename(f) : f.name || basename(f.path);
    if (!imageType(name)) { problems.push(name + '：格式不支持（只收 png、jpg、jpeg、webp）'); continue; }
    if (!existsSync(path)) { problems.push(name + '：文件不存在'); continue; }
    const size = statSync(path).size;
    if (size > MAX_IMAGE_BYTES) problems.push(name + '：超过 32MB');
    if (size === 0) problems.push(name + '：空文件');
  }
  return problems;
}

/** 把一行文字切成不超过 size 个字符的小段，输入中文时每段单独敲，免得单次操作超时。 */
export function chunkText(text, size = 40) {
  const cps = [...String(text)];
  const out = [];
  for (let i = 0; i < cps.length; i += size) out.push(cps.slice(i, i + size).join(''));
  return out;
}

/** 把 “3/18” 这样的计数读成数字，读不出来返回 null。 */
export function parseImageCount(text) {
  const m = String(text == null ? '' : text).trim().match(/^(\d+)\s*\/\s*\d+$/);
  return m ? Number(m[1]) : null;
}

/**
 * 在话题下拉列表里挑要点的那一行。rows 是 [{ idx, name, views }]，name 形如 “#ChatGPT”。
 * 先找完全同名的，找不到再找只是大小写不同的，都没有返回 null。
 */
export function pickTopicRow(rows, name) {
  const want = '#' + String(name).replace(/^#/, '');
  return rows.find((r) => r.name === want) || rows.find((r) => r.name.toLowerCase() === want.toLowerCase()) || null;
}

/**
 * 点了发布之后，根据页面文字和地址判断结果。
 * 页面上随便一句说明里也可能有“发布成功”四个字，所以成功和审核中都要求：地址变了，或者编辑界面已经不在了。
 */
export function detectPublishResult(text, url, beforeUrl) {
  const t = String(text || '');
  const moved = beforeUrl !== url;
  const editing = /图片编辑|内容设置|允许正文复制/.test(t);
  const leftEditor = moved || !editing;
  if (/发布成功/.test(t) && leftEditor) return { outcome: 'success', message: '发布成功' };
  if (/审核中|正在审核|审核通过后/.test(t) && leftEditor) return { outcome: 'reviewing', message: '已提交，等待平台审核' };
  if (/发布失败|发布出错|请重试/.test(t)) return { outcome: 'failed', message: '页面提示发布失败' };
  if (moved && /result|success|note-manager|notes/.test(url)) return { outcome: 'navigated', message: '页面已跳转，请确认结果' };
  return null;
}

/** 表单核对：标题、正文各段、话题是否和预期一致。返回不一致的地方。 */
export function diffForm(form, expected) {
  const problems = [];
  if (expected.title != null && (form.title || '') !== expected.title) problems.push('标题不一致：页面是「' + form.title + '」');
  if (expected.bodyLines) {
    const got = form.paragraphs.map(clean);
    const want = expected.bodyLines.map((l) => clean(l));
    const head = got.slice(0, want.length);
    if (head.length !== want.length || head.some((g, i) => g !== want[i])) problems.push('正文和文案不一致');
    else {
      // 正文之后只允许一个空行和一行话题
      const tags = form.topics.map((t) => '#' + t).join(' ');
      const tail = got.slice(want.length);
      const fine = tail.length === 0 || (tail.length === 1 && tail[0] === tags) || (tail.length === 2 && tail[0] === '' && tail[1] === tags);
      if (!fine) problems.push('正文后面有文案之外的内容：' + tail.join(' / '));
    }
  }
  if (expected.topics) {
    const want = [...expected.topics].map((t) => String(t).replace(/^#/, ''));
    if (form.topics.length !== want.length || form.topics.some((t, i) => t !== want[i])) problems.push('话题不一致：页面是 ' + form.topics.join('、'));
  }
  if (expected.imageCount != null && form.imageCount !== expected.imageCount) problems.push('图片数量不一致：页面是 ' + form.imageCount);
  return problems;
}

// ---------------------------------------------------------------- 页面内的小工具（会被序列化到页面里执行，不能引用外面的变量）

const PAGE_IMAGE_COUNT = () => {
  const el = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && /^\d+\s*\/\s*\d+$/.test((e.textContent || '').trim()));
  return el ? el.textContent.trim() : null;
};

const PAGE_TOPIC_ROWS = () => {
  const box = document.querySelector('#creator-editor-topic-container');
  const strip = (s) => (s || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  const rows = box ? [...box.querySelectorAll('.item')].map((r, idx) => {
    const nameEl = r.querySelector('.name');
    const m = strip(r.innerText).match(/([\d.]+[万亿]?)浏览/);
    return { idx, name: strip(nameEl ? nameEl.textContent : r.innerText), views: m ? m[1] : '' };
  }) : [];
  return rows;
};

const PAGE_FORM = () => {
  const strip = (s) => String(s == null ? '' : s).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\[话题\]#/g, '').replace(/\u00a0/g, ' ').replace(/\s+$/, '').trim();
  const editor = document.querySelector('div.tiptap.ProseMirror');
  const titleEl = document.querySelector('input[placeholder="填写标题会有更多赞哦"]');
  const countEl = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && /^\d+\s*\/\s*\d+$/.test((e.textContent || '').trim()));
  const activities = [];
  const label = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && (e.textContent || '').trim() === '关联活动');
  if (label) {
    let node = label;
    for (let i = 0; i < 3 && node.parentElement; i++) node = node.parentElement;
    const lines = (node.innerText || '').split('\n').map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      if (/^(取消关联|关联)$/.test(lines[i]) && i >= 2) activities.push({ name: lines[i - 2], date: lines[i - 1], linked: lines[i] === '取消关联' });
    }
  }
  return {
    url: location.href,
    title: titleEl ? titleEl.value : null,
    paragraphs: editor ? [...editor.querySelectorAll('p')].map((p) => strip(p.innerText)) : [],
    topics: editor ? [...editor.querySelectorAll('a.tiptap-topic')].map((a) => { try { return JSON.parse(a.getAttribute('data-topic')).name; } catch { return '?'; } }) : [],
    imageCount: countEl ? countEl.textContent.trim() : null,
    activities,
    checkboxes: [...document.querySelectorAll('input[type=checkbox]')].map((c) => c.checked),
    hasFailText: /上传失败|重新上传/.test(document.body.innerText),
  };
};

const PAGE_CARET_TO_END = () => {
  const el = document.querySelector('div.tiptap.ProseMirror');
  if (!el) return false;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  el.focus();
  return true;
};

const PAGE_UPLOAD = ({ b64, name, type }) => {
  const input = [...document.querySelectorAll('input[type=file]')].find((i) => i.multiple && /\.png/.test(i.accept));
  if (!input) return { error: 'no-image-input' };
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const dt = new DataTransfer();
  dt.items.add(new File([bytes], name, { type, lastModified: Date.now() }));
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true };
};

// ---------------------------------------------------------------- 步骤

/** 页面是动态渲染的，等一个元素的个数达到 want，最多等几十次。返回最后的个数。 */
async function waitForCount(locator, want = 1, tries = 20) {
  let n = 0;
  for (let i = 0; i < tries; i++) {
    n = await locator.count();
    if (n >= want) return n;
    await new Promise((r) => setTimeout(r, 500));
  }
  return n;
}

async function waitAfterNavigate(tab) {
  await tab.playwright.waitForLoadState({ state: 'domcontentloaded' });
  await sleep(tab, 1500);
}

/** 打开创作服务平台首页（已登录会进首页，没登录会跳到登录页）。 */
export async function openCreatorHome(agent) {
  const tab = await agent.browsers.open(CREATOR_HOME);
  await waitAfterNavigate(tab);
  return tab;
}

/** 判断登录状态。没登录时平台会把任何页面跳到 /login，所以看地址就够了。 */
export async function loginState(tab) {
  const url = (await tab.url()) || '';
  const onCreator = /creator\.xiaohongshu\.com/.test(url);
  const onLogin = /\/login(\?|$|\/)/.test(url);
  const account = onCreator && !onLogin
    ? await tab.playwright.evaluate(() => (document.body.innerText.match(/小红书账号[:：]\s*(\d+)/) || [])[1] || '')
    : '';
  return { loggedIn: onCreator && !onLogin, url, account };
}

/** 有“图片可以编辑啦”这类新功能引导就关掉。 */
export async function dismissGuide(tab) {
  const btn = tab.playwright.getByRole('button', { name: '我知道了', exact: true });
  if ((await btn.count()) === 1) {
    await btn.click();
    await sleep(tab, 600);
    return true;
  }
  return false;
}

/** 从首页进入“发布图文笔记”，返回是否已在上传页。 */
export async function openUploadPage(tab) {
  const url = (await tab.url()) || '';
  if (!/creator\.xiaohongshu\.com\/(new\/home|publish\/publish)/.test(url)) {
    await tab.goto(CREATOR_HOME);
    await waitAfterNavigate(tab);
  }
  if (/publish\/publish/.test((await tab.url()) || '')) return { ok: true, already: true };
  const entry = tab.playwright.getByText('发布图文笔记', { exact: true });
  const n = await waitForCount(entry, 1, 24);
  if (n !== 1) throw new Error('首页上找不到「发布图文笔记」入口（找到 ' + n + ' 个）');
  await entry.click();
  await sleep(tab, 2000);
  await dismissGuide(tab);
  const fileInput = tab.playwright.locator('input[type=file]');
  if ((await waitForCount(fileInput, 1, 12)) < 1) throw new Error('上传页没有加载出来');
  const now = (await tab.url()) || '';
  if (!/publish\/publish/.test(now)) throw new Error('点了「发布图文笔记」但没有进入上传页，当前地址：' + now);
  return { ok: true, already: false };
}

export async function imageCount(tab) {
  return parseImageCount(await tab.playwright.evaluate(PAGE_IMAGE_COUNT));
}

/**
 * 按顺序上传图片。浏览器不支持原生的文件选择框，所以把文件读成字节交给页面，再模拟一次“选择了文件”。
 * 每传一张核对一次计数，对不上就停下，返回已经传上去的数量。
 */
export async function uploadImages(tab, files) {
  const list = files.map((f) => (typeof f === 'string' ? { path: f } : f));
  const problems = checkImages(list);
  if (problems.length) throw new Error('图片有问题：' + problems.join('；'));
  const start = (await imageCount(tab)) || 0;
  const log = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    const name = f.name || basename(f.path);
    const b64 = readFileSync(f.path).toString('base64');
    const res = await tab.playwright.evaluate(PAGE_UPLOAD, { b64, name, type: imageType(name) });
    if (!res || res.error) throw new Error('页面上找不到图片上传控件（' + (res && res.error) + '）');
    const want = start + i + 1;
    let count = null;
    for (let t = 0; t < 10; t++) {
      await sleep(tab, 700);
      count = await imageCount(tab);
      if (count != null && count >= want) break;
    }
    log.push({ name, count });
    if (count == null || count < want) {
      if (i === 0) await dismissGuide(tab);
      return { ok: false, uploaded: i, expected: want, count, log, message: '第 ' + want + ' 张传上去后计数没有变化' };
    }
    if (i === 0) {
      await dismissGuide(tab);
      if ((await waitForCount(tab.playwright.locator('div.tiptap.ProseMirror'), 1, 12)) < 1) throw new Error('图片传上去了，但正文编辑器没有出现');
    }
  }
  return { ok: true, uploaded: list.length, count: await imageCount(tab), log };
}

export async function fillTitle(tab, title) {
  const box = tab.playwright.getByPlaceholder('填写标题会有更多赞哦', { exact: true });
  if ((await waitForCount(box, 1)) !== 1) throw new Error('找不到标题输入框');
  await box.click();
  await box.fill(String(title));
  await sleep(tab, 400);
  const value = await tab.playwright.evaluate(() => {
    const el = document.querySelector('input[placeholder="填写标题会有更多赞哦"]');
    return el ? el.value : null;
  });
  if (value !== title) throw new Error('标题没有填进去，页面是「' + value + '」');
  return { ok: true, title: value };
}

async function readForm(tab) {
  return tab.playwright.evaluate(PAGE_FORM);
}

/** 逐行输入正文，空行会保留成空段。正文框里已经有内容时拒绝输入，避免重复。 */
export async function typeBody(tab, text) {
  const editor = tab.playwright.locator('div.tiptap.ProseMirror');
  if ((await waitForCount(editor, 1, 12)) !== 1) throw new Error('找不到正文编辑器，要先上传图片');
  const before = await readForm(tab);
  if (before.paragraphs.some((p) => clean(p) !== '')) throw new Error('正文框里已经有内容，为避免重复没有输入');
  const lines = String(text).split('\n');
  await editor.click();
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== '') for (const part of chunkText(lines[i])) await editor.type(part);
    if (i < lines.length - 1) await editor.press('Enter');
  }
  await sleep(tab, 500);
  const after = await readForm(tab);
  const got = after.paragraphs.map(clean);
  const want = lines.map(clean);
  if (got.length !== want.length || got.some((g, i) => g !== want[i])) {
    throw new Error('输入后的正文和文案不一致：页面是 ' + got.length + ' 段，应为 ' + want.length + ' 段');
  }
  return { ok: true, paragraphs: want.length };
}

async function readTopicRows(tab) {
  return tab.playwright.evaluate(PAGE_TOPIC_ROWS);
}

/** 取消一个进行到一半的话题输入：删掉敲进去的字和那个 # 号。 */
async function cancelSuggestion(tab, typed) {
  const editor = tab.playwright.locator('div.tiptap.ProseMirror');
  for (let i = 0; i < [...typed].length + 1; i++) await editor.press('Backspace');
  await sleep(tab, 500);
}

/**
 * 插入话题。tags 里每项是话题名，或者 { query, pick }：query 是敲进搜索框的词，pick 是要点的那个话题
 * （平台上 “GPT-6.3” 的话题叫 GPT63，就写 { query: 'GPT6', pick: 'GPT63' }）。
 * 注意：回车会选中列表里高亮的第一行，而不是你敲的字，所以这里一律点名点击。
 */
export async function addTopics(tab, tags, { sameLine = false } = {}) {
  const editor = tab.playwright.locator('div.tiptap.ProseMirror');
  if ((await waitForCount(editor, 1, 12)) !== 1) throw new Error('找不到正文编辑器');
  // 默认空一行再写话题，和正文分开
  if (!sameLine) {
    await tab.playwright.evaluate(PAGE_CARET_TO_END);
    await editor.press('Enter');
    await editor.press('Enter');
  }
  const result = { inserted: [], failed: [] };
  for (const item of tags) {
    const query = typeof item === 'string' ? item : item.query;
    const pick = typeof item === 'string' ? item : item.pick;
    await tab.playwright.evaluate(PAGE_CARET_TO_END);
    const btn = tab.playwright.getByRole('button', { name: '话题', exact: true });
    if ((await btn.count()) !== 1) { result.failed.push({ tag: pick, reason: '找不到「话题」按钮' }); break; }
    await btn.click();
    await sleep(tab, 500);
    await editor.type(query);
    await sleep(tab, 2000);
    let rows = await readTopicRows(tab);
    if (!rows.length) { await sleep(tab, 1500); rows = await readTopicRows(tab); }
    const hit = pickTopicRow(rows, pick);
    const giveUp = async (reason) => {
      await cancelSuggestion(tab, query);
      result.failed.push({ tag: pick, reason, candidates: rows.slice(0, 8).map((r) => r.name + (r.views ? '（' + r.views + '浏览）' : '')) });
    };
    if (!hit) { await giveUp('平台上没有找到同名话题'); continue; }
    const again = (await readTopicRows(tab)).find((r) => r.idx === hit.idx);
    if (!again || again.name !== hit.name) { await giveUp('列表变了，没有点'); continue; }
    const row = tab.playwright.locator('#creator-editor-topic-container .item').nth(hit.idx);
    if ((await row.count()) !== 1) { await giveUp('定位不到那一行'); continue; }
    await row.click();
    await sleep(tab, 900);
    const form = await readForm(tab);
    const inserted = form.topics[form.topics.length - 1];
    if (!inserted || inserted !== hit.name.slice(1)) { result.failed.push({ tag: pick, reason: '插入的话题不对', inserted }); break; }
    result.inserted.push({ tag: inserted, views: hit.views });
  }
  return result;
}

/** 读出表单现状：标题、正文、话题、图片数、关联的活动和开关。 */
export async function inspectForm(tab, expected = {}) {
  const form = await readForm(tab);
  form.imageCount = parseImageCount(form.imageCount);
  form.problems = diffForm(form, expected);
  return form;
}

/**
 * 底部那一条“暂存离开 / 发布”是自定义元素 xhs-publish-btn，内部是封闭的 shadow DOM，按文字和元素都定位不到，
 * 只能按坐标点。两个按钮并排居中在这个元素里，各在中心线左右约 72 像素处。
 */
async function footerPoint(tab, which) {
  const p = await tab.playwright.evaluate((w) => {
    const host = document.querySelector('xhs-publish-btn');
    if (!host) return null;
    const r = host.getBoundingClientRect();
    if (r.width < 200 || r.height < 40) return { tooSmall: [r.width, r.height] };
    const cx = r.x + r.width / 2;
    return { x: Math.round(cx + (w === 'publish' ? 72 : -72)), y: Math.round(r.y + r.height / 2), host: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] };
  }, which);
  if (!p || p.tooSmall) throw new Error('页面上找不到底部的操作条，没有点');
  return p;
}

/** 点“发布”。点了之后等页面给出结果，最多等十几秒。 */
export async function clickPublish(tab) {
  const before = (await tab.url()) || '';
  const point = await footerPoint(tab, 'publish');
  await tab.cua.click({ x: point.x, y: point.y });
  for (let i = 0; i < 14; i++) {
    await sleep(tab, 1000);
    const url = (await tab.url()) || '';
    const text = await tab.playwright.evaluate(() => document.body.innerText.slice(0, 5000));
    const verdict = detectPublishResult(text, url, before);
    if (verdict) return { clicked: true, ...verdict, url, point };
  }
  return { clicked: true, outcome: 'unknown', message: '没有识别到结果提示，请看页面', url: (await tab.url()) || '', point };
}

/** 点“暂存离开”，把当前内容存进草稿箱。 */
export async function saveDraft(tab) {
  const before = (await tab.url()) || '';
  const point = await footerPoint(tab, 'draft');
  await tab.cua.click({ x: point.x, y: point.y });
  await sleep(tab, 2500);
  const url = (await tab.url()) || '';
  const text = await tab.playwright.evaluate(() => document.body.innerText.slice(0, 3000));
  const stillEditing = /填写标题|图片编辑/.test(text) && /xhs-publish-btn/.test(await tab.playwright.evaluate(() => document.documentElement.outerHTML));
  return { clicked: true, url, saved: url !== before || /已保存|存入草稿|草稿箱/.test(text), stillEditing, point };
}
