# 跟踪模型：数据怎么存、指标怎么算

所有数据都在工作区的 `fitness/profiles/<档案编号>/` 下，纯文本，用户可以直接打开、备份、改。

```text
fitness/profiles/me/
  profile.json      档案（init、profile 命令写）
  plan.json         当前计划（plan 命令写）
  plans/            历版计划的数据（plan 命令自动归档）和人看的计划文档
  log.jsonl         训练记录，一行一次训练课
  checkins.jsonl    身体与恢复打卡，一行一次
  tests.jsonl       体能测试，一行一项
  reports/          周报
  dashboard.html    进度看板（dashboard 命令生成）
```

档案编号用小写字母、数字、连字符和下划线（如 `me`、`zhangsan`），不带真名。不给编号时默认用 `me`。

## 一、档案 profile.json

由命令行选项写入，字段如下。数字类的字段都存成数字。

| 字段 | 命令行选项 | 含义 |
|---|---|---|
| id、name | 位置参数、`--name` | 编号和称呼 |
| age 或 birthDate | `--age`、`--birth-date` | 年龄（周岁）或出生日期 |
| sex | `--sex` | 男或女，只用于估算公式 |
| heightCm、weightKg、waistCm、hipCm | `--height`、`--weight`、`--waist`、`--hip` | 厘米、千克 |
| restingHr、bp | `--rhr`、`--bp` | 安静心率；血压，写成 收缩压/舒张压 |
| sleepHours | `--sleep` | 平时睡眠时长 |
| goal | `--goal` | 主目标，如「减脂」「增肌」「半马」 |
| experience | `--experience` | 新手、初级、中级、高级 |
| daysPerWeek、sessionMinutes | `--days`、`--minutes` | 每周能练几天、每次多久 |
| activityFactor | `--activity` | 活动系数，不给则按天数估 |
| equipment、venue | `--equipment`、`--venue` | 器械（逗号分隔）、场地 |
| populations | `--populations` | 命中的人群卡，如「老年人,久坐办公族」 |
| conditions、medications | `--conditions`、`--medications` | 慢性病与特殊情况、长期用药 |
| injuries | `--injuries` | 伤病和疼痛 |
| dislikes | `--dislikes` | 不想做的项目 |
| targetWeight | `--target-weight` | 目标体重 |
| clearance | `--clearance yes` 或 `no` | 医生是否已许可运动 |

```json
{
  "id": "me",
  "name": "张三",
  "sex": "男",
  "age": 36,
  "heightCm": 175,
  "weightKg": 82,
  "waistCm": 94,
  "restingHr": 62,
  "goal": "减脂",
  "experience": "新手",
  "daysPerWeek": 3,
  "sessionMinutes": 60,
  "equipment": ["哑铃", "弹力带"],
  "venue": "家里",
  "populations": ["久坐办公族"],
  "injuries": ["右膝曾有不适"],
  "targetWeight": 78,
  "clearance": true
}
```

## 二、计划 plan.json

你写的计划数据先存成一个文件，再用 `plan` 命令校验并安装；脚本会自动填档案编号、版本号和安装日期，并把上一版归档。

### 字段

| 字段 | 必填 | 含义 |
|---|---|---|
| title | 是 | 计划名 |
| start | 是 | 第 1 周周一的日期 |
| weeks | 是 | 周数 |
| goal、daysPerWeek、kpis、notes | 否 | 目标；每周几天；指标列表；说明 |
| sessions | 是 | 课的模板，键是代号 |
| schedule | 是 | 周几（1 到 7，或「一」到「日」）对应哪些课 |
| cautions | 否 | 训练时要注意的事，一条一句，`today` 命令每次都会列出来 |

一节课：`name`、`type`（力量、有氧、综合、柔韧、平衡、技术、恢复）、`minutes`、`warmup`、`cooldown`、`progression`、`increment`、`items`。

一个动作：

