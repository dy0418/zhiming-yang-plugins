# 脚本怎么用

一个零依赖的脚本 `fitness.mjs`，需要 Node.js 18 及以上。它只读写工作区里 `fitness/` 目录下的文件，不联网，不执行别的程序。数据存在哪、每个字段是什么意思，见 `tracking-model.md`。

下面的 `<技能目录>` 指本文件所在的上一级目录（`SKILL.md` 所在目录）。

```bash
node <技能目录>/scripts/fitness.mjs help
```

数据目录是 `<工作区>/fitness/`。工作区按 `--root`、环境变量 `CLAUDE_PROJECT_DIR`、当前目录的顺序确定，所以脚本不管在哪个目录下运行，数据都落在同一个地方。

## 一、命令一览

| 命令 | 做什么 | 什么时候用 |
|---|---|---|
| `init` | 建档或更新档案，并给出评估 | 第一次接触这个人 |
| `assess` | 只算不存的评估，或推算 1RM | 用户随口问一句 |
| `profile` | 更新已有档案并重新评估 | 体重变了、目标变了 |
| `plan` | 校验并安装计划数据 | 出计划、改计划 |
| `log` | 追加训练记录 | 每次训练后 |
| `checkin` | 追加身体与恢复打卡 | 每周量体重腰围时 |
| `test` | 追加体能测试成绩 | 每 4 周重测时 |
| `today` | 该练什么：计划、上次成绩、建议负荷 | 用户问今天练什么 |
| `status` | 本周统计 | 复盘、随时查看 |
| `pr` | 个人纪录 | 用户问最好成绩 |
| `report` | 生成周报 | 每周复盘 |
| `dashboard` | 生成进度看板 | 每周复盘 |
| `entries` | 列出记录和序号 | 要改记录之前 |
| `delete` | 删除一条记录 | 记错了 |
| `check` | 校验档案的全部数据文件 | 怀疑数据有问题时、排查故障时 |
| `list` | 列出所有档案 | 带多个学员时 |

所有命令都可以加 `--json`，只输出结构化的结果，适合需要取具体数字的时候。

## 二、init、profile、assess

```bash
node <技能目录>/scripts/fitness.mjs init me --name 张三 --age 36 --sex 男 --height 175 --weight 82 --waist 94 --rhr 62 --goal 减脂 --experience 新手 --days 3 --minutes 60 --equipment 哑铃,弹力带 --venue 家里 --populations 久坐办公族 --injuries 右膝曾有不适 --target-weight 78
node <技能目录>/scripts/fitness.mjs profile me --weight 81.5 --days 4
node <技能目录>/scripts/fitness.mjs assess --age 70 --sex 女 --height 158 --weight 62 --bp 158/88 --conditions 高血压
node <技能目录>/scripts/fitness.mjs --json assess --rm-weight 60 --rm-reps 5
```

- `init` 不给编号时用 `me`；档案已存在时是更新。选项的含义见 `tracking-model.md` 第一节。带 `--birth-date 1990-05-01` 可以用出生日期代替年龄。
- `--clearance yes` 表示医生已经许可运动。
- 单位固定：身高、腰围、臀围是厘米，体重是千克，心率是次每分。
- `--rm-weight` 和 `--rm-reps` 是一组：给「某重量做了几次」，输出推算的 1RM 和各百分比的训练重量。

**读结果。**

- 评估里的体重指数、心率区间、能量和蛋白质都是估算，写进计划时说明是估算。
- 「开始前要处理的事」按轻重排好：【先处理】的没解决不出计划；【注意】的写进计划的注意事项；【提示】的顺口说一句。
- 18 岁以下不按成人的体重指数标准判定；未成年人、孕产期、有进食障碍史的人不算热量目标。脚本说「不给」的，不要自己补算。
- 心率区间在没有安静心率时按 65 估算，结果里会标明。

## 三、plan

```bash
node <技能目录>/scripts/fitness.mjs plan me plan.json
```

- 计划文件的写法见 `tracking-model.md` 第二节。校验不过时会一次列出所有问题，按提示改数据，改到通过再安装。
- 再装一次时版本号自动加一，旧版本归档到档案目录的 `plans/` 下。改了计划就重新装一次，不要直接改已安装的文件。
- 安装成功后会打印课的列表和每周安排，核对一遍。

## 四、log、checkin、test

```bash
node <技能目录>/scripts/fitness.mjs log me today.json
node <技能目录>/scripts/fitness.mjs log me backlog.json --force
node <技能目录>/scripts/fitness.mjs checkin me weekly.json
node <技能目录>/scripts/fitness.mjs test me month-test.json
```

