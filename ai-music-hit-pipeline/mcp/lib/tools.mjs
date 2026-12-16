// 工具层：参数校验 → 服务商 → 登记进项目的 takes/。每次调用最多生成 1 首，费用提醒写在工具说明里。
// 请求体可以来自 prompt-build 生成的 prompts.json（plan），也可以直接传参；两种都过同一套校验。
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hasFfmpeg, loudnessNotes, probeAudio } from "../../skills/ai-music-hit-pipeline/scripts/lib/audio.mjs";
import { dominantHook, normalizeSections } from "../../skills/ai-music-hit-pipeline/scripts/lib/cuts.mjs";
import { stripAnnotations } from "../../skills/ai-music-hit-pipeline/scripts/lib/lyrics.mjs";
import { registerTake, saveTake } from "../../skills/ai-music-hit-pipeline/scripts/lib/state.mjs";
import { Cancelled, ToolError } from "./errors.mjs";
import { atomicJson, pathExists, readJsonIfPresent, removeQuietly, resolveInWorkspace, writeTempFile } from "./fsx.mjs";
import { ELEVENLABS_MODELS } from "./providers/elevenlabs.mjs";
import { GOOGLE_MODELS } from "./providers/google.mjs";
import { MUREKA_DURATION, MUREKA_LYRICS_MAX, MUREKA_MODELS, MUREKA_PROMPT_MAX } from "./providers/mureka.mjs";
import { audioExtension } from "./providers/shared.mjs";
import { serverText } from "./text.mjs";

const DEFAULT_TAKE_DIR = "ai-music/_takes";
const MAX_POLL_SECONDS = 240;
const DEFAULT_POLL_SECONDS = 90;
/** 两次查询任务状态之间等多久。默认 5 秒；自测用环境变量调短。 */
export const DEFAULT_POLL_INTERVAL_MS = 5000;
// ElevenLabs 每段（块）的硬限制
const SECTION_MS = [3000, 120000];
const SECTION_LINES = 30;
const LINE_CHARS = 200;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const clipInt = (value, min, max) => Math.min(max, Math.max(min, Math.round(Number(value) || 0)));
const strings = (value, label) => {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new ToolError(`ElevenLabs：${label} 应该是字符串数组（可以写成 []）。`);
  return value;
};

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    // 进来时已经被取消：abort 事件不会再触发一次，要在这里直接退出，否则会白等一个间隔
    if (signal?.aborted) return reject(new Cancelled());
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Cancelled());
      },
      { once: true },
    );
  });
}

// ── 请求体校验：把接口会打回的写法在本地拦住 ──

