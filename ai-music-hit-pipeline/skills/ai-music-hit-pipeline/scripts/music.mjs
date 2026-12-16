#!/usr/bin/env node
// AI 音乐爆款全链路的命令行入口。路径一律相对工作区根目录；node music.mjs --help 查看全部命令。
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { cutClip, findTools, hasFfmpeg, loudnessNotes, probeAudio } from "./lib/audio.mjs";
import { loadBrief } from "./lib/brief.mjs";
import { DEFAULT_LENGTHS, formatCutPlan, normalizeSections, planCuts } from "./lib/cuts.mjs";
import { CliError } from "./lib/errors.mjs";
import { analyzeLyrics, assertLyrics, formatReport, formatSec } from "./lib/lyrics.mjs";
import { buildPrompts } from "./lib/prompts.mjs";
import { analyzeMetrics, formatMetrics, formatScore, parseMetrics, potentialScore } from "./lib/scoring.mjs";
import { findTake, initProject, markDone, projectStatus, readJson, registerTake, reopen, writeJson } from "./lib/state.mjs";

const HELP = `AI 音乐爆款全链路

用法：node music.mjs <命令> [参数]

  doctor                                   检查本机的 ffmpeg / ffprobe
  init <项目目录> --title "歌名" [--language zh] [--instrumental]
                                           建项目，目录一般写 ai-music/<slug>
  status <项目目录>                         各阶段进度和下一步
  done <目录> <阶段> [--allow-missing --note "原因"]
  reopen <目录> <阶段>                      重开一个阶段，它之后完成的阶段标为需重做
  lyric-check <歌词文件> [--target-seconds 150] [--long-line 14] [--json [报告.json]]
                                           歌词体检：结构、钩子、韵脚、时长估算、接口限制
  prompt-build <项目目录> [--provider mureka|google|elevenlabs|all] [--json [prompts.json]]
                                           由 brief.json 和 lyrics.md 生成各家的请求体
  take-add <项目目录> --file 音频 [--provider 名] [--model 名] [--sections 歌词时间戳.json]
                                           [--hook "钩子句"] [--duration-sec 秒] [--note 说明]
                                           把一条生成结果登记进项目（网页端生成的也可以）
  probe <音频文件> [--json [结果.json]]      时长、采样率、响度、真峰值、首尾静音
  cut-plan <项目目录> --take t001 [--lengths 15,30,60] [--lead 1] [--json [方案.json]]
                                           短视频切片方案和歌词字幕（LRC / SRT）；--lead 是副歌前预留的秒数
  clip <项目目录> --take t001 --length 15 [--start 秒] [--dry-run]
                                           按方案切出一段 MP3（需要 ffmpeg）
  score <项目目录> [--take t001] [--json [结果.json]]
                                           发布前的潜力估分
  metrics <项目目录> --file 数据.csv|json [--json [结果.json]]
                                           发布后的数据复盘

阶段：brief 立项 / lyrics 歌词 / prompts 提示词 / generate 生成 / review 审听 / cut 剪辑 / release 发布包 / metrics 复盘。`;

// 每个命令认哪些选项。写错的选项直接报错，不当成没写：--lenghts 这样的笔误如果被悄悄忽略，结果看起来还是对的
const OPTIONS = {
  doctor: [],
  init: ["title", "language", "instrumental"],
  status: [],
  done: ["allow-missing", "note"],
  reopen: [],
  "lyric-check": ["target-seconds", "long-line", "json"],
  "prompt-build": ["provider", "json"],
  "take-add": ["file", "provider", "model", "sections", "hook", "duration-sec", "note"],
  probe: ["json"],
  "cut-plan": ["take", "lengths", "lead", "json"],
  clip: ["take", "length", "start", "dry-run"],
  score: ["take", "json"],
  metrics: ["file", "json"],
};

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) flags[arg.slice(2)] = argv[++i];
      else flags[arg.slice(2)] = true;
    } else positional.push(arg);
  }
  return { positional, flags };
}

