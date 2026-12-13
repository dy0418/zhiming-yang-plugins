# 脚本怎么用

五个零依赖的 Node.js 脚本，需要 Node.js 18 及以上。都只读文件、把结果打印到屏幕，不联网（最后一个除外），不往工作区写东西。

| 脚本 | 做什么 | 什么时候用 |
|---|---|---|
| `growth-check.mjs` | 按世界卫生组织标准算体重、身高、头围、BMI 的 Z 评分和百分位 | 家长给了身高体重头围，或者问「正常吗」「够不够高」 |
| `milestones.mjs` | 按美国疾病预防控制中心的清单核对发育里程碑 | 孩子在 2 月龄到 5 岁之间，问发育、说话、走路、「会不会晚」 |
| `decision-matrix.mjs` | 算决策的加权评分，检查结论稳不稳 | 做决策记录 |
| `build-docx.mjs` | 把 Markdown 稿排成 Word | 任何要出文件的产物 |
| `refresh-who-lms.mjs` | 从世界卫生组织官网重新下载生长标准数据并自检 | 维护时用，平时不用 |

下面的 `<技能目录>` 指本文件所在的上一级目录（`SKILL.md` 所在目录）。

## 一、growth-check.mjs

```bash
# 按出生日期和测量日期
node <技能目录>/scripts/growth-check.mjs --sex 男 --birth 2024-03-01 --date 2026-12-10 --weight 11.2 --height 86.5 --hc 48.5
# 直接给年龄：m 月、y 岁、w 周、d 天
node <技能目录>/scripts/growth-check.mjs --sex 女 --age 18m --weight 10.5 --height 81 --range
# 早产儿
node <技能目录>/scripts/growth-check.mjs --sex 男 --birth 2026-10-14 --date 2026-12-13 --weight 4.6 --height 55 --gestation 32
# 多次测量
node <技能目录>/scripts/growth-check.mjs --sex 男 --birth 2025-05-20 --series 记录.json
```

- 单位固定：体重千克，身长或身高厘米，头围厘米。胎龄用周。
- `--series` 的文件是一个数组，每项形如 `{"date": "2026-01-05", "weight": 9.8, "height": 78.2, "hc": 46.0}`。
- `--mode 仰卧` 或 `--mode 站立` 说明身高是怎么量的。不给的话，不满 24 月龄按仰卧量身长，之后按站立量身高。
- `--range` 附上该年龄 −3SD 到 +3SD 各档对应的测量值。
- `--json` 输出结构化结果。
- 只传了 `--age` 而没传日期是正常的。`--date` 不给默认是今天。

**读结果。**

- Z 评分在 −2 到 +2 之间是正常范围。「同龄参考值」一行给的是 −2SD、中位数、+2SD 对应的实际测量值，可以直接说给家长听。
- 脚本在「提示」里列出需要留意的事。照搬进产物，不要删。
- 单次测量说明不了趋势。家长只给了一个点的时候，建议带上儿保手册的记录再来做一次 `--series`。
- 矫正胎龄还不到 40 周的早产儿，脚本会说明不适用，提示用早产儿生长曲线。
- 20 岁以上脚本不计算 Z 评分，只按成人的 BMI 分类给一句说明。

**不要做的。**不要自己心算 Z 评分；不要把一次结果说成「有问题」或「没问题」；不要把「高于 +2」直接说成「性早熟」或「肥胖」——那要医生判断。

## 二、milestones.mjs

```bash
node <技能目录>/scripts/milestones.mjs 20                  # 20 月龄，列出 18 月龄清单
node <技能目录>/scripts/milestones.mjs 20 --missing 3,11   # 标出还没出现的项目编号
node <技能目录>/scripts/milestones.mjs 20 --lost 5         # 曾经会、现在不会了
node <技能目录>/scripts/milestones.mjs 20 --next           # 顺带列出 24 月龄清单
node <技能目录>/scripts/milestones.mjs --birth 2025-03-01 --date 2026-12-10 --gestation 34
node <技能目录>/scripts/milestones.mjs --list              # 12 档清单的月龄和条数
```

