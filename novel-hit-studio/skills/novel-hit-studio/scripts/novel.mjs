#!/usr/bin/env node
/**
 * novel.mjs — AI小说爆款创作流水线 状态与检查工具。
 * 零依赖，Node >= 18。相对路径按工作区根（ZCODE_PROJECT_DIR / CLAUDE_PROJECT_DIR）解析，
 * 不依赖进程 cwd，避免 cd 之后写错位置。
 */
import fs from 'node:fs';
import path from 'node:path';

// ---------- 参数解析 ----------

function parseArgs(argv, allowed, required) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.indexOf('--') === 0) {
      const key = a.slice(2);
      if (!allowed.includes(key)) {
        throw new Error('未知参数 --' + key + '（本命令支持：' + allowed.map((k) => '--' + k).join(' ') + '）');
      }
      const next = argv[i + 1];
      if (next === undefined || next.indexOf('--') === 0) {
        out[key] = true;
      } else {
        out[key] = next;
        i += 1;
      }
    } else {
      out._.push(a);
    }
  }
  for (const key of required) {
    if (out[key] === undefined || out[key] === true) {
      throw new Error('缺少必填参数 --' + key);
    }
  }
  return out;
}

function toInt(v, name) {
  const n = Number(v);
  if (!Number.isFinite(n) || Math.floor(n) !== n) {
    throw new Error(name + ' 必须是整数，收到：' + v);
  }
  return n;
}

// ---------- 路径与文件 ----------

function baseDir() {
  return process.env.ZCODE_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
}