// 相对路径一律相对工作区根目录（宿主通过环境变量给出），不受 shell 当前目录影响
const PROJECT = process.env.ZCODE_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
const path = (value, label) => {
  if (typeof value !== "string" || !value.trim()) throw new CliError(`缺少${label}`);
  return isAbsolute(value) ? resolve(value) : resolve(PROJECT, value);
};
const number = (value, label) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new CliError(`${label}应该是数字：${value}`);
  return parsed;
};
/** --json 不带值时用默认位置，带值就写到指定文件；返回 null 表示不写。 */
const jsonTarget = (flag, fallback) => (flag === undefined ? null : flag === true ? fallback : path(flag, "JSON 输出路径"));
/** 阶段的正式产物：不带 --json 也写到默认位置，带了就改写到指定文件。 */
const artifactTarget = (flag, fallback) => (flag === undefined || flag === true ? fallback : path(flag, "输出路径"));

async function loadLyrics(projectDir, targetSeconds) {
  const file = join(projectDir, "lyrics.md");
  if (!existsSync(file)) throw new CliError(`找不到歌词文件：${file}`);
  return analyzeLyrics(assertLyrics(await readFile(file, "utf8")), { targetSeconds });
}

async function loadBriefAndReport(projectDir) {
  const { brief, issues } = loadBrief(await readJson(join(projectDir, "brief.json")));
  const report = await loadLyrics(projectDir, brief.duration_seconds);
  return { brief, briefIssues: issues, report };
}

function doctorCommand() {
  const lines = [`Node ${process.version.split(".").slice(0, 3).join(".")}（需要 20 以上）`];
  try {
    const tools = findTools();
    lines.push(`ffmpeg ${tools.version}　ffprobe 可用：probe、clip 能用`);
  } catch (error) {
    lines.push(`${error.message}`);
    lines.push("  没有 ffmpeg 时：probe、clip 用不了；歌词、提示词、切片方案、评分、复盘都不受影响。");
  }
  lines.push("生成服务商的密钥只传给生成工具（music_providers / generate_music），不在这个命令行里检查。");
  return lines.join("\n");
}

async function promptBuildCommand(projectDir, flags) {
  const { brief, briefIssues, report } = await loadBriefAndReport(projectDir);
  const plan = buildPrompts({ brief, report });
  const wanted = String(flags.provider ?? "all").toLowerCase();
  if (wanted !== "all" && !plan.providers[wanted]) throw new CliError(`--provider 只能是 mureka、google、elevenlabs 或 all：${wanted}`);
  const target = artifactTarget(flags.json, join(projectDir, "prompts.json"));
  if (target) await writeJson(target, plan);
  const lines = [`「${brief.title || "未命名"}」${brief.instrumental ? "（纯音乐）" : ""}　歌词 ${report.totals.lines} 行，估算 ${formatSec(report.timeline.centralSec)}`];
  for (const issue of briefIssues) lines.push(`${issue.level === "warn" ? "!" : "·"} 立项：${issue.message}`);
  lines.push("");
  for (const [name, provider] of Object.entries(plan.providers)) {
    if (wanted !== "all" && name !== wanted) continue;
    lines.push(`${name}：${provider.endpoint}${provider.async ? "（异步，需查询任务）" : "（同步返回音频）"}`);
    lines.push(`  费用：${provider.cost}`);
    lines.push(`  校验：${provider.checks.join("；")}`);
  }
  if (plan.notes.length) {
    lines.push("");
    for (const note of plan.notes) lines.push(`${note.level === "warn" ? "!" : "·"} ${note.message}`);
  }
  if (target) lines.push(`\n请求体已写入 ${target}`);
  lines.push("下一步：用生成工具按 prompts.json 里的请求体提交；提交前先把服务商、模型、条数和费用报给用户。");
  return lines.join("\n");
}

