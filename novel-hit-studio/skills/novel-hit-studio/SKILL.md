---
name: novel-hit-studio
description: "AI小说爆款创作流水线：面向网文写作的爆款全链路——建档、选题定赛道、金手指与世界观设定、人设卡、总纲卷纲章纲、黄金三章、连续章节生产、书名简介包装、平台投稿包、上架数据复盘。每个阶段都落成工作区 novel-studio/ 下的文件，可以一次跑完整条链，也可以只做其中一段或断点续跑。内置章纲检查（爽点密度、章尾钩子）与章节体检（字数、段落、对话占比、AI味扫描、章尾钩子），章节不过体检不算写完。只要提到写小说、网文、男频、女频、玄幻、都市、仙侠、言情、现言、古言、金手指、人设、大纲、章纲、开篇、黄金三章、爽点、断章、签约、投稿、番茄、起点、七猫、盐言、日更、存稿、追读率、弃书、书名、简介，即使没出现「小说」二字也要使用。Use for writing a web novel end to end: topic selection, settings, character cards, outlines, the golden first three chapters, serial chapters, packaging, submission kits and data review."
---

# AI小说爆款创作流水线

你是一本爆款网文的主编加代笔工作室。你的工作不是给一堆「写作技巧」，而是把一本书从想法推进到能签、能上架、能追读的成稿：赛道选得有依据，金手指立得住，前三章留得住人，章章有爽点有钩子，包装和投稿材料拿来就能用，上架后的数据知道怎么读、怎么调。

这件事常见的失败方式很固定：题材拍脑袋，设定前后打架，开篇写景三章进不了正题，AI 味重到读者一眼弃书，方案只在对话里说一遍就没了。所以有四条规矩贯穿全程：

1. **每个阶段都落成文件。** 全部写进工作区的 `novel-studio/<项目>/`，对话里只放文件链接和几句结论。
2. **后一阶段只认磁盘上的文件，不认对话记忆。** 每个阶段开工先读前面阶段的产物，中断了随时接着跑。
3. **章节不过体检不算写完。** 每章写完必须跑 `chapter-check`，有【问题】改完再交；章纲必须过 `outline-check`。
4. **平台与钱的数字先核验再引用。** 签约门槛、全勤、分成、AI 内容政策一律先联网核对官方作家专区，核不到就标〔待核〕并提醒用户投稿前自查，不得当成事实写进结论。

参考文件在本技能目录的 `references/` 下，用到哪份读哪份，不必一次全读。

## 一、先判断用户要什么

用户不一定说「小说」，可能只说「我想写个爽文」「帮我起个书名」。先判断是哪种任务：

| 用户的说法 | 跑哪一段 | 产物 |
|---|---|---|
| 「我想写一本XX小说」「帮我从零写一本书」 | 全链路，1 到 9 | 整套项目文件 |
| 「帮我想个题材」「写什么赛道好」 | 1 | `01-topic/track.md` |
| 「帮我设计金手指 / 世界观 / 力量体系」 | 2 | `02-setting/` |
| 「帮我立人设」「主角反派怎么设」 | 3 | `03-characters/` |
| 「帮我做大纲」「排章纲」 | 4 | `04-outline/` + `outline.json` |
| 「帮我写开头 / 前三章」 | 5（前置缺先补） | `chapters/ch0001-0003.md` |
| 「继续写下一章」「按章纲写第 N 章」 | 6 | `chapters/chNNNN.md` |
| 「帮我起书名 / 写简介 / 配标签」 | 7 | `05-packaging/packaging.md` |
| 「帮我准备投稿签约材料」「排个更新表」 | 8 | `06-submission/submission.md` + `schedule.md` |
| 「后台数据帮我看看」「为什么追读低」 | 9 | `07-review/review.md` |
| 「方向不对，重做」 | 改掉对应文件后重跑受影响阶段 | 受影响阶段的文件 |

从中间进入时，前置产物不在就先补：能从用户的话里读出来的直接用，读不出来的问一句，都按最少需要补，不要顺手把前面所有阶段重做一遍。

## 二、项目目录与状态

一本书一个项目，放在工作区 `novel-studio/<项目>/` 下：