| 字段 | 用在 | 含义 |
|---|---|---|
| exercise | 全部 | 动作名。有氧项目写项目名，如「快走」 |
| type | 全部 | 不写默认是力量；有氧写「有氧」；柔韧、平衡、技术类写对应类型 |
| pattern、muscles | 力量 | 动作分组（十二个值之一，见 `exercise-library.md`）和目标肌群 |
| sets、reps | 力量、柔韧 | 组数；次数写成 `8-12`、`10`、`30秒`、`10/侧` |
| load | 力量 | 千克；自重写 `null` |
| rpe、rest | 力量 | 目标自觉用力（1 到 10）、组间休息秒数 |
| progression | 力量 | `double`、`linear`、`percent`、`manual`，见 `programming-method.md` 第四节 |
| percent | percent 进阶 | 目标是 1RM 的百分之几 |
| increment | 进阶 | 加重幅度：一个数，或 `{"upper": 2.5, "lower": 5}` |
| next | 自重动作 | 做到上限后进阶到哪个动作 |
| duration、intensity、zone | 有氧 | 分钟；低、中等、高；或 Z1 到 Z5 |
| note | 全部 | 一句提示 |

### 完整示例

下面是一份可以直接安装的计划：8 周、每周 3 次。

```json
{
  "schema": 1,
  "version": 1,
  "title": "8 周减脂与力量基础",
  "goal": "减脂",
  "start": "2026-11-16",
  "weeks": 8,
  "daysPerWeek": 3,
  "kpis": [
    { "metric": "体重", "unit": "千克", "baseline": 82, "baselineDate": "2026-11-15", "target": 78, "by": "2027-01-10" },
    { "metric": "腰围", "unit": "厘米", "baseline": 94, "baselineDate": "2026-11-15", "target": 90, "by": "2027-01-10" }
  ],
  "sessions": {
    "A": {
      "name": "全身力量 A",
      "type": "力量",
      "minutes": 60,
      "warmup": "5 分钟快走，加髋、踝、肩的动态热身",
      "cooldown": "5 分钟拉伸股四头肌、胸、背",
      "progression": "double",
      "increment": { "upper": 2.5, "lower": 5 },
      "items": [
        { "exercise": "高脚杯深蹲", "pattern": "下肢推", "muscles": ["股四头肌", "臀"], "sets": 3, "reps": "8-12", "load": 12, "rpe": 8, "rest": 90 },
        { "exercise": "哑铃卧推", "pattern": "水平推", "muscles": ["胸", "肱三头肌"], "sets": 3, "reps": "8-12", "load": 16, "rpe": 8, "rest": 90 },
        { "exercise": "单臂哑铃划船", "pattern": "水平拉", "muscles": ["背", "肱二头肌"], "sets": 3, "reps": "10-12/侧", "load": 10, "rpe": 8, "rest": 75 },
        { "exercise": "哑铃罗马尼亚硬拉", "pattern": "下肢拉", "muscles": ["腘绳肌", "臀"], "sets": 3, "reps": "8-10", "load": 20, "rpe": 7, "rest": 120 },
        { "exercise": "平板支撑", "pattern": "核心", "muscles": ["核心"], "sets": 3, "reps": "30秒", "load": null, "rest": 45, "next": "长杠杆平板支撑" },
        { "exercise": "快走", "type": "有氧", "duration": 15, "intensity": "中等" }
      ]
    },
    "B": {
      "name": "有氧与核心",
      "type": "综合",
      "minutes": 50,
      "items": [
        { "exercise": "椭圆机", "type": "有氧", "duration": 35, "intensity": "中等" },
        { "exercise": "死虫式", "pattern": "核心", "muscles": ["核心"], "sets": 3, "reps": "10/侧", "load": null, "rest": 45 },
        { "exercise": "鸟狗式", "pattern": "核心", "muscles": ["核心", "竖脊肌"], "sets": 2, "reps": "10/侧", "load": null, "rest": 45 },
        { "exercise": "胸椎打开", "type": "柔韧", "sets": 2, "reps": "8/侧", "note": "缓慢转动" }
      ]
    },
    "C": {
      "name": "全身力量 C",
      "type": "力量",
      "minutes": 60,
      "progression": "double",
      "items": [
        { "exercise": "哑铃箭步蹲", "pattern": "单腿", "muscles": ["臀", "股四头肌"], "sets": 3, "reps": "8-10/侧", "load": 8, "rpe": 8, "rest": 90 },
        { "exercise": "哑铃肩上推举", "pattern": "垂直推", "muscles": ["肩", "肱三头肌"], "sets": 3, "reps": "8-12", "load": 8, "rpe": 8, "rest": 90 },
        { "exercise": "高位下拉", "pattern": "垂直拉", "muscles": ["背"], "sets": 3, "reps": "10-12", "load": 30, "rpe": 8, "rest": 90, "next": "引体向上" },
        { "exercise": "臀桥", "pattern": "下肢拉", "muscles": ["臀"], "sets": 3, "reps": "12-15", "load": 20, "rpe": 7, "rest": 60 },
        { "exercise": "骑行", "type": "有氧", "duration": 20, "zone": "Z2" }
      ]
    }
  },
  "schedule": { "1": ["A"], "3": ["B"], "6": ["C"] },
  "cautions": ["右膝曾有不适：深蹲以不痛的活动范围为限，疼痛超过 3/10 就换成箱式深蹲。"],
  "notes": "前 4 周学动作，重量以自觉用力 7 到 8 为准。"
}
```

