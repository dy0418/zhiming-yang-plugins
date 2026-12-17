# AI 音乐爆款全链路（ai-music-hit-pipeline）

Cursor 插件：从一个想法到一首能发的歌。立项选题、写歌词并体检、生成风格提示词、调用 Mureka、Google Lyria 3.5 或 ElevenLabs 生成歌曲、审听评分卡、短视频切片和歌词字幕、发布包、数据复盘，八个阶段每一步都落成工作区 `ai-music/<项目>/` 下的文件，可以整条链跑、只跑一段，或者断点续跑。

## 能做什么

- **歌词体检**：段落结构、钩子句是否重复、韵脚（按十三辙）、行长和可唱性、时长估算、三家接口的字数限制
- **提示词**：从立项文件和歌词生成三家服务商的请求体，长度限制和参数搭配在发请求前就拦住
- **生成**：一个 MCP 工具调用生成 1 首并登记进项目；Mureka 的异步任务可以分多次等待，不重复提交
- **音频检测**：时长、响度、真峰值、首尾静音（需要本机的 ffmpeg）
- **切片**：围绕副歌给出 15 / 30 / 60 秒的窗口并切出 MP3；用逐句时间戳生成 LRC 和 SRT 字幕
- **评分与复盘**：发布前的规则估分，发布后的比率和基线对比
- **状态**：每个阶段核对产物后才能标记完成，中断了随时接着做

## 配置

安装后打开「设置 → 插件 → AI 音乐爆款全链路」的配置区，至少填一家的密钥：

| 配置项 | 说明 |
| --- | --- |
| Mureka API Key | `platform.mureka.cn`（国内）或 `platform.mureka.ai`（国际）的密钥；按生成首数计费，付费生成的内容官方说明可商用 |
| Mureka 接入区域 | `cn` 走 `api.mureka.cn`，`ai` 走 `api.mureka.ai` |
| Mureka 模型 | 默认 `auto`；只有 `mureka-9.5` 支持指定时长 |
| Google API Key | Gemini API 的密钥，用于 Lyria 3.5；官方价格 $0.08/首，无免费额度 |
| ElevenLabs API Key | `elevenlabs.io` 的密钥；音乐每分钟 $0.15，商用授权从 Starter 付费计划起 |
| 默认服务商 | `auto` 时按 Mureka、Google、ElevenLabs 的顺序取第一个已填密钥的 |

密钥只通过环境变量交给 MCP 进程，不写入任何文件。脚本和 `probe`、`clip` 另外需要 Node 20 以上和 ffmpeg（没有 ffmpeg 时歌词、提示词、切片方案、评分、复盘都能用）。

## 工具

| 工具 | 作用 |
| --- | --- |
| `music_providers` | 哪家已配置密钥、各自的模型、价格、商用授权和音频标识说明 |
| `generate_music` | 生成 1 首并登记进项目的 `takes/`；可以直接传参，也可以给 `prompts.json` 的路径 |
| `get_music_task` | 继续等 Mureka 的异步任务并下载结果，不重新提交 |
| `probe_audio` | 时长、采样率、响度、真峰值、首尾静音 |

## 结构

```text
ai-music-hit-pipeline/
├── .cursor-plugin/plugin.json     清单与配置项
├── .mcp.json                     MCP 服务声明（密钥经环境变量注入）
├── mcp/
│   ├── server.mjs                stdio MCP 服务，零依赖，Node 20 及以上
│   └── lib/
│       ├── tools.mjs             四个工具：校验、保存、轮询
│       ├── http.mjs              超时、取消、限长、拒绝重定向
│       ├── fsx.mjs               工作区内的读写
│       └── providers/            mureka、google、elevenlabs 三个适配器
├── skills/ai-music-hit-pipeline/
│   ├── SKILL.md                  八个阶段怎么跑
│   ├── references/               立项、歌词、提示词、生成与审听、切片与发布、复盘、服务商事实、合规、命令速查
│   └── scripts/music.mjs         命令行：init / status / lyric-check / prompt-build / take-add / probe / cut-plan / clip / score / metrics
└── test/                         自测与变异检验
```

## 自测

```bash
npm test
node test/mutate.mjs --check
```

`npm test` 起本地的假服务商，用真实的 stdio MCP 协议跑通整条链路，并把手册里的每条命令在真实项目里执行一遍；不需要密钥和网络。`test/mutate.mjs` 是变异检验：把代码逐个改坏一处，看测试能不能抓到。

## 核实状态（2026-12-13）

- 三家服务商的接口契约、价格、错误码，按官方文档原文核对过；MiniMax 的音乐接口已不对新用户开放，Suno 的接口文档在登录墙后，都没有接入。逐条清单见 `references/providers.md`。
- 《人工智能生成合成内容标识办法》的条文和强制性国标 GB 45438-2025 的状态，按官方原文核对过。见 `references/compliance.md`。
- **没有在真实接口上跑过**：这台机器上没有这三家的密钥，自测走的是按官方契约写的假服务商。第一次用真实密钥生成时请先生成 1 首。
- **各平台（抖音、视频号、小红书、B 站、网易云、QQ 音乐等）关于 AI 音乐的规则没有收录**：没有拿到官方原文。技能要求发布前现查。
- ElevenLabs 按空歌词段传入纯器乐段落是否被接受、Lyria 返回的结构描述的具体格式，都没有核实。

## 说明

- 每次生成都产生费用，工具不会自动重试；提交前技能会先把服务商、模型、条数和费用告诉用户。
- 插件不做去水印。服务商加的音频标识和数字水印原样保留；发布时在平台上声明 AI 生成，这是《标识办法》第十条的要求。
- 代理听不到声音。审听评分卡是给试听的人填的，代理只转述检测数据。
- 估分是按规则算的，用来找短板，不是播放量预测。
