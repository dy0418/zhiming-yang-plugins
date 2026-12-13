# 脚本与清单数据

四个脚本都是零依赖的 Node.js 程序，需要 Node.js 18 及以上，只读写本机文件，不联网。路径里的 `<技能目录>` 是本技能所在的目录。

## 一、构图计算 `frame-calc.mjs`

站距、景深、快门、曝光都用它算，不心算。

| 命令 | 回答什么 | 必填 | 常用可选 |
|---|---|---|---|
| `framing` | 站多远，主体才占到画面的大小 | `--lens` 焦距（毫米）、`--subject` 主体沿画面长边的大小（米） | `--sensor`、`--ratio`、`--fill`（主体占长边的比例，默认 0.8）、`--cross`（主体沿短边的大小）、`--max-distance`（最多能退多远）、`--table` |
| `dof` | 超焦距、清晰范围、从多近到无限远清晰、背景虚化 | `--lens`、`--aperture` | `--distance`（对焦距离）、`--near`（最近的要清晰的点）、`--background`（背景离镜头的距离，要和 `--distance` 一起用）、`--sensor`、`--coc` |
| `shutter` | 手持不糊的快门下限，加上凝固动作的速度 | `--lens` | `--sensor`、`--stabilized`（防抖档数）、`--motion` |
| `exposure` | 某个 EV 下各档光圈对应的快门 | `--ev` | `--iso`、`--apertures` |

```bash
node <技能目录>/scripts/frame-calc.mjs framing --lens 85 --subject 1.7 --ratio 4:5
node <技能目录>/scripts/frame-calc.mjs framing --lens 85 --subject 1.7 --ratio 4:5 --max-distance 3
node <技能目录>/scripts/frame-calc.mjs framing --lens 35 --subject 1.7 --ratio 4:5 --sensor aps-c --table
node <技能目录>/scripts/frame-calc.mjs dof --lens 16 --aperture 11 --near 0.5
node <技能目录>/scripts/frame-calc.mjs dof --lens 85 --aperture 1.8 --distance 3 --background 10
node <技能目录>/scripts/frame-calc.mjs shutter --lens 200 --sensor aps-c --motion walking
node <技能目录>/scripts/frame-calc.mjs exposure --ev 12
```

- `--sensor`：`ff`（默认）、`aps-c`、`aps-c-canon`、`m43`、`1-inch`，或自定义 `36x24`。
- `--ratio`：`4:5`、`3:2`、`1:1`、`16:9`、`9:16` 等，不写按传感器原生比例。竖拍和横拍的长短边相同，站距一样。
- `--motion`：`static`、`posing`、`walking`、`kids`、`pets`、`running`、`sports`、`splash`、`birds`、`silk`、`light-trails`、`stars`。
- `framing` 的 `--subject` 是主体在画面**长边**方向上的大小：竖拍全身是人高，横拍风光可以是山的宽度。
- `dof --background` 输出的光斑占画面短边的比例：0.5% 以下只是柔化，1.5% 以上背景的轮廓才散开。
- 结果是薄透镜公式和经验值的估算，是现场的起点。

## 二、读图 `image-info.mjs`

```bash
node <技能目录>/scripts/image-info.mjs <照片> [<照片> …] [--json]
```

读出：文件里的像素尺寸、旋转方向、看图时的尺寸和画幅、器材、焦距（含 35mm 等效）、曝光、拍摄时间。

- 坐标一律按**看图时的方向**说。手机竖拍的照片文件里多半是横着存的，靠旋转方向标记转正；脚本会把两个方向都报出来。
- JPEG、PNG、WebP、GIF、BMP 读尺寸；拍摄信息从 JPEG 和 PNG 的 EXIF 里读；HEIC、AVIF 只读尺寸。
- 读不到拍摄信息时会写「没有记录」，不要猜。不读 GPS 位置。

## 三、裁剪 `crop-calc.mjs`

```bash
node <技能目录>/scripts/crop-calc.mjs --file <照片> --ratio 4:5 --subject 0.52,0.31 --at 0.667,0.333
node <技能目录>/scripts/crop-calc.mjs --size 6000x4000 --ratio 1:1 --keep 0.2,0.3 0.8,0.9 --margin 0.05
node <技能目录>/scripts/crop-calc.mjs --file <照片> --ratio 16:9 --scale 0.8
```

