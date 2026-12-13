// 项目状态：建档、各阶段进度、take 登记。project.json 是唯一的状态来源，每个阶段认磁盘上的产物。
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { DEFAULT_BRIEF } from "./brief.mjs";
import { CliError } from "./errors.mjs";

export const STAGES = [
  { id: "brief", name: "立项", files: ["brief.json"] },
  { id: "lyrics", name: "歌词", files: ["lyrics.md"] },
  { id: "prompts", name: "提示词", files: ["prompts.json"] },
  { id: "generate", name: "生成", takes: true },
  { id: "review", name: "审听", files: ["review.md"] },
  { id: "cut", name: "剪辑", files: ["cut-plan.json"] },
  { id: "release", name: "发布包", files: ["release-kit.md"] },
  { id: "metrics", name: "复盘", files: ["metrics.csv", "review-data.md"] },
];

const now = () => new Date().toISOString();

export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") throw new CliError(`找不到文件：${path}`);
    throw new CliError(`${basename(path)} 不是合法的 JSON：${error.message}`);
  }
}

/** 先写临时文件再改名，中断了也不会留下半截的状态文件。 */
export async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n");
  await rename(temporary, path);
}

export async function loadProject(dir) {
  if (!existsSync(join(dir, "project.json"))) throw new CliError(`这不是项目目录（找不到 project.json）：${dir}`);
  return readJson(join(dir, "project.json"));
}

export async function initProject(dir, { title, language = "zh", instrumental = false } = {}) {
  if (existsSync(join(dir, "project.json"))) throw new CliError(`项目已经存在：${dir}`);
  if (!String(title ?? "").trim()) throw new CliError("要用 --title 给出歌名（暂定名也行）。");
  const stages = Object.fromEntries(STAGES.map((stage) => [stage.id, { status: "pending", at: null, note: "" }]));
  const data = { title: String(title).trim(), language, instrumental: Boolean(instrumental), created_at: now(), stages };
  await mkdir(join(dir, "takes"), { recursive: true });
  await mkdir(join(dir, "clips"), { recursive: true });
  await writeJson(join(dir, "project.json"), data);
  await writeJson(join(dir, "brief.json"), {
    ...DEFAULT_BRIEF,
    title: data.title,
    language,
    instrumental: data.instrumental,
    ...(instrumental ? { use: "bgm" } : {}),
    style: { ...DEFAULT_BRIEF.style },
    providers: { ...DEFAULT_BRIEF.providers },
    ratings: { ...DEFAULT_BRIEF.ratings },
  });
  await writeFile(
    join(dir, "brief.md"),
    `# ${data.title}（立项）\n\n给 AI 音乐爆款全链路用的立项说明，写给人看。结构化的内容在同目录的 brief.json 里。\n\n## 一句话卖点\n\n（待填）\n\n## 给谁听、在哪播\n\n（待填）\n\n## 选题依据\n\n（待填：为什么现在做这个题材，参考了什么）\n`,
  );
  await writeFile(join(dir, "lyrics.md"), `# ${data.title}（歌词）\n\n[Intro]\n\n[Verse 1]\n\n[Chorus]\n`);
  return { dir, data };
}

/** 模板文件还没填：立项没写曲风和人群，歌词里一行演唱的词都没有。 */
async function stillTemplate(dir, file) {
  if (file === "brief.json") {
    const brief = await readJson(join(dir, file));
    return !String(brief?.style?.genre ?? "").trim() && !String(brief?.audience ?? "").trim() && !String(brief?.scenario ?? "").trim();
  }
  const lines = (await readFile(join(dir, file), "utf8")).split(/\r?\n/).map((line) => line.trim());
  return lines.filter((line) => line && !line.startsWith("#") && !/^\[[^\]]*\]$/.test(line)).length < 2;
}

async function missingArtifacts(dir, stage) {
  if (stage.takes) {
    const takes = await listTakes(dir);
    if (!takes.length) return ["takes/ 下至少一条生成结果（音频 + 同名 .json）"];
    return takes.some((take) => take.fileExists) ? [] : ["take 的音频文件（登记了 .json，但音频不见了）"];
  }
  const missing = [];
  for (const file of stage.files) {
    if (!existsSync(join(dir, file))) {
      missing.push(file);
      continue;
    }
    if ((file === "brief.json" || file === "lyrics.md") && (await stillTemplate(dir, file))) missing.push(`${file} 还是模板`);
    else if ((await readFile(join(dir, file), "utf8")).trim() === "") missing.push(`${file} 是空的`);
  }
  return missing;
}

export async function markDone(dir, stageId, { allowMissing = false, note = "" } = {}) {
  const stage = STAGES.find((item) => item.id === stageId);
  if (!stage) throw new CliError(`没有这个阶段：${stageId}。可选：${STAGES.map((item) => item.id).join(" / ")}`);
  const data = await loadProject(dir);
  const missing = await missingArtifacts(dir, stage);
  if (missing.length && !allowMissing) throw new CliError(`「${stage.name}」的产物不全，没有标记完成：缺 ${missing.join("、")}。确实做不出来时加 --allow-missing --note "原因"。`);
  data.stages[stageId] = { status: "done", at: now(), note: note || (missing.length ? `跳过了：${missing.join("、")}` : "") };
  await writeJson(join(dir, "project.json"), data);
  return { skipped: missing, data };
}

