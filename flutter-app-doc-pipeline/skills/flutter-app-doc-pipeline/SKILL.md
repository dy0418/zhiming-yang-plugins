---
name: flutter-app-doc-pipeline
description: 执行 Flutter 三端 App（默认 iOS、Android、HarmonyOS）的 21 阶段文档作业流水线，并把结果写入项目 docs/pipeline。用户提到文档规范、市场调研、痛点挖掘、竞品分析、版本规划、需求定义、交互设计、视觉设计、环境检查、架构设计、后端方案概要设计、算法设计、接口设计、前端方案概要设计、CI/CD、测试用例、运营设计、产设走查、交付检查、三端上架检查、文档一致性检查，或 Flutter 跨端文档流水线时使用。
---

# Flutter 三端文档流水线

按固定顺序为 Flutter App 写文档。默认三端是 iOS、Android、HarmonyOS。这是文档作业，不代替写业务代码。

写某一阶段之前，先读本文件，再读 [platform-notes.md](platform-notes.md)，然后只读对应的 `stages/` 文件。

## 进度

文档放在当前项目的 `docs/pipeline/`。

- 用户没点名阶段：写第一份缺失的，或状态不是「已基线」的阶段，写完即停。
- 用户点名阶段：只写该阶段。上游未基线时，文首写未关闭门禁，状态保持草稿。
- 用户要求连续草稿或全部阶段：按 01 到 21 写完，全部保持草稿。
- 只有完成定义都满足，并且用户确认后，才把状态改为已基线。

开始前只补问会挡住当前阶段的缺口：产品一句话、版本范围、三端是否不用默认值。已经说过的不要再问。

## 阶段

| 顺序 | 文件 | 阶段 |
| --- | --- | --- |
| 01 | `01-doc-standard.md` | 文档规范 |
| 02 | `02-market-research.md` | 市场调研 |
| 03 | `03-pain-points.md` | 痛点挖掘 |
| 04 | `04-competitor-analysis.md` | 竞品分析 |
| 05 | `05-version-plan.md` | 版本规划 |
| 06 | `06-requirements.md` | 需求定义 |
| 07 | `07-interaction-design.md` | 交互设计 |
| 08 | `08-visual-design.md` | 视觉设计 |
| 09 | `09-environment-check.md` | 环境检查 |
| 10 | `10-architecture.md` | 架构设计 |
| 11 | `11-backend-outline.md` | 后端方案概要设计 |
| 12 | `12-algorithm-design.md` | 算法设计 |
| 13 | `13-api-design.md` | 接口设计 |
| 14 | `14-frontend-outline.md` | 前端方案概要设计 |
| 15 | `15-cicd.md` | CI/CD 设计 |
| 16 | `16-test-cases.md` | 测试用例设计 |
| 17 | `17-operations.md` | 运营设计 |
| 18 | `18-product-design-walkthrough.md` | 产设走查设计 |
| 19 | `19-delivery-check.md` | 交付检查设计 |
| 20 | `20-store-release-check.md` | 三端上架检查设计 |
| 21 | `21-doc-consistency.md` | 文档一致性检查设计 |

「竟品」一律写成「竞品」。每写完一份，更新 `docs/pipeline/README.md` 的状态表。

## 写法

每份文档都用阶段文件里的产出模板。文首表格、修订记录、`## 追溯` 不能删。

证据等级：

- 事实：写出 URL、访谈编号、测量记录或文档编号。
- 【假设】：团队判断，还没有证据。
- 【待确认】：现在不知道。留空，不要编一个像真的数字。

禁止编造下载量、收入、评分、市占率、崩溃率、审核时长和商店像素尺寸。商店规则写核对日期，并链到当天查过的官方说明。

密钥、证书、token 只写保管位置和变量名。

业务规则只写一份。三端差异写在适配层、权限、导航、构建和上架材料里。

## 追溯

`## 追溯` 是机器可读的，全库只使用这一组列：