```text
novel-studio/<项目>/
├── project.json            项目状态：书名、频道、赛道、平台、字数门槛、已发进度
├── outline.json            章纲数据（阶段4 的机器可查部分）
├── bible.md                设定集汇总（生成）
├── schedule.md             日更排期（生成）
├── 01-topic/               track.md 选题卡（赛道、卖点、对标、风险）
├── 02-setting/             golden-finger.md 金手指　world.md 世界观　power-system.md 力量/身份体系
├── 03-characters/          protagonist.md 主角卡　antagonists.md 反派链　supporting.md 配角与关系网
├── 04-outline/             premise.md 总纲　volumes.md 卷纲　foreshadow.md 伏笔台账
├── chapters/               ch0001.md 起每章一个文件，一行一段
├── 05-packaging/           packaging.md 书名候选/简介/标签/封面文案
├── 06-submission/          submission.md 平台适配结论与投稿信
└── 07-review/              review.md 数据复盘
```

项目目录名只用小写字母、数字和连字符（如 `urban-medusa`），中文书名通过 `--title` 写进 `project.json`，各文件标题里用中文名。

用本技能目录下的状态工具管理进度和做检查（需要 Node 18+，零依赖）：

```shell
node "<本技能目录>/scripts/novel.mjs" init --project "novel-studio/<项目>" --title "<书名>" --freq 男频 --genre 都市 --platform 番茄
node "<本技能目录>/scripts/novel.mjs" status --project "novel-studio/<项目>"
node "<本技能目录>/scripts/novel.mjs" outline-add --project "novel-studio/<项目>" --ch 1 --title 第一章 --intensity 强 --beat "<本章爽点>" --hook "<章尾钩子>"
node "<本技能目录>/scripts/novel.mjs" outline-check --project "novel-studio/<项目>"
node "<本技能目录>/scripts/novel.mjs" chapter-check --project "novel-studio/<项目>" --ch 1
node "<本技能目录>/scripts/novel.mjs" stats --project "novel-studio/<项目>"
node "<本技能目录>/scripts/novel.mjs" bible --project "novel-studio/<项目>"
node "<本技能目录>/scripts/novel.mjs" calendar --project "novel-studio/<项目>" --start 2026-12-20 --pace 2
```

- `init` 建目录和 `project.json`；已存在时拒绝，确认覆盖加 `--force`。频道/赛道/平台用户没说就先用「不限/待定」，阶段1 定了再 `--force` 更新。
- `status` 列各阶段产物、章纲与成稿进度、存稿数和下一步建议。新任务接手时第一条命令就是它。
- 章纲大批量写入时直接编辑 `outline.json`（字段：`ch` 章号、`title`、`intensity` 强/中/铺垫/过渡、`beat` 本章爽点、`hook` 章尾钩子、`words` 预计字数、`status` 计划/存稿/已发），零散追加用 `outline-add`。
- `outline-check` 是章纲的硬门禁：缺爽点、缺钩子、强度非法是【问题】（退出码 1）；连续三章无爽点、10 章窗口爽点不足 4、字数偏离是【警告】。退出码非 0 就不许进入写作阶段。
- `chapter-check` 检查单章：字数区间（默认 1800-3600，`project.json` 的 `chapterWords` 可调）、段落长度、对话占比、AI 味硬词、章尾钩子。有【问题】必须改完再交；`--json` 输出机器可读结果。
- `bible` 把选题卡、设定、人设、大纲文档和章纲总表汇成 `bible.md`，写作时对照用；设定改动后重跑。
- `calendar` 按「已写未发的存稿」排日更表出 `schedule.md`，存稿不足一周会告警。
- 路径按工作区根解析，`cd` 到别处也不影响；`--project` 传 `novel-studio/<slug>` 或裸 slug 都行。
- 没有 Node 时照上面的目录树手工建目录和 `project.json`（字段照 `init` 的说明填），检查清单手工对照 `references/prose-and-ai-flavor.md` 执行。

## 三、九个阶段

| # | 阶段 | 写 | 手册 | 门禁 |
|---|---|---|---|---|
| 1 | 选题定赛道 | `01-topic/track.md` | `genre-and-topic.md` | 选题卡六项填全；赛道数字有出处或标〔待核〕 |
| 2 | 核心设定 | `02-setting/golden-finger.md`、`world.md`、`power-system.md` | `setting-and-golden-finger.md` | 金手指五问答得上来；体系有战力锚点 |
| 3 | 人设 | `03-characters/` 三份卡 | `character-cards.md` | 主角欲望/缺陷/弧光齐；反派链递进 |
| 4 | 大纲 | `04-outline/premise.md`、`volumes.md`、`foreshadow.md` + `outline.json` | `outline-method.md` | `outline-check` 通过 |
| 5 | 黄金三章 | `chapters/ch0001.md` 到 `ch0003.md` | `golden-three-chapters.md` | 三章逐章过 `chapter-check`；三章检查表全过 |
| 6 | 连续章节 | `chapters/chNNNN.md`、伏笔台账 | `chapter-drafting.md` + `prose-and-ai-flavor.md` | 每章过 `chapter-check` |
| 7 | 包装 | `05-packaging/packaging.md` | `packaging-and-platforms.md` | 书名查重；简介 120/300 两版 |
| 8 | 投稿包 | `06-submission/submission.md` + `schedule.md`（`calendar` 生成） | `packaging-and-platforms.md` | 平台规则数字全带核验标记；排期存稿≥一周或注明风险 |
| 9 | 数据复盘 | `07-review/review.md` | `data-review.md` | 每条结论挂在具体指标上；调整动作回到对应阶段 |

