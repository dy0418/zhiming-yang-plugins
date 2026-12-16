# 03 提示词

读：`brief.json`、`lyrics.md`、`lyric-report.json`。写：`prompts.json`。

风格写进 `brief.json` 的 `style`，歌词就是 `lyrics.md`，然后一条命令生成三家服务商的请求体：

```shell
node "<本技能目录>/scripts/music.mjs" prompt-build "ai-music/<slug>"
```

脚本会去掉行尾的韵脚注释、把段落标签统一成英文写法、检查各家的字数和段长限制，并算出大概的费用。这一份讲的是 `style` 里该怎么写。

## 风格提示词的公式

```text
曲风, 子风格或年代, 情绪, 乐器与编配, 人声特征, 速度, 制作质感
```

例子：

```text
mandopop, city pop, warm, gentle, acoustic guitar, soft piano, 88 bpm, clean 2020s pop production
```

## 写得具体

- 不写「大气」「感人」「高级」这类听不出来的词。写能听出来的东西：什么乐器、什么节奏、人声什么质感、空间是大是小。
- 一类一到三个标签，总共七到十二个。堆得多并不等于控制得准。
- 想要的写成正向标签；不想要的写进 `style.avoid`（ElevenLabs 会用它做负面标签）。其他两家没有负面参数，所以 `avoid` 里的东西不要和正向标签互相矛盾。
- 不写歌手的名字、乐队的名字、歌名。用特征描述代替：「 airy female vocal, high register」而不是「像某某唱的」。

## 人声怎么描述

从五个方面挑着写：

- 性别：`male vocal`、`female vocal`
- 音域：`high register`、`low register`、`warm alto`、`bright tenor`
- 质感：`airy`、`breathy`、`raspy`、`smooth`、`nasal`
- 唱法：`chest voice`、`falsetto`、`belted chorus`、`spoken word`、`rap verse`
- 空间和叠加：`close-mic`、`dry vocal`、`stacked harmonies`、`choir`

Mureka 另有一个 `style.vocals.gender` 参数，它会变成接口的 `gender` 字段。

## 常用标签

下面是通用的音乐词汇，用来找词，不是哪家服务商的官方列表。

| 类别 | 标签 |
|---|---|
| 曲风 | pop, mandopop, ballad, folk, indie pop, city pop, r&b, hip-hop, trap, edm, house, synth-pop, lo-fi, ambient, cinematic, acoustic, rock, jazz, country |
| 国风 | chinese style, pentatonic melody, guzheng, erhu, dizi, pipa, chinese drum |
| 情绪 | warm, gentle, sad, melancholic, nostalgic, hopeful, uplifting, energetic, dreamy, romantic, lonely, cathartic, playful, dark, epic |
| 乐器 | acoustic guitar, electric guitar, piano, synth pad, strings, drums, 808 bass, upright bass, saxophone, trumpet, harmonica, handclaps, backing vocals |
| 制作 | clean mix, lo-fi texture, analog warmth, modern pop production, 80s reverb, minimal arrangement, full arrangement, radio-ready |
| 节奏 | slow tempo（60–72）、mid tempo（80–100）、fast tempo（120 以上）；`style.tempo` 直接填 BPM 数字更准 |

给 ElevenLabs 的标签要用英文（它的文档这样建议）。给 Mureka 和 Google 用中文或英文都可以；Google 的引导语会和歌词用同一种语言。

## 三家的差别

细节和限制都在 `providers.md`，这里只列写法上的不同：

| | 风格写在哪 | 歌词写在哪 | 要注意 |
|---|---|---|---|
| Mureka | `prompt`，上限 1024 字符 | `lyrics` 字段，段落标签 | 每次只生成 1 首；`duration` 只在 mureka-9.5 上有效 |
| Google Lyria | `input` 开头的引导语 | `input` 里，`[Verse 1]` 这样的标签 | 要求特定歌手的声音、或受版权保护的歌词会被拦 |
| ElevenLabs | 风格标签数组，英文 | `composition_plan` 里的 `sections`（v1）或 `chunks`（v2） | 每段 3 到 120 秒、最多 30 行、每行最多 200 字符 |

`style.chorus` 里写的标签只会加到副歌段上，例如 `full arrangement, layered backing vocals`。

## 一稿多版

想比较不同版本时，每一版只改一个变量，否则试听出来也不知道是哪个起的作用：

| 想验证什么 | 只改什么 |
|---|---|
| 钩子句好不好记 | 歌词（`lyrics.md`） |
| 曲风对不对路 | `style.genre`、`subgenres` |
| 人声合不合适 | `style.vocals` |
| 快慢 | `style.tempo` |

改完重新 `prompt-build`。文件名不变，想保留上一版就先把 `prompts.json` 改名留底。

## 纯音乐

`brief.json` 里 `instrumental` 设为 `true`，不需要歌词。三家都会按纯音乐生成：Mureka 走纯音乐接口，ElevenLabs 打开纯音乐开关，Google 没有开关，脚本会在输入里写明「纯音乐，没有人声」。`style` 要写得更足，因为没有歌词分担信息。

## 完成标准

- `brief.json` 的 `style.genre` 不为空，标签具体、没有歌手名。
- `prompt-build` 没有报错；它的提醒（比如「只有 mureka-9.5 支持 duration」）都看过。
- `prompts.json` 里三家的请求体都生成了，费用估算记下来，报数给用户时要用。
- 然后 `done <目录> prompts`。