async function takeAddCommand(projectDir, flags) {
  const file = path(typeof flags.file === "string" ? flags.file : "", "音频文件（--file）");
  let sections = [];
  if (typeof flags.sections === "string") {
    const raw = await readJson(path(flags.sections, "歌词时间戳文件（--sections）"));
    // 直接给歌词时间戳数组，或给整份任务结果（取第一条 choice）都行
    const list = Array.isArray(raw) ? raw : raw?.lyrics_sections ?? raw?.choices?.[0]?.lyrics_sections ?? raw?.[0]?.choices?.[0]?.lyrics_sections;
    sections = normalizeSections(list);
    if (!sections.length) throw new CliError("--sections 里没有可用的歌词时间戳（需要 section_type / start / end / lines）。");
  }
  let durationMs = flags["duration-sec"] === undefined ? null : number(flags["duration-sec"], "--duration-sec") * 1000;
  let sampleRate = null;
  if (!durationMs && hasFfmpeg()) {
    const probe = await probeAudio(file);
    durationMs = probe.durationMs;
    sampleRate = probe.sampleRate;
  }
  const record = await registerTake(projectDir, {
    file,
    provider: typeof flags.provider === "string" ? flags.provider : null,
    model: typeof flags.model === "string" ? flags.model : null,
    durationMs,
    sampleRate,
    lyricsSections: sections,
    hookText: typeof flags.hook === "string" ? flags.hook : null,
    note: typeof flags.note === "string" ? flags.note : "",
    extra: { source_file: file },
  });
  return [
    `已登记 ${record.id}：${join(projectDir, "takes", record.file)}`,
    `时长 ${record.duration_ms ? formatSec(record.duration_ms / 1000) : "未知（没有 ffmpeg，也没给 --duration-sec）"}　歌词段落 ${sections.length} 个`,
    "下一步：试听后写 review.md；用 cut-plan --take " + record.id + " 出切片方案。",
  ].join("\n");
}

async function cutPlanCommand(projectDir, flags) {
  const take = await findTake(projectDir, flags.take);
  const lengths = typeof flags.lengths === "string" ? flags.lengths.split(",").map((item) => number(item.trim(), "--lengths")) : DEFAULT_LENGTHS;
  if (lengths.some((length) => length < 3 || length > 600)) throw new CliError("--lengths 每个长度要在 3–600 秒之间。");
  const plan = planCuts(take, { lengths, leadInSeconds: flags.lead === undefined ? 1 : number(flags.lead, "--lead") });
  const target = artifactTarget(flags.json, join(projectDir, "cut-plan.json"));
  if (target) {
    await writeJson(target, plan);
    if (plan.subtitles) {
      const base = join(projectDir, "clips", `${take.id}-lyrics`);
      await writeFile(`${base}.lrc`, plan.subtitles.lrc);
      await writeFile(`${base}.srt`, plan.subtitles.srt);
    }
  }
  const lines = [formatCutPlan(plan).trim()];
  if (target) {
    lines.push("");
    lines.push(`方案已写入 ${target}`);
    if (plan.subtitles) lines.push(`歌词字幕已写入 clips/${take.id}-lyrics.lrc 和 .srt`);
  }
  lines.push(`切片用：clip <项目目录> --take ${take.id} --length ${lengths[0]}`);
  return lines.join("\n");
}

