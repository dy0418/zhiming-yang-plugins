#!/usr/bin/env node
// 数字人读书号流水线的命令行入口。路径都相对当前工作目录；node book.mjs --help 查看全部命令。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, isAbsolute, resolve } from "node:path";
import { importBook } from "./lib/bookimport.mjs";
import { compose, findTools, run, trimSilence } from "./lib/compose.mjs";
import { draftVoice, localVoices } from "./lib/draftvoice.mjs";
import { audioState, estimatedDurations, loadEdit, readJson, renderScript } from "./lib/edit.mjs";
import { CliError } from "./lib/errors.mjs";
import { accountStatus, initAccount, initBook, initEpisode, markDone, reopen } from "./lib/state.mjs";
import { countChars, countHan, estimateSeconds, speakUnits } from "./lib/text.mjs";
import { verifyQuotes } from "./lib/verify.mjs";

const HELP = `数字人读书号流水线

用法：node book.mjs <命令> [参数]

  doctor                                   检查本机的 ffmpeg、中文字体、离线语音、pdftotext
  init account <目录> --name "账号名"        建账号，目录一般写 book-studio/<账号>
  init book <账号目录> --title "书名" --slug english-name [--file 原文] [--author 作者] [--chunk-chars 6000]
  init episode <账号目录> --book <slug> --slug <slug> [--title 标题] [--date YYYY-MM-DD]
  import <书目录> --file <原文> [--force] [--chunk-chars 6000]
                                           导入或重新导入原文并切块
  status <账号目录>                         各阶段进度和下一步
  done <目录> <阶段> [--allow-missing --note "原因"]
  reopen <目录> <阶段>                      重开一个阶段，它之后完成的阶段标为需重做
  verify <书目录>                           核验 {{q|块号|原文}} 形式的引文
  count <文本文件> 或 --text "一句话"        字数、口语单位、估算秒数
  script <期目录>                           校验 edit.json、给台词编号，生成 script.md 和台词快照
  draft-voice <期目录> [--voice 名字] [--rate 0] [--force]
                                           用系统自带的离线语音生成草稿配音
  audio <期目录>                            核对配音：缺哪些、哪些过期、实际时长
  compose <期目录> [--segments s01,s02] [--out 文件名] [--dry-run] [--keep-work] [--preset fast] [--allow-stale]
                                           合成成片（竖屏 mp4、SRT、时间轴、封面、抽帧）

阶段名：账号 positioning / host / formats / plan；书 import / breakdown / library / series；期 script / audio / visuals / compose / publish。`;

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
  if (!value) throw new CliError(`缺少${label}`);
  return isAbsolute(value) ? resolve(value) : resolve(PROJECT, value);
};
const list = (value) => (typeof value === "string" ? value.split(",").map((item) => item.trim()).filter(Boolean) : []);

async function initCommand(positional, flags) {
  const [what, target] = positional.slice(1);
  if (what === "account") {
    const dir = path(target, "账号目录（例如 book-studio/career-books）");
    const data = await initAccount(dir, { name: flags.name });
    console.log(`已建账号「${data.name}」：${dir}`);
    console.log("下一步：按 references/01-account.md 写 account/positioning.md、host.md、formats.md、plan.md。");
    return;
  }
  if (what === "book") {
    const dir = path(target, "账号目录");
    if (!existsSync(join(dir, "project.json"))) throw new CliError(`这不是账号目录（找不到 project.json）：${dir}`);
    const { dir: bookDir, imported } = await initBook(dir, {
      title: flags.title,
      author: flags.author,
      slug: flags.slug,
      file: flags.file ? resolve(flags.file) : undefined,
      chunkChars: flags["chunk-chars"] ? Number(flags["chunk-chars"]) : undefined,
      pdftotext: flags.pdftotext,
      force: false,
    });
    console.log(`已建书：${bookDir}`);
    if (imported) printImport(imported);
    else console.log("下一步：运行 import <书目录> --file <原文> 导入原文。");
    return;
  }
  if (what === "episode") {
    const dir = path(target, "账号目录");
    const { dir: episodeDir, data } = await initEpisode(dir, { book: flags.book, slug: flags.slug, title: flags.title, date: flags.date });
    console.log(`已建期：${episodeDir}（${data.book_title} 第 ${data.number} 期）`);
    console.log("下一步：按 references/edit-format.md 把段落和台词写进 edit.json，然后运行 script <期目录>。");
    return;
  }
  throw new CliError(`init 后面要跟 account、book 或 episode：${what ?? "（空）"}`);
}

