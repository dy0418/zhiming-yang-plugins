# 命令手册

入口是 `scripts/ootd.mjs`，零依赖，Node 18 以上。所有命令的输出都是一个 JSON 对象，退出码的含义固定：

| 退出码 | 含义 | 怎么办 |
|---|---|---|
| 0 | 成功 | 读 JSON 里的 `next` |
| 2 | 用法或环境错误 | 看 `usage` |
| 3 | 审核没过：提示词、图片或文案 | 看 `gate`、`problems` 或 `checks` |

不带 `--issue` 时命令作用于最新的一期。`--studio` 可以换一个作品目录，默认是 `<工作区>/ootd-studio`。下面的例子按一期的顺序排，可以照着走一遍。

## 总览

```shell
node "<技能目录>/scripts/ootd.mjs" help
```

## 尺度档位

`--profile` 取 `street`（街拍档，默认）或 `modest`（保守档）。`pick` 用它决定选哪些造型和场景（保守档不选只有街拍档才用的那部分），并把档位记进这一期；`shots` 默认沿用这一期的档位，也可以用 `--profile` 改成另一档重新出计划；`guard --prompt` 用它决定按哪一档的词表审核。0.2.0 之前出的期没有记档位，按保守档处理。

## 选题

```shell
node "<技能目录>/scripts/ootd.mjs" pick --date 2026-12-15
```

| 参数 | 说明 |
|---|---|
| `--date` | 选题日期，默认今天 |
| `--count` | 候选数量，默认 5 |
| `--choose` | 采用第几名，默认第 1 名（`auto`） |
| `--seed` | 换一个随机扰动 |
| `--climate` | `north`、`south`、`any`（默认） |
| `--weather` | `rain`、`snow`、`clear` |
| `--audience` | 受众描述，写进简报 |
| `--profile` | `street`（默认）或 `modest` |
| `--force` | 覆盖同一期 |

同一期已经存在时退出码是 2。输出里的 `chosen` 是采用的选题，`shortlist` 是前几名。

## 人设

```shell
node "<技能目录>/scripts/ootd.mjs" persona show
```

```shell
node "<技能目录>/scripts/ootd.mjs" persona init
```

`--name`、`--age`、`--hair`、`--look` 可以自定义；已有的人设卡要加 `--force` 才覆盖。

```shell
node "<技能目录>/scripts/ootd.mjs" persona set-reference <参考图文件> --invocation <invocation_id>
```

定妆照先过一遍图片体检，不过则退出码 3。用自己的照片时改成 `--user-photo --consent self`（本人）或 `--consent written`（已取得本人书面同意）。

## 出图计划

```shell
node "<技能目录>/scripts/ootd.mjs" shots --set standard
```

| 参数 | 说明 |
|---|---|
| `--set` | `standard`（默认，6 个镜头）、`lite`（4 个）、`mini`（3 个）、`full`（8 个，只有街拍档有） |
| `--kinds` | 自己指定镜头，用 `\|` 分隔，例如 `cover\|hero\|detail`；街拍档还有 `back`、`sit` |
| `--lock` | 默认锁定人设长相；`--no-lock` 关闭 |
| `--profile` | 改用另一档重新出计划；默认沿用 `pick` 记下的档位 |
| `--issue` | 期刊编号 |

每条提示词都先过审核。有任何一条不过，退出码 3，`guard.shots` 里逐条列出原因。输出里每个镜头带 `variant`（选中的姿态编号）和 `poses`（一共几套姿态）。

## 体检、目检、吸睛度

```shell
node "<技能目录>/scripts/ootd.mjs" check hero <图片文件>
```

`checks` 里每一项是 `pass`、`warn` 或 `fail`。`status` 为 `fail` 时退出码 3；`warn` 可以继续，但目检时要特别看提醒的那一项。同一个文件重复体检不增加生成次数。

```shell
node "<技能目录>/scripts/ootd.mjs" review hero --verdict fail --reasons coverage --note "测试：领口偏低"
```

目检不过时必须写 `--note`；`--reasons` 可以写多个，用 `|` 分开。命令返回补强后的新 `prompt`，用它重新生成。

```shell
node "<技能目录>/scripts/ootd.mjs" check hero <图片文件>
```

```shell
node "<技能目录>/scripts/ootd.mjs" review hero --verdict pass --appeal 4 --note "测试：重出后通过"
```

`--appeal` 是吸睛度，1 到 5 的整数，口径在 `review-checklist.md`。封面和全身主图低于 4 分时，返回的 `next` 会提醒可以换姿态。换姿态是这样一串：

```shell
node "<技能目录>/scripts/ootd.mjs" review hero --verdict pass --appeal 3 --note "测试：合规但平淡"
```

```shell
node "<技能目录>/scripts/ootd.mjs" review hero --verdict pass --appeal 3 --vary --note "测试：换一个姿态"
```

```shell
node "<技能目录>/scripts/ootd.mjs" check hero <图片文件>
```

```shell
node "<技能目录>/scripts/ootd.mjs" review hero --verdict pass --appeal 4 --note "测试：新姿态通过"
```

`--vary` 只和 `--verdict pass` 一起用。它把当前这张记为已换下，把镜头换到下一套姿态，返回新的 `prompt`，并撤掉这一张的体检记录；`previous` 里是换下那张的文件和分数，想换回去就对它重新 `check` 和 `review`。一个镜头已经生成 3 次时 `--vary` 不再生效，这一张按通过处理。

对其余镜头重复「生成、check、review」。

## 状态

```shell
node "<技能目录>/scripts/ootd.mjs" status
```

`ready` 为 true 表示可以成稿；`missing` 列出还差什么，`weak` 列出吸睛度不足的封面和主图，`unscored` 列出还没打分的。

## 文案和提示词审核

```shell
node "<技能目录>/scripts/ootd.mjs" guard --part title --text "驼色大衣的三种穿法，通勤也能很出彩"
```

`--part` 可以是 `title`、`summary`、`body`；文字用 `--text` 或 `--file` 给。标题超过 30 字或者里面没有具体的人、场合、单品、数字时，`warnings` 里会提醒（`title-long`、`title-vague`），不拦截。手改的提示词这样查：

```shell
node "<技能目录>/scripts/ootd.mjs" guard --prompt --text "<改好的提示词>" --ratio 3:4 --profile street
```

## 成稿

```shell
node "<技能目录>/scripts/ootd.mjs" finish --title "<标题>" --summary "<摘要>" --article <正文草稿> --alt-titles "<备选标题1>|<备选标题2>"
```

`--alt-titles` 可省。已交付的一期再次成稿要加 `--force`。输出里的 `previews` 是两张封面预览，`weakCover` 是吸睛度不足或没打分的封面和主图。

## 发布后

```shell
node "<技能目录>/scripts/ootd.mjs" published --issue <编号>
```

## 换一个选题

```shell
node "<技能目录>/scripts/ootd.mjs" pick --choose 2 --force
```

## 换一天，用更少的镜头，退回保守档

```shell
node "<技能目录>/scripts/ootd.mjs" pick --date 2027-02-06
```

```shell
node "<技能目录>/scripts/ootd.mjs" shots --set lite --no-lock --profile modest --issue <编号>
```

```shell
node "<技能目录>/scripts/ootd.mjs" status --issue <编号>
```

上面第二条把已经选好的这一期改用保守档重新出计划，造型和场景不变。下一期从一开始就用保守档，是 `pick --profile modest`；如果选出来的那套造型只有街拍档才用，保守档会换成另一套。
