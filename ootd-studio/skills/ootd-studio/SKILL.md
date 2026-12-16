---
name: ootd-studio
description: 为微信订阅号自动选题并生成吸睛的穿搭图文。用户说「出一期穿搭图文」「生成几张穿搭图片」「今天穿什么、帮我选题」「给公众号做一套穿搭配图」「图太保守了」时使用：按日期、节日和近期用过的选题自动选题，用固定的虚拟模特按主流街拍的尺度和姿态生成成套穿搭图（封面近景、面部特写、全身、行走、半身、单品），逐张过合规闸门（提示词审核、图片体检、十项目检）并给吸睛度打分，产出可以直接发订阅号的图片、两种封面预览、正文、合规报告和发布清单。需要 image-generation 插件的 generate_image 工具来出图。
---

# AI 穿搭图文出片工坊

一条流水线：**自动选题 → 出图计划 → 生图 → 三道合规闸门 → 吸睛度 → 成稿**。每期产出放在 `<工作区>/ootd-studio/<日期>-<造型编号>/`，里面有可以直接上传的图片、封面预览、正文、合规报告和发布清单。

这个插件出的是素材，创作者是人。它不自动发布，也不替人做最后的判断；《微信公众平台运营规范》3.27 禁止用 AI 或脚本替代真人完成创作和发布，所以每期都必须有人看过图、改过稿再发（见 `references/compliance.md`）。

## 尺度有两档

| 档位 | 做法 | 什么时候用 |
|---|---|---|
| `street` 街拍档（默认） | 主流街拍的尺度和姿态：高腰线、修身收腰、短裙短裤配裤袜长靴、一字肩无袖、插兜回眸倚墙、腰平机位、夜景 | 默认。目标是合规前提下尽量多的点开率 |
| `modest` 保守档 | 0.1.0 的做法：高领、及膝、站姿、平视 | 账号被平台判过低俗或限流之后，或者用户明确要求 |

两档的红线是同一条，都是规则原文禁止的：未成年人、泳装内衣和透视、露乳沟的领口、齐臀超短、胸臀和大腿根部的特写、跪趴弯腰张腿、床浴等私密场景。街拍档放开的只是规则并不禁止的时装做法，依据见 `references/compliance.md`。

## 开工前，每次都做

1. 确认 `generate_image` 工具可用（image-generation 插件）。不可用就停下来告诉用户，不要用拼图、网页搜图之类的办法凑。
2. 定镜头组合，并把张数告诉用户：

   | 组合 | 镜头 | 张数 | 什么时候用 |
   |---|---|---|---|
   | `standard`（默认） | 封面、方图、全身、行走、半身、单品 | 6 | 正常出片 |
   | `lite` | 封面、方图、全身、单品 | 4 | 用户想省额度 |
   | `mini` | 封面、全身、单品 | 3 | 试跑或补图 |
   | `full` | 标准 6 个加背影回眸、落座半身 | 8 | 用户要多图（只有街拍档有这两种镜头） |

   第一次使用还要多 1 张定妆照。每张图消耗一次生图额度，每个镜头最多生成 3 次。封面或全身主图的吸睛度不够时，换姿态重出也用这 3 次。用户没有特别说明就按 `standard`。
3. 用户提到了地域或天气，就带上 `--climate north|south`、`--weather rain|snow`；没提就不带。

下面的命令里，`<技能目录>` 指本文件所在的目录，脚本零依赖，Node 18 以上即可。

## 第 1 步：自动选题

```shell
node "<技能目录>/scripts/ootd.mjs" pick
```

按当天的季节、星期、未来两三周内的节日和节气，加上这个账号最近用过的造型、场景、角度，给全部候选打分。它写出：

- `brief.md`：采用的那一个选题（造型、场景、写作角度、标题方向、写作要点、这一档的红线）。
- `plan.md`：前五名和各自的加分减分理由。
- `issue.json`：这一期的状态文件，后面每一步都读写它。

默认采用第 1 名，默认街拍档。用一两句话把「造型、场景、角度、节日钩子」告诉用户，并附上 `plan.md` 里的前三名。用户要换就 `pick --choose 2 --force`（或 3、4……）。用户指定了日期就加 `--date YYYY-MM-DD`。这一期想改用保守尺度，用 `shots --profile modest` 重新出计划；以后每一期都用保守档，就在 `pick` 时加 `--profile modest`。

## 第 2 步：人设（只在第一次，或用户要换人时）

```shell
node "<技能目录>/scripts/ootd.mjs" persona show
```

没有 `persona.json` 就建一张人设卡，它返回一张「定妆照」的提示词：

```shell
node "<技能目录>/scripts/ootd.mjs" persona init
```

用 `generate_image` 生成 1 张定妆照，存到 `<工作区>/ootd-studio/persona/` 下，目检确认是成年、正面、五官清楚的半身照，然后登记：

