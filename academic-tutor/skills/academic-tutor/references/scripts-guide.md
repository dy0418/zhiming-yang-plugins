# 脚本指南

三个脚本都在本技能目录的 `scripts/` 下，零依赖，需要 Node.js 18 及以上。这样调用：

```bash
node <技能目录>/scripts/errors.mjs <子命令> …
node <技能目录>/scripts/scores.mjs <子命令> …
node <技能目录>/scripts/plan.mjs <子命令> …
```

文件默认写到工作区的 `study-tutor/`。工作区取自环境变量 `CLAUDE_PROJECT_DIR`，没有这个变量就用当前目录。不确定时显式加上 `--dir "<工作区>/study-tutor"`。

学生记录按学生代号分目录：`study-tutor/<学生代号>/errors.json`、`scores.json`，以及你手写的 `profile.md`。学生代号用 ASCII 的昵称或代号，不用真实姓名。不给 `--student` 时用 `default`。

## 一、errors.mjs：错题账本

### 入账

```bash
node errors.mjs add --student xiaoming --file items.json [--on 2026-12-13]
```

`items.json` 是一个数组、一个对象，或者 `{ "intervals": [1, 3, 7, 15, 30], "entries": […] }`（第一次入账时可以顺便定复习间隔）。每条的字段：

| 字段 | 必填 | 写什么 |
|---|---|---|
| `date` | 否 | 错题日期。不给就是入账日，不能晚于入账日 |
| `subject` | 是 | 学科。写法会被规范，`math` 记作数学，`道法` 记作政治 |
| `topic` | 是 | 知识点。分级用 `·` 或 `/` 分隔，如 `一元二次方程·判别式` |
| `type` | 是 | 错因：`K` 概念不清、`R` 审题偏差、`M` 方法缺失、`C` 运算失误、`T` 迁移受阻、`F` 规范丢分、`S` 状态影响、`U` 待定。写中文名称也行 |
| `cause` | 是 | 一句话说清为什么会错 |
| `question` | 建议 | 题目原文。导出错题本时要靠它重做 |
| `myAnswer` | 否 | 学生的答案 |
| `answer` | 否 | 正确答案 |
| `fix` | 建议 | 怎么纠正 |
| `evidence` | 建议 | 归因依据：`self` 学生讲过思路、`draft` 有解题过程、`compare` 只有答案对照推断、`unknown` 依据不明 |
| `confidence` | 否 | `high`、`medium`、`low`。不给时按依据推 |
| `difficulty` | 否 | 1 到 5 |
| `source` | 否 | 出处，如 `期中卷第 12 题` |
| `tags` | 否 | 字符串数组 |
| `hint` | 否 | 一句提示。错题本的「题目」部分会显示，不要剧透解法 |

脚本会给每条加上 `id`、`addedOn`、`stage`、`due`、`status`、`fails`、`reviews`，这些不用写。

会被退回的情况：缺 `subject`、`topic`、`type`、`cause`；错因写「粗心」「马虎」；日期晚于入账日。

### 统计

```bash
node errors.mjs stats --student xiaoming [--since 2026-09-01] [--until 2026-12-31] [--subject 数学] [--on YYYY-MM-DD] [--json]
```

输出学科分布、错因分布、学科和错因的交叉表、知识点排行、归因依据、按月趋势和几条提示。默认按 Markdown 表格输出，可以直接放进归因报告。`--on` 指定「截至哪一天」来算逾期，不给用今天。

### 查询

```bash
node errors.mjs list --student xiaoming [--subject 数学] [--type C] [--topic 关键词] [--status active|mastered|all] [--since YYYY-MM-DD] [--limit 20] [--json]
```

按条件列出账本里的错题，默认只列复习中的。

### 看到期、记结果

```bash
node errors.mjs due --student xiaoming [--on YYYY-MM-DD] [--limit 10]
node errors.mjs review --student xiaoming --id 3,5 --result pass|fail [--on YYYY-MM-DD]
```

复习间隔默认 1、3、7、15、30 天。重做通过进下一档，失败退回第一档，全部通过记为已掌握。`--id` 可以一次写多个编号。

### 导出错题本

```bash
node errors.mjs render --student xiaoming --out <文件.md> [--status active|all] [--subject 数学] [--on YYYY-MM-DD]
```

错题本分三部分：复习清单、题目、答案与归因。题目和答案分开，是为了让学生先遮住答案重做。

### 典型流程

```bash
node errors.mjs add    --student xiaoming --file items.json
node errors.mjs stats  --student xiaoming
node errors.mjs due    --student xiaoming
node errors.mjs review --student xiaoming --id 1,2,3 --result pass
node errors.mjs render --student xiaoming --out study-tutor/2026-12-13-xiaoming-error-book.md
```

## 二、scores.mjs：成绩分析

### 录入

写文件：

```json
{
  "date": "2026-11-20",
  "name": "期中考试",
  "term": "初二上",
  "gradeRank": 120, "gradeSize": 500, "classRank": 18, "classSize": 48,
  "subjects": [
    { "subject": "语文", "score": 102, "full": 120 },
    { "subject": "数学", "score": 88, "full": 120, "modules": { "有理数": [8, 10], "方程": [6, 12], "几何": [9, 10] } },
    { "subject": "英语", "score": 95, "full": 120 }
  ],
  "note": "数学最后两道大题没做完"
}
```

```bash
node scores.mjs add --student xiaoming --file exam.json
```

或者在命令行里直接给：

```bash
node scores.mjs add --student xiaoming --date 2026-12-18 --name 月考 --scores "语文:105/120,数学:80/100(方程:7/12),英语:100/120" [--grade-rank 90 --grade-size 500]
```

