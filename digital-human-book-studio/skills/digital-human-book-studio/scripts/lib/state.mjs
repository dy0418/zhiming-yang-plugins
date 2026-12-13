// 项目状态：账号、书、期三级目录，各自的阶段进度。后一阶段只认磁盘上的文件，所以随时可以中断再接着跑。
import { existsSync } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { importBook } from "./bookimport.mjs";
import { CliError } from "./errors.mjs";
import { audioState, IMAGE_EXTENSIONS, loadEdit, readJson } from "./edit.mjs";
import { nowStamp, SLUG_RE, slug, today } from "./text.mjs";

/** 工作区里所有账号的根目录。 */
export const ROOT = "book-studio";
const SCHEMA = 1;

export const ACCOUNT_STAGES = [
  ["positioning", "定位", ["account/positioning.md"]],
  ["host", "数字人", ["account/host.md"]],
  ["formats", "栏目与视觉", ["account/formats.md"]],
  ["plan", "节奏与变现", ["account/plan.md"]],
];
export const BOOK_STAGES = [
  ["import", "导入原文", ["source/book.txt"]],
  ["breakdown", "深度拆解", ["breakdown.md"]],
  ["library", "素材库", ["library.md"]],
  ["series", "系列规划", ["series-plan.md"]],
];
export const EPISODE_STAGES = [
  ["script", "稿件", []],
  ["audio", "配音", []],
  ["visuals", "画面", []],
  ["compose", "合成", []],
  ["publish", "发布包", ["caption.md", "out/cover.jpg"]],
];

const STAGES = { account: ACCOUNT_STAGES, book: BOOK_STAGES, episode: EPISODE_STAGES };
const STATE_FILE = { account: "project.json", book: "book.json", episode: "episode.json" };
const KIND_NAME = { account: "账号", book: "书", episode: "期" };
const blankStages = (kind) => Object.fromEntries(STAGES[kind].map(([id]) => [id, { status: "todo" }]));
const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const exists = (dir, relative) => existsSync(join(dir, relative));