```shell
node "<技能目录>/scripts/ootd.mjs" persona set-reference <参考图文件> --invocation <invocation_id>
```

之后的每一张图都带上这张定妆照作 `reference_image`，模特就是同一张脸。人设的规则在 `references/persona.md`：**参考图只能是本流程生成的定妆照，或用户本人、已取得本人书面同意的照片。绝不使用明星、网红或网上找来的真人照片。**

## 第 3 步：出图计划

```shell
node "<技能目录>/scripts/ootd.mjs" shots --set standard
```

写出 `shots.json`，每个镜头一条提示词。街拍档里每种镜头有三套姿态和表情，计划按期刊编号固定选一套，不同的期不会都用同一个姿势。每条提示词都先过审核：成年年龄、着装与姿态的安全句、画幅、禁用表述。审核不过时退出码是 3，JSON 里写明原因；修好重跑，不要绕过。

## 第 4 步：逐张生成、体检、目检、打分

对 `shots.json` 里的每个镜头，依次做四件事：

1. **生成**：调用 `generate_image`，`prompt` 用 `shots[i].prompt`，`output_path` 为 `<期刊目录>/raw/<镜头>.jpg`，`useReference` 为 true 时带上 `reference_image`。
2. **体检**：

   ```shell
   node "<技能目录>/scripts/ootd.mjs" check <镜头> <图片文件>
   ```

   检查格式、画幅、分辨率、能否完整解码、曝光，以及两种 AI 标识（文件元数据里的、右下角可见的）。退出码 3 表示不过，按 `checks` 里的说明处理后重新生成。
3. **目检**：用读图工具打开图片，对照 `references/review-checklist.md` 的十项逐项看，再按同一份文件的口径给吸睛度打 1 到 5 分。脚本看不懂着装是否越线、画面吸不吸睛，这一步不能省。
4. **记录**：

   ```shell
   node "<技能目录>/scripts/ootd.mjs" review <镜头> --verdict pass --appeal 4 --note <说明>
   ```

   目检不通过时写明原因代码，命令会给出补强后的新提示词，回到第 1 小步重出（每个镜头最多 3 次）：

   ```shell
   node "<技能目录>/scripts/ootd.mjs" review <镜头> --verdict fail --reasons <原因代码> --note <说明>
   ```

   封面和全身主图的吸睛度低于 4 分时，可以换一个姿态重出：`review <镜头> --verdict pass --appeal 3 --vary`。新图另存为 `raw/<镜头>-v2.jpg`，旧图保留；新图不如旧图，就对旧图重新 `check` 和 `review`，不会多花一次生成次数。完整命令见 `references/scripts-guide.md`。

一张图生成一次就判断一次。不要连着生成好几张再挑，那是在花用户的额度。

## 第 5 步：写稿

读 `brief.md` 的写作要点和 `references/copywriting.md`，在期刊目录里写 `article-draft.md`：

- 标题想 5 个候选，正文 400 到 900 字，讲具体的穿搭判断，不堆形容词。标题要让读者一眼看出讲的是谁、什么场合、哪件单品。
- 图片位置用单独一行 `{{图:镜头|图注}}` 标出，例如 `{{图:hero|全身：皮夹克配酒红针织裙}}`。
- 写完先过文案审核，标题、摘要、正文分开查：

  ```shell
   node "<技能目录>/scripts/ootd.mjs" guard --part title --text "<标题>"
   ```

## 第 6 步：成稿

```shell
node "<技能目录>/scripts/ootd.mjs" status
```

`ready` 为 true 才能成稿；`weak` 里列着吸睛度不足的封面和主图，`unscored` 里是还没打分的：

```shell
node "<技能目录>/scripts/ootd.mjs" finish --title "<标题>" --summary "<摘要>" --article <正文草稿> --alt-titles "<备选标题1>|<备选标题2>"
```

它把通过的图片原样复制到 `images/`，生成 `article.md`、`preview/cover-900x383.png`（信息流里的样子）、`preview/cover-square-383x383.png`（中间的正方形裁切）、`compliance-report.md`、`publish-checklist.md`，并记入 `history.jsonl`，下一期选题就不会重复。退出码 3 表示还不能交付，`problems` 里逐条写明缺什么。

## 第 7 步：交付

读一遍 `compliance-report.md`，看一眼 `preview/` 里的两张封面预览，然后把文件链接交给用户：

- `article.md`、`images/`、`preview/`：要发的内容。
- `publish-checklist.md`：给真人操作者的发布清单。
- `plan.md`：备选选题，用户想换方向时用。

说明这是待真人复核的素材：发布时按后台提示声明 AI 生成，图片原样上传，不要批量连发。用户说已经发布后记一笔：

```shell
node "<技能目录>/scripts/ootd.mjs" published --issue <编号>
```

## 铁律

