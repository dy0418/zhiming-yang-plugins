# 服务商事实

核对日期 2026-12-13。标〔核〕的是打开官方文档或官方页面原文核对过的；标〔未核〕的是没查到、或者页面前端渲染抓不到的。价格和条款以服务商控制台为准。超过三个月没复核，或者接口报了本文没写的错，先重新核对官方文档再改代码。

## 怎么选

| | Mureka | Google Lyria 3.5 | ElevenLabs Music |
|---|---|---|---|
| 接口方式 | 异步：提交任务，再轮询 | 同步：一次请求返回 | 同步：直接返回音频文件 |
| 接入地址 | 国内 `api.mureka.cn`，国际 `api.mureka.ai`〔核〕 | `generativelanguage.googleapis.com`〔核〕 | `api.elevenlabs.io`〔核〕 |
| 价格 | 按生成首数计费；生成的单价〔未核〕（更新日志只写了 Remix 用 mureka-9.5 为 ¥3/首〔核〕） | $0.08/首，无免费额度〔核〕 | $0.15/分钟，另每个微调 $1.50〔核〕 |
| 自带歌词 | `lyrics` 字段，上限 5000 字符〔核〕 | 写进 `input`，用段落标签〔核〕 | `composition_plan` 里逐段给〔核〕 |
| 歌词时间戳 | 任务结果自带 `lyrics_sections`，精确到每句〔核〕 | 返回文字块，是歌词或结构描述〔核〕；结构描述的具体格式〔未核〕 | 详细接口可要时间戳；本插件用的普通接口不返回〔核〕 |
| 纯音乐 | 有独立接口〔核〕 | 没有开关，靠提示词说明〔核〕 | 提示词模式下有 `force_instrumental`〔核〕 |
| 指定时长 | 仅 mureka-9.5，120–300 秒整数〔核〕 | 没有参数，长度主要由歌词长度决定〔核〕 | 纯音乐模式 3 秒到 10 分钟；整首上限 5 分钟〔核〕 |
| 支持语言 | 中英日韩葡西德意法俄〔核〕 | 「用哪种语言写提示词，就用哪种语言唱」〔核〕 | 文档建议风格标签用英文〔核〕 |
| 商用 | 官方 FAQ：付费充值生成的内容拥有完整的使用权和商业授权〔核〕 | 商用条款〔未核〕 | 付费计划可商用，免费计划仅限非商用〔核〕 |
| 音频标识 | 末尾加 5 秒音频水印〔核〕 | 所有音频带 SynthID 水印，人耳听不到〔核〕 | 文档未说明；可选 C2PA 签名，本插件未启用 |
| 费用量级（一首 3 分钟） | 〔未核〕 | 约 $0.08 | 约 $0.45 |

选法：国内网络、要歌词字幕和精确切片，优先 Mureka（它带逐句时间戳）；想要更便宜、或者 Mureka 不支持的语言，用 Google Lyria；需要按段控制编曲时用 ElevenLabs，并留意它按分钟计费。

## Mureka

来源：`platform.mureka.ai/docs`（英文 OpenAPI 定义）、`platform.mureka.ai/docs/cn/quickstart`、`cn/faq`、`cn/changelog`、`cn/error-codes`〔核〕。

- 认证：`Authorization: Bearer <API Key>`。国内 Quickstart 的服务器地址是 `https://api.mureka.cn`，英文 OpenAPI 里是 `https://api.mureka.ai`。两边的账号是否通用〔未核〕，所以插件的接入区域是单独的配置项。
- 成曲：`POST /v1/song/generate`，必填 `lyrics`、`model`。`model` 可选 `auto`、`mureka-7.6`、`mureka-o2`、`mureka-8`、`mureka-9`、`mureka-9.5`。`lyrics` 上限 5000 字符，`prompt` 上限 1024 字符。`n` 默认 2、最多 3，按生成首数计费（插件固定传 1）。`gender` 可选 `female` / `male`。`duration` 只有 mureka-9.5 支持，120–300 的整数秒，和其他控制参数不能同用，不满足时返回 400 且不扣费。
- 纯音乐：`POST /v1/instrumental/generate`，必填 `model`，`prompt` 上限 1024 字符。
- 查询：`GET /v1/song/query/{task_id}`（纯音乐是 `/v1/instrumental/query/{task_id}`）。`status` 取值：`preparing`、`queued`、`running`、`streaming`、`succeeded`、`failed`、`timeouted`、`cancelled`。失败原因在 `failed_reason`。
- 结果：`choices[]`，每条有 `url`（MP3）、`flac_url`、`wav_url`（三个地址都有效期 30 天）、`duration`（毫秒）、`lyrics_sections`。`lyrics_sections[].section_type` 取值：`intro`、`verse`、`pre-chorus`、`chorus`、`bridge`、`break`、`outro`；每段带 `start`、`end` 和逐句的 `lines[].start / end / text`。
- 错误：400 参数不正确；401 鉴权失败；403 从不支持的地区访问；429 限流或充值用完；451 参数没有通过安审；500 服务端出错；503 服务过载。错误体形如 `{ "error": { "message": "…" }, "trace_id": "…" }`。
- 并发：同时生成的任务数有上限，按充值档位给〔核〕。
- 标识：更新日志 2025.10.30「生成的歌曲尾部添加 5s 水印音频」；FAQ 说明这是为了遵守国家关于 AI 生成内容的规定〔核〕。
- 商用：FAQ「生成的内容是否可以商用」答「是的。所有通过付费充值 API 调用生成的内容，您拥有完整的使用权和商业授权」〔核〕。细则在其《用户协议》里，本插件没有读那份协议。
- 没有接入的能力：参考音频（`reference_id`）、克隆人声（`vocal_id`）、旋律参考（`melody_id`）、歌曲续写、分轨、Remix、歌词生成接口。它们都在文档里，需要时再按文档加。

