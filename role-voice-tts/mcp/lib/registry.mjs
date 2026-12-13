// 角色音色库：一份 JSON（「孙悟空」→ 哪家服务商的哪个音色 ID），存在插件数据目录里。
// 读改写之间用进程内的串行队列隔开：宿主可能并发发起多次工具调用，不能让两次登记互相覆盖。
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { ToolError } from "./errors.mjs";
import { normalizeKey, serverText } from "./text.mjs";

const SCHEMA = 1;
const KINDS = ["clone", "preset", "library"];

function isText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validRecord(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      [value.id, value.name, value.provider, value.voiceId].every(isText) &&
      (value.aliases === undefined || (Array.isArray(value.aliases) && value.aliases.every(isText))),
  );
}

/** 归一化后的全部可匹配键：角色名、别名、音色 ID、本地 ID。 */
export function keysOf(record) {
  return [record.name, ...(record.aliases ?? []), record.voiceId, record.id].map(normalizeKey);
}

/** 名字、别名、音色 ID、本地 ID 里是否包含关键词。 */
export function matchesQuery(record, query) {
  const key = normalizeKey(query);
  return Boolean(key) && keysOf(record).some((candidate) => candidate.includes(key));
}

export function createRegistry(file, providers) {
  let queue = Promise.resolve();

  async function load() {
    let raw;
    try {
      raw = await readFile(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return { schema: SCHEMA, voices: [] };
      throw new ToolError(`读不到音色库文件（${error?.code ?? "读取错误"}）。`);
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new ToolError(`音色库文件不是合法的 JSON：${file}`);
    }
    if (!data || typeof data !== "object" || !Array.isArray(data.voices)) {
      throw new ToolError(`音色库文件格式不对（需要 voices 数组）：${file}`);
    }
    return { schema: SCHEMA, voices: data.voices.filter(validRecord) };
  }

  async function store(data) {
    try {
      await mkdir(dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      const handle = await open(temporary, "w");
      try {
        await handle.writeFile(`${JSON.stringify(data, null, 2)}\n`);
      } finally {
        await handle.close();
      }
      await rename(temporary, file);
    } catch (error) {
      throw new ToolError(`音色库写入失败（${error?.code ?? "写入错误"}）：${file}`);
    }
  }

  /** 串行执行一次读改写；上一步失败不影响下一步。 */
  function exclusive(operation) {
    const run = queue.then(operation, operation);
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  function summarize(record) {
    return {
      id: record.id,
      name: record.name,
      aliases: record.aliases ?? [],
      provider: record.provider,
      kind: KINDS.includes(record.kind) ? record.kind : "clone",
      voiceId: record.voiceId,
      description: serverText(record.description, 300),
      createdAt: record.createdAt ?? null,
    };
  }

  function findExact(voices, query) {
    const key = normalizeKey(query);
    return key ? voices.find((record) => keysOf(record).includes(key)) : undefined;
  }

  function findPartial(voices, query) {
    const key = normalizeKey(query);
    return key ? voices.filter((record) => keysOf(record).some((candidate) => candidate.includes(key))) : [];
  }

  return {
    file,

    async list() {
      return (await load()).voices.map(summarize);
    },

    /** 精确命中（角色名、别名、音色 ID 之一）返回 exact；否则 partial 是名字里包含该关键词的角色。 */
    async find(query) {
      const voices = (await load()).voices;
      const exact = findExact(voices, query);
      return { exact: exact && summarize(exact), partial: exact ? [] : findPartial(voices, query).map(summarize) };
    },

    matches: matchesQuery,

    /** 登记一个角色。角色名和别名都不能和已有的重名：重名会让「用 X 的声音」产生歧义。 */
    add(input) {
      return exclusive(async () => {
        const data = await load();
        for (const candidate of [input.name, ...(input.aliases ?? [])]) {
          const existing = findExact(data.voices, candidate);
          if (existing) {
            throw new ToolError(
              `音色库里已经有叫「${serverText(existing.name, 40)}」的角色（${existing.provider}，音色 ID ${existing.voiceId}）。换一个名字，或先用 remove_voice 删掉旧的再登记。`,
            );
          }
        }
        const record = {
          id: `v_${randomUUID().slice(0, 8)}`,
          name: input.name,
          aliases: input.aliases ?? [],
          provider: input.provider,
          voiceId: input.voiceId,
          kind: input.kind ?? "clone",
          description: input.description ?? "",
          source: input.source ?? null,
          createdAt: new Date().toISOString(),
        };
        data.voices.push(record);
        await store(data);
        return summarize(record);
      });
    },

    remove(query) {
      return exclusive(async () => {
        const data = await load();
        const key = normalizeKey(query);
        const index = data.voices.findIndex((record) => keysOf(record).includes(key));
        if (index === -1) return undefined;
        const [removed] = data.voices.splice(index, 1);
        await store(data);
        return summarize(removed);
      });
    },
  };
}