function resolveProject(p) {
  const cands = [];
  if (path.isAbsolute(p)) {
    cands.push(p);
  } else {
    cands.push(path.join(baseDir(), p));
    cands.push(path.join(baseDir(), 'novel-studio', p));
  }
  for (const c of cands) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('项目不存在：' + p + '（先运行 init 建档）');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

// ---------- 文本分析 ----------

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/g;

function cjkCount(s) {
  const m = s.match(CJK_RE);
  return m ? m.length : 0;
}

function paragraphsOf(text) {
  return text.split('\n').map((t) => t.trim()).filter((t) => t.length > 0);
}

// AI 味硬词：出现即判问题。议论文连接词和 AI 元话语，正常小说叙述与对白都不会用。
const HARD_WORDS = [
  '值得注意的是', '值得一提', '总而言之', '综上所述', '由此可见', '不难发现',
  '不可否认', '毋庸置疑', '众所周知', '就目前而言', '从某种意义上', '要而言之',
  '在这个瞬息万变', '作为一个AI', '作为一个 AI', '作为一个人工智能',
  '语言模型', '人工智能助手', '以下是为您', '希望这段', '希望这个',
  '希望本章', '希望以上', '以上就是',
];

// AI 味密度词：每千字超过阈值给警告。小说里合法出现，只是过密就腻。
const DENSITY_WORDS = [
  ['仿佛', 2.5], ['宛如', 1.5], ['如同', 2.0], ['与此同时', 1.0],
  ['赋予了', 0.5], ['彰显', 0.5], ['折射出', 0.5], ['诠释', 0.5],
  ['演绎着', 0.5], ['见证着', 0.5], ['讲述着', 0.5], ['描绘着', 0.5],
  ['深深地', 1.0], ['静静地', 1.5], ['缓缓地', 1.5], ['淡淡地', 1.5],
  ['轻轻地', 1.5], ['默默地', 1.2], ['狠狠地', 1.2], ['幽幽地', 0.8],
  ['让我们', 0.5], ['赋能', 0.2],
];

// 章尾钩子启发式关键词：危机 / 悬念 / 反转 / 期待。
const HOOK_KEYWORDS = [
  '就在这时', '下一秒', '下一刻', '下一瞬', '骤然', '蓦地', '话音未落',
  '怎么会', '是谁', '什么人', '不好', '危险', '冷笑', '轰', '瞳孔骤缩',
  '倒吸一口凉气', '僵住', '炸开', '塌了', '杀意', '杀气', '死了', '血',
  '来了', '到了', '开什么玩笑', '你敢', '敢动', '第二天一早', '三天后',
];

function analyzeChapter(text, gate) {
  const paras = paragraphsOf(text);
  const words = cjkCount(text);
  const problems = [];
  const warns = [];
  const minW = gate[0];
  const maxW = gate[1];

  // 1) 字数门
  if (words < minW) {
    problems.push('字数不足：正文 ' + words + ' 字，低于下限 ' + minW + ' 字');
  } else if (words > maxW) {
    warns.push('字数超长：正文 ' + words + ' 字，超过上限 ' + maxW + ' 字（考虑拆章）');
  }

  // 2) 段落长度（网文一行一段，长段影响阅读体验）
  let longest = 0;
  paras.forEach((p, i) => {
    const n = cjkCount(p);
    if (n > longest) longest = n;
    if (n > 200) problems.push('第 ' + (i + 1) + ' 段过长（' + n + ' 字）：拆成短段');
    else if (n > 140) warns.push('第 ' + (i + 1) + ' 段偏长（' + n + ' 字）');
  });

  // 3) 对话占比
  const dialogueRe = /[「」『』“”"]/;
  const dialogueParas = paras.filter((p) => dialogueRe.test(p)).length;
  const dialogueRatio = paras.length ? dialogueParas / paras.length : 0;
  const dialoguePct = Math.round(dialogueRatio * 100);
  if (paras.length >= 10 && dialogueRatio < 0.12) {
    warns.push('对话占比过低（' + dialoguePct + '%）：全叙述容易闷');
  } else if (paras.length >= 10 && dialogueRatio > 0.75) {
    warns.push('对话占比过高（' + dialoguePct + '%）：缺叙述支撑');
  }

  // 4) AI 味硬词
  paras.forEach((p, i) => {
    for (const w of HARD_WORDS) {
      if (p.includes(w)) problems.push('第 ' + (i + 1) + ' 段出现 AI 味用词「' + w + '」');
    }
  });

  // 5) AI 味密度
  for (const pair of DENSITY_WORDS) {
    const w = pair[0];
    const cap = pair[1];
    const count = text.split(w).length - 1;
    const per1k = words > 0 ? (count * 1000) / words : 0;
    if (per1k > cap) {
      warns.push('「' + w + '」密度偏高：' + count + ' 次 / ' + words + ' 字（阈值 ' + cap + ' 次/千字）');
    }
  }

  // 6) 连续同头段（排比三连是典型 AI 腔）
  let streak = 1;
  for (let i = 1; i < paras.length; i++) {
    const prevHead = paras[i - 1].slice(0, 2);
    const head = paras[i].slice(0, 2);
    if (paras[i].length >= 2 && head === prevHead) {
      streak += 1;
      if (streak === 3) {
        warns.push('第 ' + i + '-' + (i + 1) + ' 段连续同头（「' + head + '…」），排比三连是典型 AI 腔');
      }
    } else {
      streak = 1;
    }
  }

  // 7) 章尾钩子
  const last = paras.length ? paras[paras.length - 1] : '';
  const lastLen = cjkCount(last);
  const hasPunct = /[!?？…]/.test(last);
  const kwHit = HOOK_KEYWORDS.find((k) => last.indexOf(k) !== -1);
  let hook = 'none';
  if (lastLen > 0 && (hasPunct || kwHit)) {
    hook = lastLen <= 60 ? 'strong' : 'weak';
  }
  if (hook === 'none') {
    problems.push('章尾无钩子：末段没有短促的悬念/危机/期待收束');
  } else if (hook === 'weak') {
    warns.push('章尾钩子偏弱：末段过长（' + lastLen + ' 字），钩子要短促');
  }

  return {
    words,
    paras: paras.length,
    longest,
    dialogueRatio,
    problems,
    warns,
    hook,
    lastLine: last.slice(0, 50),
  };
}

// ---------- 项目状态 ----------

const STAGE_DIRS = [
  '01-topic', '02-setting', '03-characters', '04-outline',
  'chapters', '05-packaging', '06-submission', '07-review',
];
const DOC_DIRS = ['01-topic', '02-setting', '03-characters', '04-outline', '05-packaging', '06-submission', '07-review'];
const INTENSITIES = ['强', '中', '铺垫', '过渡'];
const STATUSES = ['计划', '存稿', '已发'];
const DEFAULT_GATE = [1800, 3600];

function chapterFileName(n) {
  return 'ch' + String(n).padStart(4, '0') + '.md';
}

function loadProject(dir) {
  const project = readJson(path.join(dir, 'project.json'));
  const outlineFile = path.join(dir, 'outline.json');
  const outline = fs.existsSync(outlineFile) ? readJson(outlineFile) : { chapters: [] };
  if (!Array.isArray(outline.chapters)) outline.chapters = [];
  return { project, outline };
}

function writtenChapters(dir) {
  const cdir = path.join(dir, 'chapters');
  if (!fs.existsSync(cdir)) return [];
  return fs.readdirSync(cdir)
    .filter((f) => /^ch(\d{4})\.md$/.test(f))
    .sort()
    .map((f) => ({ num: parseInt(f.slice(2, 6), 10), file: path.join(cdir, f) }));
}

function projectGate(project) {
  const g = project.chapterWords;
  return Array.isArray(g) && g.length === 2 ? g : DEFAULT_GATE;
}

function docFiles(dir, d) {
  const dd = path.join(dir, d);
  if (!fs.existsSync(dd)) return [];
  return fs.readdirSync(dd).filter((f) => f.endsWith('.md')).sort();
}

function stageFilesSummary(dir) {
  const lines = [];
  for (const d of DOC_DIRS) {
    const files = docFiles(dir, d);
    if (files.length === 0) {
      lines.push('  ' + d + '：（空）');
    } else {
      const parts = files.map((f) => f + '(' + cjkCount(readText(path.join(dir, d, f))) + '字)');
      lines.push('  ' + d + '：' + parts.join('　'));
    }
  }
  return lines;
}

function nextStep(dir, outline, written) {
  if (docFiles(dir, '01-topic').length === 0) return '阶段1 选题定赛道：写 01-topic/track.md（references/genre-and-topic.md）';
  if (docFiles(dir, '02-setting').length === 0) return '阶段2 核心设定：写金手指/世界观/力量体系（references/setting-and-golden-finger.md）';
  if (docFiles(dir, '03-characters').length === 0) return '阶段3 人设：写主角卡与反派链（references/character-cards.md）';
  if (outline.chapters.length === 0) return '阶段4 大纲：写总纲卷纲并填 outline.json 章纲（references/outline-method.md）';
  if (written.length < 3) return '阶段5 黄金三章：写 chapters/ch0001-0003.md 并逐章过体检（references/golden-three-chapters.md）';
  if (docFiles(dir, '05-packaging').length === 0) return '阶段7 包装：书名/简介/标签/封面文案（references/packaging-and-platforms.md）';
  if (docFiles(dir, '06-submission').length === 0) return '阶段8 投稿包：平台适配与投稿信（references/packaging-and-platforms.md）';
  return '阶段6 连续更新 + 阶段9 数据复盘（references/chapter-drafting.md、data-review.md）';
}

function intensityCounts(chapters) {
  const counts = { '强': 0, '中': 0, '铺垫': 0, '过渡': 0 };
  for (const c of chapters) {
    if (counts[c.intensity] !== undefined) counts[c.intensity] += 1;
  }
  return counts;
}

function escapeCell(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');
}

// ---------- 命令 ----------

function cmdInit(args) {
  const rel = args.project;
  const dir = path.isAbsolute(rel) ? rel : path.join(baseDir(), rel);
  const projFile = path.join(dir, 'project.json');
  if (fs.existsSync(projFile) && !args.force) {
    throw new Error('项目已存在：' + projFile + '（确认要覆盖时加 --force）');
  }
  const title = String(args.title || '').trim();
  if (!title) throw new Error('书名必填：--title "<书名>"');
  const freq = args.freq || '不限';
  if (['男频', '女频', '不限'].indexOf(freq) === -1) {
    throw new Error('--freq 只支持 男频 / 女频 / 不限，收到：' + freq);
  }
  const daily = args.daily !== undefined ? toInt(args.daily, '--daily') : 4000;
  if (daily <= 0) throw new Error('--daily 必须大于 0');
  const minW = args.min !== undefined ? toInt(args.min, '--min') : DEFAULT_GATE[0];
  const maxW = args.max !== undefined ? toInt(args.max, '--max') : DEFAULT_GATE[1];
  if (minW < 500 || maxW <= minW) throw new Error('字数门槛不合理：--min >= 500 且 --max > --min');
  fs.mkdirSync(dir, { recursive: true });
  for (const d of STAGE_DIRS) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const project = {
    name: path.basename(dir),
    title,
    freq,
    genre: String(args.genre || ''),
    platform: String(args.platform || ''),
    targetDailyWords: daily,
    chapterWords: [minW, maxW],
    publishedThrough: 0,
    createdAt: new Date().toISOString().slice(0, 10),
    tool: 'novel-hit-studio',
  };
  writeJson(projFile, project);
  const outlineFile = path.join(dir, 'outline.json');
  if (!fs.existsSync(outlineFile)) writeJson(outlineFile, { chapters: [] });
  console.log('【通过】项目已建档：' + dir);
  console.log('下一步：阶段1 选题定赛道（01-topic/track.md）；章纲写进 outline.json 后运行 outline-check。');
}

function cmdStatus(args) {
  const dir = resolveProject(args.project);
  const { project, outline } = loadProject(dir);
  const written = writtenChapters(dir);
  let total = 0;
  for (const w of written) total += cjkCount(readText(w.file));
  const counts = intensityCounts(outline.chapters);
  const stock = written.length - (project.publishedThrough || 0);
  if (args.json) {
    console.log(JSON.stringify({
      dir,
      title: project.title,
      freq: project.freq,
      genre: project.genre,
      platform: project.platform,
      docs: Object.fromEntries(DOC_DIRS.map((d) => [d, docFiles(dir, d)])),
      chaptersPlanned: outline.chapters.length,
      intensity: counts,
      chaptersWritten: written.length,
      totalWords: total,
      stock,
      schedule: fs.existsSync(path.join(dir, 'schedule.md')),
      bible: fs.existsSync(path.join(dir, 'bible.md')),
    }));
    return;
  }
  const lines = [];
  lines.push('项目：' + dir);
  lines.push('书名：' + project.title + '（' + project.freq + (project.genre ? '·' + project.genre : '') + '｜平台：' + (project.platform || '待定') + '｜日更目标 ' + project.targetDailyWords + ' 字）');
  lines.push('阶段产物：');
  for (const l of stageFilesSummary(dir)) lines.push(l);
  lines.push('章纲：' + outline.chapters.length + ' 章（强 ' + counts['强'] + '｜中 ' + counts['中'] + '｜铺垫 ' + counts['铺垫'] + '｜过渡 ' + counts['过渡'] + '）');
  lines.push('已写：' + written.length + ' 章，共 ' + total + ' 字；存稿 ' + stock + ' 章（已发至第 ' + (project.publishedThrough || 0) + ' 章）');
  lines.push('schedule.md：' + (fs.existsSync(path.join(dir, 'schedule.md')) ? '有' : '无') + '｜bible.md：' + (fs.existsSync(path.join(dir, 'bible.md')) ? '有' : '无'));
  lines.push('下一步：' + nextStep(dir, outline, written));
  console.log(lines.join('\n'));
}

function cmdOutlineAdd(args) {
  const dir = resolveProject(args.project);
  const { outline } = loadProject(dir);
  const ch = toInt(args.ch, '--ch');
  if (ch < 1) throw new Error('--ch 必须从 1 开始');
  if (outline.chapters.some((c) => c.ch === ch)) {
    throw new Error('第 ' + ch + ' 章已在章纲里；要改就编辑 outline.json');
  }
  const entry = {
    ch,
    title: String(args.title || ('第' + ch + '章')),
    intensity: args.intensity || '中',
    beat: String(args.beat || ''),
    hook: String(args.hook || ''),
    words: args.words !== undefined ? toInt(args.words, '--words') : 2200,
    status: '计划',
  };
  if (INTENSITIES.indexOf(entry.intensity) === -1) {
    throw new Error('--intensity 只支持 ' + INTENSITIES.join('/') + '，收到：' + entry.intensity);
  }
  outline.chapters.push(entry);
  outline.chapters.sort((a, b) => a.ch - b.ch);
  writeJson(path.join(dir, 'outline.json'), outline);
  console.log('【通过】章纲 +1：第 ' + ch + ' 章「' + entry.title + '」（' + entry.intensity + '），现有 ' + outline.chapters.length + ' 章');
}

function cmdOutlineCheck(args) {
  const dir = resolveProject(args.project);
  const { project, outline } = loadProject(dir);
  const chapters = outline.chapters.slice().sort((a, b) => a.ch - b.ch);
  const problems = [];
  const warns = [];
  if (chapters.length === 0) {
    problems.push('章纲为空：先把章纲写进 outline.json（字段 ch/title/intensity/beat/hook/words）');
  }
  const seen = new Map();
  const gate = projectGate(project);
  for (const c of chapters) {
    if (seen.has(c.ch)) problems.push('章号重复：第 ' + c.ch + ' 章出现两次');
    seen.set(c.ch, c);
    if (!c.beat || !String(c.beat).trim()) problems.push('第 ' + c.ch + ' 章缺爽点（beat 为空）');
    if (!c.hook || !String(c.hook).trim()) {
      problems.push('第 ' + c.ch + ' 章缺章尾钩子（hook 为空）');
    } else if (String(c.hook).length > 50) {
      warns.push('第 ' + c.ch + ' 章钩子超过 50 字：钩子要一句话');
    }
    if (INTENSITIES.indexOf(c.intensity) === -1) {
      problems.push('第 ' + c.ch + ' 章强度非法（' + c.intensity + '），只支持 ' + INTENSITIES.join('/'));
    }
    if (c.status !== undefined && STATUSES.indexOf(c.status) === -1) {
      problems.push('第 ' + c.ch + ' 章状态非法（' + c.status + '），只支持 ' + STATUSES.join('/'));
    }
    const w = c.words === undefined ? 2200 : c.words;
    if (w < gate[0] - 400 || w > gate[1] + 400) {
      warns.push('第 ' + c.ch + ' 章预计字数 ' + w + ' 偏离常规区间（' + gate[0] + '-' + gate[1] + '）');
    }
  }
  for (let i = 1; i < chapters.length; i++) {
    if (chapters[i].ch !== chapters[i - 1].ch + 1) {
      warns.push('章号断档：第 ' + chapters[i - 1].ch + ' 与 ' + chapters[i].ch + ' 之间有空缺');
      break;
    }
  }
  let run = 0;
  for (let i = 0; i < chapters.length; i++) {
    const it = chapters[i].intensity;
    if (it === '铺垫' || it === '过渡') {
      run += 1;
      if (run === 3) {
        warns.push('第 ' + chapters[i - 2].ch + '-' + chapters[i].ch + ' 章连续三章无爽点，读者会弃书');
      }
    } else {
      run = 0;
    }
  }
  if (chapters.length >= 10) {
    let worstStart = -1;
    let worstCount = 99;
    for (let i = 0; i + 10 <= chapters.length; i++) {
      let cnt = 0;
      for (let j = i; j < i + 10; j++) {
        const it = chapters[j].intensity;
        if (it === '强' || it === '中') cnt += 1;
      }
      if (cnt < worstCount) {
        worstCount = cnt;
        worstStart = i;
      }
    }
    if (worstCount < 4) {
      warns.push('爽点密度不足：第 ' + chapters[worstStart].ch + ' 章起 10 章里只有 ' + worstCount + ' 章有爽点（建议每 10 章至少 4 章）');
    }
  }
  reportAndExit(problems, warns, args, '章纲检查');
}

function cmdChapterCheck(args) {
  const dir = resolveProject(args.project);
  const { project, outline } = loadProject(dir);
  let file = null;
  let chNum = null;
  if (args.file) {
    file = path.isAbsolute(args.file) ? args.file : path.join(dir, args.file);
  } else if (args.ch !== undefined) {
    chNum = toInt(args.ch, '--ch');
    file = path.join(dir, 'chapters', chapterFileName(chNum));
  } else {
    const written = writtenChapters(dir);
    if (written.length === 0) throw new Error('chapters/ 下还没有章节文件');
    chNum = written[written.length - 1].num;
    file = written[written.length - 1].file;
  }
  if (!fs.existsSync(file)) throw new Error('章节文件不存在：' + file);
  if (chNum === null) {
    const m = path.basename(file).match(/^ch(\d{4})\.md$/);
    if (m) chNum = parseInt(m[1], 10);
  }
  const entry = outline.chapters.find((c) => c.ch === chNum) || null;
  const result = analyzeChapter(readText(file), projectGate(project));
  result.file = path.basename(file);
  result.ch = chNum;
  result.declaredHook = entry ? String(entry.hook || '') : '';
  result.hookMatchDeclared = Boolean(
    result.declaredHook
    && result.lastLine
    && result.lastLine.indexOf(result.declaredHook.trim().slice(0, 4)) !== -1
  );
  if (args.json) {
    console.log(JSON.stringify(result));
  } else {
    const lines = [];
    lines.push('【体检】' + result.file + (entry ? '（对照章纲第 ' + chNum + ' 章）' : '（章纲里没有这一章）'));
    lines.push('字数 ' + result.words + '｜段落 ' + result.paras + '｜最长段 ' + result.longest + ' 字｜对话 ' + Math.round(result.dialogueRatio * 100) + '%');
    lines.push('章尾钩子：' + result.hook + '（末段：' + (result.lastLine || '（空）') + '）');
    if (result.declaredHook) lines.push('章纲钩子：' + result.declaredHook + (result.hookMatchDeclared ? '（与末段一致）' : '（对照用，语义一致即可）'));
    for (const p of result.problems) lines.push('【问题】' + p);
    for (const w of result.warns) lines.push('【警告】' + w);
    lines.push(result.problems.length === 0
      ? '【通过】章节体检通过（警告 ' + result.warns.length + ' 条；警告自行斟酌，问题必须改）'
      : '【不通过】章节体检：' + result.problems.length + ' 个问题，改完再交');
    console.log(lines.join('\n'));
  }
  if (result.problems.length > 0) process.exitCode = 1;
}

function cmdStats(args) {
  const dir = resolveProject(args.project);
  const { project, outline } = loadProject(dir);
  const written = writtenChapters(dir);
  let total = 0;
  const per = [];
  for (const w of written) {
    const words = cjkCount(readText(w.file));
    per.push({ ch: w.num, words });
    total += words;
  }
  const counts = intensityCounts(outline.chapters);
  const stock = written.length - (project.publishedThrough || 0);
  const obj = {
    title: project.title,
    chaptersWritten: written.length,
    chaptersPlanned: outline.chapters.length,
    totalWords: total,
    avgWords: written.length ? Math.round(total / written.length) : 0,
    minWords: per.length ? Math.min.apply(null, per.map((p) => p.words)) : 0,
    maxWords: per.length ? Math.max.apply(null, per.map((p) => p.words)) : 0,
    stock,
    publishedThrough: project.publishedThrough || 0,
    intensity: counts,
  };
  if (args.json) {
    console.log(JSON.stringify(obj));
    return;
  }
  const lines = [];
  lines.push('书名：' + project.title + '（' + project.freq + (project.genre ? '·' + project.genre : '') + '）');
  lines.push('已写 ' + obj.chaptersWritten + ' / 章纲 ' + obj.chaptersPlanned + ' 章｜总字数 ' + total + '｜均章 ' + obj.avgWords + ' 字（最短 ' + obj.minWords + ' / 最长 ' + obj.maxWords + '）');
  lines.push('存稿 ' + stock + ' 章（已发至第 ' + obj.publishedThrough + ' 章）');
  lines.push('章纲强度分布：强 ' + counts['强'] + '｜中 ' + counts['中'] + '｜铺垫 ' + counts['铺垫'] + '｜过渡 ' + counts['过渡']);
  console.log(lines.join('\n'));
}

function cmdBible(args) {
  const dir = resolveProject(args.project);
  const { project, outline } = loadProject(dir);
  const parts = [];
  parts.push('# 设定集（story bible）');
  parts.push('');
  parts.push('- 书名：' + project.title);
  parts.push('- 频道：' + project.freq + (project.genre ? '｜赛道：' + project.genre : ''));
  parts.push('- 平台：' + (project.platform || '待定') + '｜日更目标：' + project.targetDailyWords + ' 字');
  parts.push('- 生成时间：' + new Date().toISOString().slice(0, 10));
  const sections = [
    ['01-topic', '选题与赛道'],
    ['02-setting', '核心设定'],
    ['03-characters', '人设'],
    ['04-outline', '大纲文档'],
  ];
  for (const pair of sections) {
    const d = pair[0];
    const label = pair[1];
    const files = docFiles(dir, d);
    if (files.length === 0) continue;
    parts.push('');
    parts.push('## ' + label);
    for (const f of files) {
      parts.push('');
      parts.push('### ' + f.replace(/\.md$/, ''));
      parts.push('');
      parts.push(readText(path.join(dir, d, f)).trim());
    }
  }
  if (outline.chapters.length > 0) {
    parts.push('');
    parts.push('## 章纲总表');
    parts.push('');
    parts.push('| 章 | 标题 | 强度 | 字数 | 爽点 | 钩子 |');
    parts.push('|---|---|---|---|---|---|');
    for (const c of outline.chapters.slice().sort((a, b) => a.ch - b.ch)) {
      parts.push('| ' + c.ch + ' | ' + escapeCell(c.title) + ' | ' + c.intensity + ' | ' + (c.words === undefined ? 2200 : c.words) + ' | ' + escapeCell(c.beat) + ' | ' + escapeCell(c.hook) + ' |');
    }
  }
  const out = path.join(dir, 'bible.md');
  fs.writeFileSync(out, parts.join('\n') + '\n', 'utf8');
  console.log('【通过】设定集已生成：' + out);
}

function fmtDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return fmtDate(d);
}

function cmdCalendar(args) {
  const dir = resolveProject(args.project);
  const { project, outline } = loadProject(dir);
  const written = writtenChapters(dir);
  const writtenNums = new Set(written.map((w) => w.num));
  const published = args.published !== undefined ? toInt(args.published, '--published') : (project.publishedThrough || 0);
  const pace = args.pace !== undefined ? toInt(args.pace, '--pace') : 2;
  if (pace < 1) throw new Error('--pace 至少 1 章/天');
  const startStr = args.start || tomorrow();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startStr)) throw new Error('--start 日期格式 YYYY-MM-DD');
  let maxCh = published;
  if (written.length > 0) maxCh = Math.max(maxCh, written[written.length - 1].num);
  if (outline.chapters.length > 0) maxCh = Math.max(maxCh, Math.max.apply(null, outline.chapters.map((c) => c.ch)));
  const startDate = new Date(startStr + 'T00:00:00');
  const lines = [];
  lines.push('# 日更排期');
  lines.push('');
  lines.push('起始 ' + startStr + '｜节奏 ' + pace + ' 章/天｜已发至第 ' + published + ' 章');
  lines.push('');
  lines.push('| 发布日 | 章 | 状态 |');
  lines.push('|---|---|---|');
  let idx = 0;
  let firstShortDate = null;
  for (let ch = published + 1; ch <= maxCh; ch++) {
    const d = new Date(startDate.getTime());
    d.setDate(d.getDate() + Math.floor(idx / pace));
    const ds = fmtDate(d);
    const ok = writtenNums.has(ch);
    lines.push('| ' + ds + ' | 第' + ch + '章 | ' + (ok ? '存稿可发' : '待写') + ' |');
    if (!ok && firstShortDate === null) firstShortDate = ds;
    idx += 1;
  }
  const stockCount = written.filter((w) => w.num > published).length;
  lines.push('');
  if (stockCount === 0) {
    lines.push('【警告】当前没有已写未发的存稿，更新全靠现写。');
  } else {
    const endDate = new Date(startDate.getTime());
    endDate.setDate(endDate.getDate() + Math.ceil(stockCount / pace) - 1);
    lines.push('存稿 ' + stockCount + ' 章，按 ' + pace + ' 章/天可发到 ' + fmtDate(endDate) + '。');
    const week = new Date(startDate.getTime());
    week.setDate(week.getDate() + 6);
    if (endDate < week) lines.push('【警告】存稿不足一周（一周线 ' + fmtDate(week) + '），建议先攒稿再上。');
  }
  if (firstShortDate) lines.push('【提示】' + firstShortDate + ' 起出现「待写」章节，写稿进度要跑在发布前面。');
  const out = path.join(dir, 'schedule.md');
  fs.writeFileSync(out, lines.join('\n') + '\n', 'utf8');
  console.log('【通过】排期已生成：' + out);
}

