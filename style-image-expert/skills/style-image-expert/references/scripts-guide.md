# 脚本与数据

六个脚本都是零依赖的 Node.js 程序，需要 Node.js 18 及以上，只读写本机的文件，不联网。路径里的 `<技能目录>` 是本技能所在的目录；路径里有空格时要加引号。每个脚本加 `--help` 看用法，加 `--json` 输出 JSON。

结果里的界值都是经验值，脚本会把它们打印出来。算出来的是起点，最后以镜子里和试穿的效果为准。

## 一、量体 `body-metrics.mjs`

```bash
node "<技能目录>/scripts/body-metrics.mjs" --height 162 --bust 86 --waist 68 --hip 93 --belly 78 --head 22.5 --waist-height 99 --sit-height 86.5
node "<技能目录>/scripts/body-metrics.mjs" --height 170 --weight 70 --waist 82 --hip 96 --sex m --health
```

| 参数 | 意思 |
|---|---|
| `--height` `--weight` | 身高，体重（厘米、千克） |
| `--bust` `--waist` `--hip` `--belly` | 胸围，腰围（最细的一圈），臀围，腹围（最粗的一圈） |
| `--thigh` | 大腿围 |
| `--head` | 头高，头顶到下巴 |
| `--waist-height` | 腰节高，腰线离地 |
| `--sit-height` | 坐高 |
| `--sex` | `f` 或 `m`，只在算健康指标时用 |
| `--health` | 顺带算 BMI、腰高比、腰围、腰臀比。不加不算 |

- 胸围、腰围、臀围三个都给，才判断上下平衡和腰线；给了腹围才判得出苹果型。
- 输出里的「俗称」只是测量组合的叫法，写方案时说测量的事实，不拿叫法给人分类。
- 健康指标是健康筛查的口径，不是审美标准，不进穿搭的建议。用户问体重相关的问题时才引用。
- 「需要回头检查的测量」有内容时，先让用户重量。

## 二、量脸 `face-metrics.mjs`

```bash
node "<技能目录>/scripts/face-metrics.mjs" --cheek 420,300,620,302 --jaw 450,470,590,468 --forehead 440,150,600,152 --length 510,120,520,640
```

| 参数 | 意思 |
|---|---|
| `--cheek` | 颧骨最宽处的左右两点 |
| `--jaw` | 下颌角的左右两点 |
| `--forehead` | 发际线最宽处的左右两点 |
| `--length` | 脸长的上下两点 |
| `--top` | `hairline`（默认）时上点是发际线的中点；`brow` 时上点是眉心，脸长按眉心到下巴乘 1.5 估算 |

每一组写成 `x1,y1,x2,y2`，坐标是照片显示时的像素，左上角是 `0,0`。点是看图读出来的，有误差；照片要正面、离镜头一米以上。算出来的是线索，不是脸型的结论。

## 三、颜色 `color-tools.mjs`

```bash
node "<技能目录>/scripts/color-tools.mjs" info "#7F9DBB" 驼色 "#C98EA8"
node "<技能目录>/scripts/color-tools.mjs" harmony "#2E5C7A"
node "<技能目录>/scripts/color-tools.mjs" outfit "#3E5A7F" "#C98EA8" "#3E5A7F" "#E3BC9A" --names 外套,衬衫,裤子,鞋 --season 冷夏型
node "<技能目录>/scripts/color-tools.mjs" contrast --hair "#1B1B1B" --skin "#E8C4A8"
node "<技能目录>/scripts/color-tools.mjs" palette 冷夏型
```

| 命令 | 回答什么 |
|---|---|
| `info` | 一个颜色的明度、清浊、冷暖，最接近的叫法，按色调最接近的季型 |
| `harmony` | 以它为基准，五种配色关系的色组 |
| `outfit` | 一身颜色的体检：有彩色几种，明度的跨度，相邻两块的明度差，贴脸两块的对比。加 `--season` 时对照季型的色盘，给不在色盘里的颜色找替代色 |
| `contrast` | 头发和皮肤的明度差，也就是个人的对比度 |
| `palette` | 一个季型，或者全部十二个季型的参考色盘 |