function validateMureka(body, instrumental) {
  if (!isObject(body)) throw new ToolError("Mureka 的请求体不是对象。");
  const out = { ...body };
  const notes = [];
  if (!MUREKA_MODELS.includes(out.model)) throw new ToolError(`Mureka 的 model 只能是 ${MUREKA_MODELS.join("、")}，收到「${serverText(out.model, 40) || "空"}」。`);
  if (out.n !== undefined && out.n !== 1) notes.push("请求体里的 n 已改成 1：这个工具每次只生成 1 首。");
  out.n = 1;
  if (!instrumental) {
    if (typeof out.lyrics !== "string" || !out.lyrics.trim()) throw new ToolError("Mureka 成曲必须给歌词（lyrics）。纯音乐请把 instrumental 设为 true。");
    if (out.lyrics.length > MUREKA_LYRICS_MAX) throw new ToolError(`歌词 ${out.lyrics.length} 字符，超过 Mureka 上限 ${MUREKA_LYRICS_MAX}：先用 lyric-check 精简。`);
  } else if (out.lyrics !== undefined) {
    delete out.lyrics;
    notes.push("纯音乐不带歌词，已去掉 lyrics。");
  }
  if (out.prompt !== undefined && typeof out.prompt !== "string") throw new ToolError("Mureka：prompt 应该是字符串。");
  if ((out.prompt?.length ?? 0) > MUREKA_PROMPT_MAX) throw new ToolError(`风格提示词 ${out.prompt.length} 字符，超过 Mureka 上限 ${MUREKA_PROMPT_MAX}。`);
  if (instrumental && !out.prompt?.trim()) throw new ToolError("Mureka 纯音乐需要风格提示词（prompt）。");
  if (out.gender !== undefined && !["female", "male"].includes(out.gender)) throw new ToolError("Mureka：gender 只能是 female 或 male，不指定就不传。");
  if (out.duration !== undefined) {
    const ok = out.model === "mureka-9.5" && Number.isInteger(out.duration) && out.duration >= MUREKA_DURATION[0] && out.duration <= MUREKA_DURATION[1];
    if (!ok) {
      delete out.duration;
      notes.push(`没有发送 duration：只有 mureka-9.5 支持，且要是 ${MUREKA_DURATION[0]}–${MUREKA_DURATION[1]} 的整数秒，否则接口返回 400。`);
    }
  }
  // 这个工具没有实现的高级参数不转发，免得带着密钥发出一个意料之外的请求
  for (const key of ["reference_id", "vocal_id", "melody_id", "instrumental_id", "stream", "lyrics_optimizer", "is_instrumental"]) {
    if (key in out) {
      delete out[key];
      notes.push(`没有发送 ${key}：这个工具不支持该参数。`);
    }
  }
  return { body: out, notes };
}

function validateGoogle(body) {
  if (!isObject(body)) throw new ToolError("Google Lyria 的请求体不是对象。");
  if (!GOOGLE_MODELS.includes(body.model)) throw new ToolError(`Google 的 model 只能是 ${GOOGLE_MODELS.join("、")}，收到「${serverText(body.model, 40) || "空"}」。`);
  if (typeof body.input !== "string" || !body.input.trim()) throw new ToolError("Google Lyria 需要输入（input）：一段说明，或说明加带段落标签的歌词。");
  const out = { model: body.model, input: body.input };
  if (body.response_format?.type === "audio") out.response_format = { type: "audio" };
  return { body: out, notes: [] };
}

function checkLines(lines, where) {
  if (!Array.isArray(lines)) throw new ToolError(`ElevenLabs：${where} 的歌词应该是字符串数组 lines。`);
  if (lines.length > SECTION_LINES) throw new ToolError(`ElevenLabs：${where} 有 ${lines.length} 行，超过每段 ${SECTION_LINES} 行的上限。`);
  const long = lines.find((line) => typeof line !== "string" || line.length > LINE_CHARS);
  if (long !== undefined) throw new ToolError(`ElevenLabs：${where} 有一行超过 ${LINE_CHARS} 字符或不是字符串：${serverText(long, 40)}`);
}

function checkDuration(value, where) {
  if (!Number.isInteger(value) || value < SECTION_MS[0] || value > SECTION_MS[1]) {
    throw new ToolError(`ElevenLabs：${where} 的 duration_ms 要是 ${SECTION_MS[0]}–${SECTION_MS[1]} 的整数（毫秒），收到 ${serverText(value, 20)}。`);
  }
}