/** 把一个阶段改回待办；它之后已完成的阶段标成需重做。返回需要重做的阶段。 */
export async function reopen(dir, stageId) {
  const stage = STAGES.find((item) => item.id === stageId);
  if (!stage) throw new CliError(`没有这个阶段：${stageId}。可选：${STAGES.map((item) => item.id).join(" / ")}`);
  const data = await loadProject(dir);
  const index = STAGES.indexOf(stage);
  const stale = [];
  for (const later of STAGES.slice(index + 1)) {
    if (data.stages[later.id]?.status === "done") {
      data.stages[later.id].status = "stale";
      stale.push(later.id);
    }
  }
  data.stages[stageId] = { status: "pending", at: now(), note: "" };
  await writeJson(join(dir, "project.json"), data);
  return stale;
}

export async function listTakes(dir) {
  const folder = join(dir, "takes");
  if (!existsSync(folder)) return [];
  const names = (await readdir(folder)).filter((name) => /^t\d{3,}\.json$/.test(name)).sort();
  const takes = [];
  for (const name of names) {
    try {
      const take = JSON.parse(await readFile(join(folder, name), "utf8"));
      takes.push({ ...take, id: take.id ?? name.replace(/\.json$/, ""), fileExists: Boolean(take.file) && existsSync(join(folder, take.file)) });
    } catch {
      takes.push({ id: name.replace(/\.json$/, ""), fileExists: false, broken: true });
    }
  }
  return takes;
}

export async function findTake(dir, id) {
  if (!/^t\d{1,6}$/.test(String(id ?? ""))) throw new CliError(`take 编号的写法应该是 t001 这样：${id}`);
  const path = join(dir, "takes", `${id}.json`);
  if (!existsSync(path)) throw new CliError(`找不到这条 take：${path}`);
  const take = await readJson(path);
  if (!take.file || !existsSync(join(dir, "takes", take.file))) throw new CliError(`take ${id} 登记的音频文件不见了：${take.file ?? "（未登记）"}`);
  return { ...take, id, path: join(dir, "takes", take.file) };
}

async function nextTakeId(dir) {
  const ids = (await listTakes(dir)).map((take) => Number(String(take.id).slice(1))).filter(Number.isFinite);
  return `t${String((ids.length ? Math.max(...ids) : 0) + 1).padStart(3, "0")}`;
}

/**
 * 登记一条生成结果：音频放进 takes/，旁边写同名 .json（来源、模型、时长、歌词时间戳）。
 * 手工在网页端生成的歌也能这样进入流水线。
 */
export async function registerTake(dir, { file, provider, model, durationMs, sampleRate, lyricsSections, hookText, prompt, taskId, note, extra }) {
  const source = String(file ?? "");
  if (!existsSync(source)) throw new CliError(`找不到音频文件：${source}`);
  const extension = extname(source).toLowerCase() || ".mp3";
  const folder = join(dir, "takes");
  await mkdir(folder, { recursive: true });
  const id = await nextTakeId(dir);
  const name = `${id}${extension}`;
  await copyFile(source, join(folder, name));
  const record = {
    id,
    file: name,
    provider: provider ?? null,
    model: model ?? null,
    created_at: now(),
    duration_ms: Number.isFinite(Number(durationMs)) && Number(durationMs) > 0 ? Math.round(Number(durationMs)) : null,
    sample_rate: sampleRate ?? null,
    lyrics_sections: Array.isArray(lyricsSections) ? lyricsSections : [],
    hook_text: hookText ?? null,
    prompt: prompt ?? null,
    task_id: taskId ?? null,
    note: note ?? "",
    ...(extra ?? {}),
  };
  await writeJson(join(folder, `${id}.json`), record);
  return record;
}

export async function saveTake(dir, id, patch) {
  const path = join(dir, "takes", `${id}.json`);
  if (!existsSync(path)) throw new CliError(`找不到这条 take：${path}`);
  await writeJson(path, { ...(await readJson(path)), ...patch });
}

export async function projectStatus(dir) {
  const data = await loadProject(dir);
  const takes = await listTakes(dir);
  const lines = [`项目「${data.title}」${data.instrumental ? "（纯音乐）" : ""}　${dir}`, ""];
  const marks = { done: "✓", pending: "○", stale: "↻" };
  const states = { done: "已完成", pending: "待办", stale: "需重做" };
  for (const [index, stage] of STAGES.entries()) {
    const entry = data.stages[stage.id] ?? { status: "pending" };
    const missing = entry.status === "done" ? [] : await missingArtifacts(dir, stage);
    const detail = stage.takes ? `${takes.length} 条 take` : missing.length ? `缺 ${missing.join("、")}` : "产物齐了，待标记";
    const skipped = entry.status === "done" && entry.note?.startsWith("跳过了") ? `（${entry.note}）` : "";
    lines.push(`${String(index + 1).padStart(2)}. ${marks[entry.status] ?? "○"} ${stage.name}（${stage.id}）　${states[entry.status] ?? "待办"}　${detail}${skipped}`);
  }
  const next = STAGES.find((stage) => (data.stages[stage.id]?.status ?? "pending") !== "done");
  lines.push("");
  if (next) {
    const ready = next.takes ? takes.some((take) => take.fileExists) : (await missingArtifacts(dir, next)).length === 0;
    lines.push(`下一步：${next.name}（${next.id}）${ready ? "，产物已经在磁盘上，核对后可以标记完成" : ""}`);
  } else lines.push("八个阶段都已完成。");
  if (takes.some((take) => !take.fileExists)) lines.push("注意：有 take 的音频文件不见了，见上面对应的 .json。");
  return lines.join("\n") + "\n";
}