| 参数 | 意思 |
|---|---|
| `--file` 或 `--size` | 照片路径，或直接给看图时的尺寸 `宽x高` |
| `--ratio` | 目标比例 |
| `--subject x,y` | 主体的关键点在原图里的位置 |
| `--at x,y` | 这个点在裁好的图里要落到的位置，不写则居中 |
| `--keep x,y …` | 必须留在画面里的点，可以多个 |
| `--margin` | 保留点离裁剪框边缘的最小距离，默认 0.05 |
| `--scale` 或 `--width` | 裁剪框相对最大框的比例，或裁后的宽度（像素） |

坐标可以写比例（`0.52,0.31`）、百分比（`52%,31%`）或像素（`3120,1240`），左上角是 `0,0`。

输出里要留意的三行：

- **主体落点**：写明「到位」，或者写明被画面边缘挡住了、差多少。没到位时照实告诉用户。
- **想让它到位**：裁剪框缩到多宽，主体就能落到想要的位置，以及裁后还剩多少像素。
- **保留点**：放不下时给出能装下全部保留点的其他比例。

照片带旋转方向标记时，最后会给「按文件方向换算」的裁剪框，给需要按存储方向操作的软件用。

## 四、现场清单卡 `build-shot-card.mjs`

```bash
node <技能目录>/scripts/build-shot-card.mjs <清单数据.json> [-o <输出.html>] [--svg-dir <目录>]
```

把逐镜头的方案排成一个 HTML 文件：手机和电脑上都能打开，能勾选，勾选状态只存在本机浏览器里；方案改了，勾选自动清零。页面里带「打印 / 存成 PDF」。不写 `-o` 时输出到清单数据旁边。`--svg-dir` 把示意图另存成单独的 SVG。

脚本结尾会列出**需要回头检查的事**：镜头没有现场动作、六问没答完、没有备用方案、坐标越界、俯视图里主体不在视场内、认不出的字段（会猜你想写的是哪个）。逐条处理，重跑，直到显示「没有需要回头检查的事」。

照着 `references/shot-plan.example.json` 的结构写清单数据。下面是字段的完整说明。

### 整份方案

| 字段 | 写什么 |
|---|---|
| `title` | 标题 |
| `subtitle`、`date`、`time`、`location`、`gear` | 一行说明；日期、时间、地点、器材会排在标题下面 |
| `genre` | `portrait`、`landscape`、`product`、`general`。前三个会自动带上对应的题材加查清单 |
| `genre_checks` | 自己写加查清单时用，字符串数组；写了就取代 `genre` 带出来的那份 |
| `intent` | 这组照片要说什么，一句话 |
| `prep` | 出发前要做的事，字符串数组，可以勾选 |
| `notes` | 备注，字符串数组 |
| `ratio` | 没单独写画幅的镜头用的比例，默认 `3:2` |
| `shots` | 镜头数组，至少一个 |

### 每个镜头

| 字段 | 写什么 | 不写的后果 |
|---|---|---|
| `name` | 镜头名 | 提示没有名字 |
| `intent` | 一句话意图 | 没有这行 |
| `watch` | 最容易出错的一条，显示成黄底的提醒 | 没有这行 |
| `tags` | 短标签数组，如 `["全身", "引导线"]` | 没有标签 |
| `ratio` | 这个镜头的画幅 | 用整份方案的 `ratio` |
| `settings` | 参数起点，写成一行字符串 | 没有这行 |
| `decisions` | 六问：`{ "what", "where", "frame", "place", "lead", "cut" }`，各一句话 | 提示六问没答完 |
| `checklist` | 现场动作，按做的顺序写。每项是字符串，或 `{ "text", "note", "key" }`：`note` 是小字补充，`key: true` 加粗显示 | 提示没有现场动作 |
| `fallback` | 现场不对时怎么办 | 提示没有备用方案 |
| `frame` | 取景框示意，见下 | 不画 |
| `plan` | 俯视机位示意，见下 | 不画 |

### 取景框示意 `frame`

坐标都是 0 到 1 的比例，左上角是 `(0, 0)`，x 向右，y 向下。记四个数就够用：上三分线 `y = 0.333`，下三分线 `y = 0.667`，左三分线 `x = 0.333`，右三分线 `x = 0.667`。

