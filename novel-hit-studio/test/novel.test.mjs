// novel-hit-studio 状态与检查工具的端到端测试：全部通过 CLI 子进程驱动。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = path.dirname(HERE);
const SCRIPT = path.join(PLUGIN, 'skills', 'novel-hit-studio', 'scripts', 'novel.mjs');

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-hit-studio-test-'));
process.env.ZCODE_PROJECT_DIR = WORK;

after(() => {
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 3 });
});

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/g;
function cjk(s) {
  const m = s.match(CJK_RE);
  return m ? m.length : 0;
}

function run(args, expectCode = 0) {
  let stdout = '';
  let stderr = '';
  let code = 0;
  try {
    stdout = execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  } catch (e) {
    code = e.status === undefined || e.status === null ? 1 : e.status;
    stdout = e.stdout || '';
    stderr = e.stderr || '';
  }
  if (expectCode !== null) {
    assert.equal(code, expectCode, '期待退出码 ' + expectCode + '\nstdout:\n' + stdout + '\nstderr:\n' + stderr);
  }
  return { stdout, stderr };
}

function makeProject(name, extra = []) {
  run(['init', '--project', name, '--title', '测试之书', '--freq', '男频', '--genre', '都市', ...extra]);
  const dir = path.isAbsolute(name) ? name : path.join(WORK, name);
  assert.ok(fs.existsSync(path.join(dir, 'project.json')), 'project.json 应存在');
  return dir;
}

const NARR = [
  '天台的风比楼下的更硬，吹得铁皮门哐哐作响。',
  '林晚数着台阶往下走，一步，两步，第七级有一道裂缝。',
  '对面写字楼的灯还亮着一半，像有人把夜抠掉了几个方块。',
  '他把信封捏扁又松开，纸角弹回来的力道很小，却顶手。',
  '楼道的声控灯灭了，他在黑里站了几秒，没跺脚。',
  '电梯到了负一层，味道是潮的，混着旧纸箱的酸气。',
  '保安亭里的电视在放重播剧，声音拧到只剩人声的壳。',
  '雨点砸在雨棚上，先是零星几点，随后连成一片。',
  '他把外套反穿，帽檐压到眉毛，从侧门出去。',
  '巷子口的猫蹿上墙头，回身盯着他看了两秒，走了。',
  '便利店关东煮的雾气糊在玻璃上，老板娘头也不抬。',
  '公交进站时溅了他一裤脚泥点，他没躲。',
  '桥洞下有人在拉二胡，调子断断续续，像在试弦。',
  '他掏出手机，屏幕上还停在那条没有发出去的消息。',
];
const DIA = [
  '「你确定要在这里说？」陈舟压低了声音。',
  '「不然去哪，会议室里全是耳朵。」林晚把纸杯推开。',
  '「东西呢？」「在我这，不过今天不给。」',
  '「你再想想，值不值得。」陈舟的手指在桌上敲。',
  '「我早点想清楚了。」林晚站起来，椅子腿在地上刮出一声。',
  '「行，那就按你说的办。」陈舟笑了，眼睛没笑。',
  '「三点的班次，别迟到。」「我从不迟到。」',
  '「你知道他在楼上等人吗？」「谁？」「不该等的人。」',
];
const HOOK_LINE = '「好，那就别怪我不客气了。」门外的冷笑，隔着一层铁皮，清晰传来。';
const FLAT_LINE = '他回到工位，把文件放进抽屉，然后关了灯。';

function buildBody(extra = [], flatEnd = false, dialogue = true) {
  const paras = [];
  const sum = (arr) => arr.reduce((s, p) => s + cjk(p), 0);
  let i = 0;
  while (sum(paras) < 1950) {
    paras.push(NARR[i % NARR.length]);
    if (dialogue && i % 3 === 1) paras.push(DIA[Math.floor(i / 3) % DIA.length]);
    i += 1;
  }
  for (const p of extra) paras.push(p);
  paras.push(flatEnd ? FLAT_LINE : HOOK_LINE);
  return paras.join('\n');
}

function writeChapter(dir, n, body) {
  const file = path.join(dir, 'chapters', 'ch' + String(n).padStart(4, '0') + '.md');
  fs.writeFileSync(file, body + '\n', 'utf8');
  return file;
}

