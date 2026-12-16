// 变异检验：把插件复制到临时目录，逐个把代码改坏一处，跑整套测试，看能不能抓到。
// 每个变异都是仍然合法的代码，只是行为变了；抓不到的（幸存者）要么补测试，要么记下「这里没有测试保护」。
//   node test/mutate.mjs --check              只检查每个变异能不能正好定位到一处
//   node test/mutate.mjs [--only 关键词] [--workers 3] [--report 结果.json]
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const plugin = join(fileURLToPath(new URL("..", import.meta.url)));
const NAME = basename(plugin);
const S = "skills/ai-music-hit-pipeline/scripts/";
const TOOLS = "mcp/lib/tools.mjs";

const MUTATIONS = [
  // ── 歌词 ──
  { name: "假名的长音符号不计入", file: `${S}lib/lyrics.mjs`, find: String.raw`const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}\u30FC]/u;`, replace: String.raw`const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;` },
  { name: "前后鼻音不算宽韵", file: `${S}lib/lyrics.mjs`, find: 'return name === "ang" ? "an" : name === "eng" ? "en" : name;', replace: "return name;" },
  { name: "只出现一次也算钩子句", file: `${S}lib/lyrics.mjs`, find: ".filter((hook) => hook.count >= 2);", replace: ".filter((hook) => hook.count >= 1);" },
  { name: "单字叠词也算钩子句", file: `${S}lib/lyrics.mjs`, find: "if (!plain || units < 3) return;", replace: "if (!plain || units < 1) return;" },
  { name: "重复次数相同时不优先副歌", file: `${S}lib/lyrics.mjs`, find: "repeated.sort((a, b) => b.count - a.count || priority(b) - priority(a) || a.order - b.order);", replace: "repeated.sort((a, b) => b.count - a.count || a.order - b.order);" },
  { name: "宽韵的比例直接取严韵", file: `${S}lib/lyrics.mjs`, find: "const looseCount = annotated.filter((line) => loose(line.rhyme) === looseKey).length;", replace: "const looseCount = dominantCount;" },
  { name: "前奏的默认时长改了", file: `${S}lib/lyrics.mjs`, find: "EMPTY_SECTION_SECONDS = { intro: 8,", replace: "EMPTY_SECTION_SECONDS = { intro: 12," },
  { name: "行长上限多算一个", file: `${S}lib/lyrics.mjs`, find: "if (SUNG_TYPES.has(section.type) && units > longLineUnits) {", replace: "if (SUNG_TYPES.has(section.type) && units > longLineUnits + 1) {" },
  { name: "导出的标签不带序号", file: `${S}lib/lyrics.mjs`, find: 'const numbered = (section) => style === "numbered" || (style === "lyria" && section.type === "verse");', replace: "const numbered = (section) => false;" },
  { name: "不检查 XXX 占位符", file: `${S}lib/lyrics.mjs`, find: '"待填", "待补", "待定", "[Xx]{3,}"', replace: '"待填", "待补", "待定"' },
  { name: "只有一行有注释也统计韵脚", file: `${S}lib/lyrics.mjs`, find: "if (annotated.length < 2) return null;", replace: "if (annotated.length < 1) return null;" },
  { name: "Mureka 歌词上限放宽一个字符", file: `${S}lib/lyrics.mjs`, find: "murekaLyricsChars: 5000,", replace: "murekaLyricsChars: 5001," },
  { name: "歌词不是文本也不报错", file: `${S}lib/lyrics.mjs`, find: 'if (typeof text !== "string") throw new CliError(', replace: "if (false) throw new CliError(" },
  { name: "发歌词之前不去韵脚注释", file: `${S}lib/lyrics.mjs`, find: String.raw`.map((line) => (/^\[[^\]]*\]$/.test(line) ? line : splitAnnotation(line).text))`, replace: ".map((line) => line)" },

  // ── 立项 ──
  { name: "目标时长只查下限", file: `${S}lib/brief.mjs`, find: "brief.duration_seconds < MUREKA_DURATION[0] || brief.duration_seconds > MUREKA_DURATION[1]", replace: "brief.duration_seconds < MUREKA_DURATION[0]" },
  { name: "主观评分的上限放宽到 6", file: `${S}lib/brief.mjs`, find: "rating < 1 || rating > 5) throw", replace: "rating < 1 || rating > 6) throw" },
  { name: "接入区域不校验", file: `${S}lib/brief.mjs`, find: 'providers.mureka.region = oneOf(providers.mureka.region, MUREKA_REGIONS, "providers.mureka.region");', replace: 'providers.mureka.region = "cn";' },

  // ── 提示词 ──
  { name: "Mureka 一次生成两首", file: `${S}lib/prompts.mjs`, find: "const body = { model: options.model, prompt: prompt.text, n: 1 };", replace: "const body = { model: options.model, prompt: prompt.text, n: 2 };" },
  { name: "提示词里 duration 不看模型", file: `${S}lib/prompts.mjs`, find: 'options.model === "mureka-9.5" && seconds >= MUREKA_DURATION[0]', replace: "seconds >= MUREKA_DURATION[0]" },
  { name: "风格提示词的上限翻倍", file: `${S}lib/prompts.mjs`, find: 'clip(style.join(", "), LIMITS.murekaPromptChars)', replace: 'clip(style.join(", "), LIMITS.murekaPromptChars * 2)' },
  { name: "Google 的引导语总是英文", file: `${S}lib/prompts.mjs`, find: 'const lang = LYRIA_LEAD[brief.language] ? brief.language : "en";', replace: 'const lang = "en";' },
  { name: "30 秒模型也放整首歌词", file: `${S}lib/prompts.mjs`, find: 'sections.filter((section) => section.type === "chorus" || section.type === "hook")', replace: "sections.filter(() => true)" },
  { name: "第一个块不补风格标签", file: `${S}lib/prompts.mjs`, find: "    if (index === 0) {\n      for (const filler of DEFAULT_STYLES) {", replace: "    if (false) {\n      for (const filler of DEFAULT_STYLES) {" },
  { name: "拆段从 31 行才开始", file: `${S}lib/prompts.mjs`, find: "at += LIMITS.elevenlabsSectionLines) {", replace: "at += LIMITS.elevenlabsSectionLines + 1) {" },
  { name: "每行的上限多一个字符", file: `${S}lib/prompts.mjs`, find: "line.text.length > LIMITS.elevenlabsLineChars)", replace: "line.text.length > LIMITS.elevenlabsLineChars + 1)" },
  { name: "纯音乐也走成曲接口", file: `${S}lib/prompts.mjs`, find: 'endpoint: brief.instrumental ? "/v1/instrumental/generate" : "/v1/song/generate",', replace: 'endpoint: "/v1/song/generate",' },
  { name: "Google 不支持 wav", file: `${S}lib/prompts.mjs`, find: 'if (options.format === "wav") body.response_format = { type: "audio" };', replace: 'if (false) body.response_format = { type: "audio" };' },
  { name: "纯音乐时长不夹在范围内", file: `${S}lib/prompts.mjs`, find: "const length = seconds ? Math.min(Math.max(seconds * 1000, ELEVENLABS_LENGTH_MS[0]), ELEVENLABS_LENGTH_MS[1]) : null;", replace: "const length = seconds ? seconds * 1000 : null;" },

  // ── 切片 ──
  { name: "切片窗口不避开结尾", file: `${S}lib/cuts.mjs`, find: "const start = Math.max(0, Math.min(section.start - leadMs, duration - ms));", replace: "const start = Math.max(0, section.start - leadMs);" },
  { name: "副歌前的预留减半", file: `${S}lib/cuts.mjs`, find: "const leadMs = Math.round(leadInSeconds * 1000);", replace: "const leadMs = Math.round(leadInSeconds * 500);" },
  { name: "忘了服务商的尾部标识", file: `${S}lib/cuts.mjs`, find: "export const TAIL_WATERMARK_MS = { mureka: 5000 };", replace: "export const TAIL_WATERMARK_MS = {};" },
  { name: "盲切的位置改到一半", file: `${S}lib/cuts.mjs`, find: "const start = Math.round((duration * 0.3) / 1000) * 1000;", replace: "const start = Math.round((duration * 0.5) / 1000) * 1000;" },
  { name: "字幕的结束时间不看下一句", file: `${S}lib/cuts.mjs`, find: "const end = Math.min(line.end ?? Math.min(line.start + 3000, next), next);", replace: "const end = line.end ?? line.start + 3000;" },
  { name: "时间戳里出现一次也算钩子句", file: `${S}lib/cuts.mjs`, find: ".filter(([, count]) => count >= 2)", replace: ".filter(([, count]) => count >= 1)" },
  { name: "窗口含尾部标识时不标记", file: `${S}lib/cuts.mjs`, find: "best.includesTailWatermark = best.endMs > duration - tailMs;", replace: "best.includesTailWatermark = false;" },

  // ── 评分与复盘 ──
  { name: "互动率不含转发", file: `${S}lib/scoring.mjs`, find: "engagement: (row.likes + row.comments + row.saves + row.shares) / row.views,", replace: "engagement: (row.likes + row.comments + row.saves) / row.views," },
  { name: "两条数据就有基线", file: `${S}lib/scoring.mjs`, find: "valid.length >= minBaseline", replace: "valid.length >= minBaseline - 1" },
  { name: "「万」当成「千」", file: `${S}lib/scoring.mjs`, find: "万: 1e4, w: 1e4, W: 1e4,", replace: "万: 1e3, w: 1e4, W: 1e4," },
  { name: "钩子句两遍就拿满分", file: `${S}lib/scoring.mjs`, find: "score += 10 + (hook.count >= 3 ? 8 : 5)", replace: "score += 10 + (hook.count >= 2 ? 8 : 5)" },
  { name: "不检查表头缺列", file: `${S}lib/scoring.mjs`, find: "const missing = METRIC_COLUMNS.filter((name) => !header.includes(name));", replace: "const missing = [];" },
  { name: "完播率低很多才提示", file: `${S}lib/scoring.mjs`, find: "if (row.completions > 0 && row.lift.completion < -0.2) {", replace: "if (row.completions > 0 && row.lift.completion < -0.9) {" },
  { name: "完播率除以两倍播放", file: `${S}lib/scoring.mjs`, find: "completion: row.completions / row.views,", replace: "completion: row.completions / (row.views * 2)," },

  // ── 项目状态 ──
  { name: "音频丢了也算生成完成", file: `${S}lib/state.mjs`, find: 'return takes.some((take) => take.fileExists) ? [] : ["take 的音频文件（登记了 .json，但音频不见了）"];', replace: "return [];" },
  { name: "模板立项算填好了", file: `${S}lib/state.mjs`, find: 'return !String(brief?.style?.genre ?? "").trim() && !String(brief?.audience ?? "").trim() && !String(brief?.scenario ?? "").trim();', replace: "return false;" },
  { name: "模板歌词算写好了", file: `${S}lib/state.mjs`, find: String.raw`return lines.filter((line) => line && !line.startsWith("#") && !/^\[[^\]]*\]$/.test(line)).length < 2;`, replace: "return false;" },
  { name: "take 的编号不接着往上排", file: `${S}lib/state.mjs`, find: 'return `t${String((ids.length ? Math.max(...ids) : 0) + 1).padStart(3, "0")}`;', replace: 'return `t${String(ids.length).padStart(3, "0")}`;' },
  { name: "take 编号的格式不检查", file: `${S}lib/state.mjs`, find: String.raw`if (!/^t\d{1,6}$/.test(String(id ?? ""))) throw new CliError(`, replace: "if (false) throw new CliError(" },
  { name: "重开阶段时不标需重做", file: `${S}lib/state.mjs`, find: 'data.stages[later.id].status = "stale";', replace: 'data.stages[later.id].status = "done";' },
  { name: "登记了文件名就算音频还在", file: `${S}lib/state.mjs`, find: "fileExists: Boolean(take.file) && existsSync(join(folder, take.file))", replace: "fileExists: Boolean(take.file)" },
  { name: "复盘阶段不要复盘文档", file: `${S}lib/state.mjs`, find: 'files: ["metrics.csv", "review-data.md"]', replace: 'files: ["metrics.csv"]' },

  // ── 音频检测与切片 ──
  { name: "响度偏低不提示", file: `${S}lib/audio.mjs`, find: "else if (probe.lufs < -20) notes.push(", replace: "else if (probe.lufs < -40) notes.push(" },
  { name: "响度偏高不提示", file: `${S}lib/audio.mjs`, find: "if (probe.lufs > -8) notes.push(", replace: "if (probe.lufs > 2) notes.push(" },
  { name: "开头静音不提示", file: `${S}lib/audio.mjs`, find: "probe.leadingSilenceSec !== null && probe.leadingSilenceSec > 1) notes.push(", replace: "probe.leadingSilenceSec !== null && probe.leadingSilenceSec > 5) notes.push(" },
  { name: "真峰值超标不提示", file: `${S}lib/audio.mjs`, find: "probe.truePeakDb !== null && probe.truePeakDb > LOUDNESS_REFERENCE.truePeak) notes.push(", replace: "false) notes.push(" },
  { name: "切片的码率减半", file: `${S}lib/audio.mjs`, find: '"-b:a",\n    "192k",', replace: '"-b:a",\n    "96k",' },
  { name: "切片不加淡入淡出", file: `${S}lib/audio.mjs`, find: '`afade=t=in:st=0:d=${fadeIn},afade=t=out:st=${(seconds - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}`', replace: '"anull"' },

  // ── 命令行 ──
  { name: "歌词有错误也退出 0", file: `${S}music.mjs`, find: "if (!report.ok) process.exitCode = 1;", replace: "if (false) process.exitCode = 1;" },
  { name: "提示词默认不落盘", file: `${S}music.mjs`, find: 'const target = artifactTarget(flags.json, join(projectDir, "prompts.json"));', replace: 'const target = jsonTarget(flags.json, join(projectDir, "prompts.json"));' },
  { name: "切片方案默认不落盘", file: `${S}music.mjs`, find: 'const target = artifactTarget(flags.json, join(projectDir, "cut-plan.json"));', replace: 'const target = jsonTarget(flags.json, join(projectDir, "cut-plan.json"));' },
  { name: "写错的选项不报错", file: `${S}music.mjs`, find: "if (!allowed.includes(key)) throw new CliError(", replace: "if (false) throw new CliError(" },
  { name: "体检报告里带上歌词全文", file: `${S}music.mjs`, find: "const { parsed, ...summary } = report;", replace: "const summary = { ...report };" },
  { name: "整份任务结果里取不出时间戳", file: `${S}music.mjs`, find: "const list = Array.isArray(raw) ? raw : raw?.lyrics_sections ?? raw?.choices?.[0]?.lyrics_sections ?? raw?.[0]?.choices?.[0]?.lyrics_sections;", replace: "const list = Array.isArray(raw) ? raw : raw?.lyrics_sections;" },
  { name: "切片文件不注明是 AI 生成", file: `${S}music.mjs`, find: "comment: `Excerpt of an AI-generated song (${take.provider ?? \"provider unknown\"}, ${take.model ?? \"model unknown\"}, take ${take.id}). Declare it as AI-generated when publishing.`", replace: 'comment: "clip",' },

  // ── 生成工具 ──
  { name: "工具层也一次生成两首", file: TOOLS, find: "out.n = 1;", replace: "out.n = 2;" },
  { name: "提交后总是立即返回", file: TOOLS, find: "if (!seconds) return result(pending);", replace: "if (true) return result(pending);" },
  { name: "plan 模式存进默认目录", file: TOOLS, find: "const dir = await takeDir(args.project_dir ?? plan?.dir);", replace: "const dir = await takeDir(args.project_dir);" },
  { name: "Mureka 直传歌词不去注释", file: TOOLS, find: "...(args.lyrics !== undefined ? { lyrics: stripAnnotations(args.lyrics) } : {}),", replace: "...(args.lyrics !== undefined ? { lyrics: args.lyrics } : {})," },
  { name: "Google 直传歌词不去空行", file: TOOLS, find: ".map((part) => (part === args.lyrics ? stripAnnotations(part) : part))", replace: ".map((part) => part)" },
  { name: "量到的时长覆盖服务商报的", file: TOOLS, find: "const fill = !record.duration_ms && measured.durationMs ? { duration_ms: measured.durationMs } : {};", replace: "const fill = measured.durationMs ? { duration_ms: measured.durationMs } : {};" },
  { name: "不登记服务商报的时长", file: TOOLS, find: "durationMs: choice.durationMs,", replace: "durationMs: null," },
  { name: "工具层的 duration 不看模型", file: TOOLS, find: 'const ok = out.model === "mureka-9.5" && Number.isInteger(out.duration)', replace: "const ok = Number.isInteger(out.duration)" },
  { name: "每段 31 行也放行", file: TOOLS, find: "if (lines.length > SECTION_LINES) throw new ToolError(", replace: "if (lines.length > SECTION_LINES + 1) throw new ToolError(" },
  { name: "段长的边界各放宽一毫秒", file: TOOLS, find: "if (!Number.isInteger(value) || value < SECTION_MS[0] || value > SECTION_MS[1]) {", replace: "if (!Number.isInteger(value) || value < SECTION_MS[0] - 1 || value > SECTION_MS[1] + 1) {" },
  { name: "纯音乐时长的上限放宽", file: TOOLS, find: "if (!(length >= 3000 && length <= 600000)) throw new ToolError(", replace: "if (!(length >= 3000 && length <= 700000)) throw new ToolError(" },
  { name: "prompt 和编排计划可以同时给", file: TOOLS, find: 'if (hasPlan && hasPrompt) throw new ToolError("ElevenLabs：prompt 和 composition_plan 只能给一个。");', replace: "" },
  { name: "没配密钥也发请求", file: TOOLS, find: "if (!provider.configured()) throw new ToolError(`没有配置 ${provider.label} 的 API Key。在插件的设置里填写后重试，或换一家（music_providers 查看哪家已配置）。`);", replace: "" },
  { name: "任务编号的格式不检查", file: TOOLS, find: "if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) throw new ToolError(", replace: "if (false) throw new ToolError(" },
  { name: "同时给 prompt 和编排计划时不报错", file: TOOLS, find: "    return { model_id: model, composition_plan: args.composition_plan, ...(args.prompt !== undefined ? { prompt: args.prompt } : {}) };", replace: "    return { model_id: model, composition_plan: args.composition_plan };" },
  { name: "Google 的 wav 参数不传", file: TOOLS, find: 'if (body.response_format?.type === "audio") out.response_format = { type: "audio" };', replace: "" },
  { name: "没给歌词也提交", file: TOOLS, find: 'if (typeof out.lyrics !== "string" || !out.lyrics.trim()) throw new ToolError(', replace: "if (false) throw new ToolError(" },
  { name: "Lyria 的结构不解析成时间戳", file: TOOLS, find: "sections = parseStructure(lyricsText);", replace: "sections = [];" },

  // ── 服务商适配、HTTP、协议 ──
  { name: "下载音频时带上了密钥", file: "mcp/lib/providers/mureka.mjs", find: 'return await http.binary(url.toString(), { method: "GET", signal });', replace: 'return await http.binary(url.toString(), { method: "GET", signal, headers: { authorization: auth.authorization } });' },
  { name: "超时和取消不算失败", file: "mcp/lib/providers/mureka.mjs", find: 'const FAILED = new Set(["failed", "timeouted", "cancelled"]);', replace: 'const FAILED = new Set(["failed"]);' },
  { name: "默认服务商不看看哪家配了密钥", file: "mcp/lib/providers/index.mjs", find: "return (list.find((provider) => provider.configured()) ?? list[0]).id;", replace: "return list[0].id;" },
  { name: "配置的默认服务商被忽略", file: "mcp/lib/providers/index.mjs", find: 'if (chosen && chosen !== "auto" && !chosen.startsWith("${")) return get(chosen).id;', replace: "" },
  { name: "Lyria 不跳过非输出的步骤", file: "mcp/lib/providers/google.mjs", find: 'if (step?.type && step.type !== "model_output") continue;', replace: "" },
  { name: "Google 的接口版本头写错", file: "mcp/lib/providers/google.mjs", find: 'const API_REVISION = "2026-05-20";', replace: 'const API_REVISION = "2024-01-01";' },
  { name: "不认 ID3 文件头", file: "mcp/lib/providers/shared.mjs", find: 'if (bytes.subarray(0, 3).toString("latin1") === "ID3") return ".mp3";', replace: "" },
  { name: "Mureka 的 429 不分限流和余额", file: "mcp/lib/providers/mureka.mjs", find: "const quota = /quota|billing/i.test(message);", replace: "const quota = false;" },
  { name: "跟随重定向", file: "mcp/lib/http.mjs", find: 'redirect: "manual",', replace: 'redirect: "follow",' },
  { name: "不带 id 的通知也执行生成", file: "mcp/server.mjs", find: "      if (isNotification) return;\n      if (!runtime.tools.get(params?.name)) {", replace: "      if (!runtime.tools.get(params?.name)) {" },
  { name: "取消后仍然回结果", file: "mcp/server.mjs", find: "if (!controller.signal.aborted) send({ id, result });", replace: "send({ id, result });" },
  { name: "外部文本里的空白不合并", file: "mcp/lib/text.mjs", find: String.raw`const BLANK_LIKE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\s]+/gu;`, replace: String.raw`const BLANK_LIKE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu;` },
  { name: "路径可以越出工作区", file: "mcp/lib/fsx.mjs", find: 'if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {', replace: "if (false) {" },
];

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--")) flags[argv[i].slice(2)] = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : true;
  }
  return flags;
}