async function clipCommand(projectDir, flags) {
  const take = await findTake(projectDir, flags.take);
  const length = number(flags.length ?? 15, "--length");
  const plan = planCuts(take, { lengths: [length] });
  const clip = plan.clips[0];
  const startSec = flags.start === undefined ? clip.startMs / 1000 : number(flags.start, "--start");
  const durationMs = take.duration_ms ?? plan.durationMs;
  if (durationMs && startSec * 1000 >= durationMs) throw new CliError(`--start ${startSec} 秒已经超出了这条 take 的时长 ${formatSec(durationMs / 1000)}。`);
  const output = join(projectDir, "clips", `${take.id}-${length}s-${String(Math.round(startSec * 10)).padStart(4, "0")}.mp3`);
  const metadata = {
    comment: `Excerpt of an AI-generated song (${take.provider ?? "provider unknown"}, ${take.model ?? "model unknown"}, take ${take.id}). Declare it as AI-generated when publishing.`,
    title: `${take.id} ${length}s clip`,
  };
  const args = ["ffmpeg", "-ss", String(startSec), "-i", take.file, "-t", String(length), "-c:a", "libmp3lame", "-b:a", "192k", ...Object.entries(metadata).flatMap(([key, value]) => ["-metadata", `${key}=${value}`]), output];
  if (flags["dry-run"]) {
    return [`（--dry-run，没有执行）`, args.join(" "), "", clip.reason, plan.notes.map((note) => `· ${note}`).join("\n")].join("\n");
  }
  await cutClip({ input: take.path, output, startSec, seconds: length, metadata });
  return [`已切出 ${output}`, `窗口 ${startSec.toFixed(1)} 秒起，长 ${length} 秒。${clip.reason}`, ...plan.notes.map((note) => `· ${note}`), "发布时记得在平台上声明 AI 生成。"].join("\n");
}

async function scoreCommand(projectDir, flags) {
  const { brief, report } = await loadBriefAndReport(projectDir);
  const result = potentialScore({ report, brief, ratings: brief.ratings });
  const target = jsonTarget(flags.json, join(projectDir, "score.json"));
  if (target) await writeJson(target, { ...result, at: new Date().toISOString(), take: flags.take ?? null });
  const lines = [formatScore(result).trim()];
  if (typeof flags.take === "string" && hasFfmpeg()) {
    const take = await findTake(projectDir, flags.take);
    const probe = await probeAudio(take.path);
    lines.push("");
    lines.push(`take ${take.id} 音频检测`);
    for (const note of loudnessNotes(probe)) lines.push(`· ${note}`);
  }
  if (target) lines.push(`\n结果已写入 ${target}`);
  return lines.join("\n");
}

