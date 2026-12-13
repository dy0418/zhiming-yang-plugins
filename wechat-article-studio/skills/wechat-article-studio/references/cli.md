# 命令行参考

所有命令共用一个入口：

```shell
node "<本技能目录>/scripts/gzh.mjs" <命令> [参数]
```

`<本技能目录>` 是 SKILL.md 所在的目录。需要 Node 18 以上。标准输出一律是 JSON。退出码：0 正常；2 用法或环境错误；3 机审需修改，或有封面渲染失败。

样本库默认在 `<工作区>/gzh/corpus.jsonl`。工作区取环境变量 `CLAUDE_PROJECT_DIR`，没有就取当前目录。`corpus` 和 `titles` 都可以用 `--corpus <路径>` 另行指定。

## titles：给候选标题打分

```shell
gzh.mjs titles <titles.json|titles.md> [--category 类目] [--corpus 路径] [--out titles.md] [--topic 标题]
```

输入是一个文件：`.json` 是字符串数组（或放在 `titles` 字段下），`.md` / `.txt` 一行一条。候选里的编号和成对的外层引号会被去掉，重复的只保留第一条。

输出里看这几项：

| 字段 | 含义 |
|---|---|
| `titles[].rank` | 排名，1 最好 |
| `titles[].score` | 先验分（内置权重） |
| `titles[].adjusted` | 数据校正后的分数；没启用校正时等于 `score` |
| `titles[].delta` | 校正加了或减了多少 |
| `titles[].grade` | A / B / C / D |
| `titles[].length`、`bandLabel` | 展示字数，以及落在哪一档 |
| `titles[].boosts` | 命中的爆款要素 |
| `titles[].risks` | 命中的风险，带级别和命中的词。级别：block、high、medium、low |
| `titles[].formulas` | 像哪几种标题公式 |
| `titles[].drivers` | 数据校正里起主要作用的要素和倍数 |
| `corpus.profile` | 同类爆款画像：样本量、标题长度分布、各要素出现率。爆款不满 10 条时为 `null` |
| `corpus.adjustment` | 数据校正是否启用；没启用时 `reason` 写了原因 |

`--out` 会同时写一份 Markdown：说明、同类爆款画像、排名表。在上面补「选了哪三个、推荐哪个、为什么」。

## corpus：10w+ 样本库

### add：加一条

```shell
gzh.mjs corpus add --title "标题" [--category 类目] [--reads "10w+"] [--account 公众号] [--mine] [--url 链接] [--date 2026-12-13] [--source 来源] [--note 备注] [--viral]
```

`--reads` 认 `100000`、`10w+`、`1.2万`、`3千` 这几种写法。`--mine` 标记成自己账号的文章。`--viral` 在没给 `--reads` 时按 10w+ 记。标题已经在库里时不入库，`added` 为 `false`。

### add-file：批量导入

```shell
gzh.mjs corpus add-file <文件> [--viral] [--reads "10w+"] [--category 类目] [--account 公众号] [--url 链接] [--date 日期] [--source 来源] [--mine] [--corpus 路径] [--dry-run]
```

文件里的值优先于命令行的默认值。`--dry-run` 只统计不写入。输出里 `added` 是实际入库的条数，`skipped` 是重复跳过的条数，`errors` 是读不了的行。

### stats：统计

```shell
gzh.mjs corpus stats [--category 类目] [--mine]
```

| 字段 | 含义 |
|---|---|
| `counts` | `viral` 阅读数满 10w 的，`sub` 有阅读数但不满 10w 的，`unknown` 没标阅读数的 |
| `categories` | 各类目的样本数和爆款数 |
| `profile` | 爆款画像：`length` 有最小值、四分位、中位数、最大值和分档计数；`features` 是各要素的出现率，`top` 是前五个 |
| `contrast` | 爆款和非爆款各要素的对照，`lift` 大于 1 表示该要素在爆款里更常见 |
| `notes` | 样本量够不够的提示 |

### list：查看

```shell
gzh.mjs corpus list [--category 类目] [--mine] [--limit 50]
```

`--category` 先找完全同名的类目，找不到再按「包含」匹配。

## format：出排版稿

```shell
gzh.mjs format <article.md> [--theme clean] [--links plain|show|keep] [--out article.html] [--width 677] [--keep-title]
```

默认写到 `article.md` 旁边。输出里 `stats` 有正文字数、图片数、嵌入数、链接数，`warnings` 列出读不到的图片、超过 2 MB 的图片、被转成文字的表格。`--keep-title` 把一级标题也放进正文。

## audit：机审

```shell
gzh.mjs audit <article.md> [--type emotion|howto|story|news|deep] [--title "标题"] [--against 原稿.md] [--out-dir 目录]
```

标题默认取文章的第一个一级标题，没有就取 Front Matter 的 `title`，也可以用 `--title` 指定。`--against` 给出原稿时计算重合度。

| 字段 | 含义 |
|---|---|
| `verdict` | `pass` 或 `revise`。有 block 或 high 级命中、或重合度高风险时是 `revise` |
| `score` | 机审得分 |
| `hits[]` | 词表命中，按问题分组：`kind`、`label`、`level`、`count`、`samples`（位置、命中的词、上下文）、`advice` |
| `checks[]` | 指标与结构提示：`id`、`level`（ok / low / medium / info）、`message` |
| `claims[]` | 需核实出处的事实性断言 |
| `overlap` | 与原稿的重合度：`percent`、`level`、连续 10 字以上相同的片段 `runs` |
| `metrics`、`norm`、`structure` | 实测指标、所用的基准、结构信号 |

同时在 `--out-dir`（默认是文章所在目录）写出 `audit-machine.md` 和 `audit.json`。

## cover：封面

### build：渲染

```shell
gzh.mjs cover build <cover.json> [--ratio 2.35|1] [--only A,B] [--scale 2] [--browser 路径] [--out 目录] [--keep-build]
```

成图、`preview.html` 写在 `cover.json` 所在目录（或 `--out`）。文件名是 `<id>-<版式>.png`，方图多一个 `-square`。`--scale` 在 0.25 到 3 之间，想看缩略图大小时用 0.5。找不到浏览器时可以用 `--browser` 指定，或设置环境变量 `GZH_BROWSER`。

每个封面一项：

| 字段 | 含义 |
|---|---|
| `k` | 实际字号是设计字号的多少。低于 0.85 会进 `warnings` |
| `lines` | 标题占了几行 |
| `overflow` | 是否有内容超出画面 |
| `safe` | 主标题是否在中心安全区内；不用安全区的版式为 `null` |
| `broken` | 加载失败的图片 |

### list：列出内置选项

```shell
gzh.mjs cover list
```

画幅、版式、风格（带对比度）、装饰。

## status：进度

```shell
gzh.mjs status [项目目录]
```

带目录时列出一篇文章八个步骤各自的完成情况，`done` 是已完成的，`next` 是最后一个已完成步骤之后的第一个待办。不带目录时列出 `gzh/` 下所有项目和样本库概况。