function runTests(dir) {
  // 异步启动：同步的 spawnSync 会卡住整个进程，几个「并行」的工人实际是排队的
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--test", "--test-timeout=90000", `${dir}/test/*.test.mjs`], {
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const timer = setTimeout(() => child.kill(), 300_000);
    const collect = (chunk) => {
      output += chunk;
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, signal: null, error: error.code, tests: NaN, failed: [] });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const count = (label) => Number(new RegExp(`ℹ ${label} (\\d+)`).exec(output)?.[1] ?? NaN);
      resolve({
        code,
        signal,
        error: undefined,
        tests: count("tests"),
        failed: [...new Set([...output.matchAll(/^✖ (.+?) \([\d.]+ms\)/gm)].map((match) => match[1]))].slice(0, 4),
      });
    });
  });
}

async function makeCopy(parent, label) {
  const holder = await mkdtemp(join(parent, `${label}-`));
  const dir = join(holder, NAME);
  await cp(plugin, dir, { recursive: true, filter: (source) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(source) });
  return { dir, holder };
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const slice = /^(\d+)\/(\d+)$/.exec(String(flags.slice ?? ""));
  // --only 按关键词挑；--slice i/n 取第 i 批（i 从 0 起），用来把一次跑不完的检验分到几次命令里
  const mutations = MUTATIONS.filter(
    (mutation, index) =>
      (!flags.only || mutation.name.includes(flags.only) || mutation.file.includes(flags.only)) &&
      (!slice || index % Number(slice[2]) === Number(slice[1])),
  );

  const problems = [];
  for (const mutation of mutations) {
    const source = await readFile(join(plugin, mutation.file), "utf8");
    const count = source.split(mutation.find).length - 1;
    if (count !== 1) problems.push(`${mutation.name}：在 ${mutation.file} 里找到 ${count} 处（应当正好 1 处）`);
  }
  if (problems.length) {
    console.log(problems.join("\n"));
    process.exitCode = 2;
  }
  console.log(`变异 ${mutations.length} 个，定位问题 ${problems.length} 处`);
  if (flags.check) return;

  const parent = await mkdtemp(join(tmpdir(), "ai-music-mutate-"));
  try {
    const base = await makeCopy(parent, "base");
    const baseline = await runTests(base.dir);
    await rm(base.holder, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    console.log(`基线：退出码 ${baseline.code}，${baseline.tests} 个测试`);
    if (baseline.code !== 0 || !Number.isFinite(baseline.tests)) throw new Error("基线没有全绿，先修测试再做变异检验");

    const queue = [...mutations];
    const results = [];
    const workers = Number(flags.workers) || 4;
    let done = 0;
    await Promise.all(
      Array.from({ length: workers }, async (_, index) => {
        const { dir, holder } = await makeCopy(parent, `w${index}`);
        try {
          for (let mutation; (mutation = queue.shift()); ) {
            const file = join(dir, mutation.file);
            const original = await readFile(file, "utf8");
            await writeFile(file, original.replace(mutation.find, () => mutation.replace));
            const run = await runTests(dir);
            await writeFile(file, original);
            const caught = run.code !== 0;
            // 基线之外的测试数说明进程在收集测试时就崩了（比如变异造成了语法错误），不算有效的抓取
            const crashed = caught && run.tests !== baseline.tests;
            results.push({ name: mutation.name, file: mutation.file, caught: caught && !crashed, crashed, tests: run.tests, failed: run.failed, signal: run.signal, error: run.error });
            done += 1;
            console.log(`[${done}/${mutations.length}] ${caught && !crashed ? "抓到" : crashed ? "崩溃" : "幸存"}  ${mutation.name}${run.failed.length ? `  ← ${run.failed.slice(0, 2).join("；")}` : ""}`);
          }
        } finally {
          await rm(holder, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
        }
      }),
    );

    results.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
    const survivors = results.filter((result) => !result.caught);
    console.log("");
    console.log(`共 ${results.length} 个变异：抓到 ${results.filter((result) => result.caught).length} 个，崩溃 ${results.filter((result) => result.crashed).length} 个，幸存 ${survivors.length} 个`);
    for (const result of survivors) console.log(`  幸存：${result.name}（${result.file}）`);
    if (flags.report) await writeFile(typeof flags.report === "string" ? flags.report : join(plugin, "test", "mutation-report.json"), JSON.stringify({ baseline, results }, null, 2) + "\n");
    process.exitCode = survivors.length ? 1 : 0;
  } finally {
    await rm(parent, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(error?.stack ?? error);
  process.exitCode = 2;
});