function validateElevenLabs(body) {
  if (!isObject(body)) throw new ToolError("ElevenLabs 的请求体不是对象。");
  if (!ELEVENLABS_MODELS.includes(body.model_id)) throw new ToolError(`ElevenLabs 的 model_id 只能是 ${ELEVENLABS_MODELS.join("、")}，收到「${serverText(body.model_id, 40) || "空"}」。`);
  const out = { model_id: body.model_id };
  const notes = [];
  const plan = body.composition_plan;
  const hasPlan = plan !== undefined && plan !== null;
  const hasPrompt = typeof body.prompt === "string" && body.prompt.trim();
  if (hasPlan && hasPrompt) throw new ToolError("ElevenLabs：prompt 和 composition_plan 只能给一个。");
  if (!hasPlan && !hasPrompt) throw new ToolError("ElevenLabs：要么给 prompt（模型自己写词），要么给 composition_plan（自带歌词）。");
  if (hasPlan) {
    if (!isObject(plan)) throw new ToolError("ElevenLabs：composition_plan 应该是对象。");
    if (out.model_id === "music_v1") {
      if (plan.chunks && !plan.sections) throw new ToolError("ElevenLabs：music_v1 要用 composition_plan.sections（带 lines 的段落），不是 chunks。");
      if (!Array.isArray(plan.sections) || !plan.sections.length) throw new ToolError("ElevenLabs：music_v1 需要至少一个 section。");
      out.composition_plan = {
        positive_global_styles: strings(plan.positive_global_styles ?? [], "positive_global_styles"),
        negative_global_styles: strings(plan.negative_global_styles ?? [], "negative_global_styles"),
        sections: plan.sections.map((section, index) => {
          const where = `第 ${index + 1} 段`;
          if (!isObject(section)) throw new ToolError(`ElevenLabs：${where}不是对象。`);
          if (typeof section.section_name !== "string" || !section.section_name.trim() || section.section_name.length > 100) {
            throw new ToolError(`ElevenLabs：${where}的 section_name 要是 1–100 个字符。`);
          }
          checkDuration(section.duration_ms, where);
          checkLines(section.lines ?? [], where);
          return {
            section_name: section.section_name,
            positive_local_styles: strings(section.positive_local_styles ?? [], `${where}的 positive_local_styles`),
            negative_local_styles: strings(section.negative_local_styles ?? [], `${where}的 negative_local_styles`),
            duration_ms: section.duration_ms,
            lines: section.lines ?? [],
          };
        }),
      };
    } else {
      if (plan.sections && !plan.chunks) throw new ToolError("ElevenLabs：music_v2 / music_v2_5 要用 composition_plan.chunks（text + duration_ms），不是 sections。");
      if (!Array.isArray(plan.chunks) || !plan.chunks.length) throw new ToolError("ElevenLabs：music_v2 / music_v2_5 需要至少一个 chunk。");
      out.composition_plan = {
        chunks: plan.chunks.map((chunk, index) => {
          const where = `第 ${index + 1} 块`;
          if (!isObject(chunk) || typeof chunk.text !== "string" || !chunk.text.trim()) throw new ToolError(`ElevenLabs：${where}需要文字 text（段落名 + 歌词行）。`);
          checkLines(chunk.text.split("\n").filter((line) => line.trim() !== ""), where);
          checkDuration(chunk.duration_ms, where);
          return {
            text: chunk.text,
            duration_ms: chunk.duration_ms,
            positive_styles: strings(chunk.positive_styles ?? [], `${where}的 positive_styles`),
            negative_styles: strings(chunk.negative_styles ?? [], `${where}的 negative_styles`),
            ...(chunk.context_adherence ? { context_adherence: String(chunk.context_adherence) } : {}),
          };
        }),
      };
    }
  } else {
    out.prompt = body.prompt;
    if (body.force_instrumental !== undefined) out.force_instrumental = Boolean(body.force_instrumental);
    if (body.music_length_ms !== undefined) {
      const length = Number(body.music_length_ms);
      if (!(length >= 3000 && length <= 600000)) throw new ToolError("ElevenLabs：music_length_ms 要在 3000–600000（3 秒到 10 分钟）之间。");
      out.music_length_ms = Math.round(length);
    }
  }
  return { body: out, notes };
}

const VALIDATORS = { mureka: validateMureka, google: validateGoogle, elevenlabs: validateElevenLabs };