括号里是各模块的得分和满分。`modules` 也可以写成数组 `[{ "name": "方程", "got": 6, "full": 12 }]`。同一天、同名的考试已经存在时要加 `--replace` 才覆盖。

满分、分数、排名都用用户给的数。不要替用户假设满分量表。

### 列出已录的考试

```bash
node scores.mjs list --student xiaoming
```

### 分析

```bash
node scores.mjs analyze --student xiaoming [--last 6] [--target-rate 0.85 | --target-total 650 | --targets "数学:105,英语:110"] [--json]
```

输出成绩一览、各科得分率走势、最近一次的各科明细、薄弱模块、排名走势和提示。目标的三种给法任选一种，都不给时明细表里没有「距目标」一栏。

薄弱模块的两档（60% 以下「先补」、75% 以下「需巩固」）是经验口径。

## 三、plan.mjs：学习计划

### plan JSON

完整示例见同目录的 `plan-example.json`。

| 字段 | 必填 | 写什么 |
|---|---|---|
| `title` | 否 | 计划名，默认「学习计划」 |
| `student` | 否 | 学生代号 |
| `stage` | 是 | `primary`、`junior`、`senior`（或写 小学、初中、高中）。也可以不给，改给 `grade`（年级），脚本据此推断 |
| `start` | 否 | 开始日期。不给是下周一 |
| `end` | 是 | 截止日期 |
| `goal` | 否 | 目标，一句话 |
| `subjects` | 是 | 各科：`subject`、`weeklyMin`（每周目标分钟数，可选）、`priority`（主攻或保底）、`target` |
| `week` | 是 | 一周的安排。对象 `{ "周一": [时间段…] }` 或数组 `[{ "day": "周一", "slots": […] }]`。星期可以写 `工作日`、`周末`、`每天` |
| `phases` | 否 | 阶段：`name`、`from`、`to`、`goal`。日期要连续，不重叠，都在计划期内 |
| `milestones` | 否 | 里程碑：`date`、`goal` |
| `offDays` | 否 | 不排任务的日期 |
| `rules` | 否 | 覆盖作息线：`bedtime`、`weekdayCap`、`weekendCap`、`maxFocus` |
| `notes` | 否 | 学情和执行要点，见 `templates.md` 第四节 |

每个时间段：

```json
{ "start": "19:00", "end": "19:40", "subject": "数学", "kind": "review", "task": "重做到期错题" }
```

`kind` 的取值：`new` 学新知、`practice` 专项练习、`review` 复习与错题、`homework` 作业、`mock` 限时整卷、`recite` 背诵与阅读。不给按 `practice` 算。

### 校验与生成

```bash
node plan.mjs check --file plan.json
node plan.mjs build --file plan.json [--out 计划.md] [--ics 计划.ics] [--weeks 6] [--json]
```

**有问题时不生成文件，退出码 1**，并列出原因：时间重叠、截止日不晚于开始日、排了 `subjects` 里没有的科、`kind` 写错、阶段日期重叠等。按提示改 plan JSON 再跑。

**提示不拦着生成**，但每一条都要处理，或者在计划里写明为什么不改：

| 提示 | 意思 | 怎么处理 |
|---|---|---|
| 晚于建议就寝时间 | 结束时间晚于本学段的就寝时间 | 往前挪，或者砍掉这个时间段 |
| 距离建议就寝时间不足 30 分钟 | 结束得太晚，留不出洗漱放松的时间 | 结束时间提前 30 分钟以上 |
| 连着学了太多分钟没有休息 | 相邻时间段之间没隔够 10 分钟 | 中间插一个 10 分钟的间隔 |
| 超过学习时长参考上限 | 这一天排多了 | 减量，先减附加的练习，保住作业 |
| 和目标差了太多分钟 | 某一科每周的时间和 `weeklyMin` 相差超过 20% | 调时间段，或者改目标 |
| 没有不排学习的一天 | 一周里没有休息日 | 留出半天或一天 |
| 没有安排「复习与错题」 | 没有排 `review` 类型的时间段 | 每天加一段错题重做 |

就寝时间用的是教育部通知里各学段「一般不晚于」的时间（小学 21:20、初中 22:00、高中 23:00）。每天的学习时长上限和连续专注时长是经验值。

### 输出

- Markdown：学情与思路、每周作息表、各科每周时间、阶段、里程碑、每周复盘、执行要点、需要留意、说明。
- `.ics` 日历：每个时间段是一个日程，可以导入手机或电脑的日历。不给 `--ics` 时和 Markdown 同名。计划很长时用 `--weeks` 分批导出。
- 不给 `--out` 时写到 `study-tutor/<学生代号>/<开始日>-study-plan.md`。

日历里的时间是不带时区的本地时间。日历文件的结构有测试检查，但没有在真实的日历应用里导入验证过；用户导入有问题时，退回到在计划里逐周列日期。

## 四、常见问题

- **`--student` 报错。** 代号只能用 ASCII 的字母、数字、`-`、`_`。中文昵称换成拼音。
- **入账被退回，提示「粗心不是归因结论」。** 按 `error-analysis.md` 第四节拆到 R、C、F、S 中的一类。
- **`plan.mjs` 退出码 1。** 每条原因都列出来了，逐条改。一次只看到一条时，改完再跑。
- **没有 Node.js。** 统计和时长自己算，在文件里写明「未经脚本核算」；日历不生成，改成在计划里逐周列出日期。
- **Windows 命令行里。** 含中文、空格、括号的参数要加双引号。含中文的 JSON 写进文件再用 `--file` 传，比在命令行里直接写稳。
