// 需要 ffmpeg 的自测：用 ffmpeg 造素材，用系统离线语音（没有就用正弦波）造配音，真的渲一条成片。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { buildNarration, compose, findTools, normalize, run, trimSilence } from "../skills/digital-human-book-studio/scripts/lib/compose.mjs";
import { draftVoice, localVoices } from "../skills/digital-human-book-studio/scripts/lib/draftvoice.mjs";
import { LINE_GAP, buildTimeline, normalizeEdit } from "../skills/digital-human-book-studio/scripts/lib/edit.mjs";
import { speakUnits } from "../skills/digital-human-book-studio/scripts/lib/text.mjs";
import { bookText, cli, ffmpeg, hasFfmpeg, workspace } from "./helpers.mjs";

const noFfmpeg = !hasFfmpeg() && "这台机器没有 ffmpeg";

const EDIT = {
  theme: { tag: "《演示书》第 1 期" },
  cover: { title: "别让第一个数字替你做决定", subtitle: "《演示书》第一章 · 锚定效应", visual: "visuals/portrait.png" },
  segments: [
    { id: "s01", layout: "avatar-split", visual: "visuals/host.mp4", title: "锚定效应", bullets: ["先出现的数字会拉动你的判断", "你自己察觉不到"], lines: ["一个转盘的数字，改变了学生对联合国的捐款。", "转盘数字越大，他们愿意捐的钱就越多。"] },
    { id: "s02", layout: "card", title: "为什么会这样", bullets: ["从锚点出发，调整又总是不足", "事后给自己找一个理由"], lines: ["我们先看到一个数，再从它出发往上调整，可总是调得不够。"] },
    { id: "s03", layout: "quote", title: "理性常是事后解释。", note: "第一章", lines: ["书里提醒我们，理性常常只是事后的解释。"] },
    { id: "s04", layout: "avatar-full", visual: "visuals/host.mp4", offset: 1, title: "记住这一点", lines: ["下次做决定之前，先问问这个数字是从哪里来的。"] },
    { id: "s05", layout: "image", visual: "visuals/scene.png", title: "第一集到这里", lines: ["下一期，我们讲替代效应。"] },
  ],
};

const silence = (seconds) => Buffer.alloc(Math.round(seconds * 48000) * 4);
function tone(seconds, amplitude = 0.5) {
  const samples = Math.round(seconds * 48000);
  const pcm = Buffer.alloc(samples * 4);
  for (let at = 0; at < samples; at += 1) {
    const value = Math.round(Math.sin(at / 20) * amplitude * 32767);
    pcm.writeInt16LE(value, at * 4);
    pcm.writeInt16LE(value, at * 4 + 2);
  }
  return pcm;
}

