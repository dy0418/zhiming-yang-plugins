# 角色配音（role-voice-tts）

Cursor 插件：用指定角色的原声把文字合成成语音。给一段参考音频就能克隆出音色并登记成角色名，之后说「用某某的声音念这段」即可。接入智谱 GLM-TTS、MiniMax 和 Fish Audio 三家服务商。

## 能做什么

- 克隆角色音色：从一段参考音频复刻，按角色名和别名登记，之后按名字调用
- 生成语音：控制情绪、语速、音高（取决于服务商），保存为 mp3 或 wav
- 找现成的音色：Fish Audio 公共音色库按角色名搜索，或直接绑定服务商已有的音色 ID
- 多角色对白：逐句生成、按编号保存

## 配置

安装后打开「设置 → 插件 → 角色配音」的配置区，至少填一家的密钥：

| 配置项 | 说明 |
| --- | --- |
| 智谱 API Key | bigmodel.cn 的密钥。语音模型不在编程套餐内，需要账户有余额 |
| MiniMax API Key | MiniMax 开放平台的密钥。声音复刻要求账号已实名认证 |
| Fish Audio API Key | fish.audio 的密钥。国内网络通常需要代理 |
| 默认服务商 | `auto` 时按智谱、MiniMax、Fish Audio 的顺序取第一个已填密钥的 |

密钥只通过环境变量交给 MCP 进程，不写入任何文件。也可以直接设环境变量 `ZHIPU_API_KEY`、`MINIMAX_API_KEY`、`FISH_AUDIO_API_KEY`。

代理不是 TUN（全局）模式时，MCP 进程不会走系统代理。Node 22.21 及以上可以在 MCP 环境里加 `NODE_USE_ENV_PROXY=1` 并设 `HTTPS_PROXY`。

## 工具

| 工具 | 作用 |
| --- | --- |
| `list_voices` | 查看已登记的角色、哪些服务商可用；可联网查服务商的音色 |
| `clone_voice` | 从参考音频克隆并登记，需要确认已获得声音本人授权 |
| `register_voice` | 把已有的音色 ID 登记成角色，不克隆 |
| `generate_speech` | 按角色合成语音并保存到工作区 |
| `remove_voice` | 从音色库删除角色 |

音频默认保存在工作区的 `generated-audio/` 下，不会覆盖已有文件。

## 结构

```text
role-voice-tts/
├── .cursor-plugin/plugin.json     清单与配置项
├── .mcp.json                     MCP 服务声明（密钥经环境变量注入）
├── mcp/
│   ├── server.mjs                stdio MCP 服务，零依赖，Node 20 及以上
│   └── lib/
│       ├── tools.mjs             五个工具：参数校验、组装结果
│       ├── registry.mjs          角色音色库
│       ├── audio.mjs             音频格式识别与时长估算
│       ├── fsx.mjs               工作区内的读写
│       ├── http.mjs              超时、取消、限长
│       └── providers/            zhipu、minimax、fishaudio 三个适配器
├── skills/role-voice-tts/        技能说明与服务商参考
└── test/                         自测
```

## 自测

```bash
npm test
```

用按官方接口契约实现的本地假服务商，走真实的 stdio MCP 协议跑通整条链路，不需要密钥和网络。

## 说明

- 克隆和合成由服务商按量计费。失败后工具不会自动重试。
- 参考音频只会发往所选的服务商。克隆出的音色归当前服务商账号所有。
- 请只克隆已获得授权的声音；对外发布 AI 生成的声音时按平台要求标明。
