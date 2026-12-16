# 01 立项

读：用户给的 idea、歌名、一句词、参考方向；需要时联网调研。写：`brief.json`（给脚本用）、`brief.md`（给人看）。

这一阶段要回答四个问题。回答不了就不急着写词，先问用户或先调研：

1. **给谁听？** 一句能描述出来的人群，而不是「所有人」。
2. **在哪播？** 短视频的背景音乐、音乐平台的完整版、品牌片、游戏，不同去向决定了歌的长度和结构。
3. **什么场景下会被想起、被搜到？** 下班路上、深夜便利店、毕业典礼、堵车、哄睡。场景越具体，歌词越有画面。
4. **为什么会被转发、收藏或反复听？** 是替某群人说了句他们说不出口的话，是刚好能配某类视频，还是旋律一响就忘不掉。这一条就是一句话卖点。

## brief.json 的字段

```json
{
  "title": "晚风吹过便利店",
  "language": "zh",
  "use": "short-video",
  "audience": "一二线城市加班后独自吃宵夜的年轻人",
  "scenario": "晚上十点下班的路上、便利店门口",
  "selling_point": "一句「别怕天黑我陪你走」替沉默的人说出陪伴",
  "instrumental": false,
  "duration_seconds": 170,
  "style": {
    "genre": "mandopop",
    "subgenres": ["city pop", "acoustic ballad"],
    "mood": ["warm", "gentle", "late-night comfort"],
    "tempo": 88,
    "instruments": ["acoustic guitar", "soft piano", "light drums"],
    "vocals": { "gender": "male", "description": "soft breathy male vocal, intimate close-mic" },
    "production": "clean 2020s pop production",
    "era": "",
    "chorus": "full arrangement, layered backing vocals",
    "avoid": ["edm", "autotune"]
  },
  "providers": {
    "mureka": { "model": "mureka-9.5", "region": "cn" },
    "google": { "model": "lyria-3.5", "format": "mp3" },
    "elevenlabs": { "model": "music_v1" }
  },
  "ratings": { "hook": null, "title": null, "emotion": null, "style": null }
}
```

| 字段 | 写什么 | 注意 |
|---|---|---|
| `title` | 歌名，暂定也行 | 没填会提示，不报错 |
| `language` | `zh`、`en`、`ja` 等 | Mureka 公布支持中英日韩葡西德意法俄 |
| `use` | `short-video` 短视频、`streaming` 流媒体发行、`brand` 品牌或活动、`bgm` 纯音乐或氛围、`game` 游戏影视配乐、`other` | 影响估分里「与目标匹配」的算法 |
| `audience`、`scenario`、`selling_point` | 上面四个问题的答案 | 写给自己和审听的人看 |
| `instrumental` | `true` 是纯音乐 | 纯音乐不需要歌词 |
| `duration_seconds` | 目标时长（秒） | 只有 Mureka 的 mureka-9.5 有精确参数；其他家靠歌词长度 |
| `style.genre` | 主曲风 | 必须写，否则模型自己猜 |
| `style.subgenres`、`mood`、`instruments` | 标签数组 | 标签写法见 `03-prompting.md`；给 ElevenLabs 的要用英文 |
| `style.tempo` | `slow`、`mid`、`fast` 或 BPM 数字 | |
| `style.vocals.gender` | `female`、`male`、`any` | Mureka 有对应的参数 |
| `style.vocals.description` | 人声的特征 | 用特征描述，不写歌手的名字 |
| `style.production`、`style.era` | 制作质感、年代感 | 可空 |
| `style.chorus` | 副歌段额外的风格 | ElevenLabs 会把它加到副歌段上 |
| `style.avoid` | 不想要的东西 | ElevenLabs 的负面标签 |
| `providers` | 各家用哪个模型 | Mureka 的 `region`：`cn` 国内账号，`ai` 国际账号 |
| `ratings` | 主观评分，1–5 | 审听之后才填，之前留 `null` |

## 题材从哪来

下面是常见的方向，用来打开思路，不是数据结论。每个方向都要落到具体的人群和场景：

- **情绪共鸣**：遗憾、治愈、乡愁、成长、告别、和解。越具体越动人，「我想你」不如「你留下的外套我还没洗」。
- **场景功能**：开车、睡前、健身、婚礼、毕业、亲子、宠物、节日。这类歌的价值在于「刚好能配这个场景」。
- **情绪出口**：吐槽、发疯、反差、爽感。适合短视频传播，但要守底线，不写违法违规和侮辱性的内容。
- **人群身份**：某座城市、某个行业、某种处境的人（外卖骑手、护士、小镇青年、新手爸妈）。
- **时间节点**：过年、开学、毕业季、世界杯、某部剧热播。有节点就要赶在节点前面做完，并联网确认节点的日期。
- **地域与方言**：方言演唱有很强的身份认同，但要确认所选的模型唱不唱得好这种语言。
- **功能性音乐**：品牌曲、游戏配乐、纯音乐氛围。要求是「不抢戏、能循环」。

要追热点就联网查，把来源链接和日期写进 `brief.md`。查不到的不要写成事实。

## 一句话卖点

把「为什么会被转发」写成一句普通用户会说的话，不超过 25 个字。它同时是后面写钩子句和写标题文案的种子：

- 「一句『别怕天黑我陪你走』替沉默的人说出陪伴」
- 「给每一个凌晨两点还没睡的人」
- 「开车听，越听越开快的那种」

写不出来，说明这首歌还没有非做不可的理由，回到方向选择。

## 目标时长和形态

- 短视频优先的成曲：2 分半到 3 分半。前奏要短，副歌本身要够 15 秒以上，方便直接切出来用。
- 流媒体完整版：3 到 4 分钟，结构完整。
- 纯音乐：按用途定，氛围类的 2 到 4 分钟。
- 模型实际唱多长不由人完全控制，`duration_seconds` 是目标，不是保证。

## 停下来让用户选

给出两三个真正不同的方向（题材、人群、情绪至少有一项不同），每个写：

- 一句话卖点
- 一句最大的风险（比如「题材太挤，同类的歌很多」）
- 推荐项和推荐理由

用户选定后再写 `brief.md`。用户说「你定」时取推荐项，并在 `brief.md` 开头注明「代选，可改」。

## brief.md 的结构

```markdown
# 歌名（立项）

给 AI 音乐爆款全链路用的立项说明。结构化的内容在同目录的 brief.json 里。

## 一句话卖点

## 给谁听、在哪播

## 四个问题的答案

## 选题依据
（为什么现在做这个题材；联网查到的信息附来源和日期）

## 假设
（用户没说、按默认补上的内容）

## 待确认
（需要用户拍板的事）
```

## 完成标准

- `brief.json` 能通过 `prompt-build` 的校验，`style.genre` 和 `audience` 不为空。
- `brief.md` 里四个问题都有答案，一句话卖点不超过 25 个字。
- 联网查到的信息都带来源和日期；自己的判断标明是判断。
- 假设和待确认的事项列出来了。
- 然后 `done <目录> brief`。