## 三、训练记录 log.jsonl

一行一次训练课。文件可以是一个对象，也可以是由对象组成的数组（一次补记好几天的）。

| 字段 | 含义 |
|---|---|
| date | 日期，不写默认今天 |
| planSession、name | 对应计划里的课的代号、这次课的名称 |
| status | 完成、部分完成、取消、自行训练；不写默认是完成 |
| minutes | 总时长 |
| rpe | 整课的自觉用力，0 到 10 |
| exercises | 动作列表：`exercise` 动作名；`planExercise` 实际做的和计划不一样时，写计划的那个动作名；`sets` 每一组的 `weight`、`reps`、`rpe`（热身组标 `warmup: true`）；只知道组数时 `sets` 直接写数字；没做的标 `skipped: true` |
| cardio | 有氧列表：`modality` 项目、`minutes`、`distanceKm`、`avgHr`、`maxHr`、`rpe`、`intensity` |
| pain | 疼痛：一个 0 到 10 的数，或若干个带 `level`（程度）和 `location`（部位）的对象 |
| feeling、notes | 很好、良好、一般、疲惫、很差；备注 |

```json
{
  "date": "2026-12-07",
  "planSession": "A",
  "name": "全身力量 A",
  "status": "完成",
  "minutes": 58,
  "rpe": 7,
  "exercises": [
    { "exercise": "高脚杯深蹲", "sets": [{ "weight": 14, "reps": 10, "rpe": 8 }, { "weight": 14, "reps": 10, "rpe": 8 }, { "weight": 14, "reps": 9, "rpe": 8 }] },
    { "exercise": "哑铃卧推", "sets": [{ "weight": 17.5, "reps": 12, "rpe": 8 }, { "weight": 17.5, "reps": 12, "rpe": 8 }, { "weight": 17.5, "reps": 12, "rpe": 8 }] },
    { "exercise": "平板支撑", "sets": [{ "reps": 45 }, { "reps": 40 }, { "reps": 40 }] }
  ],
  "cardio": [{ "modality": "快走", "minutes": 15, "avgHr": 128 }],
  "feeling": "良好",
  "pain": [{ "level": 2, "location": "右膝", "note": "深蹲最后一组" }],
  "notes": "",
  "source": "对话"
}
```

没有练成的一次也要记：`{"date": "2026-12-09", "planSession": "B", "status": "取消", "note": "出差"}`。一次补记好几天的，用数组：

```json
[
  { "date": "2026-12-08", "cardio": [{ "modality": "快走", "minutes": 30 }], "minutes": 30, "feeling": "很好" },
  { "date": "2026-12-09", "planSession": "B", "status": "取消", "note": "出差" }
]
```

## 四、身体与恢复打卡 checkins.jsonl

所有字段都可以不填，至少写一项。建议每周固定一天量体重和腰围，睡眠和安静心率有就记。