function addGoodOutline(dir, n = 12) {
  for (let i = 1; i <= n; i++) {
    run(['outline-add', '--project', dir, '--ch', String(i), '--title', '第' + i + '章', '--intensity', '中', '--beat', '主角用金手指压过对手', '--hook', '门外传来砸门声']);
  }
}

// ---------- 建档与解析 ----------

test('init 建目录树与 project.json 字段', () => {
  const dir = path.join(WORK, 'proj-basic');
  run(['init', '--project', dir, '--title', '都市重生指南', '--freq', '男频', '--genre', '都市', '--platform', '番茄', '--daily', '6000']);
  for (const d of ['01-topic', '02-setting', '03-characters', '04-outline', 'chapters', '05-packaging', '06-submission', '07-review']) {
    assert.ok(fs.existsSync(path.join(dir, d)), '应有目录 ' + d);
  }
  const p = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
  assert.equal(p.title, '都市重生指南');
  assert.equal(p.freq, '男频');
  assert.equal(p.platform, '番茄');
  assert.equal(p.targetDailyWords, 6000);
  assert.deepEqual(p.chapterWords, [1800, 3600]);
  assert.equal(p.publishedThrough, 0);
  assert.ok(fs.existsSync(path.join(dir, 'outline.json')));
});

test('init 拒绝重复建档，--force 才覆盖', () => {
  const dir = path.join(WORK, 'proj-basic');
  const r = run(['init', '--project', dir, '--title', '另一本'], 2);
  assert.ok(r.stderr.includes('项目已存在'), '应提示已存在');
  run(['init', '--project', dir, '--title', '改名的书', '--force']);
  const p = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
  assert.equal(p.title, '改名的书');
});

test('init 校验 freq、daily 与 title', () => {
  const r1 = run(['init', '--project', path.join(WORK, 'proj-bad'), '--title', 'x', '--freq', '乙频'], 2);
  assert.ok(r1.stderr.includes('--freq'), '应拒绝非法频道');
  const r2 = run(['init', '--project', path.join(WORK, 'proj-bad'), '--title', 'x', '--daily', '0'], 2);
  assert.ok(r2.stderr.includes('--daily'), '应拒绝非正日更');
  const r3 = run(['init', '--project', path.join(WORK, 'proj-bad')], 2);
  assert.ok(r3.stderr.includes('--title'), '缺书名应报错');
});

test('裸 slug 与 novel-studio 前缀都能解析', () => {
  const dir = makeProject('bare-slug');
  const r = run(['status', '--project', 'bare-slug']);
  assert.ok(r.stdout.includes('bare-slug'), 'status 应找到项目');
  assert.equal(dir, path.join(WORK, 'bare-slug'));
});

test('未知命令与未知参数都报错', () => {
  const r1 = run(['frobnicate'], 2);
  assert.ok(r1.stderr.includes('未知命令'));
  const r2 = run(['status', '--project', 'bare-slug', '--bogus'], 2);
  assert.ok(r2.stderr.includes('未知参数'));
});

// ---------- 章纲 ----------

test('outline-add 追加并按章号排序', () => {
  const dir = makeProject('proj-outline');
  run(['outline-add', '--project', dir, '--ch', '2', '--title', '第二章', '--beat', '反杀', '--hook', '门响了']);
  run(['outline-add', '--project', dir, '--ch', '1', '--title', '第一章', '--intensity', '强', '--beat', '金手指激活', '--hook', '戒指发烫']);
  const o = JSON.parse(fs.readFileSync(path.join(dir, 'outline.json'), 'utf8'));
  assert.deepEqual(o.chapters.map((c) => c.ch), [1, 2]);
  assert.equal(o.chapters[0].intensity, '强');
  assert.equal(o.chapters[0].status, '计划');
});

test('outline-add 拒绝重复章号与非法强度', () => {
  const dir = path.join(WORK, 'proj-outline');
  const r1 = run(['outline-add', '--project', dir, '--ch', '1', '--beat', 'x', '--hook', 'y'], 2);
  assert.ok(r1.stderr.includes('已在章纲'));
  const r2 = run(['outline-add', '--project', dir, '--ch', '3', '--intensity', '大'], 2);
  assert.ok(r2.stderr.includes('--intensity'));
});

