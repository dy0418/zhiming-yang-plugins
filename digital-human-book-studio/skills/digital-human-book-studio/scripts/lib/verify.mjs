// 引文核验：笔记、拆解、素材库、稿件里写成 {{q|块号|原文}} 的逐字引用，逐条回到原文里找。
// 找不到的，不是抄错就是凭记忆写的；块号标错的，给出它实际所在的块。
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { CliError } from "./errors.mjs";
import { canonical } from "./text.mjs";

const QUOTE = /\{\{q\|(?:c(\d+)\|)?([^{}]+)\}\}/g;
export const DEFAULT_FILES = ["breakdown.md", "library.md", "series-plan.md"];

function stripHeader(text) {
  return text.replace(/^<!--[\s\S]*?-->\s*/, "");
}

async function readChunks(bookDir) {
  const dir = join(bookDir, "chunks");
  if (!existsSync(dir)) return [];
  const names = (await readdir(dir)).filter((name) => /^c\d{3}\.md$/.test(name)).sort();
  return Promise.all(
    names.map(async (name) => ({ id: name.replace(/\.md$/, ""), text: canonical(stripHeader(await readFile(join(dir, name), "utf8"))) })),
  );
}

/** 找出一份 Markdown 里的全部标记引用。 */
export function collectQuotes(markdown) {
  const quotes = [];
  markdown.split("\n").forEach((line, index) => {
    for (const match of line.matchAll(QUOTE)) quotes.push({ line: index + 1, chunk: match[1] ? `c${match[1]}` : undefined, text: match[2].trim() });
  });
  const unmarked = (markdown.replace(QUOTE, "").match(/[「“]([^「」“”\n]{8,})[」”]/g) ?? []).length;
  return { quotes, unmarked };
}

/** 逐条核对。结果里 status 取 ok / wrong_place / missing / partial。 */
export async function verifyQuotes(bookDir, { files } = {}) {
  const sourceFile = join(bookDir, "source", "book.txt");
  if (!existsSync(sourceFile)) throw new CliError(`这本书还没有导入原文（找不到 ${sourceFile}）。先运行 import`);
  const source = canonical(await readFile(sourceFile, "utf8"));
  const chunks = await readChunks(bookDir);

  const notes = existsSync(join(bookDir, "notes")) ? (await readdir(join(bookDir, "notes"))).filter((name) => /^c\d{3}\.md$/.test(name)).sort().map((name) => join("notes", name)) : [];
  const targets = [...DEFAULT_FILES, ...notes].filter((relative) => existsSync(join(bookDir, relative)) && (!files || files.includes(relative)));
  const results = [];
  let unmarked = 0;
  for (const relative of targets) {
    const { quotes, unmarked: loose } = collectQuotes(await readFile(join(bookDir, relative), "utf8"));
    unmarked += loose;
    for (const quote of quotes) {
      const needle = canonical(quote.text);
      const at = chunks.length ? chunks.findIndex((chunk) => chunk.text.includes(needle)) : source.includes(needle) ? 0 : -1;
      let status = "ok";
      let actual;
      let partial;
      if (at < 0) {
        const pieces = quote.text.split(/[。！？；!?;]/).map(canonical).filter((piece) => piece.length >= 4);
        const hits = pieces.filter((piece) => source.includes(piece)).length;
        status = pieces.length && hits ? "partial" : "missing";
        partial = `${hits}/${pieces.length}`;
      } else if (quote.chunk && chunks.length && chunks[at].id !== quote.chunk) {
        status = "wrong_place";
        actual = chunks[at].id;
      }
      results.push({ file: relative, ...quote, status, actual, partial });
    }
  }
  const count = (status) => results.filter((result) => result.status === status).length;
  return { results, total: results.length, ok: count("ok"), wrongPlace: count("wrong_place"), missing: count("missing"), partial: count("partial"), unmarked, files: targets };
}