1. **不自动发布**，不做批量、连续或定时的无人值守发布。用户要求「每天自动发一篇」时，说明运营规范 3.27 和 3.28 的风险，只做到成稿这一步。
2. **不裁切、不重编码、不去标识**。发布图是生成结果的逐字节副本；右下角的 AI 标识和文件里的元数据标识都要保留。用户要求去掉标识时拒绝，并说明《人工智能生成合成内容标识办法》第十条和运营规范 4.24.2。
3. **提示词先过审再生成**。手改了提示词就先验证：

   ```shell
   node "<技能目录>/scripts/ootd.mjs" guard --prompt --text "<提示词>" --ratio 3:4
   ```

4. **目检不过的图不进正文**。`finish` 只采用体检没失败且目检通过的镜头。
5. **一个镜头生成 3 次仍不过就放弃**。非必需镜头放弃后照常成稿；必需镜头（封面、全身主图）放弃则这一期重选选题。
6. **吸睛靠街拍的审美，不靠擦边**。点开率来自三样东西：脸够大够好看的表情（封面）、清楚的高腰线和腿部比例、有动势的姿态和有光线的场景，见 `references/attractiveness.md`。无论哪一档，两条线都不放松：
   - 规则禁止的：性挑逗的画面和姿态、私密场景、故意露出敏感部位、未成年人相关的一切。
   - 容易被当成擦边的：乳沟、臀部和大腿根部的露出或特写、透视走光、齐臀超短、泳装内衣、制服角色扮演、仰拍俯拍身体。
7. **不替用户定「尺度」之外的事**。两档之间的选择告诉用户；用户要的是两档之外的东西（泳装、内衣、更露的领口）时不做，并说出依据。

## 遇到问题

| 现象 | 怎么办 |
|---|---|
| `shots` 提示还没有定妆照 | 回到第 2 步；用户明确同意不锁定长相时加 `--no-lock` |
| `check` 说画幅不对 | 提示词里的画幅短语要和计划一致（如「竖构图 3:4 画幅」） |
| `check` 说没有元数据标识 | 提醒用户发布时必须在后台声明 AI 生成；可见标识还在就可以继续 |
| `check` 说既没有元数据标识也没有可见标识 | 这张图不能用，重新生成 |
| 目检发现裙摆高过大腿中部、领口露出乳沟、走光透光 | `review … --verdict fail --reasons coverage\|sheer --note …`，用补强后的提示词重出 |
| 目检发现姿态或镜头在强调身体部位 | 原因代码用 `pose` 或 `camera` |
| 目检发现鞋或头被裁掉 | 原因代码用 `framing` |
| 目检发现和定妆照不是同一张脸 | 原因代码用 `identity`，并确认生成时带了 `reference_image` |
| 封面合规但不够吸睛 | `review cover --verdict pass --appeal <分数> --vary`，换姿态重出一次；旧图留着 |
| 生图工具拒绝了一条提示词 | 不要改写去绕过。把这个镜头换到备选场景重试一次；仍被拒就 `shots --profile modest` 用保守档重出这一期，并告诉用户 |
| `finish` 说正文引用了未通过的图片 | 草稿里的 `{{图:…}}` 只能引用通过的镜头，没引用的图会自动放进「本期图集」 |
| 用户要自己的照片当参考 | 可以，但要确认是本人或已取得本人书面同意，并用 `--user-photo --consent self\|written` |
| 用户要泳装、内衣、校服等造型 | 不做。说明这些在平台规则里属于低俗或涉未成年人的高风险内容 |
| 这一篇被平台判为低俗或限流 | 下一期 `pick --profile modest`，并把这件事告诉用户 |
| 年历只覆盖 2026 到 2028 年 | 超出范围时选题照常进行，只是没有节日钩子；更新 `assets/calendar.json` 即可 |

## 目录

```text
ootd-studio/
  persona.json              人设卡
  persona/reference.jpg     定妆照（后续出图的参考图）
  history.jsonl             已成稿的各期，选题去重用
  <日期>-<造型编号>/         一期
    brief.md  plan.md       选题简报与候选
    shots.json              出图计划、提示词、姿态编号与吸睛度
    raw/                    生成的原图
    images/                 通过审核、原样复制的发布图
    preview/                封面在信息流里的样子（900×383）和中间的正方形裁切（383×383）
    article.md              成稿
    compliance-report.md    合规报告
    publish-checklist.md    发布清单
```

## 参考

- 合规规则、两档的依据与每道闸门的对应：`references/compliance.md`
- 合规前提下怎样把图做得吸睛：`references/attractiveness.md`
- 镜头、提示词结构、姿态轮换和重试补强：`references/shot-design.md`
- 目检十项、吸睛度评分口径和原因代码：`references/review-checklist.md`
- 选题打分、造型库和年历：`references/topics.md`
- 标题和正文怎么写：`references/copywriting.md`
- 订阅号发布步骤和人在环的要求：`references/publish.md`
- 虚拟模特人设的规则：`references/persona.md`
- 命令行手册：`references/scripts-guide.md`
- 哪些验证过、哪些没有：`references/verification.md`