async function writeJson(file, data) {
  await writeFile(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

async function loadState(dir) {
  for (const kind of ["account", "book", "episode"]) {
    const file = join(dir, STATE_FILE[kind]);
    if (existsSync(file)) return { kind, file, data: await readJson(file) };
  }
  throw new CliError(`这个目录不是账号、书或期（找不到 project.json / book.json / episode.json）：${dir}`);
}

export async function initAccount(dir, { name }) {
  if (!clean(name)) throw new CliError("要用 --name 给账号起一个名字");
  if (existsSync(dir)) throw new CliError(`目录已经存在：${dir}`);
  for (const sub of ["account", "books", "episodes"]) await mkdir(join(dir, sub), { recursive: true });
  const data = { kind: "account", schema: SCHEMA, name: clean(name), created_at: nowStamp(), stages: blankStages("account") };
  await writeJson(join(dir, "project.json"), data);
  return data;
}

export async function initBook(accountDir, { title, author, slug: wanted, ...importOptions }) {
  if (!clean(title)) throw new CliError("要用 --title 写书名");
  const bookSlug = wanted || slug(title, "book");
  if (!SLUG_RE.test(bookSlug)) {
    throw new CliError(`--slug 只能用小写字母、数字和连字符：${bookSlug}。中文书名请另给一个英文或拼音的目录名`);
  }
  const dir = join(accountDir, "books", bookSlug);
  if (existsSync(dir)) throw new CliError(`这本书已经建过了：${dir}。重新导入原文请用 import 命令`);
  await mkdir(join(dir, "source"), { recursive: true });
  const data = { kind: "book", schema: SCHEMA, title: clean(title), author: clean(author), created_at: nowStamp(), stages: blankStages("book") };
  await writeJson(join(dir, "book.json"), data);
  const imported = importOptions.file ? await importBook(dir, importOptions) : undefined;
  return { dir, data, imported };
}

export async function listBooks(accountDir) {
  const root = join(accountDir, "books");
  if (!existsSync(root)) return [];
  const books = [];
  for (const name of (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)) {
    const dir = join(root, name);
    const data = await readJson(join(dir, "book.json"));
    if (data) books.push({ slug: name, dir, data });
  }
  return books;
}

export async function listEpisodes(accountDir) {
  const root = join(accountDir, "episodes");
  if (!existsSync(root)) return [];
  const episodes = [];
  for (const name of (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)) {
    const dir = join(root, name);
    const data = await readJson(join(dir, "episode.json"));
    if (data) episodes.push({ name, dir, data });
  }
  return episodes.sort((a, b) => a.name.localeCompare(b.name));
}

/** 建一期：目录名 <日期>-<slug>，写入 episode.json 和 edit.json 骨架；账号里保存过 account/theme.json 时沿用它的配色和字体。 */
export async function initEpisode(accountDir, { book: bookSlug, slug: episodeSlug, title, date = today() }) {
  if (!SLUG_RE.test(bookSlug ?? "")) throw new CliError("要用 --book 指定这本书的目录名（建书时用的 --slug）");
  const book = await readJson(join(accountDir, "books", bookSlug, "book.json"));
  if (!book) throw new CliError(`找不到这本书：${join(accountDir, "books", bookSlug)}（先运行 init book）`);
  if (!SLUG_RE.test(episodeSlug ?? "")) throw new CliError(`--slug 只能用小写字母、数字和连字符：${episodeSlug}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new CliError(`--date 要写成 YYYY-MM-DD：${date}`);
  const name = `${date}-${episodeSlug}`;
  const dir = join(accountDir, "episodes", name);
  if (existsSync(dir)) throw new CliError(`这一期已经建过了：${dir}`);

  const number = (await listEpisodes(accountDir)).filter((episode) => episode.data.book === bookSlug).length + 1;
  for (const sub of ["audio", "visuals", "out"]) await mkdir(join(dir, sub), { recursive: true });
  const data = {
    kind: "episode",
    schema: SCHEMA,
    title: clean(title) || `第 ${number} 期`,
    book: bookSlug,
    book_title: book.title,
    number,
    created_at: nowStamp(),
    stages: blankStages("episode"),
  };
  await writeJson(join(dir, "episode.json"), data);

  const saved = await readJson(join(accountDir, "account", "theme.json"), {});
  const theme = { bg: saved.bg, accent: saved.accent, title: saved.title, body: saved.body, font: saved.font, tag: `《${book.title}》第 ${number} 期` };
  const edit = {
    theme: Object.fromEntries(Object.entries(theme).filter(([, value]) => value !== undefined)),
    cover: { title: "", subtitle: "", tag: `第 ${number} 期`, visual: "" },
    segments: [],
  };
  await writeJson(join(dir, "edit.json"), edit);
  return { dir, data };
}

async function newerThan(dir, a, b) {
  if (!exists(dir, a) || !exists(dir, b)) return false;
  return (await stat(join(dir, a))).mtimeMs >= (await stat(join(dir, b))).mtimeMs - 500;
}

// 没有东西要查的阶段（比如这一期不需要画面文件）算完成
const count = (done, total, missing) => ({ ok: done === total, done, total, missing });

/** 每个阶段的完成度：固定文件查存在，动态阶段按 edit.json 逐句、逐段核对。 */
export async function stageProgress(dir, kind, data) {
  const out = {};
  const files = async (list) => {
    const missing = [];
    for (const relative of list) if (!exists(dir, relative)) missing.push(relative);
    return count(list.length - missing.length, list.length, missing);
  };

  if (kind === "account") {
    for (const [id, , required] of ACCOUNT_STAGES) out[id] = await files(required);
    return out;
  }

  if (kind === "book") {
    out.import = await files(["source/book.txt"]);
    out.breakdown = await files(["breakdown.md"]);
    const imported = await readJson(join(dir, "source", "import.json"));
    const notes = existsSync(join(dir, "notes")) ? (await readdir(join(dir, "notes"))).filter((name) => /^c\d{3}\.md$/.test(name)).length : 0;
    out.breakdown.notes = { done: notes, total: imported?.chunks ?? 0 };
    out.library = await files(["library.md"]);
    out.series = await files(["series-plan.md"]);
    return out;
  }

  let edit;
  let editError;
  try {
    ({ edit } = await loadEdit(dir));
  } catch (error) {
    // 取第一条具体问题，比「有 N 处问题」这种标题行有用
    editError = error.message.split("\n").find((line) => line.startsWith("- "))?.slice(2) ?? error.message.split("\n")[0];
  }
  const hasSegments = Boolean(edit?.segments.length);
  const scriptMissing = [...(!hasSegments ? [`edit.json：${editError ?? "还没有段落"}`] : []), ...(!exists(dir, "script.md") ? ["script.md（运行 script 命令生成）"] : [])];
  out.script = count(2 - scriptMissing.length, 2, scriptMissing);
  if (!edit) {
    for (const id of ["audio", "visuals", "compose"]) out[id] = count(0, 1, [`edit.json：${editError ?? "有问题"}`]);
  } else {
    const audio = audioState(dir, edit);
    const ready = audio.filter((line) => line.file && !line.stale);
    out.audio = {
      ...count(ready.length, audio.length, []),
      drafts: audio.filter((line) => line.draft).length,
      missing: [
        ...audio.filter((line) => line.stale).slice(0, 5).map((line) => `${line.id}（台词改过，配音是旧的）`),
        ...audio.filter((line) => !line.file).slice(0, 5).map((line) => line.id),
      ],
    };
    const backgroundImage = IMAGE_EXTENSIONS.includes(extname(String(edit.theme.bg)).toLowerCase()) ? edit.theme.bg : undefined;
    const needed = [
      ...edit.segments.filter((segment) => segment.visual).map((segment) => ({ id: segment.id, file: segment.visual })),
      ...(backgroundImage ? [{ id: "背景图", file: backgroundImage }] : []),
    ];
    out.visuals = {
      ...count(needed.filter((item) => exists(dir, item.file)).length, needed.length, []),
      missing: needed.filter((item) => !exists(dir, item.file)).slice(0, 5).map((item) => `${item.id}: ${item.file}`),
    };
  }
  const master = `out/${basename(dir)}.mp4`;
  const timelineFile = `out/${basename(dir)}.timeline.json`;
  const fresh = exists(dir, master) && exists(dir, timelineFile) && (await newerThan(dir, master, "edit.json")) && (await newerThan(dir, timelineFile, "edit.json"));
  const reason = !exists(dir, master) ? `${master}（运行 compose 生成）` : !exists(dir, timelineFile) ? `${timelineFile}（运行 compose 生成）` : "成片早于最新稿件，需要重新 compose";
  out.compose = count(fresh ? 1 : 0, 1, [reason]);
  out.publish = await files(EPISODE_STAGES.at(-1)[2]);
  return out;
}

function renderStages(table, stages, progress, pad = 4) {
  const width = Math.max(...table.map(([id]) => id.length));
  return table.map(([id, label]) => {
    const status = stages?.[id]?.status ?? "todo";
    const item = progress[id];
    const mark = status === "done" ? "x" : status === "stale" ? "!" : item.done > 0 && !item.ok ? "~" : " ";
    let note = "";
    if (status === "done") note = stages[id].at ?? "";
    else if (status === "stale") note = "需重做（前面的阶段已重开）";
    else if (!item.ok && item.missing.length) note = `缺 ${item.missing.join("；")}`;
    const detail = status !== "done" && item.total > 1 && !item.ok ? ` ${item.done}/${item.total}` : "";
    return `${" ".repeat(pad)}[${mark}] ${label} ${id.padEnd(width)}${detail}  ${note}`.trimEnd();
  });
}

/** 账号总览：账号阶段、每本书的阶段、最近几期的制作进度，以及下一步。 */
export async function accountStatus(accountDir, { episodeLimit = 4 } = {}) {
  const project = await readJson(join(accountDir, "project.json"));
  if (!project) throw new CliError(`这不是一个账号目录（找不到 project.json）：${accountDir}`);
  const lines = [`账号：${project.name}　${accountDir}`];
  const accountProgress = await stageProgress(accountDir, "account", project);
  lines.push(...renderStages(ACCOUNT_STAGES, project.stages, accountProgress));

  const next = [];
  const accountNext = ACCOUNT_STAGES.find(([id]) => accountProgress[id].ok === false || project.stages[id]?.status !== "done");
  if (accountNext) next.push(`账号的「${accountNext[1]}」`);

  const books = await listBooks(accountDir);
  if (!books.length) lines.push("", "还没有书。导入第一本：init book <账号目录> --title \"书名\" --slug english-name --file 原文路径");
  for (const book of books) {
    lines.push("", `书：《${book.data.title}》${book.data.author ? `（${book.data.author}）` : ""}　${book.dir}`);
    const progress = await stageProgress(book.dir, "book", book.data);
    lines.push(...renderStages(BOOK_STAGES, book.data.stages, progress));
    const imported = await readJson(join(book.dir, "source", "import.json"));
    if (imported) lines.push(`      原文 ${imported.han.toLocaleString("en-US")} 字，${imported.chapters} 章，${imported.chunks} 块（${imported.format}）`);
    const notes = progress.breakdown.notes;
    if (notes.total && progress.breakdown.done < notes.total) lines.push(`      阅读笔记 ${notes.done}/${notes.total} 块`);
    const bookNext = BOOK_STAGES.find(([id]) => book.data.stages[id]?.status !== "done");
    if (bookNext) next.push(`《${book.data.title}》的「${bookNext[1]}」`);
  }

  const episodes = await listEpisodes(accountDir);
  const shown = episodes.slice(-episodeLimit);
  if (episodes.length > shown.length) lines.push("", `期：共 ${episodes.length} 期，只列出最近 ${shown.length} 期`);
  for (const episode of shown) {
    lines.push("", `期：${episode.name}　《${episode.data.book_title}》${episode.data.title}`);
    const progress = await stageProgress(episode.dir, "episode", episode.data);
    lines.push(...renderStages(EPISODE_STAGES, episode.data.stages, progress, 6));
    if (progress.audio.drafts) lines.push(`      其中 ${progress.audio.drafts} 句是草稿配音（系统自带语音），发布前要换成正式配音`);
    const episodeNext = EPISODE_STAGES.find(([id]) => episode.data.stages[id]?.status !== "done");
    if (episodeNext && episode === episodes.at(-1)) next.push(`这一期的「${episodeNext[1]}」`);
  }
  if (!episodes.length && books.some((book) => book.data.stages.series?.status === "done")) next.push("开始做第一期：init episode");

  lines.push("", next.length ? `下一步：${next[0]}` : "所有阶段都已完成。可以导入下一本书，或开始做下一期。");
  return lines.join("\n");
}

/** 标记完成之前先核对这一阶段的产物；缺了就拒绝，并说明缺什么。 */
export async function markDone(dir, stageId, { allowMissing = false, note = "" } = {}) {
  const { kind, file, data } = await loadState(dir);
  const table = STAGES[kind];
  if (!table.some(([id]) => id === stageId)) {
    throw new CliError(`${KIND_NAME[kind]}没有「${stageId}」这个阶段，可选：${table.map(([id]) => id).join(" / ")}`);
  }
  const progress = await stageProgress(dir, kind, data);
  const item = progress[stageId];
  if (!item.ok && !allowMissing) {
    throw new CliError(`还不能标记完成，缺：${item.missing.filter(Boolean).join("；")}\n确实做不出来时用：done <目录> ${stageId} --allow-missing --note "原因"`);
  }
  const skipped = !item.ok ? item.missing.filter(Boolean) : [];
  data.stages[stageId] = { status: "done", at: nowStamp(), ...(note ? { note } : {}), ...(skipped.length ? { skipped } : {}) };
  await writeJson(file, data);
  const later = table.slice(table.findIndex(([id]) => id === stageId) + 1).filter(([id]) => data.stages[id]?.status === "done").map(([id]) => id);
  return { skipped, laterUndone: later };
}

/** 把一个阶段改回待办，它之后已完成的阶段标成「需重做」。 */
export async function reopen(dir, stageId) {
  const { kind, file, data } = await loadState(dir);
  const table = STAGES[kind];
  const at = table.findIndex(([id]) => id === stageId);
  if (at < 0) throw new CliError(`${KIND_NAME[kind]}没有「${stageId}」这个阶段，可选：${table.map(([id]) => id).join(" / ")}`);
  data.stages[stageId] = { status: "todo" };
  const stale = [];
  for (const [id] of table.slice(at + 1)) {
    if (data.stages[id]?.status === "done") {
      data.stages[id] = { status: "stale" };
      stale.push(id);
    }
  }
  await writeJson(file, data);
  return stale;
}