test('outline-check：空章纲不通过', () => {
  const dir = makeProject('proj-empty-outline');
  const r = run(['outline-check', '--project', dir], 1);
  assert.ok(r.stdout.includes('章纲为空'));
});

test('outline-check：缺爽点与钩子是问题', () => {
  const dir = makeProject('proj-missing-beats');
  fs.writeFileSync(path.join(dir, 'outline.json'), JSON.stringify({
    chapters: [{ ch: 1, title: '第一章', intensity: '强', beat: '', hook: '' }],
  }) + '\n', 'utf8');
  const r = run(['outline-check', '--project', dir], 1);
  assert.ok(r.stdout.includes('缺爽点'));
  assert.ok(r.stdout.includes('缺章尾钩子'));
});

test('outline-check：非法强度与非法状态是问题', () => {
  const dir = makeProject('proj-bad-intensity');
  fs.writeFileSync(path.join(dir, 'outline.json'), JSON.stringify({
    chapters: [
      { ch: 1, title: '第一章', intensity: '大', beat: 'x', hook: 'y' },
      { ch: 2, title: '第二章', intensity: '中', beat: 'x', hook: 'y', status: '写完' },
    ],
  }) + '\n', 'utf8');
  const r = run(['outline-check', '--project', dir], 1);
  assert.ok(r.stdout.includes('强度非法'));
  assert.ok(r.stdout.includes('状态非法'));
});

test('outline-check：连续三章无爽点给警告但不拦', () => {
  const dir = makeProject('proj-streak');
  addGoodOutline(dir);
  const o = JSON.parse(fs.readFileSync(path.join(dir, 'outline.json'), 'utf8'));
  for (const c of o.chapters) if (c.ch >= 4 && c.ch <= 6) c.intensity = '铺垫';
  fs.writeFileSync(path.join(dir, 'outline.json'), JSON.stringify(o) + '\n', 'utf8');
  const r = run(['outline-check', '--project', dir], 0);
  assert.ok(r.stdout.includes('连续三章无爽点'));
  assert.ok(r.stdout.includes('【通过】'));
});

test('outline-check：10 章窗口爽点不足给警告', () => {
  const dir = makeProject('proj-sparse');
  addGoodOutline(dir);
  const o = JSON.parse(fs.readFileSync(path.join(dir, 'outline.json'), 'utf8'));
  for (const c of o.chapters) c.intensity = '铺垫';
  o.chapters.find((c) => c.ch === 2).intensity = '强';
  o.chapters.find((c) => c.ch === 7).intensity = '强';
  fs.writeFileSync(path.join(dir, 'outline.json'), JSON.stringify(o) + '\n', 'utf8');
  const r = run(['outline-check', '--project', dir], 0);
  assert.ok(r.stdout.includes('爽点密度不足'));
});

test('outline-check：正常章纲通过且无问题行', () => {
  const dir = makeProject('proj-good-outline');
  addGoodOutline(dir);
  const r = run(['outline-check', '--project', dir], 0);
  assert.ok(r.stdout.includes('【通过】章纲检查'));
  assert.ok(!r.stdout.includes('【问题】'));
});

// ---------- 章节体检 ----------

test('chapter-check：合格章节通过且判定章尾钩子 strong', () => {
  const dir = makeProject('proj-chapters');
  addGoodOutline(dir);
  writeChapter(dir, 1, buildBody());
  const r = run(['chapter-check', '--project', dir, '--ch', '1'], 0);
  assert.ok(r.stdout.includes('章尾钩子：strong'));
  assert.ok(r.stdout.includes('【通过】章节体检'));
  assert.ok(!r.stdout.includes('【问题】'));
});

test('chapter-check：字数不足是问题', () => {
  const dir = path.join(WORK, 'proj-chapters');
  writeChapter(dir, 2, '他推门进来。「你来晚了。」轰——整面墙塌了下来！');
  const r = run(['chapter-check', '--project', dir, '--ch', '2'], 1);
  assert.ok(r.stdout.includes('字数不足'));
});

