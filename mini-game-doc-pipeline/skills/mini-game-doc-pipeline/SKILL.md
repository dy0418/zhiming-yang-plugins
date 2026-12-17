---
name: mini-game-doc-pipeline
description: 执行小游戏项目的 29 阶段文档作业流水线，并把结果写入项目 docs/pipeline。默认平台是微信小游戏、抖音小游戏、支付宝小游戏。用户提到产品方向、市场调研、竞品分析、选题设计、原型设计、立项评审、版本规划、需求定义、关卡、数值框架、商业化点位、交互设计、视觉设计、美术设计、动效设计、音频设计、游戏引擎、埋点设计、详细架构、技术方案、后端方案概要设计、接口设计、前端方案概要设计、CI/CD、合规设计、运营方案、测试用例、产设走查、交付检查、上架检查、文档一致性检查，或小游戏文档流水线时使用。不用于 Flutter App 文档流水线。
---

# 小游戏文档流水线

按固定顺序为小游戏项目写文档。默认平台是微信小游戏（`wechat`）、抖音小游戏（`douyin`）、支付宝小游戏（`alipay`）。这是文档作业，不代替写游戏代码，也不代替买量测算。

写某一阶段之前，先读本文件，再读 [platform-notes.md](platform-notes.md)，然后只读对应的 `stages/` 文件。

## 进度

文档放在当前项目的 `docs/pipeline/`。

- 用户没点名阶段：写第一份缺失的，或状态不是「已基线」的阶段，写完即停。
- 用户点名阶段：只写该阶段。上游未基线时，文首写未关闭门禁，状态保持草稿。
- 用户要求连续草稿或全部阶段：按 01 到 29 写完，全部保持草稿。
- DOC-06 立项结论为「不通过」时，停止后续阶段。
- 只有完成定义都满足，并且用户确认后，才把状态改为已基线。

开始前只补问会挡住当前阶段的缺口：产品一句话、版本范围、平台是否不用默认值。已经说过的不要再问。

## 阶段

| 顺序 | 文件 | 阶段 |
| --- | --- | --- |
| 01 | `01-product-direction.md` | 产品方向 |
| 02 | `02-market-research.md` | 市场调研 |
| 03 | `03-competitor-analysis.md` | 竞品分析 |
| 04 | `04-concept-design.md` | 选题设计 |
| 05 | `05-prototype-design.md` | 原型设计 |
| 06 | `06-project-review.md` | 立项评审 |
| 07 | `07-version-plan.md` | 版本规划 |
| 08 | `08-requirements.md` | 需求定义 |
| 09 | `09-level-economy.md` | 关卡和数值框架设计 |
| 10 | `10-monetization.md` | 商业化点位设计 |
| 11 | `11-interaction-design.md` | 交互设计 |
| 12 | `12-visual-design.md` | 视觉设计 |
| 13 | `13-art-design.md` | 美术设计 |
| 14 | `14-motion-design.md` | 动效设计 |
| 15 | `15-audio-design.md` | 音频设计 |
| 16 | `16-engine-design.md` | 游戏引擎设计 |
| 17 | `17-analytics-design.md` | 埋点设计 |
| 18 | `18-architecture.md` | 详细架构和技术方案设计 |
| 19 | `19-backend-outline.md` | 后端方案概要设计 |
| 20 | `20-api-design.md` | 接口设计 |
| 21 | `21-client-outline.md` | 前端方案概要设计 |
| 22 | `22-cicd.md` | CI/CD 设计 |
| 23 | `23-compliance.md` | 合规设计 |
| 24 | `24-operations.md` | 运营方案 |
| 25 | `25-test-cases.md` | 测试用例设计 |
| 26 | `26-product-design-walkthrough.md` | 产设走查设计 |
| 27 | `27-delivery-check.md` | 交付检查设计 |
| 28 | `28-store-release-check.md` | 上架检查设计 |
| 29 | `29-doc-consistency.md` | 文档一致性检查 |

「竟品」一律写成「竞品」。每写完一份，更新 `docs/pipeline/README.md` 的状态表。

