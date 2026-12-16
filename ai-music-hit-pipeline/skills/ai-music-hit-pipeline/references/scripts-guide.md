# 命令与工具速查

脚本在本技能目录的 `scripts/music.mjs`，需要 Node 20 以上。路径一律相对工作区根目录。`node music.mjs --help` 查看全部命令。

退出码：0 成功；1 歌词体检有 error（只有 `lyric-check` 会用）；2 用法或数据错误，原因打印在 stderr。

## 状态

### doctor

检查本机的 ffmpeg。没有它，`probe` 和 `clip` 用不了，其余命令不受影响。

```shell
node "<本技能目录>/scripts/music.mjs" doctor
```

### init

建项目，生成 `project.json`、`brief.json`、`brief.md`、`lyrics.md` 的模板和 `takes/`、`clips/` 目录。项目已存在时拒绝。

```shell
node "<本技能目录>/scripts/music.mjs" init "ai-music/late-night-store" --title "晚风吹过便利店" [--language zh] [--instrumental]
```

### status

八个阶段的进度、缺哪些产物、下一步做什么。刚建档时立项和歌词还是模板，会标「还是模板」。

```shell
node "<本技能目录>/scripts/music.mjs" status "ai-music/late-night-store"
```

### done / reopen

`done` 核对产物后才标记完成。`reopen` 把一个阶段改回待办，它之后已完成的阶段标成「需重做」。

```shell
node "<本技能目录>/scripts/music.mjs" done "ai-music/late-night-store" lyrics
node "<本技能目录>/scripts/music.mjs" done "ai-music/late-night-store" review --allow-missing --note "未经人试听"
node "<本技能目录>/scripts/music.mjs" reopen "ai-music/late-night-store" lyrics
```

阶段 id：`brief`、`lyrics`、`prompts`、`generate`、`review`、`cut`、`release`、`metrics`。

## 歌词

### lyric-check

歌词体检。`--target-seconds` 给了就和目标时长比，`--long-line` 放宽行长的上限（说唱用）。`--json` 不带值时把报告写到歌词文件旁边的 `lyric-report.json`，带值就写到指定路径。

```shell
node "<本技能目录>/scripts/music.mjs" lyric-check "ai-music/late-night-store/lyrics.md" --target-seconds 170 --json
```

报告里有：段落表和估算的起止时间、钩子句、副歌首次出现的时间、韵脚统计、问题清单（error / warn / info）、三家接口的限制是否满足。

## 提示词

### prompt-build

由 `brief.json` 和 `lyrics.md` 生成 `prompts.json`，里面是三家服务商的请求体、费用估算和提醒。`--provider` 只看其中一家；`--json` 改写到的路径。

```shell
node "<本技能目录>/scripts/music.mjs" prompt-build "ai-music/late-night-store"
```

立项或歌词有致命问题时退出码 2，并说明改哪里。

## 生成结果

### take-add

把一条音频登记进项目的 `takes/`，编号从 t001 开始。网页端生成的歌这样进入流水线。

```shell
node "<本技能目录>/scripts/music.mjs" take-add "ai-music/late-night-store" --file "下载/take.mp3" --provider mureka --model mureka-9.5 --sections "下载/task.json" --hook "别怕天黑我陪你走" --note "网页端生成"
```

- `--sections`：歌词时间戳的 JSON，给 Mureka 的 `lyrics_sections` 数组或整份任务结果都行。
- `--duration-sec`：时长（秒）。不填时有 ffmpeg 就自动量。
- `--hook`：钩子句。不填时，切片方案会用时间戳里重复最多的那句。

### probe

时长、采样率、响度、真峰值、开头和结尾的静音。需要 ffmpeg。`--json` 的规则同上，默认写到音频旁边的 `<文件名>.probe.json`。

```shell
node "<本技能目录>/scripts/music.mjs" probe "ai-music/late-night-store/takes/t001.mp3"
```

## 切片

### cut-plan

每个目标长度给一个切片窗口，有逐句时间戳时同时生成歌词字幕。默认写到 `cut-plan.json` 和 `clips/<take>-lyrics.lrc`、`.srt`。

```shell
node "<本技能目录>/scripts/music.mjs" cut-plan "ai-music/late-night-store" --take t001 [--lengths 15,30,60] [--lead 1]
```

`--lead` 是副歌开始前预留的秒数，`0` 表示直接从人声开始。

### clip

按方案切出一段 MP3。需要 ffmpeg。`--dry-run` 只打印要执行的命令；`--start` 自己指定起点（秒）。

```shell
node "<本技能目录>/scripts/music.mjs" clip "ai-music/late-night-store" --take t001 --length 15 --dry-run
node "<本技能目录>/scripts/music.mjs" clip "ai-music/late-night-store" --take t001 --length 15
node "<本技能目录>/scripts/music.mjs" clip "ai-music/late-night-store" --take t001 --length 30 --start 52.4
```

输出在 `clips/<take>-<长度>s-<起点>.mp3`，文件注释里写明是 AI 生成歌曲的片段。

## 评分与复盘

### score

发布前的潜力估分（0 到 100）。确定性部分来自歌词体检和立项，主观部分来自 `brief.json` 的 `ratings`（审听之后才填）。`--take` 加上这条音频的检测结果。

```shell
node "<本技能目录>/scripts/music.mjs" score "ai-music/late-night-store" [--take t001] [--json]
```

估分用来找短板，不是播放量预测。

### metrics

发布后的数据复盘。`--file` 是数据表（CSV 或 JSON 数组），格式见 `06-metrics.md`。

```shell
node "<本技能目录>/scripts/music.mjs" metrics "ai-music/late-night-store" --file "ai-music/late-night-store/metrics.csv" [--json]
```

## 生成工具（MCP）

密钥在插件设置里配置，命令行里没有密钥。工具不存在时，用上面的 `take-add` 登记用户在网页端生成的结果。

| 工具 | 做什么 |
|---|---|
| `music_providers` | 哪家已配置密钥、各自的模型、价格、授权和标识说明 |
| `generate_music` | 生成 1 首并登记进 `takes/`。参数直接传，或给 `plan`（`prompts.json` 的路径） |
| `get_music_task` | 继续等 Mureka 的异步任务并下载结果。不重新提交 |
| `probe_audio` | 和 `probe` 命令相同 |

`generate_music` 的常用参数：`provider`、`plan`、`project_dir`、`poll_seconds`（0 到 240，0 表示提交后立即返回）。不传 `project_dir` 时，结果存进 `plan` 所在的项目；连 `plan` 也没有时存进 `ai-music/_takes/`。

## 自测

在插件目录下运行：

```shell
npm test
```

它起本地的假服务商，用真实的 stdio 协议驱动生成工具，不需要密钥和网络。接口契约变了要同步改 `test/helpers.mjs` 里的假服务商。
