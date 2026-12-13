# 项目目录与状态文件

流水线把每个 IP 项目放在工作区的 `ip-studio/<项目>/` 下。没有 Node（跑不了 `scripts/ip.mjs`）时，照这份文件手工建目录、手工改状态，字段和工具生成的保持一致。

## 目录

```text
ip-studio/<项目>/
├── project.json
├── 01-foundation/
│   ├── profile.md
│   └── research.md
├── 02-positioning/
│   └── positioning.md
├── 03-persona/
│   ├── persona.md
│   └── account-setup.md
├── 04-content-plan/
│   ├── content-pillars.md
│   ├── topic-bank.md
│   └── calendar.md
├── 05-production/
│   └── <YYYY-MM-DD>-<slug>/
│       ├── script.md
│       ├── caption.md
│       ├── prompts.md
│       └── assets/
├── 06-distribution/
│   └── distribution-plan.md
├── 07-monetization/
│   └── monetization.md
├── 08-review/
│   ├── metrics.md
│   └── <YYYY-MM-DD>-review.md
└── 09-plan/
    ├── ip-plan.md
    ├── ip-plan.deck.json
    └── ip-plan.pptx
```

## project.json

```json
{
  "schemaVersion": 1,
  "name": "阿岚聊求职",
  "type": "personal",
  "createdAt": "2026-12-13T10:30:00+08:00",
  "updatedAt": "2026-12-13T11:05:00+08:00",
  "basics": {
    "niche": "",
    "goal": "",
    "platforms": ["douyin", "xhs", "channels"],
    "onCamera": "",
    "hoursPerWeek": null,
    "budget": ""
  },
  "stages": {
    "foundation": { "status": "done", "completedAt": "2026-12-13T10:50:00+08:00" },
    "positioning": { "status": "doing" },
    "persona": { "status": "todo" }
  },
  "decisions": [
    { "date": "2026-12-13", "stage": "positioning", "decision": "选定专业型方向", "why": "档案里的案例足够支撑" }
  ],
  "openQuestions": [
    { "date": "2026-12-13", "stage": "foundation", "question": "每周能稳定投入几小时", "answer": "" }
  ]
}
```

上面的 `stages` 只示意了三项，实际文件里九个阶段各有一项。

| 字段 | 说明 |
|---|---|
| `name` | IP 的中文名，显示在状态里 |
| `basics` | 一眼看懂这个项目：赛道、目标、平台、是否出镜、每周时间、预算。建档阶段填 |
| `basics.platforms` | `douyin`、`xhs`、`channels` 的组合 |
| `basics.onCamera` | `yes` 真人出镜，`voice` 只出声音，`no` 不露脸，空字符串表示还没确认 |
| `stages.<id>.status` | `todo` 待办，`doing` 进行中，`done` 已完成，`stale` 需重做（它依赖的前面阶段被重开了） |
| `stages.<id>.completedAt` | 完成的时间 |
| `stages.<id>.missing` | 用 `--allow-missing` 标记完成时，缺少的产物 |
| `stages.<id>.note` | 备注 |
| `decisions` | 决策记录：定了什么，为什么 |
| `openQuestions` | 等用户确认的事：问了什么，答复是什么。答复为空表示还没问到 |

手工维护时：阶段做完，把它的 `status` 改成 `done` 并填 `completedAt`，同时更新 `updatedAt`；重做前面的阶段时，把它改成 `todo`，把它之后所有 `done` 的阶段改成 `stale`。

## 阶段与必需产物

| id | 阶段 | 目录 | 标记完成必须有的文件 |
|---|---|---|---|
| `foundation` | 01 建档与调研 | `01-foundation/` | `profile.md`、`research.md` |
| `positioning` | 02 定位 | `02-positioning/` | `positioning.md` |
| `persona` | 03 人设与账号 | `03-persona/` | `persona.md`、`account-setup.md` |
| `content-plan` | 04 内容体系 | `04-content-plan/` | `content-pillars.md`、`topic-bank.md`、`calendar.md` |
| `production` | 05 内容生产 | `05-production/` | 至少一个内容目录，里面有 `script.md` 和 `caption.md` |
| `distribution` | 06 分发运营 | `06-distribution/` | `distribution-plan.md` |
| `monetization` | 07 变现设计 | `07-monetization/` | `monetization.md` |
| `review` | 08 数据复盘 | `08-review/` | `metrics.md`，或至少一份以 `-review.md` 结尾的文件 |
| `plan` | 09 方案汇总 | `09-plan/` | `ip-plan.md`、`ip-plan.pptx` |

## 命令

```shell
node "<本技能目录>/scripts/ip.mjs" init <项目目录> [--name <IP 名>] [--platforms douyin,xhs,channels]
node "<本技能目录>/scripts/ip.mjs" status [<工作区目录或项目目录>]
node "<本技能目录>/scripts/ip.mjs" done <项目目录> <阶段 id> [--note <备注>] [--allow-missing]
node "<本技能目录>/scripts/ip.mjs" reopen <项目目录> <阶段 id> [--note <备注>]
node "<本技能目录>/scripts/ip.mjs" decide <项目目录> <阶段 id> <决策> [<原因>]
node "<本技能目录>/scripts/ip.mjs" ask <项目目录> <阶段 id> <问题> [<答复>]
```

| 命令 | 作用 |
|---|---|
| `init` | 建九个阶段目录和 `project.json`。目录里已经有 `project.json` 时拒绝覆盖 |
| `status` | 不带参数时列出当前目录下 `ip-studio/` 里的所有项目；给了项目目录时只看这一个 |
| `done` | 检查必需产物后标记完成，并打印下一步。缺文件时退出码为 1，列出缺什么。`--allow-missing` 跳过检查，但把缺的记进状态 |
| `reopen` | 把阶段改回待办，并把之后已完成的阶段改成需重做 |
| `decide` | 往决策记录里加一条 |
| `ask` | 往待确认事项里加一条；带上答复参数就是补上答复 |

路径可以是绝对路径，也可以是相对于当前目录的路径。退出码：成功 0，失败 1。

## 命名

- 项目目录和内容目录的名字只用小写字母、数字和连字符。中文名写在文件里和 `project.json` 的 `name` 里。
- 一条内容的目录：`05-production/<YYYY-MM-DD>-<slug>/`。
- 一次复盘的文件：`08-review/<YYYY-MM-DD>-review.md`。

## 新任务里接手一个项目

1. `status` 看进度。
2. 读 `project.json` 的 `basics`、`decisions`、`openQuestions`。
3. 从「下一步」的阶段开始：读它的手册和前置产物，再动手。