这里的「前端」指小游戏客户端，不是独立的 Web 管理后台。

## 写法

每份文档都用阶段文件里的产出模板。文首表格、修订记录、`## 追溯` 不能删。

证据等级：

- 事实：写出 URL、试玩编号、测量记录或文档编号，并写核对日期。
- 【假设】：团队判断，还没有证据。
- 【待确认】：现在不知道。留空，不要编一个像真的数字。

禁止编造下载量、收入、DAU、留存、eCPM、CPI、ROI、评分、分成比例、包体上限、崩溃率和审核时长。平台规则写核对日期，并链到当天查过的官方说明。

密钥、证书、AppSecret、支付密钥、token、广告位 ID 的值只写保管位置和变量名。

核心循环、激励视频发奖条件、关卡胜负规则、合规结论各自只写一份。后文引用 ID，不改写。

平台差异写在适配层、包体、登录、广告、支付、分享和上架材料里。玩法规则不按平台复制三份。

## 追溯

`## 追溯` 是机器可读的，全库只使用这一组列：

`ID | 类型 | 优先级 | 平台 | 上游 | 状态`

- 优先级：`P0`、`P1`、`P2`，或 `-`。类型为「需求」时必须是 P0/P1/P2。
- 平台：枚举里的 token，多个用英文逗号。`all` 表示全部三个平台。不适用写 `-`。P0 不能写 `-`。
- 上游：ID 用英文逗号分隔。没有上游写 `-`。`DOC-01` 到 `DOC-29` 可以做上游。
- 状态：草稿、评审中、已基线。
- ID 在全库唯一。前缀与类型必须匹配：

| 前缀 | 类型 |
| --- | --- |
| TERM | 术语 |
| DIR | 方向 |
| MKT | 市场 |
| CMP | 竞品 |
| TOPIC | 选题 |
| PROTO | 原型 |
| GATE | 立项 |
| VER | 版本 |
| REQ | 需求 |
| LVL | 关卡 或 数值 |
| MON | 商业化 |
| IX | 交互 |
| VIS | 视觉 |
| ART | 美术 |
| MOT | 动效 |
| AUD | 音频 |
| ENG | 引擎 |
| EVT | 埋点 |
| ADR | 决策 |
| BE | 后端 |
| API | 接口 |
| FE | 前端 |
| CICD | 流水线 |
| LAW | 合规 |
| OPS | 运营 |
| TC | 用例 |
| WALK | 走查 |
| REL | 交付 |
| STORE | 上架 |
| CON | 问题 |

`TC-` 的上游里要有 `REQ-`。P0 需求要有上游。详细表格里的 ID 与追溯表使用同一套编号。

平台枚举写在 `01-product-direction.md` 的单独一行，三个小写 token：

```text
平台枚举: wechat, douyin, alipay
```

更换其中一个平台时，只改这一行，例如 `wechat, douyin, web`。后文全部跟随。必须正好三个 token。

## 索引

`docs/pipeline/README.md` 使用：