function printImport(report) {
  console.log(
    `已导入：${report.format}${report.tool ? `（${report.tool}）` : ""}　汉字 ${report.han.toLocaleString("en-US")}　识别出 ${report.chapters} 章　切成 ${report.chunks} 块（每块不超过 ${report.chunk_chars} 字）`,
  );
  const chapters = report.chapterTable.filter((chapter) => chapter.title !== "开篇" || chapter.n === 1);
  chapters.slice(0, 8).forEach((chapter) => console.log(`  ${String(chapter.n).padStart(2)}. ${chapter.title || "（无标题）"}　${chapter.chunks[0]}–${chapter.chunks.at(-1)}`));
  if (chapters.length > 8) console.log(`  …… 共 ${chapters.length} 章，完整章节表见 source/chapters.json`);
  console.log("下一步：逐块精读，每块写一份 notes/<块号>.md（模板在 notes/NOTE-TEMPLATE.md）。");
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [command, target] = positional;
  if (!command || command === "--help" || command === "help" || flags.help) return console.log(HELP);

  switch (command) {
    case "init":
      return initCommand(positional, flags);

    case "import": {
      const dir = path(target, "书目录");
      return printImport(await importBook(dir, { file: flags.file ? resolve(flags.file) : undefined, chunkChars: flags["chunk-chars"] ? Number(flags["chunk-chars"]) : undefined, pdftotext: flags.pdftotext, force: Boolean(flags.force) }));
    }

    case "status":
      return console.log(await accountStatus(path(target, "账号目录")));

    case "done": {
      const dir = path(target, "目录");
      const stage = positional[2];
      if (!stage) throw new CliError("要指定阶段，例如：done book-studio/账号/books/x import");
      const { skipped } = await markDone(dir, stage, { allowMissing: Boolean(flags["allow-missing"]), note: String(flags.note ?? "") });
      console.log(skipped.length ? `已标记完成，但跳过了：${skipped.join("；")}` : `「${stage}」已完成。`);
      return console.log(await accountStatusFor(dir));
    }

    case "reopen": {
      const dir = path(target, "目录");
      const stage = positional[2];
      if (!stage) throw new CliError("要指定阶段，例如：reopen book-studio/账号/books/x breakdown");
      const stale = await reopen(dir, stage);
      console.log(`「${stage}」已改回待办。${stale.length ? `需要重做：${stale.join("、")}` : ""}`);
      return;
    }

    case "verify": {
      const report = await verifyQuotes(path(target, "书目录"));
      for (const item of report.results.filter((result) => result.status !== "ok")) {
        const why = item.status === "missing" ? "原文里找不到" : item.status === "partial" ? `只有部分句子能在原文里找到（${item.partial}）` : `块号标错了，实际在 ${item.actual}`;
        console.log(`[${item.status}] ${item.file}:${item.line}　${why}\n    ${item.text}`);
      }
      console.log(
        `核验 ${report.total} 条引文：一致 ${report.ok}，块号错 ${report.wrongPlace}，部分命中 ${report.partial}，找不到 ${report.missing}。` +
          (report.unmarked ? `\n提示：还有 ${report.unmarked} 处用了「」或“”但没标成 {{q|块号|原文}}。如果是逐字引用，请改成这种写法后再核验。` : ""),
      );
      return process.exitCode = report.missing || report.wrongPlace ? 1 : 0;
    }

    case "count": {
      const text = flags.text ?? (target ? await readFile(resolve(target), "utf8") : undefined);
      if (text === undefined) throw new CliError("count 后面要跟一个文本文件，或者用 --text 给一段话");
      const lines = String(text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      if (lines.length > 1) {
        lines.forEach((line, n) => console.log(`${String(n + 1).padStart(3)}  ${String(speakUnits(line)).padStart(6)} 单位  约 ${String(estimateSeconds(line)).padStart(5)} 秒  ${line}`));
        console.log("");
      }
      return console.log(`字数（不计空白）${countChars(text)}　汉字 ${countHan(text)}　口语单位 ${speakUnits(text)}　约 ${estimateSeconds(text)} 秒`);
    }

    case "script": {
      const dir = path(target, "期目录");
      const { edit, warnings } = await loadEdit(dir);
      const episode = await readJson(join(dir, "episode.json"), {});
      await writeFile(join(dir, "edit.json"), `${JSON.stringify(edit, null, 2)}\n`, "utf8");
      await mkdir(join(dir, "audio"), { recursive: true });
      // 台词快照：记下生成配音时用的是哪一句。之后台词再改，旧配音就会被认出来
      const state = audioState(dir, edit);
      const stale = state.filter((line) => line.stale).map((line) => line.id);
      for (const line of state.filter((item) => item.snapshot === undefined)) {
        await writeFile(join(dir, "audio", `${line.id}.txt`), `${line.text}\n`, "utf8");
      }
      await writeFile(join(dir, "script.md"), renderScript(edit, { title: `${episode.book_title ? `《${episode.book_title}》` : ""}${episode.title ?? ""}`, warnings: [...warnings, ...stale.map((id) => `${id} 的配音是旧台词，需要重配`)] }), "utf8");
      const all = edit.segments.flatMap((segment) => segment.lines);
      const seconds = all.reduce((n, line) => n + estimateSeconds(line.text), 0);
      console.log(`edit.json 没有问题：${edit.segments.length} 段、${all.length} 句、${all.reduce((n, line) => n + countChars(line.text), 0)} 字，预计口播约 ${Math.round(seconds)} 秒。`);
      console.log(`已写入 ${join(dir, "script.md")}，并把编号写回 edit.json。`);
      warnings.forEach((warning) => console.log(`提示：${warning}`));
      if (stale.length) console.log(`注意：这些台词改过，旧配音不能再用，需要重配：${stale.join("、")}`);
      console.log("\n配音清单（配音文件存成 audio/<编号>.mp3 或 .wav）：");
      for (const line of all) console.log(`  ${line.id.padEnd(12)} 约 ${String(estimateSeconds(line.text)).padStart(4)} 秒  ${line.text}`);
      return;
    }

    case "draft-voice": {
      const dir = path(target, "期目录");
      const { voice, made, skipped } = await draftVoice(dir, { voice: flags.voice, rate: flags.rate === undefined ? 0 : Number(flags.rate), force: Boolean(flags.force) });
      console.log(`草稿配音用的是本机语音「${voice.name}」（${voice.culture}），音色机械，只用于试节奏和出样片。`);
      console.log(`新生成 ${made.length} 句${made.length ? `：${made.join("、")}` : ""}${skipped.length ? `；已有配音、未覆盖 ${skipped.length} 句` : ""}。`);
      return;
    }

    case "audio": {
      const dir = path(target, "期目录");
      const { edit } = await loadEdit(dir);
      const state = audioState(dir, edit);
      const missing = state.filter((line) => !line.file);
      const stale = state.filter((line) => line.stale);
      const drafts = state.filter((line) => line.draft);
      let tools;
      try {
        tools = findTools();
      } catch {
        // 没有 ffmpeg 时只报缺和过期，不算时长
      }
      const byId = estimatedDurations(edit);
      let total = 0;
      console.log("台词　　　　　秒　字/秒　文件");
      for (const line of state) {
        let seconds;
        if (line.file && tools) {
          const pcm = run(tools.ffmpeg, ["-v", "error", "-i", line.file, "-vn", "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "2", "-ar", "48000", "-"], { cwd: dir });
          seconds = trimSilence(pcm).seconds;
          total += seconds;
        }
        const cps = seconds ? (countChars(line.text) / seconds).toFixed(1) : "—";
        const mark = !line.file ? "缺配音" : line.stale ? "过期（台词改过）" : line.draft ? "草稿配音（系统语音，发布前要换）" : !tools ? "" : Number(cps) > 6.5 ? "语速偏快" : Number(cps) < 2 ? "偏慢或停顿长" : "";
        console.log(`${line.id.padEnd(14)}${seconds ? seconds.toFixed(2).padStart(6) : "     —"}${String(cps).padStart(7)}　${line.file ?? "—"}${mark ? `　${mark}` : ""}`);
      }
      console.log(`\n共 ${state.length} 句：齐备 ${state.length - missing.length - stale.length}，缺 ${missing.length}，过期 ${stale.length}，草稿 ${drafts.length}${tools ? `；实际配音合计 ${total.toFixed(1)} 秒（不含句间停顿）` : "；没找到 ffmpeg，未测时长"}`);
      return process.exitCode = missing.length || stale.length ? 1 : 0;
    }

    case "compose": {
      const dir = path(target, "期目录");
      const result = await compose({ dir, only: list(flags.segments), outName: flags.out, dryRun: Boolean(flags["dry-run"]), keepWork: Boolean(flags["keep-work"]), preset: flags.preset ?? "fast", allowStale: Boolean(flags["allow-stale"]), onStep: async (message) => console.log(message) });
      if (result.dryRun) {
        console.log(`预演（${result.missingAudio?.length ? `${result.missingAudio.length} 句还没配音，这些按字数估时长` : "时长按现有配音实测"}）：${result.segments.length} 段、${result.lines.length} 句、${result.duration} 秒、${result.frames} 帧。`);
        console.log(`已写出 out/${result.stem}.ass、out/${result.stem}.srt、out/${result.stem}.timeline.json。`);
        result.warnings.forEach((warning) => console.log(`提示：${warning}`));
        console.log(`\n将执行的 ${result.commands.length} 条命令：`);
        result.commands.forEach((args) => console.log(args.join(" ") + "\n"));
        return;
      }
      console.log(`\n成片：${result.file}`);
      console.log(`时长 ${result.duration} 秒　${result.canvas[0]}×${result.canvas[1]}　${result.fps} 帧/秒　${result.frames} 帧`);
      for (const check of result.qc ?? []) console.log(`  [${check.ok ? "x" : " "}] ${check.name}：${check.detail}`);
       result.warnings.forEach((warning) => console.log(`提示：${warning}`));
      if (result.draftAudio) console.log(`注意：这一版有 ${result.draftAudio} 句是草稿配音（系统自带语音），只能用来试节奏，不要直接发布。`);
      if (result.cover) console.log(`封面：${result.cover}`);
      console.log(`外挂字幕：out/${result.stem}.srt　时间轴：out/${result.stem}.timeline.json`);
      if (result.qcFrames?.length) console.log("复看用的抽帧（先看总览图，再逐段看）：\n" + result.qcFrames.map((file) => `  ${file}`).join("\n"));
      return process.exitCode = result.qc?.some((check) => !check.ok) ? 1 : 0;
    }

    case "doctor":
      return doctor();

    default:
      throw new CliError(`不认识的命令：${command}\n\n${HELP}`);
  }
}

async function accountStatusFor(dir) {
  // done 之后给出所在的账号总览；目录不是账号下的三级之一时静默跳过
  let current = dir;
  for (let depth = 0; depth < 3; depth += 1) {
    if (existsSync(join(current, "project.json"))) return accountStatus(current);
    current = join(current, "..");
  }
  return "（这个目录不在账号目录下，跳过总览。）";
}

async function doctor() {
  const rows = [];
  try {
    const tools = findTools();
    const filters = ` ${run(tools.ffmpeg, ["-hide_banner", "-filters"]).toString()} `;
    const hasAss = / ass\s/.test(filters);
    rows.push(["ffmpeg / ffprobe", true, tools.ffmpeg]);
    rows.push(["字幕滤镜（libass）", hasAss, hasAss ? "可以烧录中文字幕和屏幕文字" : "这个 ffmpeg 构建不带 libass，请换带 libass 的版本"]);
  } catch (error) {
    rows.push(["ffmpeg / ffprobe", false, error.message]);
  }
  const fonts = {
    win32: ["C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/simhei.ttf"],
    darwin: ["/System/Library/Fonts/PingFang.ttc", "/System/Library/Fonts/STHeiti Medium.ttc"],
  }[process.platform] ?? [];
  const font = fonts.find((file) => existsSync(file));
  rows.push(["中文字体", Boolean(font), font ?? "没找到常见的中文字体，字幕可能显示成方块；在 edit.json 的 theme.font 里填一个已安装的中文字体名"]);
  try {
    const voices = localVoices();
    rows.push(["离线草稿配音", voices.length > 0, voices.length ? voices.map((voice) => `${voice.name}（${voice.culture}）`).join("、") : "系统没有中文语音；草稿配音不可用，需要 TTS 工具或自己录音"]);
  } catch {
    rows.push(["离线草稿配音", false, "无法查询系统语音"]);
  }
  const candidates = [process.env.PDFTOTEXT, "pdftotext", join(homedir(), ".zcode", "preinstalled-tools", "production", "bin", process.platform === "win32" ? "pdftotext.exe" : "pdftotext")].filter(Boolean);
  const pdftotext = candidates.find((bin) => {
    const probe = spawnSync(bin, ["-v"], { windowsHide: true });
    return !probe.error && probe.status === 0;
  });
  rows.push(["pdftotext（读 PDF）", Boolean(pdftotext), pdftotext ?? "读 PDF 需要 pdftotext（poppler）；txt、md、epub、docx 不需要它"]);
  console.log(`Node ${process.version}　${process.platform}`);
  for (const [name, ok, detail] of rows) console.log(`  [${ok ? "x" : " "}] ${name}：${detail}`);
  console.log("\n这里查不到、要在会话里另外确认的：生图工具（generate_image）、生视频工具（generate_video 等）、配音工具（TTS）。");
}

main().catch((error) => {
  if (error instanceof CliError) {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
    return;
  }
  console.error(error);
  process.exitCode = 1;
});