- 文件可以是一个对象，或由对象组成的数组（一次补记几天）。先把用户的话整理成记录写进文件，再运行命令。
- 同一天、同一节课、同样时长的记录已存在时会拒绝写入，防止重复记录。确实要再记一次，加 `--force`；要改原来那条，用 `entries` 查序号，用 `delete` 删除，再重新记录。
- 记完会回一句本周的完成情况。记录里有 4 分及以上的疼痛时，会单独提醒。
- 打卡和测试的字段见 `tracking-model.md` 第四、五节。

## 五、today

```bash
node <技能目录>/scripts/fitness.mjs today me
node <技能目录>/scripts/fitness.mjs today me --date 2026-12-16
node <技能目录>/scripts/fitness.mjs --json today me
```

- 不给日期就是今天。那天没有安排时，给出 7 天内的下一节课。
- 表里每一行是：计划、上次的成绩、这次的建议。建议的依据是计划里这个动作的进阶模型：
  - `double`（双进阶）：每组的次数都到了上限、自觉用力不超过目标，就加重，次数回到下限；否则重量不变，每组多做 1 次。
  - `linear`（线性加重）：完成了计划次数且自觉用力达标，就加固定的重量。
  - `percent`：用历史最好的推算 1RM 乘以百分比。
  - 自重和计时动作：到了次数（或时长）的上限，提示进阶到 `next` 里写的动作。
- 自觉用力比目标高 2 以上时，建议退一档。上次组数没做齐时，建议先把组数做齐。
- 有氧项目的强度会换算成这个人的心率范围（档案里有年龄时）。
- **建议只是起点。** 转述给用户时，按自觉用力提醒他自行调整。这个动作还没有记录时，建议用计划重量的七八成试做。

## 六、status、pr

```bash
node <技能目录>/scripts/fitness.mjs status me
node <技能目录>/scripts/fitness.mjs status me --week 2026-W48
node <技能目录>/scripts/fitness.mjs --json status me
node <技能目录>/scripts/fitness.mjs pr me
```

- 周的写法是 `2026-W50`，周一到周日。不给就是本周。
- 本周还没结束的，统计截至今天：还没到的安排日不算进计划数。
- 「提示」是规则判断，照搬进周报和回复里，不要删。脚本没提示的不等于没问题，还要看数据和用户的感受。
- 指标的算法见 `tracking-model.md` 第六节。推算 1RM 只采用 12 次及以下的组，用来纵向比较，不是让用户去试举的重量。

## 七、report、dashboard

```bash
node <技能目录>/scripts/fitness.mjs report me --note-file note.md
node <技能目录>/scripts/fitness.mjs report me --week 2026-W48 --out review.md
node <技能目录>/scripts/fitness.mjs dashboard me
```

- 周报默认写到档案目录的 `reports/<周>-weekly.md`，看板写到 `dashboard.html`；已存在时覆盖。
- `--note-file` 指向教练点评的 Markdown 文件（只写正文，格式见 `templates.md` 第三节）。不给点评就不出这一节，周报里不会留下空的占位标题。
- 看板是一个不依赖任何外部资源的网页，图表是内嵌的矢量图，可以直接用浏览器打开或打印。写完给用户文件的链接。

## 八、entries、delete、check、list

```bash
node <技能目录>/scripts/fitness.mjs entries me --kind log --last 5
node <技能目录>/scripts/fitness.mjs entries me --kind checkin --last 3
node <技能目录>/scripts/fitness.mjs delete me log 3
node <技能目录>/scripts/fitness.mjs check me
node <技能目录>/scripts/fitness.mjs list
```

- `entries` 显示最后几条记录和序号；`--kind` 可以是 `log`、`checkin`、`test`，默认是 `log`。
- `delete` 的序号就是 `entries` 显示的序号。删除前先把要删的那一条念给用户听。
- `check` 逐项校验档案、计划和所有记录，有问题时列出是哪一条、什么问题，并以非零状态退出。用户说数据不对、或别的命令报错时，先跑它。
- `list` 列出工作区里的所有档案。

## 九、没有 Node.js 的时候

- **评估**：按 `programming-method.md` 第三节的强度表给自觉用力和说话测试的标准，不给具体的心率数。要给数字时逐项写出算式，并注明「未经脚本计算」。
- **记录**：直接把一行 JSON 追加到对应的文件末尾（格式照 `tracking-model.md`），写完读一遍确认能解析，并让用户确认内容。推算 1RM 和趋势不手算。
- **统计**：只做数数和加法（完成了几次、总共多少分钟），逐项列出算式并注明未经脚本。
- **周报和看板**：只写 Markdown 周报，不生成看板，并说明原因。

## 十、维护

- 改过脚本以后运行测试：`node --test "<插件目录>/test/*.test.mjs"`。测试覆盖日期、评估、校验、建议负荷、统计和命令行的完整流程，以及参考文件的内部链接和 JSON 示例。
- 测试里把「今天」固定成 2026-12-13（环境变量 `FITNESS_TODAY`），演示或排查时也可以用它。
- 参考文件里的数字改了，同步改 `evidence-and-verification.md`。
