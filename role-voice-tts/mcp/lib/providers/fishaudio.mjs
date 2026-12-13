// Fish Audio（api.fish.audio）：S3 Pro 等模型的语音合成、音色库搜索、快速克隆。
// 接口契约（2026-12 核对，openapi.json 取自官方文档仓库）：
//   POST /v1/tts              → 直接返回音频字节；模型用请求头 model 指定；reference_id 选音色
//   GET  /model?title=关键词   → 搜索公共音色库（实测不需要密钥）；self=true 取自己创建的音色
//   POST /model               → multipart：type=tts、train_mode=fast、voices=参考音频，克隆出一个私有音色，返回 _id
// 错误体是 {"status","message","reason"}；429 表示并发已满，没有 Retry-After，只能稍后再试。
// 情绪不靠参数，而是在文本里写 [bracket] 提示（如 [angry]），s3-pro 和 s2 系列都支持。
import { HttpError } from "../http.mjs";
import { audioInfo, sniffAudio } from "../audio.mjs";
import { Cancelled, ToolError } from "../errors.mjs";
import { cleanEnv, serverText, serverToken } from "../text.mjs";
import { failure, httpFailure, resolveOrigin } from "./shared.mjs";

const DEFAULT_ORIGIN = "https://api.fish.audio";
const DEFAULT_MODEL = "s3-pro";
// 官方没写单次文本上限（服务端会自动分段）。这里按一次调用能在一个超时周期内生成完的量设上限。
const MAX_TEXT_CHARS = 3000;
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const TRAINING_POLL_TIMES = 10;
const TRAINING_POLL_INTERVAL_MS = 2000;

const MODELS = ["s3-pro", "s3-pro-free", "s2.1-pro", "drama-3", "s2-pro", "s1"];

const STATUS_TEXT = Object.assign(Object.create(null), {
  400: "请求不合法（文本或参数有问题）",
  401: "Fish Audio API Key 无效或没有配置",
  402: "Fish Audio 余额不足，或这把 Key 的消费上限已到",
  403: "没有权限使用这个音色（可能是别人的私有音色）",
  404: "音色不存在（可能已删除，或是别人的私有音色）",
  413: "参考音频过大",
  429: "Fish Audio 并发已满，请稍后再试",
  503: "Fish Audio 服务暂时不可用，请稍后再试",
});

// Fish 用 HTTP 状态码表达错误大类：包成和智谱一致的 {error:{code,message}} 再交给统一的翻译。
function fail(action, error) {
  if (error instanceof Cancelled) return error;
  if (error instanceof HttpError) {
    const body = error.body && typeof error.body === "object" ? error.body : {};
    const message = body.message ?? (typeof error.body === "string" ? error.body : "");
    return failure(action, new HttpError(error.status, { error: { code: String(error.status), message } }), STATUS_TEXT);
  }
  return failure(action, error, STATUS_TEXT);
}

function count(value) {
  const number = Number(value);
  return value !== undefined && value !== null && value !== "" && Number.isFinite(number) ? number.toLocaleString("en-US") : undefined;
}

function pause(ms, signal) {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
  });
}