| 字段 | 写什么 |
|---|---|
| `grid` | `thirds`（默认，三分线）、`phi`（黄金分割线）、`center`（中线和对角线）、`none` |
| `horizon`、`horizonLabel` | 地平线或台面线的高度；名字默认「地平线」，写 `""` 就不标 |
| `areas` | 区域数组：`{ "rect": [x, y, 宽, 高] }` 或 `{ "points": [[x, y], …] }`，加上 `kind`：`space` 留白、`foreground` 前景、`water` 水面、`light` 亮区；可带 `label`，以及挪动标签的 `dx`、`dy`（单位是字高） |
| `frames` | 框中框：`{ "kind": "band", "sides": ["top"] , "thickness": 0.12 }` 贴边压条（`sides` 可选 `top`、`bottom`、`left`、`right`，不写就四边都压）；`{ "kind": "arch" }` 拱门；`{ "kind": "corners" }` 四角压角 |
| `lines` | 线数组：`{ "points": [[x, y], …], "kind", "label" }`，`kind` 是 `leading` 引导线（默认）、`gaze` 视线、`motion` 运动方向、`edge` 轮廓线 |
| `subjects` | 主体数组，见下表。按数组顺序画，写在前面的在后面 |
| `notes` | 标注数组：`{ "x", "y", "text", "dx", "dy" }`，点一下位置，配一句话；`dx`、`dy` 是标签相对这个点的挪动量（单位是字高），默认写在右上方 |

| `type` | `(x, y)` 是哪一点 | `h`、`w` | 其他 |
|---|---|---|---|
| `person` | 脚底 | `h` 身高占画面高度的比例 | `facing`：`left` 或 `right` |
| `face` | 眼睛 | `h` 头的直径 | 特写和近景用 |
| `product` | 底面中心 | `h` 高度、`w` 宽度 | `shape`：`bottle`（默认）、`box`、`cup`、`round` |
| `tree` | 树干底 | `h` 高、`w` 树冠宽 | |
| `mountain` | 山脚中点 | `h` 高、`w` 宽 | |
| `hill`、`rock` | 底边中点 | `h` 高、`w` 宽 | |
| `building` | 楼底中点 | `h` 高、`w` 宽 | |
| `sun` | 中心 | `h` 直径 | 自带光晕 |
| `point` | 中心（默认类型） | | 通用落点 |

每个主体都可以带 `label`；`labelAt` 指定标签贴在哪边（`top`、`bottom`、`left`、`right`）；`"focus": true` 给关键点画一圈虚线，表示对焦点。`h`、`w` 不写有默认值。

### 俯视机位示意 `plan`

从头顶往下看的示意，不是等比例的：方位、光位、谁在前谁在后才是它要说的。

| 字段 | 写什么 |
|---|---|
| `camera` | `{ "x", "y", "dir", "lens", "sensor", "ratio", "fov" }`。`(x, y)` 默认 `(0.5, 0.86)`；`dir` 是镜头朝向；给了 `lens` 就自动算视角，也可以直接写 `fov`（度） |
| `light` | `{ "dir", "label", "kind" }`。`dir` 是**光传播**的方向；`kind` 是 `sun` 或 `soft`。脚本会按它和镜头朝向的夹角，自动在图注里写出光位：顺光、侧顺光、侧光、侧逆光、逆光，以及从画面哪一侧来 |
| `subjects` | `[{ "x", "y", "label", "kind", "facing", "distance" }]`。`kind` 是 `person`、`product` 或不写；`facing` 是被摄者面朝的方向；`distance` 是一行字，如「约 6 米」 |
| `props` | 道具和背景：`{ "type": "rect", "x", "y", "w", "h" }`、`"circle"`（给 `r` 或 `w`）、`"line"` 或 `"poly"`（给 `points`），都可带 `label` |

方向一律用角度：`0` 是向上，顺时针为正。`90` 是向右，`180` 是向下，`270` 是向左。

### 写示意图的几条经验

- 一张图只说这个镜头最重要的两三件事。留白、主体落点、一条引导线，通常就够了。
- 主体尽量带 `label`，并在 `focus` 上标出对焦点。
- 人像近景用 `face`，把 `(x, y)` 直接写在眼睛要落的三分点上。
- 标签会自动避让，但相差太远时还是可能压到图形上，用 `dx`、`dy` 或 `labelAt` 挪一下。
- 俯视图里主体要在视场锥里，否则脚本会提示。