test('chapter-check：AI 味硬词是问题', () => {
  const dir = path.join(WORK, 'proj-chapters');
  writeChapter(dir, 3, buildBody(['众所周知，这座城市不允许普通人拥有第二次机会。']));
  const r = run(['chapter-check', '--project', dir, '--ch', '3'], 1);
  assert.ok(r.stdout.includes('众所周知'));
});

test('chapter-check：章尾无钩子是问题', () => {
  const dir = path.join(WORK, 'proj-chapters');
  writeChapter(dir, 4, buildBody([], true));
  const r = run(['chapter-check', '--project', dir, '--ch', '4'], 1);
  assert.ok(r.stdout.includes('章尾无钩子'));
});

test('chapter-check：超长段落是问题', () => {
  const dir = path.join(WORK, 'proj-chapters');
  const longPara = '他把那句话在心里过了三遍，又把去年的账本翻开对了一遍，越对越冷，冷到指尖发麻，最后把账本合上，只说了一句今夜风大。'.repeat(4);
  assert.ok(cjk(longPara) > 200, '测试前置：长段应超过 200 字');
  writeChapter(dir, 5, buildBody([longPara]));
  const r = run(['chapter-check', '--project', dir, '--ch', '5'], 1);
  assert.ok(r.stdout.includes('过长'));
});

test('chapter-check：对话占比过低给警告不拦', () => {
  const dir = path.join(WORK, 'proj-chapters');
  writeChapter(dir, 6, buildBody([], false, false));
  const r = run(['chapter-check', '--project', dir, '--ch', '6'], 0);
  assert.ok(r.stdout.includes('对话占比过低'));
  assert.ok(r.stdout.includes('【通过】章节体检'));
});

test('chapter-check：连续同头段给警告不拦', () => {
  const dir = path.join(WORK, 'proj-chapters');
  writeChapter(dir, 7, buildBody(['林晚把信收进抽屉。', '林晚把灯关掉。', '林晚把门锁上。']));
  const r = run(['chapter-check', '--project', dir, '--ch', '7'], 0);
  assert.ok(r.stdout.includes('连续同头'));
});

test('chapter-check：比喻密度超阈值给警告不拦', () => {
  const dir = path.join(WORK, 'proj-chapters');
  writeChapter(dir, 8, buildBody(['他仿佛看见了雪，仿佛听见了钟声，仿佛摸到旧铁门，仿佛回到教室，仿佛闻到粉笔灰，仿佛听见谁在喊他的名字。']));
  const r = run(['chapter-check', '--project', dir, '--ch', '8'], 0);
  assert.ok(r.stdout.includes('「仿佛」密度偏高'));
});

test('chapter-check：缺省检查最新一章', () => {
  const dir = path.join(WORK, 'proj-chapters');
  const r = run(['chapter-check', '--project', dir], 0);
  assert.ok(r.stdout.includes('ch0008.md'), '应默认检查 ch0008：\n' + r.stdout);
});

test('chapter-check --json 可解析且字段齐全', () => {
  const dir = path.join(WORK, 'proj-chapters');
  const r = run(['chapter-check', '--project', dir, '--ch', '1', '--json']);
  const j = JSON.parse(r.stdout);
  assert.equal(j.file, 'ch0001.md');
  assert.equal(j.hook, 'strong');
  assert.deepEqual(j.problems, []);
  assert.ok(j.words > 1800, '字数应过下限');
  assert.equal(j.declaredHook, '门外传来砸门声');
});

// ---------- 统计、设定集、排期、状态 ----------

test('stats 统计章数与字数，--json 可解析', () => {
  const dir = path.join(WORK, 'proj-chapters');
  const r = run(['stats', '--project', dir, '--json']);
  const j = JSON.parse(r.stdout);
  assert.equal(j.chaptersWritten, 8);
  let sum = 0;
  for (let i = 1; i <= 8; i++) {
    sum += cjk(fs.readFileSync(path.join(dir, 'chapters', 'ch' + String(i).padStart(4, '0') + '.md'), 'utf8'));
  }
  assert.equal(j.totalWords, sum);
  assert.equal(j.stock, 8);
  assert.equal(j.publishedThrough, 0);
});