`ID | 类型 | 优先级 | 平台 | 上游 | 状态`

- 优先级：`P0`、`P1`、`P2`，或 `-`。类型为「需求」时必须是 P0/P1/P2。
- 平台：枚举里的 token，多个用英文逗号。`all` 表示全部三端。不适用写 `-`。P0 不能写 `-`。
- 上游：ID 用英文逗号分隔。没有上游写 `-`。`DOC-01` 到 `DOC-21` 可以做上游。
- 状态：草稿、评审中、已基线。
- ID 在全库唯一。前缀与类型必须匹配：

| 前缀 | 类型 |
| --- | --- |
| TERM | 术语 |
| MKT | 市场 |
| PAIN | 痛点 |
| CMP | 竞品 |
| VER | 版本 |
| REQ | 需求 |
| IX | 交互 |
| VIS | 视觉 |
| ENV | 环境 |
| ADR | 决策 |
| BE | 后端 |
| ALG | 算法 或 结论 |
| API | 接口 |
| FE | 前端 |
| CICD | 流水线 |
| TC | 用例 |
| OPS | 运营 |
| WALK | 走查 |
| REL | 交付 |
| STORE | 上架 |
| CON | 问题 |

`TC-` 的上游里要有 `REQ-`。P0 需求要有上游。详细表格里的 ID 与追溯表使用同一套编号。

平台枚举写在 `01-doc-standard.md` 的单独一行，三个小写 token：

```text
平台枚举: ios, android, ohos
```

第三端改成 Web、桌面或小程序时，只改这一行，例如 `ios, android, web`。后文全部跟随。

## 索引

`docs/pipeline/README.md` 使用：

```markdown
# 文档流水线

| 顺序 | 阶段 | 文件 | 状态 | 日期 |
| --- | --- | --- | --- | --- |
| 01 | 文档规范 | 01-doc-standard.md | 草稿 | |
```

21 行都要在。未写的文件状态填「未开始」。

## 一致性检查

对项目目录运行插件内脚本：

```bash
python3 scripts/check_pipeline_docs.py <项目>/docs/pipeline
```

脚本检查文件是否齐全、编号是否匹配、追溯表是否合法、上游是否存在、P0 是否写了平台、用例是否挂到需求、已基线阶段的上游是否也已基线。语义矛盾由第 21 阶段的检查单处理。脚本退出码 0 表示没有阻塞项。

## 阶段文件

- [stages/01-doc-standard.md](stages/01-doc-standard.md)
- [stages/02-market-research.md](stages/02-market-research.md)
- [stages/03-pain-points.md](stages/03-pain-points.md)
- [stages/04-competitor-analysis.md](stages/04-competitor-analysis.md)
- [stages/05-version-plan.md](stages/05-version-plan.md)
- [stages/06-requirements.md](stages/06-requirements.md)
- [stages/07-interaction-design.md](stages/07-interaction-design.md)
- [stages/08-visual-design.md](stages/08-visual-design.md)
- [stages/09-environment-check.md](stages/09-environment-check.md)
- [stages/10-architecture.md](stages/10-architecture.md)
- [stages/11-backend-outline.md](stages/11-backend-outline.md)
- [stages/12-algorithm-design.md](stages/12-algorithm-design.md)
- [stages/13-api-design.md](stages/13-api-design.md)
- [stages/14-frontend-outline.md](stages/14-frontend-outline.md)
- [stages/15-cicd.md](stages/15-cicd.md)
- [stages/16-test-cases.md](stages/16-test-cases.md)
- [stages/17-operations.md](stages/17-operations.md)
- [stages/18-product-design-walkthrough.md](stages/18-product-design-walkthrough.md)
- [stages/19-delivery-check.md](stages/19-delivery-check.md)
- [stages/20-store-release-check.md](stages/20-store-release-check.md)
- [stages/21-doc-consistency.md](stages/21-doc-consistency.md)