```json
{ "date": "2026-12-12", "weight": 80.2, "waist": 91.5, "bodyFat": 24, "sleepHours": 6.5, "restingHr": 62, "soreness": 3, "stress": 4, "energy": 6, "steps": 8000 }
```

| 字段 | 含义 |
|---|---|
| weight、bodyFat | 体重（千克）、体脂率（%） |
| waist、hip、chest、arm、thigh、calf | 围度（厘米） |
| sleepHours、restingHr | 睡眠时长、晨起安静心率 |
| soreness、stress、energy | 肌肉酸痛、压力、精力，都是 0 到 10（精力越高越好，另两项越低越好） |
| steps | 步数 |

## 五、体能测试 tests.jsonl

一行一项。建议每 4 周在同样的条件下测同一组项目。

```json
[
  { "date": "2026-11-15", "metric": "30 秒坐站", "value": 14, "unit": "次" },
  { "date": "2026-11-15", "metric": "平板支撑", "value": 45, "unit": "秒" },
  { "date": "2026-12-12", "metric": "30 秒坐站", "value": 17, "unit": "次" },
  { "date": "2026-12-12", "metric": "平板支撑", "value": 70, "unit": "秒" }
]
```

## 六、指标是怎么算的

| 指标 | 算法 |
|---|---|
| 周 | 周一到周日；`2026-W50` 表示 2026 年第 50 周 |
| 计划课次 | 这一周里已经到的那一天为止，安排了的课数；还没到的日子不算 |
| 完成课次 | 这一周里状态是完成或自行训练的记录数；部分完成单列 |
| 加练 | 没有安排课的那一天做的训练 |
| 依从率 | （安排日完成的课 × 1 + 部分完成 × 0.5）÷ 计划课次；没有计划时不计 |
| 训练量 | 所有非热身组的「重量 × 次数」之和，单位是千克·次 |
| 有效组数 | 非热身组的组数，按动作分组统计 |
| 推算 1RM | 重量 ×（1 + 次数 ÷ 30），只用 12 次及以下的组 |
| 个人纪录 | 每个动作历史最高的推算 1RM、最大重量、最多次数 |
| 有氧强度 | 优先用记录里写的 `intensity`；没有就用平均心率按储备心率分档；再没有用自觉用力 |
| 体重趋势 | 最近 4 周的称重做直线拟合，得到每周的变化量；少于 3 次不算 |
| 安静心率基线 | 之前四周的平均值 |
| 连续达标 | 有计划的周依从率不低于 80%，没计划的周至少练了一次，从最近一周往前数 |
| 截止日 | 默认是今天；本周还没过的日子不计入计划数，截止日之后的记录也不计 |

## 七、从一句话到一条记录

用户汇报训练时说法很随意，你的任务是把一句话补成一条完整的记录。规则：

1. **动作名跟着计划走**。用户说「深蹲」，计划里是「高脚杯深蹲」，就记「高脚杯深蹲」。实际做了别的动作（计划是深蹲，做了腿举），`exercise` 写实际做的，`planExercise` 写计划的。
2. **各组的次数或重量不同，就逐组记**；一样就照记。重量没说单位，国内默认千克；哑铃的重量问一句是单只还是两只，不确定时在备注里写「待确认」。
3. **只说了「练了」「跑了半小时」**：有氧记 `modality` 和 `minutes`；力量至少要有动作名和组数。
4. **日期**：说「今天」就是今天，「昨天」「上周六」要换算成具体日期。补记几天前的，可以用一次数组。
5. **自觉用力和疼痛**：没提就不编。用户说「最后两组很吃力」「有点勉强」，换算成自觉用力 8 到 9，并在回复里说出来让他确认。
6. **写完回一两句**：记录了什么、本周到现在的完成情况、下一次的建议负荷或提醒。不要把整条记录贴回去。
7. **记错了**：用 `entries` 查序号，用 `delete` 删除，再重新记录。

## 八、节奏

- 每次训练后：`log`。
- 每周固定一次：`checkin`（体重、腰围），然后 `report` 和 `dashboard`，写一段教练点评。
- 每 4 周：`test`（功能测试和主要动作的估计 1RM），复盘并决定下一阶段的计划。