```markdown
# 文档流水线

| 顺序 | 阶段 | 文件 | 状态 | 日期 |
| --- | --- | --- | --- | --- |
| 01 | 产品方向 | 01-product-direction.md | 草稿 | |
| 02 | 市场调研 | 02-market-research.md | 未开始 | |
| 03 | 竞品分析 | 03-competitor-analysis.md | 未开始 | |
| 04 | 选题设计 | 04-concept-design.md | 未开始 | |
| 05 | 原型设计 | 05-prototype-design.md | 未开始 | |
| 06 | 立项评审 | 06-project-review.md | 未开始 | |
| 07 | 版本规划 | 07-version-plan.md | 未开始 | |
| 08 | 需求定义 | 08-requirements.md | 未开始 | |
| 09 | 关卡和数值框架设计 | 09-level-economy.md | 未开始 | |
| 10 | 商业化点位设计 | 10-monetization.md | 未开始 | |
| 11 | 交互设计 | 11-interaction-design.md | 未开始 | |
| 12 | 视觉设计 | 12-visual-design.md | 未开始 | |
| 13 | 美术设计 | 13-art-design.md | 未开始 | |
| 14 | 动效设计 | 14-motion-design.md | 未开始 | |
| 15 | 音频设计 | 15-audio-design.md | 未开始 | |
| 16 | 游戏引擎设计 | 16-engine-design.md | 未开始 | |
| 17 | 埋点设计 | 17-analytics-design.md | 未开始 | |
| 18 | 详细架构和技术方案设计 | 18-architecture.md | 未开始 | |
| 19 | 后端方案概要设计 | 19-backend-outline.md | 未开始 | |
| 20 | 接口设计 | 20-api-design.md | 未开始 | |
| 21 | 前端方案概要设计 | 21-client-outline.md | 未开始 | |
| 22 | CI/CD 设计 | 22-cicd.md | 未开始 | |
| 23 | 合规设计 | 23-compliance.md | 未开始 | |
| 24 | 运营方案 | 24-operations.md | 未开始 | |
| 25 | 测试用例设计 | 25-test-cases.md | 未开始 | |
| 26 | 产设走查设计 | 26-product-design-walkthrough.md | 未开始 | |
| 27 | 交付检查设计 | 27-delivery-check.md | 未开始 | |
| 28 | 上架检查设计 | 28-store-release-check.md | 未开始 | |
| 29 | 文档一致性检查 | 29-doc-consistency.md | 未开始 | |
```

29 行都要在。未写的文件状态填「未开始」。

## 一致性检查

在本插件根目录运行：

```bash
python3 scripts/check_pipeline_docs.py <项目>/docs/pipeline
```

脚本检查文件是否齐全、编号是否匹配、追溯表是否合法、上游是否存在、P0 是否写了平台、用例是否挂到需求、已基线阶段的上游是否也已基线。语义矛盾由第 29 阶段的检查单处理。脚本退出码 0 表示没有阻塞项。

不要对小游戏目录运行 `flutter-app-doc-pipeline` 的同名脚本。

## 阶段文件

- [stages/01-product-direction.md](stages/01-product-direction.md)
- [stages/02-market-research.md](stages/02-market-research.md)
- [stages/03-competitor-analysis.md](stages/03-competitor-analysis.md)
- [stages/04-concept-design.md](stages/04-concept-design.md)
- [stages/05-prototype-design.md](stages/05-prototype-design.md)
- [stages/06-project-review.md](stages/06-project-review.md)
- [stages/07-version-plan.md](stages/07-version-plan.md)
- [stages/08-requirements.md](stages/08-requirements.md)
- [stages/09-level-economy.md](stages/09-level-economy.md)
- [stages/10-monetization.md](stages/10-monetization.md)
- [stages/11-interaction-design.md](stages/11-interaction-design.md)
- [stages/12-visual-design.md](stages/12-visual-design.md)
- [stages/13-art-design.md](stages/13-art-design.md)
- [stages/14-motion-design.md](stages/14-motion-design.md)
- [stages/15-audio-design.md](stages/15-audio-design.md)
- [stages/16-engine-design.md](stages/16-engine-design.md)
- [stages/17-analytics-design.md](stages/17-analytics-design.md)
- [stages/18-architecture.md](stages/18-architecture.md)
- [stages/19-backend-outline.md](stages/19-backend-outline.md)
- [stages/20-api-design.md](stages/20-api-design.md)
- [stages/21-client-outline.md](stages/21-client-outline.md)
- [stages/22-cicd.md](stages/22-cicd.md)
- [stages/23-compliance.md](stages/23-compliance.md)
- [stages/24-operations.md](stages/24-operations.md)
- [stages/25-test-cases.md](stages/25-test-cases.md)
- [stages/26-product-design-walkthrough.md](stages/26-product-design-walkthrough.md)
- [stages/27-delivery-check.md](stages/27-delivery-check.md)
- [stages/28-store-release-check.md](stages/28-store-release-check.md)
- [stages/29-doc-consistency.md](stages/29-doc-consistency.md)