**流程。**先不带 `--missing` 跑一次，把清单读给家长，或者按家长已经描述的情况自己判断哪些没出现；再把没出现的编号传进去，得到结论。`--lost` 优先于 `--missing`：技能丢失任何年龄都要尽快评估。

**读结果。**清单上的事是「多数（75% 以上）孩子到这个月龄已经会做」的。没全部通过不等于有问题，但按疾病预防控制中心的建议不要等：告诉医生，请医生做正式的发育筛查。语言类的条目是按说英语的儿童编写的，说中文的孩子要由专业人员判断怎样算对应。

5 岁以上这套清单不覆盖。读 `age-stages.md` 和 `development-and-learning.md` 的语言发展表，必要时建议用学校或医院的标准筛查工具。

## 三、decision-matrix.mjs

```bash
node <技能目录>/scripts/decision-matrix.mjs 方案.json
```

`方案.json` 的写法见脚本开头的注释。要点：

- `weight` 是 0–10 的整数，由家庭的价值排序决定，不是科学判断。
- 标了 `"must": true` 的标准是不可妥协的，在上面打分不超过 2 的方案会被标出来。
- 脚本会告诉你是「分出高下」还是「前两名很接近」，以及哪几条标准的权重一变结果就变。
- 把输入另存为决策记录同名的 `.json`。

分数是主观的。每个分数后面都要说得出依据。前两名接近时，不要再抠分数，改成小规模试用或回到价值观。

## 四、build-docx.mjs

```bash
node <技能目录>/scripts/build-docx.mjs 稿子.md 稿子.docx
node <技能目录>/scripts/build-docx.mjs 稿子.md 稿子.docx --title "自定义标题" --no-header
node <技能目录>/scripts/build-docx.mjs 稿子.md 稿子.docx --blocks     # 只看块结构，不生成文件
```

认识的写法见脚本开头的注释：标题、信息块、引用块、列表、`- [ ]` 待办（打印成方框）、表格、分页线、粗体、斜体、链接。其他写法按普通段落处理，不会丢字。

脚本生成后会给出提示（比如全文没有「依据」一节、没有提到何时就医、还有占位符）。逐条处理。输出文件已存在时会拒绝覆盖，换个名字或先删旧文件。

生成不了 Word（没有 Node.js、脚本报错）时只交 Markdown，并在对话里说明原因。

## 五、没有 Node.js 的时候

- 里程碑：直接读 `scripts/data/cdc-milestones.mjs` 这个文件，按月龄取条目，自己核对。在产物里写明「未经脚本核对」。
- 生长：不自己心算。建议家长对照世界卫生组织的生长曲线图（`www.who.int/tools/child-growth-standards`）或儿保手册上的曲线，或请儿保医生看。在产物里写明「未经脚本计算」。
- 决策矩阵：手算加权总分，逐项写出算式，标注「未经脚本计算」。
- Word：只交 Markdown。

## 六、维护

```bash
node <技能目录>/scripts/refresh-who-lms.mjs --check          # 检查内置数据文件是否完整
node <技能目录>/scripts/refresh-who-lms.mjs                  # 从官网重新下载并生成（需要联网）
node <技能目录>/scripts/refresh-who-lms.mjs --from-dir 目录   # 用已下载的 xlsx 生成，文件名见脚本开头
```

- 内置数据：`scripts/data/who-lms.json`，来自世界卫生组织官网的 18 张表，生成日期写在文件里的 `_about.retrieved`。
- 里程碑：`scripts/data/cdc-milestones.mjs`，取用日期写在文件开头。要更新时，重新打开疾病预防控制中心的各月龄页面，逐条比对后再改，并更新取用日期。
- 改过任何脚本以后，运行测试：`node --test "<插件目录>/test/"`。
- 参考文件里带【动态】标记的内容同样会过时。改动参考文件时，顺手核对相关的事实。