test('stats 存稿按已发进度扣减', () => {
  const dir = path.join(WORK, 'proj-chapters');
  const pf = path.join(dir, 'project.json');
  const p = JSON.parse(fs.readFileSync(pf, 'utf8'));
  p.publishedThrough = 3;
  fs.writeFileSync(pf, JSON.stringify(p, null, 2) + '\n', 'utf8');
  const r = run(['stats', '--project', dir, '--json']);
  const j = JSON.parse(r.stdout);
  assert.equal(j.stock, 5);
  p.publishedThrough = 0;
  fs.writeFileSync(pf, JSON.stringify(p, null, 2) + '\n', 'utf8');
});

test('bible 汇总设定与章纲，并转义竖线', () => {
  const dir = makeProject('proj-bible');
  fs.writeFileSync(path.join(dir, '01-topic', 'track.md'), '一句话卖点：马甲大佬回城。\n', 'utf8');
  fs.writeFileSync(path.join(dir, '02-setting', 'world.md'), '世界观：架空江州市。\n', 'utf8');
  fs.writeFileSync(path.join(dir, '03-characters', 'protagonist.md'), '主角：林晚，欲望是翻身。\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'outline.json'), JSON.stringify({
    chapters: [{ ch: 1, title: '第一章', intensity: '强', beat: '货被扣|当场反击', hook: '陈爷记住了他', words: 2200, status: '计划' }],
  }) + '\n', 'utf8');
  run(['bible', '--project', dir]);
  const bible = fs.readFileSync(path.join(dir, 'bible.md'), 'utf8');
  assert.ok(bible.includes('## 选题与赛道'));
  assert.ok(bible.includes('## 核心设定'));
  assert.ok(bible.includes('## 人设'));
  assert.ok(bible.includes('## 章纲总表'));
  assert.ok(bible.includes('马甲大佬回城'));
  assert.ok(bible.includes('货被扣\\|当场反击'), '竖线应转义');
});

test('calendar 按节奏排期并区分存稿与待写', () => {
  const dir = makeProject('proj-cal');
  addGoodOutline(dir, 6);
  writeChapter(dir, 1, buildBody());
  writeChapter(dir, 2, buildBody());
  run(['calendar', '--project', dir, '--start', '2027-01-04', '--pace', '2']);
  const s = fs.readFileSync(path.join(dir, 'schedule.md'), 'utf8');
  assert.ok(s.includes('起始 2027-01-04｜节奏 2 章/天'));
  assert.ok(s.includes('| 2027-01-04 | 第1章 | 存稿可发 |'));
  assert.ok(s.includes('| 2027-01-04 | 第2章 | 存稿可发 |'));
  assert.ok(s.includes('| 2027-01-05 | 第3章 | 待写 |'));
});

test('calendar 存稿不足一周告警', () => {
  const dir = path.join(WORK, 'proj-cal');
  run(['calendar', '--project', dir, '--start', '2027-01-04', '--pace', '2']);
  const s = fs.readFileSync(path.join(dir, 'schedule.md'), 'utf8');
  assert.ok(s.includes('存稿 2 章，按 2 章/天可发到 2027-01-04'));
  assert.ok(s.includes('存稿不足一周'));
});

test('calendar 尊重已发进度', () => {
  const dir = path.join(WORK, 'proj-cal');
  run(['calendar', '--project', dir, '--start', '2027-01-04', '--pace', '2', '--published', '3']);
  const s = fs.readFileSync(path.join(dir, 'schedule.md'), 'utf8');
  assert.ok(s.includes('已发至第 3 章'));
  assert.ok(s.includes('| 2027-01-04 | 第4章 | 待写 |'));
  assert.ok(!s.includes('第1章'));
  assert.ok(s.includes('当前没有已写未发的存稿'));
  assert.ok(s.includes('【提示】2027-01-04'));
});

test('status 给出下一步建议并随产物推进', () => {
  const dir = makeProject('novel-studio/proj-status');
  const r1 = run(['status', '--project', 'proj-status'], 0);
  assert.ok(r1.stdout.includes('阶段1 选题定赛道'));
  fs.writeFileSync(path.join(dir, '01-topic', 'track.md'), '选题卡\n', 'utf8');
  const r2 = run(['status', '--project', 'proj-status'], 0);
  assert.ok(r2.stdout.includes('阶段2 核心设定'));
  assert.ok(r2.stdout.includes('track.md(3字)'));
});