function reportAndExit(problems, warns, args, label) {
  if (args.json) {
    console.log(JSON.stringify({ label, problems, warns, pass: problems.length === 0 }));
  } else {
    for (const p of problems) console.log('【问题】' + p);
    for (const w of warns) console.log('【警告】' + w);
    console.log(problems.length === 0
      ? '【通过】' + label + '：无阻断问题（警告 ' + warns.length + ' 条）'
      : '【不通过】' + label + '：' + problems.length + ' 个问题，先修再继续');
  }
  if (problems.length > 0) process.exitCode = 1;
}

function printHelp() {
  console.log([
    'novel.mjs — AI小说爆款创作流水线 状态与检查工具',
    '',
    '  init           --project novel-studio/<slug> --title <书名> [--freq 男频|女频|不限] [--genre 赛道] [--platform 平台] [--daily N] [--min W] [--max W] [--force]',
    '  status         --project <项目> [--json]',
    '  outline-add    --project <项目> --ch N [--title 标题] [--intensity 强|中|铺垫|过渡] [--beat 爽点] [--hook 钩子] [--words N]',
    '  outline-check  --project <项目> [--json]',
    '  chapter-check  --project <项目> [--ch N | --file chapters/chNNNN.md] [--json]（缺省查最新一章）',
    '  stats          --project <项目> [--json]',
    '  bible          --project <项目>',
    '  calendar       --project <项目> [--start YYYY-MM-DD] [--pace N] [--published N]',
    '',
    '相对路径按工作区根解析；--project 传 novel-studio/<slug> 或裸 slug 都可以。',
    '章纲数据在项目根 outline.json；章节文件在 chapters/chNNNN.md，一行一段。',
  ].join('\n'));
}