/** 直接传参时拼出请求体；模型没指定就用配置里的默认模型。 */
function bodyFromArgs(args, provider) {
  const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : provider.defaultModel;
  if (provider.id === "mureka") {
    return {
      model,
      ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
      // 行尾的「#韵脚」是技能内部的记法，发给服务商之前去掉
      ...(args.lyrics !== undefined ? { lyrics: stripAnnotations(args.lyrics) } : {}),
      ...(args.gender ? { gender: args.gender } : {}),
      ...(args.duration_seconds ? { duration: Math.round(args.duration_seconds) } : {}),
    };
  }
  if (provider.id === "google") {
    const input = [args.prompt, args.lyrics]
      .filter((part) => typeof part === "string" && part.trim())
      .map((part) => (part === args.lyrics ? stripAnnotations(part) : part))
      .join("\n\n");
    return { model, input, ...(args.format === "wav" ? { response_format: { type: "audio" } } : {}) };
  }
  // prompt 照样带上：和 composition_plan 同时出现时由校验去报错
  if (args.composition_plan !== undefined && args.composition_plan !== null) {
    return { model_id: model, composition_plan: args.composition_plan, ...(args.prompt !== undefined ? { prompt: args.prompt } : {}) };
  }
  return {
    model_id: model,
    ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
    ...(args.instrumental ? { force_instrumental: true } : {}),
    ...(args.duration_seconds ? { music_length_ms: Math.round(args.duration_seconds * 1000) } : {}),
  };
}

/** 读取 prompt-build 生成的 prompts.json，取出这家服务商的请求体，并记下它所在的项目目录。 */
async function loadPlan(planPath, provider, workspace) {
  const absolute = await resolveInWorkspace(planPath, "plan", workspace);
  let raw;
  try {
    raw = await readFile(absolute, "utf8");
  } catch {
    throw new ToolError(`plan 读不到：${planPath}`);
  }
  let plan;
  try {
    plan = JSON.parse(raw);
  } catch {
    throw new ToolError("plan 文件不是合法的 JSON。请用 music.mjs prompt-build 重新生成。");
  }
  const entry = plan?.providers?.[provider.id];
  if (!isObject(entry) || !isObject(entry.body)) throw new ToolError(`plan 文件里没有 ${provider.id} 的请求体。请用 music.mjs prompt-build 生成。`);
  const instrumental = Boolean(plan.instrumental) || String(entry.endpoint ?? "").includes("/instrumental/");
  return { body: entry.body, instrumental, cost: serverText(entry.cost, 200), region: serverText(entry.region, 8), dir: dirname(absolute) };
}

/** Lyria 的文字块里可能是歌词，也可能是描述歌曲结构的 JSON；是后者就转成带时间戳的段落。格式没有核实，尽力解析。 */
function parseStructure(text) {
  const candidates = [text, ...[...String(text ?? "").matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1])];
  const startKey = ["start_ms", "start", "start_time_ms", "startTimeMs", "start_time", "begin"];
  const endKey = ["end_ms", "end", "end_time_ms", "endTimeMs", "end_time", "stop"];
  const nameKey = ["section_type", "section_name", "section", "name", "type", "label"];
  const arrays = [];
  const walk = (value, depth) => {
    if (depth > 4 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) arrays.push(value);
    for (const item of Object.values(value)) walk(item, depth + 1);
  };
  for (const candidate of candidates) {
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    walk(parsed, 0);
    for (const array of arrays) {
      const sections = array
        .filter((item) => isObject(item) && startKey.some((key) => item[key] !== undefined) && endKey.some((key) => item[key] !== undefined))
        .map((item) => ({
          section_type: String(nameKey.map((key) => item[key]).find((value) => typeof value === "string") ?? "section").toLowerCase(),
          start: Number(item[startKey.find((key) => item[key] !== undefined)]),
          end: Number(item[endKey.find((key) => item[key] !== undefined)]),
          lines: Array.isArray(item.lines) ? item.lines : [],
        }));
      if (sections.length) return normalizeSections(sections);
    }
  }
  return [];
}