- 颜色写 `#RRGGBB`，或者色名表里的中文名：藏青、驼色、雾霾蓝、黑色、纯白、米白、酒红……
- `outfit` 的颜色按「贴脸、外层、下装、鞋包」的顺序写，最多六个；`--names` 给每块起名。
- 色差用 CIEDE2000 算。到色盘里最近的颜色的色差不超过 10 算在色盘内，不超过 18 算接近。
- 从照片估的色号要写明是估的。照片偏色时（旁边的白纸不是白的），别拿它下结论。
- 色盘是按色调归纳的参考，不是哪家机构的原版色卡。

## 四、选码 `size-fit.mjs`

```bash
node "<技能目录>/scripts/size-fit.mjs" pick --type top --chart "S:92,66,94;M:96,70,98;L:100,74,102" --bust 86 --waist 68 --hip 93
node "<技能目录>/scripts/size-fit.mjs" pick --type bottom --chart "27:66,90;28:68,92;29:70,94" --waist 71 --hip 94 --belly 79
node "<技能目录>/scripts/size-fit.mjs" pick --type top --chart-file "<尺码表.json>" --bust 88
node "<技能目录>/scripts/size-fit.mjs" tag 160/84A --bust 88 --waist 70 --height 162 --sex f
node "<技能目录>/scripts/size-fit.mjs" ease-table
```

| 命令和参数 | 意思 |
|---|---|
| `pick --type` | `top` 上衣，`bottom` 长裤短裤，`skirt` 半裙，`dress` 连衣裙，`outer` 西装外套和大衣 |
| `--chart` | 尺码表：「码:尺寸」，项之间用分号；三个数依次是胸围、腰围、臀围 |
| `--chart-file` | 尺码表的 JSON 文件：`[{ "size": "S", "bust": 92, "waist": 66, "hip": 94 }]` |
| `--fields` | 尺码表里的数不是三个时，说明顺序，如 `waist,hip` |
| `--chart-type` | `garment`（默认）是成衣的尺寸；`body` 是适合的净体尺寸，可以写成范围 `84-88` |
| `--stretch` | 弹性的面料，放松量整体往小挪 3 厘米 |
| `--ease` | 自己指定主尺寸的放松量，如 `"4,10"` |
| `tag` | 解读吊牌上的号型。`--type bottom` 时，型是净腰围 |
| `ease-table` | 打印各类单品的经验放松量 |

- 输出里的「紧 4」是比参考的放松量少了 4 厘米，「松 4」是多了 4 厘米。
- 两码之间时脚本会说清楚：按哪个部位选，哪个部位拿去改。
- 放松量是经验值，各品牌的尺码表口径也不一。结果以试穿为准，试穿时做三件事：抬手、坐下、下蹲。

## 五、衣橱 `capsule-plan.mjs`

```bash
node "<技能目录>/scripts/capsule-plan.mjs" audit "<衣橱.json>"
node "<技能目录>/scripts/capsule-plan.mjs" plan "<衣橱.json>" --days 5 --needs "3:4,5:2" --reuse-gap 2
node "<技能目录>/scripts/capsule-plan.mjs" plan "<衣橱.json>" --days 4 --season winter --outer
node "<技能目录>/scripts/capsule-plan.mjs" cpw --price 899 --wears 20 --years 3 --target 30
```

| 命令 | 回答什么 |
|---|---|
| `audit` | 每一件搭得上几件，哪些是孤儿，颜色的构成，缺口，成本每次穿着 |
| `plan` | 排几天的穿法。`--days` 天数，`--needs` 某几天要的正式度（天:正式度），`--reuse-gap` 同一件至少隔几天，`--season` 只用某个季节的单品，`--outer` 每天配外套 |
| `cpw` | 成本每次穿着。`--price` 价格，`--wears` 预计每年穿几次，`--years` 打算穿几年，`--target` 想压到多少钱一次 |

正式度 1 到 5：1 居家运动，2 日常休闲，3 商务休闲，4 商务正装，5 礼服。

### 衣橱文件的写法

照 `references/wardrobe.example.json` 的结构写。

```json
[
  { "id": "t1", "name": "白衬衫", "cat": "top", "colors": ["纯白"], "formality": 4, "seasons": ["spring", "autumn", "winter"], "pairs": ["b1", "b3"], "price": 300, "wears": 12 }
]
```