export function createFishAudio({ env, http }) {
  const apiKey = () => cleanEnv(env.ROLE_TTS_FISH_API_KEY) ?? cleanEnv(env.FISH_AUDIO_API_KEY) ?? cleanEnv(env.FISH_API_KEY);
  const origin = () => resolveOrigin("ROLE_TTS_FISH_BASE_URL", env.ROLE_TTS_FISH_BASE_URL, DEFAULT_ORIGIN);
  const defaultModel = () => cleanEnv(env.ROLE_TTS_FISH_MODEL) ?? DEFAULT_MODEL;
  const auth = () => ({ Authorization: `Bearer ${apiKey()}` });

  async function synthesize({ text, voiceId, options, signal }) {
    const model = options.model ?? defaultModel();
    // 工具参数里的 model 在 tools.mjs 校验过；这里挡的是插件配置里填错的默认模型。
    if (!MODELS.includes(model)) {
      throw new ToolError(`插件配置里的「Fish Audio 合成模型」${serverToken(model, 64)} 不是可用值，可用：${MODELS.join("、")}。请在插件配置里改正。`);
    }
    const format = options.format === "wav" ? "wav" : "mp3";
    // 情绪提示放在文本开头；提示里的方括号去掉，免得拼出嵌套的标签。
    const cue = options.emotion?.replace(/[[\]]/g, "").trim();
    const body = {
      text: cue ? `[${cue}] ${text}` : text,
      format,
      ...(format === "mp3" ? { mp3_bitrate: 128 } : {}),
      reference_id: voiceId,
    };
    if (options.speed != null) body.prosody = { speed: options.speed };
    if (options.language) body.language = options.language;
    const bytes = await http
      .bytes(`${origin()}/v1/tts`, {
        headers: { ...auth(), "Content-Type": "application/json", model },
        body: JSON.stringify(body),
        signal,
      })
      .catch((error) => {
        throw fail("语音合成", error);
      });
    const actual = sniffAudio(bytes);
    if (!actual) throw new ToolError("Fish Audio 返回的内容不是音频，没有保存。");
    const info = audioInfo(bytes, actual);
    return {
      bytes,
      format: actual,
      sampleRate: info?.sampleRate,
      durationMs: info?.durationMs,
      characters: Array.from(text).length,
      warnings: [],
    };
  }

  async function cloneVoice({ name, audio, transcript, signal }) {
    // API 创建的音色固定是私有的（设成 public 会被降级），不会出现在公共音色库里。
    const form = new FormData();
    form.append("type", "tts");
    form.append("title", name);
    form.append("train_mode", "fast");
    if (transcript) form.append("texts", transcript);
    form.append("voices", new Blob([audio.bytes], { type: audio.mime }), audio.filename);
    const created = await http
      .json(`${origin()}/model`, { headers: auth(), body: form, signal })
      .catch((error) => {
        throw fail("克隆音色", error);
      });
    const modelId = created.json?._id;
    if (typeof modelId !== "string" || !modelId) throw fail("克隆音色", httpFailure(created));

    // fast 模式通常创建完就是 trained；个别还在 created 状态时查几次再回。
    let state = created.json.state;
    for (let attempt = 0; state === "created" && attempt < TRAINING_POLL_TIMES; attempt++) {
      await pause(TRAINING_POLL_INTERVAL_MS, signal);
      const fetched = await http
        .json(`${origin()}/model/${encodeURIComponent(modelId)}`, { method: "GET", headers: auth(), signal })
        .catch((error) => {
          throw fail("克隆音色", error);
        });
      if (fetched.json?.state) state = fetched.json.state;
    }
    if (state === "failed") {
      throw new ToolError("克隆音色失败：Fish Audio 没能从这段参考音频里训练出音色，换一段更长、更干净的单一说话人录音再试。");
    }
    return {
      voiceId: modelId,
      remoteName: name,
      note:
        state === "trained"
          ? undefined
          : "Fish Audio 还在处理这个音色，稍等片刻再用 generate_speech 试；如果报音色不存在，等几秒重试。",
    };
  }

  async function listVoices({ query, signal }) {
    // 有关键词：搜公共音色库（匹配标题、描述、标签），按使用量排序；没有关键词：列出自己创建的音色。
    const params = new URLSearchParams({ page_size: "30", page_number: "1" });
    if (query) {
      params.set("title", query);
      params.set("sort_by", "task_count");
    } else {
      params.set("self", "true");
    }
    const listed = await http
      .json(`${origin()}/model?${params}`, { method: "GET", headers: auth(), signal })
      .catch((error) => {
        throw fail("查询音色", error);
      });
    if (!Array.isArray(listed.json?.items)) throw fail("查询音色", httpFailure(listed));
    return listed.json.items
      .filter((item) => item && typeof item._id === "string")
      .map((item) => {
        const facts = [
          [].concat(item.languages ?? []).map((code) => serverText(code, 12)).join("/"),
          count(item.task_count) && `使用 ${count(item.task_count)} 次`,
          count(item.like_count) && `${count(item.like_count)} 赞`,
          serverText(item.author?.nickname, 40),
        ].filter(Boolean);
        return {
          voiceId: item._id,
          name: serverText(item.title, 60),
          kind: query ? "library" : "clone",
          description: `${facts.join(" · ")} · ${query ? (item.licensed ? "平台标记为已授权" : "社区上传，未标记授权") : "当前账号创建的音色"}`,
        };
      });
  }

  return {
    id: "fishaudio",
    label: "Fish Audio",
    caps: { maxTextChars: MAX_TEXT_CHARS, models: MODELS, formats: ["mp3", "wav"], emotion: "cue", pitch: false, language: true, volume: false },
    reference: { formats: ["mp3", "wav", "m4a", "opus"], maxBytes: MAX_REFERENCE_BYTES, minSeconds: 10, maxSeconds: 0, strictSeconds: false },
    configured: () => Boolean(apiKey()),
    missingKey:
      "没有配置 Fish Audio API Key：在插件配置里填写「Fish Audio API Key」，或设置环境变量 FISH_AUDIO_API_KEY，然后新建任务再试。Key 在 fish.audio 的 API Keys 页面创建。",
    defaultModel,
    synthesize,
    cloneVoice,
    listVoices,
  };
}