export function createTools({ providers, workspace, dataDir, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS }) {
  const tasksPath = join(dataDir, "tasks.json");

  async function rememberTask(taskId, info) {
    const all = (await readJsonIfPresent(tasksPath)) ?? {};
    all[taskId] = { ...info, submitted_at: new Date().toISOString() };
    // 只留最近 200 条，免得登记文件无限长
    const keys = Object.keys(all);
    for (const key of keys.slice(0, Math.max(0, keys.length - 200))) delete all[key];
    await atomicJson(tasksPath, all);
  }

  const takeDir = (value) => resolveInWorkspace(typeof value === "string" && value.trim() ? value : DEFAULT_TAKE_DIR, "project_dir", workspace);

  /** 有 ffmpeg 就量一下真实时长；没有也不耽误登记。 */
  async function measure(file) {
    if (!hasFfmpeg()) return null;
    try {
      const probe = await probeAudio(file);
      return { durationMs: probe.durationMs, sampleRate: probe.sampleRate, loudness: { lufs: probe.lufs, true_peak_db: probe.truePeakDb } };
    } catch (error) {
      if (error?.name === "CliError") return null;
      throw error;
    }
  }

  /** 音频写进项目的 takes/，旁边登记来源、模型、时长和歌词时间戳。 */
  // 不能叫 saveTake：那会和从状态库导入的同名函数撞在一起，函数声明会遮蔽导入
  async function storeTake(dir, { bytes, extension, provider, model, durationMs, lyricsSections, prompt, taskId, note, extra }) {
    const temp = await writeTempFile(bytes, extension);
    try {
      const sections = normalizeSections(lyricsSections ?? []);
      let record;
      try {
        record = await registerTake(dir, {
          file: temp,
          provider: provider.id,
          model,
          durationMs,
          lyricsSections: sections,
          hookText: dominantHook(sections) || null,
          prompt: typeof prompt === "string" ? serverText(prompt, 2000) : null,
          taskId,
          note,
          extra,
        });
      } catch (error) {
        if (error?.name === "CliError") throw new ToolError(error.message);
        throw error;
      }
      const file = join(dir, "takes", record.file);
      const measured = await measure(file);
      if (measured) {
        // 时长以服务商报的为准；它没报时才用 ffprobe 量的补上
        const fill = !record.duration_ms && measured.durationMs ? { duration_ms: measured.durationMs } : {};
        record.duration_ms = fill.duration_ms ?? record.duration_ms;
        await saveTake(dir, record.id, { ...fill, sample_rate: measured.sampleRate, loudness: measured.loudness });
      }
      return { record, file, measured };
    } finally {
      await removeQuietly(temp);
    }
  }

  const result = (value) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

  function takeSummary(saved, extra) {
    return {
      take_id: saved.record.id,
      file: saved.file,
      take_json: join(dirname(saved.file), `${saved.record.id}.json`),
      duration_ms: saved.record.duration_ms,
      sample_rate: saved.record.sample_rate ?? null,
      ...(saved.measured?.loudness ? { loudness: saved.measured.loudness } : {}),
      ...extra,
    };
  }

  /** 轮询异步任务，最多等 seconds 秒。返回 { task, waitedMs, timedOut }。 */
  async function waitTask(provider, { taskId, instrumental, seconds, signal }) {
    const started = Date.now();
    for (;;) {
      const task = await provider.query({ taskId, instrumental, signal });
      if (task.status === "succeeded") return { task, waitedMs: Date.now() - started, timedOut: false };
      if (task.status === "failed") {
        throw new ToolError(`Mureka 任务没有成功（状态 ${serverText(task.rawStatus, 24)}）：${task.failedReason || "服务商没有给出原因"}。`);
      }
      if (Date.now() - started >= seconds * 1000) return { task, waitedMs: Date.now() - started, timedOut: true };
      await sleep(pollIntervalMs, signal);
    }
  }

  async function finishMureka({ provider, task, instrumental, dir, choiceIndex, prompt, notes, signal }) {
    const choice = task.choices[choiceIndex];
    if (!choice?.url) throw new ToolError("任务成功了，但结果里没有可下载的音频地址。稍后用 get_music_task 再查一次。");
    const audio = await provider.download({ url: choice.url, signal });
    const extension = audioExtension({ bytes: audio.bytes, contentType: audio.contentType }) ?? ".mp3";
    const saved = await storeTake(dir, {
      bytes: audio.bytes,
      extension,
      provider,
      model: task.model,
      durationMs: choice.durationMs,
      lyricsSections: choice.lyricsSections,
      prompt,
      taskId: task.id,
      note: `Mureka 任务 ${task.id} 的第 ${choiceIndex + 1} 条结果`,
      extra: { choice_id: choice.id, region: provider.region },
    });
    const sections = saved.record.lyrics_sections;
    return {
      provider: provider.id,
      model: task.model,
      status: "completed",
      task_id: task.id,
      ...takeSummary(saved, {
        lyrics_sections: sections.length,
        hook_text: saved.record.hook_text,
        lyrics_preview: sections.flatMap((section) => section.lines.map((line) => line.text)).slice(0, 8),
        cost_note: provider.pricing,
        ai_label: provider.watermark,
        notes: [...notes, "Mureka 在音频末尾加了音频水印：完整版发布时不要剪掉；发短视频切片时在平台上声明 AI 生成。", "下一步：请用户试听，写 review.md；再用 music.mjs cut-plan 出切片方案。"],
      }),
    };
  }

  async function generateMusic(args, signal) {
    const provider = providers.get(args.provider ?? providers.defaultId());
    if (!provider.configured()) throw new ToolError(`没有配置 ${provider.label} 的 API Key。在插件的设置里填写后重试，或换一家（music_providers 查看哪家已配置）。`);
    // 给了 plan 没给 project_dir：生成结果就存进 plan 所在的项目
    let plan = null;
    if (args.plan !== undefined && args.plan !== null) {
      if (typeof args.plan !== "string" || !args.plan.trim()) throw new ToolError("plan 应该是 prompts.json 的路径。");
      plan = await loadPlan(args.plan, provider, workspace);
    }
    const dir = await takeDir(args.project_dir ?? plan?.dir);
    const body = plan ? plan.body : bodyFromArgs(args, provider);
    const instrumental = Boolean(args.instrumental) || Boolean(plan?.instrumental);
    let prompt = typeof body.prompt === "string" ? body.prompt : typeof body.input === "string" ? body.input : null;
    let cost = plan?.cost ?? null;
    const { body: checked, notes } = VALIDATORS[provider.id](body, instrumental);
    if (provider.id === "google" && instrumental) notes.push("Google 没有纯音乐开关：靠输入里写明「纯音乐、没有人声」。");
    if (provider.id === "elevenlabs" && instrumental && !checked.force_instrumental) notes.push("ElevenLabs：自带歌词（composition_plan）时没有纯音乐开关。");
    if (!prompt && typeof checked.prompt === "string") prompt = checked.prompt;
    if (!cost) cost = provider.pricing;

    if (!provider.async) {
      const output = await provider.generate({ body: checked, signal });
      let sections = [];
      let lyricsText = null;
      if (provider.id === "google") {
        lyricsText = output.lyricsText || null;
        sections = parseStructure(lyricsText);
        if (lyricsText && !sections.length) notes.push("Lyria 返回的文字里没有可识别的段落时间戳：生成不了歌词字幕，切片方案只能盲切。");
      }
      const saved = await storeTake(dir, {
        bytes: output.bytes,
        extension: output.extension ?? ".mp3",
        provider,
        model: checked.model ?? checked.model_id,
        lyricsSections: sections,
        prompt,
        taskId: output.requestId,
        note: `${provider.label} 同步生成`,
        extra: { request_id: output.requestId, ...(lyricsText ? { lyrics_text: serverText(lyricsText, 8000) } : {}) },
      });
      return result({
        provider: provider.id,
        model: checked.model ?? checked.model_id,
        status: "completed",
        ...takeSummary(saved, {
          lyrics_sections: sections.length,
          hook_text: saved.record.hook_text,
          ...(lyricsText ? { lyrics_text: serverText(lyricsText, 1500) } : {}),
          cost_note: cost,
          ai_label: provider.watermark,
          notes,
        }),
      });
    }

    const task = await provider.submit({ body: checked, instrumental, signal });
    await rememberTask(task.id, { provider: provider.id, model: checked.model, instrumental, project_dir: dir, prompt, notes });
    const pending = {
      provider: provider.id,
      model: checked.model,
      status: "pending",
      task_id: task.id,
      raw_status: task.rawStatus,
      project_dir: dir,
      cost_note: cost,
      notes: [...notes, `任务已提交，还没有下载音频。用 get_music_task（task_id ${task.id}）继续等，不要重复提交，重复提交会再扣一次费。`],
    };
    const seconds = args.poll_seconds === undefined ? DEFAULT_POLL_SECONDS : clipInt(args.poll_seconds, 0, MAX_POLL_SECONDS);
    if (!seconds) return result(pending);
    const waited = await waitTask(provider, { taskId: task.id, instrumental, seconds, signal });
    if (waited.timedOut) return result({ ...pending, raw_status: waited.task.rawStatus, waited_ms: waited.waitedMs });
    return result(await finishMureka({ provider, task: waited.task, instrumental, dir, choiceIndex: 0, prompt, notes, signal }));
  }

  async function getMusicTask(args, signal) {
    const taskId = typeof args.task_id === "string" ? args.task_id.trim() : "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) throw new ToolError("task_id 应该是 generate_music 返回的任务编号。");
    const provider = providers.get(args.provider ?? "mureka");
    if (!provider.async) throw new ToolError(`${provider.label} 是同步接口，没有任务可查：结果在 generate_music 返回时已经保存。`);
    if (!provider.configured()) throw new ToolError(`没有配置 ${provider.label} 的 API Key。`);
    const remembered = (await readJsonIfPresent(tasksPath))?.[taskId] ?? {};
    const dir = await takeDir(args.project_dir ?? remembered.project_dir ?? DEFAULT_TAKE_DIR);
    const instrumental = args.instrumental === undefined ? Boolean(remembered.instrumental) : Boolean(args.instrumental);
    const seconds = args.poll_seconds === undefined ? DEFAULT_POLL_SECONDS : clipInt(args.poll_seconds, 0, MAX_POLL_SECONDS);
    const choiceIndex = clipInt(args.choice ?? 0, 0, 2);
    const waited = await waitTask(provider, { taskId, instrumental, seconds, signal });
    if (waited.timedOut) {
      return result({
        provider: provider.id,
        status: "pending",
        task_id: taskId,
        raw_status: waited.task.rawStatus,
        waited_ms: waited.waitedMs,
        notes: [`这次等了 ${Math.round(waited.waitedMs / 1000)} 秒还没好。再调用一次继续等；不要重新提交。`],
      });
    }
    return result(
      await finishMureka({
        provider,
        task: waited.task,
        instrumental,
        dir,
        choiceIndex,
        prompt: remembered.prompt ?? null,
        notes: remembered.model ? [`提交时的模型：${serverText(remembered.model, 40)}`] : [],
        signal,
      }),
    );
  }

  async function probeAudioTool(args) {
    if (typeof args.file !== "string" || !args.file.trim()) throw new ToolError("要给出工作区里的音频路径（file）。");
    const file = await resolveInWorkspace(args.file, "file", workspace);
    if (!(await pathExists(file))) throw new ToolError(`文件不存在：${args.file}`);
    let probe;
    try {
      probe = await probeAudio(file);
    } catch (error) {
      if (error?.name === "CliError") throw new ToolError(error.message);
      throw error;
    }
    return result({ file, ...probe, notes: loudnessNotes(probe), reference: "约 -14 LUFS、真峰值不高于 -1 dBTP 是常见的流转响度惯例，不是任何平台的规定" });
  }

  const handlers = {
    async music_providers() {
      return result({
        default_provider: providers.defaultId(),
        default_take_dir: DEFAULT_TAKE_DIR,
        providers: providers.list.map((provider) => ({
          id: provider.id,
          label: provider.label,
          configured: provider.configured(),
          async: provider.async,
          models: provider.models,
          default_model: provider.defaultModel,
          pricing: provider.pricing,
          commercial_use: provider.commercialUse,
          watermark: provider.watermark,
        })),
      });
    },
    generate_music: generateMusic,
    get_music_task: getMusicTask,
    probe_audio: probeAudioTool,
  };

  return {
    list: TOOL_LIST,
    get: (name) => handlers[name],
    call: (name, args, signal) => {
      const handler = handlers[name];
      if (!handler) return Promise.reject(new ToolError(`Unknown tool: ${serverText(name, 64)}`));
      return handler(args ?? {}, signal);
    },
  };
}