## Google Lyria 3.5

来源：`aistudio.google.com/docs/music-generation`、`docs/models/lyria-3.5`、`docs/pricing`〔核〕。

- 接口：`POST https://generativelanguage.googleapis.com/v1beta/interactions`，请求头 `x-goog-api-key`、`Content-Type: application/json`、`Api-Revision: 2026-05-20`。请求体 `{ "model": "lyria-3.5", "input": "…" }`。
- 模型：`lyria-3.5` 整首歌（几分钟，44.1 kHz 立体声，MP3；`response_format: {"type":"audio"}` 可要 WAV）；`lyria-3-clip-preview` 固定 30 秒；`lyria-3-pro-preview` 被定价页归为上一代。`lyria-realtime-exp` 和 Live Music API 在 2026-12-15 关停。
- 自带歌词：把歌词写进 `input`，用 `[Verse 1]`、`[Chorus]`、`[Bridge]` 这样的段落标签；官方建议把歌词和音乐指令分开写。也可以用 `[0:00 - 0:10] Intro: …` 这样的时间戳控制结构。文档说「用哪种语言写提示词，就用哪种语言唱」，所以引导语按歌词的语言写。
- 响应：JSON，`steps[]` 里 `type` 为 `model_output` 的步骤，其 `content[]` 里 `type` 为 `audio` 的块带 base64 的 `data`，`type` 为 `text` 的块是歌词或歌曲结构的描述。
- 限制：所有提示词都过安全过滤，「要求特定歌手的声音」和「生成受版权保护的歌词」会被拦；生成是单轮的，不能靠多轮对话迭代修改。
- 标识：所有生成的音频都带 SynthID 音频水印〔核〕。
- 商用条款〔未核〕：商用前让用户自己确认 Gemini API 的条款。

## ElevenLabs Music

来源：`elevenlabs.io/docs/api-reference/music/compose`、`compose-detailed`、`elevenlabs.io/pricing/api`、`elevenlabs.io/terms-of-use`〔核〕。

- 接口：`POST https://api.elevenlabs.io/v1/music`，请求头 `xi-api-key`。成功时直接返回音频文件（默认 MP3，v2 模型是 48 kHz 192 kbps）；参数不对时返回 422，`detail` 是数组。另有 `/v1/music/detailed`，返回带元数据的 multipart 响应，本插件没有用它。
- 模型：`music_v1`（接口默认）、`music_v2`、`music_v2_5`。
- 提示词模式：`prompt` + 可选的 `music_length_ms`（3000–600000）、`force_instrumental`。这时歌词由模型自己写。
- 编排模式（自带歌词）：和 `prompt` 互斥。
  - `music_v1`：`composition_plan.positive_global_styles`、`negative_global_styles`（必填数组）、`sections[]`。每个 section 有 `section_name`（1–100 字符）、`positive_local_styles`、`negative_local_styles`（必填数组）、`duration_ms`（3000–120000）、`lines`（最多 30 行，每行最多 200 字符）。
  - `music_v2`、`music_v2_5`：`composition_plan.chunks[]`。每个 chunk 有 `text`（可带 `[Verse 1]` 段名、歌词行、花括号里的行内指示，最多 30 行、每行 200 字符）、`duration_ms`（3000–120000）、`positive_styles`、`negative_styles`、`context_adherence`（low / medium / high）。文档说第一个块的风格标签最重要，建议至少 6–7 个，并且用英文。
- 价格：每分钟 $0.15，每个微调 $1.50；时长上限 5 分钟〔核〕。
- 商用：定价页写「Commercial use licensing on Starter+ plans」；使用条款写免费用户只能用于非商业目的，付费用户可用于商业用途，都要遵守其禁止使用政策〔核〕。
- 没有验证的点：纯器乐段落（前奏、间奏）按空歌词段传入是否被接受。如果返回 422，把 `[Intro]`、`[Interlude]` 段删掉再试。

## 没有接入的

- **MiniMax 音乐生成**：官方文档写明自 2026-08-20 起，付费接口（音乐生成、歌词生成）不再面向新用户提供，历史付费用户可继续使用，免费接口已停止服务；需要自己部署开源的 MiniMax Music 3〔核〕。所以没有接入。
- **Suno**：`platform.suno.com` 存在，是官方的 API 平台，但文档在登录墙后，接口契约〔未核〕；帮助中心有「Suno MCP」栏目（把 Suno 接到 AI 助手），具体接法〔未核〕。用户在 Suno 网页端生成的歌，可以用 `take-add` 登记进项目。
- **Riffusion**：`riffusion.com` 现在跳转到 Google Flow Music 的帮助页〔核〕，是面向消费者的产品，没有查到公开接口。

## 接口变了怎么办

工具返回的错误里带着服务商的原话和 trace_id。如果出现了本文没写的状态码或字段：

1. 打开上面的来源页面重新核对，以官方文档为准。
2. 改 `mcp/lib/providers/` 下对应的适配器，同步更新本文和 `plugin.json` 里的说明。
3. 跑 `npm test`：假服务商是按本文的契约写的，契约变了要一起改。