const COMMANDS = {
  'init': { allowed: ['project', 'title', 'freq', 'genre', 'platform', 'daily', 'min', 'max', 'force'], required: ['project', 'title'], run: cmdInit },
  'status': { allowed: ['project', 'json'], required: ['project'], run: cmdStatus },
  'outline-add': { allowed: ['project', 'ch', 'title', 'intensity', 'beat', 'hook', 'words'], required: ['project', 'ch'], run: cmdOutlineAdd },
  'outline-check': { allowed: ['project', 'json'], required: ['project'], run: cmdOutlineCheck },
  'chapter-check': { allowed: ['project', 'file', 'ch', 'json'], required: ['project'], run: cmdChapterCheck },
  'stats': { allowed: ['project', 'json'], required: ['project'], run: cmdStats },
  'bible': { allowed: ['project'], required: ['project'], run: cmdBible },
  'calendar': { allowed: ['project', 'start', 'pace', 'published'], required: ['project'], run: cmdCalendar },
};

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === 'help' || argv[0] === '--help') {
    printHelp();
    return;
  }
  const spec = COMMANDS[argv[0]];
  if (!spec) {
    throw new Error('未知命令：' + argv[0] + '（可用：' + Object.keys(COMMANDS).join(', ') + '）');
  }
  const args = parseArgs(argv.slice(1), spec.allowed, spec.required);
  spec.run(args);
}

try {
  main();
} catch (e) {
  console.error('【出错】' + (e && e.message ? e.message : String(e)));
  process.exitCode = 2;
}