const COST_LINE = "每次调用生成 1 首并产生费用：提交前先把服务商、模型、条数和大概费用告诉用户，得到同意再调用。";

export const TOOL_LIST = [
  {
    name: "music_providers",
    description: "查看可用的音乐生成服务商：哪些已配置密钥、各自的模型、价格、商用授权和音频水印说明。生成之前先调用它。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "generate_music",
    description: `生成一首歌或一段纯音乐，保存到项目的 takes/ 并登记来源。${COST_LINE} 请求体可以直接传参，也可以给 prompt-build 生成的 prompts.json 路径（plan）。Mureka 是异步的：返回 pending 时用 get_music_task 继续等。`,
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: ["mureka", "google", "elevenlabs"], description: "服务商；不填用默认的。" },
        plan: { type: "string", description: "music.mjs prompt-build 生成的 prompts.json 路径（相对工作区）。给了它就不必再传歌词和提示词。" },
        project_dir: { type: "string", description: "保存位置（相对工作区），默认 ai-music/_takes；有项目时填项目目录，如 ai-music/my-song。" },
        lyrics: { type: "string", description: "带段落标签的歌词（[Verse]、[Chorus]…）。" },
        prompt: { type: "string", description: "风格提示词。Google：整段输入说明；ElevenLabs：简单提示词模式。" },
        instrumental: { type: "boolean", description: "纯音乐（没有人声）。" },
        gender: { type: "string", enum: ["female", "male"], description: "Mureka：人声性别。" },
        duration_seconds: { type: "number", description: "目标时长（秒）。Mureka 只在 mureka-9.5 上有效（120–300）；ElevenLabs 只在纯音乐模式有效。" },
        model: { type: "string", description: "覆盖配置里的默认模型。" },
        composition_plan: { type: "object", description: "ElevenLabs：自带歌词的编排计划（music_v1 用 sections，v2 用 chunks）。" },
        format: { type: "string", enum: ["mp3", "wav"], description: "Google：wav 输出无损但文件大很多；默认 mp3。" },
        poll_seconds: { type: "number", description: "异步服务商：这次调用最多等多少秒（0–240，默认 90）。0 表示提交后立即返回。" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_music_task",
    description: "继续等待 Mureka 的生成任务并下载结果，保存到项目的 takes/。不重新提交、不产生新的费用。还没好会返回 pending，再调用即可。",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "generate_music 返回的任务编号。" },
        provider: { type: "string", enum: ["mureka"], description: "默认 mureka。" },
        project_dir: { type: "string", description: "保存位置；不填用提交时的位置。" },
        poll_seconds: { type: "number", description: "这次最多等多少秒（0–240，默认 90）。" },
        choice: { type: "number", description: "下载第几条结果，从 0 开始，默认 0。" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "probe_audio",
    description: "检测一个音频文件：时长、采样率、响度（LUFS）、真峰值、开头和结尾的静音，并给出提示。需要本机有 ffmpeg。代理听不到声音，靠它了解音频的基本情况。",
    inputSchema: {
      type: "object",
      properties: { file: { type: "string", description: "工作区里的音频路径。" } },
      required: ["file"],
      additionalProperties: false,
    },
  },
];