| 字段 | 写什么 | 不写的后果 |
|---|---|---|
| `id` | 唯一的名字，用来写搭配关系 | 自动生成 |
| `name` | 单品的名字 | 显示成第几件 |
| `cat` | `top` 上装，`bottom` 下装，`dress` 连衣裙和连体裤，`outer` 外套，`shoe` 鞋，`bag` 包，`accessory` 配饰 | 按配饰处理 |
| `colors` | 颜色的数组，色名或者色号 | 不参与颜色的判断 |
| `formality` | 1 到 5 | 按 3 算 |
| `seasons` | `spring` `summer` `autumn` `winter` | 四季都算 |
| `pairs` | 确定能和它搭的单品的 `id`。写了就以它为准 | 脚本按正式度、季节和颜色估 |
| `price` `wears` | 价格，过去一年穿过的次数 | 不算成本每次穿着 |

估出来的搭配标着「估的」。估得对不对，没有人自己试过算数。

## 六、形象手册 `build-style-card.mjs`

```bash
node "<技能目录>/scripts/build-style-card.mjs" "<方案.json>" -o "<方案>-style-card.html"
```

把方案排成一个 HTML 文件：手机和电脑上都能打开，购买清单、改衣、行动和出门十查都能打钩，勾选的状态只存在本机；方案改了，勾选自动清零。页面里有「打印 / 存成 PDF」。不写 `-o` 时输出到方案旁边：`<名字>.json` 变成 `<名字>-style-card.html`。

脚本结尾会列出**需要回头检查的事**：缺核心中性色，慎用色没有替代色，公式只有一层或者没有场合，廓形没有写为什么，购买清单没有写试穿时查什么，认不出的字段（会猜你想写的是哪个）。逐条处理，重跑，直到显示「没有需要回头检查的事」。

### 方案数据的字段

照 `references/style-plan.example.json` 的结构写。

| 字段 | 写什么 | 不写的后果 |
|---|---|---|
| `title` `subtitle` `date` | 标题，一行说明，日期 | 标题显示「形象手册」 |
| `profile` | `{ season, contrast, shape, words }`：季型、对比度、体态的一句话、风格锚点的三个词 | 没有标签 |
| `highlights` | 亮点，字符串的数组 | 没有这一节 |
| `color.neutrals` `color.mains` `color.accents` | 核心中性色、主色、点缀色。每项 `{ name, hex }`，也可以直接写色名或者色号 | 提示缺核心中性色或缺主色 |
| `color.avoid` | 慎用色：`{ name, hex, why, instead: { name, hex }, use }`。`instead` 是替代色，`use` 是想留时放在哪 | 没有 `instead` 会提示 |
| `color.metals` `color.rule` | 金属色的数组；配色的一句话规则 | 没有这一行 |
| `line` | 廓形与线条：`[{ part, do, avoid, why }]` | 没有这一节；缺 `avoid` 或 `why` 会提示 |
| `formulas` | 穿搭公式：`[{ name, tags, layers: [{ item, hex, role }], occasion, note, adjust }]` | 没有这一节；层数不足、缺场合、缺调整会提示 |
| `occasions` | `[{ occasion, formality, outfit, avoid }]` | 没有这一节 |
| `shopping` | 购买清单：`[{ item, priority, budget, why, check }]`，`priority` 写高、中、低 | `priority` 不对或者没有 `check` 会提示 |
| `alter` `letGo` | 改衣：`[{ item, todo, cost }]`；放手：`[{ item, why }]` | 没有这两小节 |
| `grooming` | 仪容与细节，字符串的数组 | 没有这一节 |
| `actions` | `[{ week, tasks: [字符串] }]`，能打钩 | 少于两段会提示 |
| `notes` | 备注 | 没有这一节 |
| `ten_checks` | 不写或者 `true` 用内置的出门十查；写自己的用 `[[栏目, 内容], …]`；`false` 不要这一节 | |

色值写 `#RRGGBB`，画在手册里的色块就是它。实物和屏幕有色差，色块旁边留了色号，买的时候对着看。