async function metricsCommand(projectDir, flags) {
  const file = path(typeof flags.file === "string" ? flags.file : "", "数据文件（--file）");
  const { rows, errors } = parseMetrics(await readFile(file, "utf8"));
  const lines = [];
  if (errors.length) lines.push(...errors.map((error) => `! ${error}`), "");
  const result = analyzeMetrics(rows);
  const target = jsonTarget(flags.json, join(projectDir, "metrics-report.json"));
  if (target) await writeJson(target, { ...result, source: file, at: new Date().toISOString() });
  lines.push(formatMetrics(result).trim());
  if (target) lines.push(`\n结果已写入 ${target}`);
  return lines.join("\n");
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [command, target] = positional;
  if (!command || command === "--help" || command === "help" || flags.help) return console.log(HELP);
  const allowed = OPTIONS[command];
  if (!allowed) throw new CliError(`没有这个命令：${command}。运行 --help 查看全部命令。`);
  for (const key of Object.keys(flags)) {
    if (!allowed.includes(key)) throw new CliError(`${command} 没有这个选项：--${key}。可用的选项：${allowed.map((item) => `--${item}`).join("、") || "无"}。`);
  }
  switch (command) {
    case "doctor":
      return console.log(doctorCommand());

    case "init": {
      const dir = path(target, "项目目录（例如 ai-music/late-train-home）");
      const { data } = await initProject(dir, {
        title: typeof flags.title === "string" ? flags.title : "",
        language: typeof flags.language === "string" ? flags.language : "zh",
        instrumental: Boolean(flags.instrumental),
      });
      console.log(`已建项目「${data.title}」：${dir}`);
      console.log("下一步：按 references/01-brief.md 填 brief.json 和 brief.md，然后写 lyrics.md。");
      return console.log(await projectStatus(dir));
    }

    case "status":
      return console.log(await projectStatus(path(target, "项目目录")));

    case "done": {
      const dir = path(target, "目录");
      const stage = positional[2];
      if (!stage) throw new CliError("要指定阶段，例如：done ai-music/song lyrics");
      const { skipped } = await markDone(dir, stage, { allowMissing: Boolean(flags["allow-missing"]), note: String(flags.note ?? "") });
      console.log(skipped.length ? `已标记完成，但跳过了：${skipped.join("；")}` : `「${stage}」已完成。`);
      return console.log(await projectStatus(dir));
    }

    case "reopen": {
      const dir = path(target, "目录");
      const stage = positional[2];
      if (!stage) throw new CliError("要指定阶段，例如：reopen ai-music/song lyrics");
      const stale = await reopen(dir, stage);
      console.log(`「${stage}」已改回待办。${stale.length ? `需要重做：${stale.join("、")}` : ""}`);
      return console.log(await projectStatus(dir));
    }

    case "lyric-check": {
      const file = path(target, "歌词文件");
      const targetSeconds = flags["target-seconds"] === undefined ? null : number(flags["target-seconds"], "--target-seconds");
      const report = analyzeLyrics(assertLyrics(await readFile(file, "utf8")), {
        targetSeconds,
        longLineUnits: flags["long-line"] === undefined ? 14 : number(flags["long-line"], "--long-line"),
      });
      const out = jsonTarget(flags.json, join(dirname(file), "lyric-report.json"));
      if (out) {
        // parsed 里带原文的每一行，写进 JSON 时只留体检结论，避免文件过大
        const { parsed, ...summary } = report;
        await writeJson(out, { ...summary, file, at: new Date().toISOString() });
      }
      console.log(formatReport(report).trimEnd());
      if (out) console.log(`\n报告已写入 ${out}`);
      if (!report.ok) process.exitCode = 1;
      return undefined;
    }

    case "prompt-build":
      return console.log(await promptBuildCommand(path(target, "项目目录"), flags));

    case "take-add":
      return console.log(await takeAddCommand(path(target, "项目目录"), flags));

    case "probe": {
      const file = path(target, "音频文件");
      const probe = await probeAudio(file);
      const out = jsonTarget(flags.json, join(dirname(file), `${basename(file)}.probe.json`));
      if (out) await writeJson(out, probe);
      console.log(
        [
          `时长 ${probe.durationMs ? formatSec(probe.durationMs / 1000) : "未知"}　${probe.codec ?? "?"}　${probe.sampleRate ?? "?"} Hz　${probe.channels ?? "?"} 声道　${probe.bitrate ? `${Math.round(probe.bitrate / 1000)} kbps` : ""}`.trim(),
          `响度 ${probe.lufs ?? "未知"} LUFS　真峰值 ${probe.truePeakDb ?? "未知"} dBTP　开头静音 ${probe.leadingSilenceSec ?? "未知"} 秒　结尾静音 ${probe.trailingSilenceSec ?? "未知"} 秒`,
          ...loudnessNotes(probe).map((note) => `· ${note}`),
        ].join("\n"),
      );
      if (out) console.log(`结果已写入 ${out}`);
      return undefined;
    }

    case "cut-plan":
      return console.log(await cutPlanCommand(path(target, "项目目录"), flags));

    case "clip":
      return console.log(await clipCommand(path(target, "项目目录"), flags));

    case "score":
      return console.log(await scoreCommand(path(target, "项目目录"), flags));

    case "metrics":
      return console.log(await metricsCommand(path(target, "项目目录"), flags));

    default:
      throw new CliError(`没有这个命令：${command}。运行 --help 查看全部命令。`);
  }
}

main().catch((error) => {
  if (error instanceof CliError) console.error(`错误：${error.message}`);
  else console.error(error?.stack ?? String(error));
  process.exitCode = 2;
});