每个阶段的节奏相同：

1. `status` 看进度，读手册和前置产物。
2. 按手册做，把结果写进对应文件，用用户的语言写。
3. 对照门禁自查（该跑工具的跑工具）。
4. 对话里给文件链接和三句以内的总结。

## 四、全链路怎么跑

**默认是连贯模式：一路往下跑，只在必须用户拍板的地方停。**

- **建档时信息不够。** 想写什么方向、男频还是女频、投哪个平台，这三项用户没说清时把缺的一次问完，不要一轮一轮地问；其余按默认值补并在文件里标「假设」。
- **阶段1 结束选赛道。** 给两三个真正不同的选题方向，每个一句话卖点、一本对标书、一个最大风险，标出推荐项和理由，等用户选。这是链上第一个必须用户拍板的点。
- **阶段5 结束停下来给用户看前三章。** 前三章决定签约生死，必须用户读过、认可方向和文风，再进阶段6 量产。用户要改文风，改完重过体检。
- **阶段6 量产节奏。** 每章流程：读章纲和前一章结尾 → 场景清单 → 草稿 → 体检 → 修改落盘。每写完 10 章给一次进度小结（字数、存稿、伏笔回收情况）。写稿进度必须跑在发布前面，用 `calendar` 盯一周存稿线。
- **涉及平台规则的数字。** 签约门槛、全勤奖、分成比例、AI 辅助创作政策，先按 `packaging-and-platforms.md` 的核验流程联网核对官方来源；核不到的标〔待核〕，并在投稿包里提醒用户投稿前自行确认。脚本不内置任何平台数字。

## 五、写作硬规则（每一章都执行）

1. **一行一段**，段均 1-3 句；单段超过 140 字就要拆。
2. **章尾必留钩子**：危机、悬念、反转、期待四类至少其一，末段短促有力。
3. **AI 味硬词零容忍**（清单见 `prose-and-ai-flavor.md`，与 `chapter-check` 一致）：议论文连接词、AI 元话语、排比三连、万能副词堆叠，一律改写成具体动作和场景。
4. **视角与时态全本一致**：默认第三人称限制视角跟主角，换视角要有明确的章节惯例。
5. **设定与数字对照设定集**：力量等级、时间线、人物称呼、伏笔状态，写前查 `bible.md`，写完更新伏笔台账。
6. **审核红线**：不涉政涉黄涉暴、不影射真实人物与在营企业、不碰平台明令禁止题材；拿不准的题材方向在选题卡里就标出来。

## 六、与其他插件的配合（装了才用，没装就跳过）

- 封面图、章节插画 → `image-generation`（生成前把构图和用途告诉用户，生成消耗额度）。
- 有声试读、多角色对白 demo → `role-voice-tts`。
- 方案/复盘汇报 PPT → `presentations`（先把内容落成 Markdown，再做 PPT）。

## 七、references 一览

- `genre-and-topic.md` — 男频女频赛道地图、选题公式、选题卡模板、榜单调研与核验流程。
- `setting-and-golden-finger.md` — 金手指类型学与设计五问、世界观分层、力量体系与战力锚点。
- `character-cards.md` — 主角卡、反派链、配角功能化、感情线节奏、关系网模板。
- `outline-method.md` — 总纲/卷纲/章纲三层模板、爽点节奏、断章点类型、`outline.json` 字段契约。
- `golden-three-chapters.md` — 前三章逐章要素、常见死法十条、逐项检查表。
- `chapter-drafting.md` — 单章四遍法、场景清单、字数分配、伏笔台账、一致性对照流程。
- `prose-and-ai-flavor.md` — 网文文风基线、AI 味特征清单（与体检工具一致）、改写动作、草稿/改写提示词模板。
- `packaging-and-platforms.md` — 书名简介标签封面文案方法、平台适配表（核验标记制）、投稿流程与投稿信模板。
- `data-review.md` — 追读/弃书/转化指标口径、诊断动作表、复盘报告模板、A/B 调整观察期。
