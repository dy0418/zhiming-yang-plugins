// 草稿配音：用系统自带的离线语音把每句台词念出来，不花钱、不用密钥。
// 只用来试节奏和出样片；音色机械，正式发布前要换成选定的配音（TTS 工具或真人录音）。
// Windows 用自带的 SAPI（如有中文语音，例如 Microsoft Huihui），macOS 用 say。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { audioState, loadEdit, readDrafts } from "./edit.mjs";
import { CliError } from "./errors.mjs";

const SAY_PS1 = `param([string]$In, [string]$Out, [string]$Voice, [int]$Rate)
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
if ($Voice) { $synth.SelectVoice($Voice) }
$synth.Rate = $Rate
$text = [IO.File]::ReadAllText($In, [Text.Encoding]::UTF8)
$synth.SetOutputToWaveFile($Out)
$synth.Speak($text)
$synth.Dispose()
`;

function powershell(args) {
  return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", ...args], { windowsHide: true, encoding: "utf8", timeout: 120_000 });
}

/** 本机可用的离线中文语音。 */
export function localVoices(platform = process.platform) {
  if (platform === "win32") {
    const run = powershell([
      "-Command",
      "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name + '|' + $_.VoiceInfo.Culture }",
    ]);
    if (run.status !== 0) return [];
    return run.stdout
      .split(/\r?\n/)
      .map((line) => line.trim().split("|"))
      .filter((parts) => parts.length === 2 && parts[1].toLowerCase().startsWith("zh"))
      .map(([name, culture]) => ({ name, culture }));
  }
  if (platform === "darwin") {
    const run = spawnSync("say", ["-v", "?"], { encoding: "utf8" });
    if (run.status !== 0) return [];
    return run.stdout
      .split(/\r?\n/)
      .map((line) => /^(\S+)\s+([a-z]{2}_[A-Za-z]+)\s/.exec(line))
      .filter((match) => match && match[2].toLowerCase().startsWith("zh"))
      .map((match) => ({ name: match[1], culture: match[2] }));
  }
  return [];
}

async function synthesize({ platform, voice, rate, text, out }) {
  const script = join(tmpdir(), "book-studio-say.ps1");
  if (platform === "win32") {
    await writeFile(script, SAY_PS1, "utf8");
    const input = `${out}.txt`;
    await writeFile(input, text, "utf8");
    const run = powershell(["-ExecutionPolicy", "Bypass", "-File", script, "-In", input, "-Out", out, "-Voice", voice, "-Rate", String(rate)]);
    await rm(input, { force: true });
    if (run.status !== 0) throw new CliError(`系统语音合成失败：${(run.stderr || "").trim().slice(0, 300)}`);
    return;
  }
  if (platform === "darwin") {
    // say 的语速单位是词/分，只在用户调了语速时才传
    const speed = rate ? ["-r", String(190 + rate * 15)] : [];
    const run = spawnSync("say", ["-v", voice, ...speed, "--data-format=LEI16@22050", "-o", out, "-f", "-"], { input: text, encoding: "utf8" });
    if (run.status !== 0) throw new CliError(`say 合成失败：${(run.stderr || "").trim().slice(0, 300)}`);
    return;
  }
  throw new CliError("这台机器的操作系统没有内置的离线中文语音可用作草稿配音");
}

/** 给还没有配音的台词生成草稿。已有的配音不覆盖（除非 force），每句同时留下台词快照。 */
export async function draftVoice(dir, { voice, rate = 0, force = false, platform = process.platform } = {}) {
  if (!Number.isInteger(rate) || rate < -10 || rate > 10) throw new CliError(`--rate 是 -10 到 10 的整数：${rate}`);
  const { edit } = await loadEdit(dir);
  const voices = localVoices(platform);
  if (!voices.length) throw new CliError("这台机器没有离线的中文语音。请用 TTS 工具配音，或自己录音后放进 audio/ 目录");
  const chosen = voice ? voices.find((item) => item.name === voice) : voices[0];
  if (!chosen) throw new CliError(`本机没有这个语音：${voice}。可用的有：${voices.map((item) => item.name).join("、")}`);

  await mkdir(join(dir, "audio"), { recursive: true });
  const made = [];
  const skipped = [];
  for (const line of audioState(dir, edit)) {
    const target = join(dir, "audio", `${line.id}.wav`);
    const snapshot = join(dir, "audio", `${line.id}.txt`);
    const exists = existsSync(target);
    if (exists && !force) {
      skipped.push(line.id);
      continue;
    }
    await synthesize({ platform, voice: chosen.name, rate, text: line.text, out: target });
    await writeFile(snapshot, `${line.text}\n`, "utf8");
    made.push(line.id);
  }
  // 登记哪些是草稿：记下文件大小和修改时间，被正式配音覆盖之后就不再提醒
  const lines = {};
  for (const line of audioState(dir, edit)) lines[line.id] = readDrafts(dir)[line.id];
  for (const id of made) {
    const info = await stat(join(dir, "audio", `${id}.wav`));
    lines[id] = { file: `audio/${id}.wav`, size: info.size, mtime: info.mtimeMs };
  }
  await writeFile(join(dir, "audio", "drafts.json"), `${JSON.stringify({ note: "draft-voice 生成的系统语音，发布前要换成正式配音", lines }, null, 2)}\n`, "utf8");
  return { voice: chosen, made, skipped };
}