async function buildSample(dir, edit = EDIT) {
  for (const sub of ["visuals", "audio", "out"]) await mkdir(join(dir, sub), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=540x960:rate=30", "-t", "3", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "visuals/host.mp4"], dir);
  ffmpeg(["-f", "lavfi", "-i", "color=c=0x2a6f97:s=720x1280", "-frames:v", "1", "visuals/scene.png"], dir);
  ffmpeg(["-f", "lavfi", "-i", "color=c=0xc9a227:s=720x1280", "-frames:v", "1", "visuals/portrait.png"], dir);
  await writeFile(join(dir, "episode.json"), JSON.stringify({ kind: "episode", title: "第一期", number: 1, book_title: "演示书", stages: {} }), "utf8");
  await writeFile(join(dir, "edit.json"), JSON.stringify(edit), "utf8");
  await writeFile(join(dir, "script.md"), "# 稿件\n", "utf8");
}

/** 优先用系统离线语音；没有就造「静音 + 正弦波 + 静音」的音频，顺便测首尾静音的裁剪。 */
async function makeAudio(dir, edit = EDIT) {
  if (process.platform === "win32" && localVoices().length) return draftVoice(dir, {});
  const { edit: normalized } = normalizeEdit(edit);
  for (const line of normalized.segments.flatMap((segment) => segment.lines)) {
    const seconds = Math.max(1, speakUnits(line.text) / 4.4);
    ffmpeg(["-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds.toFixed(2)}`, "-af", "adelay=300|300,apad=pad_dur=0.4", "-ar", "48000", "-ac", "2", `audio/${line.id}.wav`], dir);
    await writeFile(join(dir, "audio", `${line.id}.txt`), `${line.text}\n`, "utf8");
  }
  return { voice: { name: "sine", culture: "test" }, made: [], skipped: [] };
}

test("trimSilence 去掉首尾静音；normalize 对齐响度并限制峰值", () => {
  const trimmed = trimSilence(Buffer.concat([silence(0.5), tone(1), silence(0.7)]));
  assert.ok(Math.abs(trimmed.seconds - 1.08) < 0.01, `裁剪后 ${trimmed.seconds} 秒`);
  assert.ok(normalize(tone(1, 0.02)).gainDb > 10, "很轻的音频被放大");
  assert.ok(normalize(tone(1, 0.95)).gainDb < 0, "很响的音频被压低，峰值不超过 -1 dBFS");
  assert.equal(normalize(tone(1, 0.1414)).gainDb, 0, "响度已经合适的保持不变");
  const boosted = normalize(tone(1, 0.02)).pcm;
  let peak = 0;
  for (let at = 0; at < boosted.length; at += 2) peak = Math.max(peak, Math.abs(boosted.readInt16LE(at)));
  assert.ok(peak <= 0.891 * 32768 + 1);
});

test("buildNarration：每句贴在自己的起点上，其余是静音", () => {
  const { edit } = normalizeEdit({ segments: [{ layout: "card", lines: ["第一句话。", "第二句话。"] }] });
  const durations = new Map([["s01-l01", 1], ["s01-l02", 2]]);
  const timeline = buildTimeline(edit, durations);
  const track = buildNarration(timeline, new Map([["s01-l01", tone(1)], ["s01-l02", tone(2)]]));
  assert.equal(track.length, Math.round(timeline.duration * 48000) * 4);
  const at = (seconds) => Math.abs(track.readInt16LE(Math.round(seconds * 48000) * 4));
  assert.equal(at(0.5) > 1000, true, "第一句在响");
  assert.equal(at(1.06), 0, "句间停顿是静音");
  assert.equal(at(2) > 1000, true, "第二句在响");
  assert.equal(at(3.2), 0, "段尾停顿是静音");
});

test("compose --dry-run：没配音也能排出时间轴和命令", { skip: noFfmpeg }, async () => {
  const { dir, clean } = await workspace();
  try {
    await buildSample(dir);
    await assert.rejects(compose({ dir }), /还没有配音/);
    const dry = await compose({ dir, dryRun: true });
    assert.equal(dry.estimated, true);
    assert.equal(dry.missingAudio.length, 6);
    assert.equal(dry.segments.length, 5);
    assert.equal(dry.frames, dry.segments.reduce((n, segment) => n + segment.frames, 0));
    assert.equal(dry.commands.length, 6);
    const stem = basename(dir);
    for (const extension of ["ass", "srt", "timeline.json"]) assert.ok(existsSync(join(dir, "out", `${stem}.${extension}`)), extension);
    assert.equal(existsSync(join(dir, "out", `${stem}.mp4`)), false, "预演不渲染");
    assert.match(await readFile(join(dir, "out", `${stem}.ass`), "utf8"), /,Sub,,0,0,0,,一个转盘的数字，改变了学生对联合\\N国的捐款。/);
    assert.match(await readFile(join(dir, "out", `${stem}.ass`), "utf8"), /Style: Tag,[^,]+,36,&H0042C5F5,&H000000FF,&H402D1B0F,/);
    assert.ok(dry.commands[1].join(" ").includes("-stream_loop "), "第一段比素材长，命令里应出现循环");
    assert.ok(dry.commands[4].join(" ").includes("trim=start=1:"), "第四段从素材的第 1 秒开始用");
    const preview = await compose({ dir, dryRun: true, only: ["s02"] });
    assert.equal(preview.segments.length, 1);
    assert.equal(preview.stem, `${stem}-preview`);
  } finally {
    await clean();
  }
});

test("compose：真实渲染一期，技术检查全部通过", { skip: noFfmpeg }, async () => {
  const { dir, clean } = await workspace();
  try {
    await buildSample(dir);
    const voice = await makeAudio(dir);
    const stem = basename(dir);
    const result = await compose({ dir, preset: "veryfast" });
    assert.equal(result.estimated, false);
    assert.deepEqual(result.qc.map((check) => check.name), ["分辨率", "帧数", "音画对齐", "音轨"]);
    assert.deepEqual(result.qc.filter((check) => !check.ok), []);
    for (const file of [`out/${stem}.mp4`, `out/${stem}.srt`, `out/${stem}.timeline.json`, "out/cover.jpg", `out/qc/${stem}-sheet.jpg`, ...["s01", "s02", "s03", "s04", "s05"].map((id) => `out/qc/${stem}-${id}.jpg`)]) {
      assert.ok(existsSync(join(dir, file)), `缺 ${file}`);
    }
    assert.equal(existsSync(join(dir, "out", ".work")), false, "中间文件已清理");
    assert.ok(result.warnings.some((warning) => warning.includes("循环了")), "素材比段落短时应有循环提示");
    assert.equal(result.lines.length, 6);
    assert.equal(result.draftAudio, voice.voice.name === "sine" ? 0 : 6);

    // 成片实测：帧数、时长和音轨
    const tools = findTools();
    const info = JSON.parse(run(tools.ffprobe, ["-v", "error", "-count_frames", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,nb_read_frames", "-of", "json", join(dir, "out", `${stem}.mp4`)]));
    const video = info.streams.find((stream) => stream.codec_type === "video");
    assert.equal(`${video.width}x${video.height}`, "1080x1920");
    assert.equal(Number(video.nb_read_frames), result.frames);
    assert.ok(Math.abs(Number(info.format.duration) - result.duration) < 0.1);
    assert.equal(info.streams.some((stream) => stream.codec_type === "audio" && stream.codec_name === "aac"), true);

    // 语速校准：实测的每秒字数应落在估算模型附近
    const charsPerSecond = result.lines.reduce((n, line) => n + line.chars, 0) / result.lines.reduce((n, line) => n + line.seconds, 0);
    console.log(`  [信息] 配音来源 ${voice.voice.name}；实测语速 ${charsPerSecond.toFixed(2)} 字/秒；估算模型 ${4.4} 口语单位/秒`);
    const ratio = result.lines.reduce((n, line) => n + speakUnits(line.text) / 4.4, 0) / result.duration;
    console.log(`  [信息] 估算总时长 ÷ 实际总时长 = ${ratio.toFixed(2)}`);
    assert.ok(charsPerSecond > 2 && charsPerSecond < 8, `实测语速 ${charsPerSecond.toFixed(2)} 字/秒，不在合理范围`);

    // 只渲一段、换文件名
    const preview = await compose({ dir, only: ["s02"], outName: "preview.mp4", preset: "veryfast", makeCover: false });
    assert.ok(existsSync(join(dir, "out", "preview.mp4")));
    assert.equal(preview.segments.length, 1);
    assert.ok(!existsSync(join(dir, "out", ".work")));

    // 台词改了之后，旧配音被认出来
    const changed = JSON.parse(await readFile(join(dir, "edit.json"), "utf8"));
    changed.segments[1].lines[0] = "改过的台词，和原来的配音对不上了。";
    await writeFile(join(dir, "edit.json"), JSON.stringify(changed), "utf8");
    await assert.rejects(compose({ dir }), /s02-l01。重新配音/);
    assert.match(cli(["audio", dir]).out, /s02-l01\s+[\d.]+\s+[\d.]+\s+audio\/s02-l01\.wav　过期（台词改过）/);
    assert.equal(cli(["compose", dir]).code, 1);
  } finally {
    await clean();
  }
});

test("命令行端到端：建号、导书、建期、稿件、草稿配音、合成、状态", { skip: noFfmpeg }, async () => {
  const { dir, clean } = await workspace();
  try {
    const voices = process.platform === "win32" ? localVoices() : [];
    const account = join(dir, "book-studio", "demo");
    const created = cli(["init", "account", account, "--name", "演示号"]);
    assert.equal(created.code, 0, created.err);
    const file = join(dir, "demo.txt");
    await writeFile(file, bookText(), "utf8");
    const book = cli(["init", "book", account, "--title", "演示书", "--slug", "demo-book", "--file", file]);
    assert.equal(book.code, 0, book.err);
    assert.match(book.out, /已导入：txt　汉字 [\d,]+　识别出 5 章　切成 5 块/);
    const episode = cli(["init", "episode", account, "--book", "demo-book", "--slug", "ep1"]);
    assert.equal(episode.code, 0, episode.err);
    const names = await readdir(join(account, "episodes"));
    assert.equal(names.length, 1);
    assert.match(names[0], /^\d{4}-\d{2}-\d{2}-ep1$/);
    const episodeDir = join(account, "episodes", names[0]);

    await writeFile(join(episodeDir, "edit.json"), JSON.stringify({ cover: { title: "演示封面标题" }, segments: [
      { layout: "card", title: "第一点", lines: ["这是第一句话，用来演示整条流程。", "这是第二句话，稍微长一点点。"] },
      { layout: "quote", title: "一句话记住这本书。", lines: ["记住这一句就够了。"] },
    ] }), "utf8");
    const scripted = cli(["script", episodeDir]);
    assert.equal(scripted.code, 0, scripted.err);
    assert.match(scripted.out, /edit.json 没有问题：2 段、3 句/);
    assert.match(await readFile(join(episodeDir, "audio", "s01-l01.txt"), "utf8"), /^这是第一句话/);
    const missing = cli(["compose", episodeDir]);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /还没有配音（放在 audio\/<台词编号>\.mp3 或 \.wav）：s01-l01、s01-l02、s02-l01。/);

    if (voices.length) {
      const draft = cli(["draft-voice", episodeDir]);
      assert.equal(draft.code, 0, draft.err);
      assert.match(draft.out, /Microsoft Huihui Desktop（zh-CN）|（zh-/);
      assert.equal(cli(["audio", episodeDir]).code, 0);
      const composed = cli(["compose", episodeDir, "--preset", "veryfast"]);
      assert.equal(composed.code, 0, JSON.stringify({ err: composed.err, out: composed.out.slice(0, 600) }));
      assert.match(composed.out, /\[x\] 音画对齐/);
      assert.match(composed.out, /注意：这一版有 3 句是草稿配音/);
      assert.match(composed.out, /封面：.+out\\cover\.jpg/);
      for (const stage of ["script", "audio", "visuals", "compose"]) assert.equal(cli(["done", episodeDir, stage]).code, 0, stage);
      const status = cli(["status", account]);
      assert.match(status.out, /\[x\] 合成 compose\s+20\d\d-\d\d-\d\d \d\d:\d\d/);
      assert.match(status.out, /\[~\] 发布包 publish\s+1\/2\s+缺 caption\.md/);
      assert.match(status.out, /其中 3 句是草稿配音/);
    } else {
      console.log("  [信息] 这台机器没有离线中文语音，端到端测试只做到稿件");
      assert.match(cli(["draft-voice", episodeDir]).err, /没有离线的中文语音/);
    }
    assert.match(cli(["doctor"]).out, /\[x\] 字幕滤镜（libass）/);
  } finally {
    await clean();
  }
});
