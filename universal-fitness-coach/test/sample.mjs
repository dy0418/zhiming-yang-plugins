// 测试和演示用的样例数据：一位 36 岁男性减脂训练者 4 周的记录。
// 2026-12-13 是周日；计划从 2026-11-16（周一）开始，样本覆盖它的前 4 周。
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sets = (weight, reps, rpe) => reps.map((count, i) => ({ weight, reps: count, ...(rpe ? { rpe: rpe[i] } : {}) }));

export function samplePlan() {
  return {
    schema: 1,
    version: 1,
    title: "8 周减脂与力量基础",
    goal: "减脂",
    start: "2026-11-16",
    weeks: 8,
    daysPerWeek: 3,
    kpis: [
      { metric: "体重", unit: "千克", baseline: 82, baselineDate: "2026-11-15", target: 78, by: "2027-01-10" },
      { metric: "腰围", unit: "厘米", baseline: 94, baselineDate: "2026-11-15", target: 90, by: "2027-01-10" },
    ],
    sessions: {
      A: {
        name: "全身力量 A",
        type: "力量",
        minutes: 60,
        warmup: "5 分钟快走，加髋、踝、肩的动态热身",
        cooldown: "5 分钟拉伸股四头肌、胸、背",
        progression: "double",
        increment: { upper: 2.5, lower: 5 },
        items: [
          { exercise: "高脚杯深蹲", pattern: "下肢推", muscles: ["股四头肌", "臀"], sets: 3, reps: "8-12", load: 12, rpe: 8, rest: 90 },
          { exercise: "哑铃卧推", pattern: "水平推", muscles: ["胸", "肱三头肌"], sets: 3, reps: "8-12", load: 16, rpe: 8, rest: 90 },
          { exercise: "单臂哑铃划船", pattern: "水平拉", muscles: ["背", "肱二头肌"], sets: 3, reps: "10-12/侧", load: 10, rpe: 8, rest: 75 },
          { exercise: "哑铃罗马尼亚硬拉", pattern: "下肢拉", muscles: ["腘绳肌", "臀"], sets: 3, reps: "8-10", load: 20, rpe: 7, rest: 120 },
          { exercise: "平板支撑", pattern: "核心", muscles: ["核心"], sets: 3, reps: "30秒", load: null, rest: 45, next: "长杠杆平板支撑" },
          { exercise: "快走", type: "有氧", duration: 15, intensity: "中等" },
        ],
      },
      B: {
        name: "有氧与核心",
        type: "综合",
        minutes: 50,
        items: [
          { exercise: "椭圆机", type: "有氧", duration: 35, intensity: "中等" },
          { exercise: "死虫式", pattern: "核心", muscles: ["核心"], sets: 3, reps: "10/侧", load: null, rest: 45 },
          { exercise: "鸟狗式", pattern: "核心", muscles: ["核心", "竖脊肌"], sets: 2, reps: "10/侧", load: null, rest: 45 },
          { exercise: "胸椎打开", type: "柔韧", sets: 2, reps: "8/侧", note: "缓慢转动" },
        ],
      },
      C: {
        name: "全身力量 C",
        type: "力量",
        minutes: 60,
        progression: "double",
        items: [
          { exercise: "哑铃箭步蹲", pattern: "单腿", muscles: ["臀", "股四头肌"], sets: 3, reps: "8-10/侧", load: 8, rpe: 8, rest: 90 },
          { exercise: "哑铃肩上推举", pattern: "垂直推", muscles: ["肩", "肱三头肌"], sets: 3, reps: "8-12", load: 8, rpe: 8, rest: 90 },
          { exercise: "高位下拉", pattern: "垂直拉", muscles: ["背"], sets: 3, reps: "10-12", load: 30, rpe: 8, rest: 90, next: "引体向上" },
          { exercise: "臀桥", pattern: "下肢拉", muscles: ["臀"], sets: 3, reps: "12-15", load: 20, rpe: 7, rest: 60 },
          { exercise: "骑行", type: "有氧", duration: 20, zone: "Z2" },
        ],
      },
    },
    schedule: { 1: ["A"], 3: ["B"], 6: ["C"] },
    cautions: ["右膝曾有不适：深蹲以不痛的活动范围为限，疼痛超过 3/10 就换成箱式深蹲。"],
    notes: "前 4 周学动作，重量以自觉用力 7 到 8 为准。",
  };
}

const sessionA = (date, squat, bench, row, rdl, plank, pain = []) => ({
  date,
  planSession: "A",
  name: "全身力量 A",
  type: "力量",
  status: "完成",
  minutes: 58,
  rpe: 7,
  exercises: [
    { exercise: "高脚杯深蹲", sets: squat },
    { exercise: "哑铃卧推", sets: bench },
    { exercise: "单臂哑铃划船", sets: row },
    { exercise: "哑铃罗马尼亚硬拉", sets: rdl },
    { exercise: "平板支撑", sets: plank.map((seconds) => ({ reps: seconds })) },
  ],
  cardio: [{ modality: "快走", minutes: 15, avgHr: 128, rpe: 12 }],
  feeling: "良好",
  pain,
  notes: "",
  source: "对话",
});

const sessionC = (date, lunge, press, pulldown, bridge, minutes = 57) => ({
  date,
  planSession: "C",
  name: "全身力量 C",
  type: "力量",
  status: "完成",
  minutes,
  exercises: [
    { exercise: "哑铃箭步蹲", sets: lunge },
    { exercise: "哑铃肩上推举", sets: press },
    { exercise: "高位下拉", sets: pulldown },
    { exercise: "臀桥", sets: bridge },
  ],
  cardio: [{ modality: "骑行", minutes: 20, avgHr: 125 }],
  feeling: "很好",
  pain: [],
  notes: "",
  source: "对话",
});

export function sampleLogs() {
  return [
    sessionA("2026-11-16", sets(12, [10, 10, 8], [7, 7, 8]), sets(16, [10, 9, 8], [8, 8, 8]), sets(10, [12, 12, 10]), sets(20, [10, 10, 9]), [30, 30, 25]),
    {
      date: "2026-11-18",
      planSession: "B",
      name: "有氧与核心",
      type: "综合",
      status: "完成",
      minutes: 48,
      exercises: [
        { exercise: "死虫式", sets: [{ reps: 10 }, { reps: 10 }, { reps: 10 }] },
        { exercise: "鸟狗式", sets: [{ reps: 10 }, { reps: 10 }] },
      ],
      cardio: [{ modality: "椭圆机", minutes: 35, avgHr: 131, rpe: 13 }],
      feeling: "良好",
      pain: [],
    },
    sessionC("2026-11-21", sets(8, [8, 8, 8], [8, 8, 8]), sets(8, [10, 9, 8], [8, 8, 8]), sets(30, [11, 10, 9], [8, 8, 8]), sets(20, [14, 14, 12])),
    sessionA("2026-11-23", sets(12, [12, 12, 12], [7, 7, 7]), sets(16, [12, 12, 11], [8, 8, 8]), sets(10, [12, 12, 12]), sets(20, [10, 10, 10]), [35, 35, 30]),
    {
      date: "2026-11-25",
      planSession: "B",
      name: "有氧与核心",
      type: "综合",
      status: "取消",
      note: "出差",
    },
    sessionC("2026-11-28", sets(8, [10, 10, 10], [8, 8, 8]), sets(8, [12, 11, 10], [8, 8, 8]), sets(30, [12, 12, 12], [8, 8, 8]), sets(20, [15, 15, 15])),
    sessionA("2026-11-30", sets(14, [8, 8, 8], [7, 7, 7]), sets(17.5, [10, 9, 8], [8, 8, 8]), sets(12.5, [10, 10, 10], [8, 8, 8]), sets(22.5, [10, 10, 9]), [40, 40, 35]),
    {
      date: "2026-12-02",
      planSession: "B",
      name: "有氧与核心",
      type: "综合",
      status: "完成",
      minutes: 50,
      exercises: [
        { exercise: "死虫式", sets: [{ reps: 12 }, { reps: 12 }, { reps: 12 }] },
        { exercise: "鸟狗式", sets: [{ reps: 12 }, { reps: 12 }] },
      ],
      cardio: [{ modality: "椭圆机", minutes: 35, avgHr: 134, rpe: 13 }],
      feeling: "一般",
      pain: [],
    },
    sessionC("2026-12-05", sets(10, [8, 8, 8], [8, 8, 8]), sets(8, [12, 12, 11], [8, 8, 8]), sets(32.5, [10, 10, 10], [8, 8, 8]), sets(20, [15, 15, 15])),
    sessionA("2026-12-07", sets(14, [10, 10, 9], [8, 8, 8]), sets(17.5, [12, 12, 12], [8, 8, 8]), sets(12.5, [10, 10, 10], [8, 8, 8]), sets(22.5, [10, 10, 10], [8, 8, 8]), [45, 40, 40], [
      { level: 2, location: "右膝", note: "深蹲最后一组" },
    ]),
    {
      date: "2026-12-09",
      planSession: "B",
      name: "有氧与核心",
      type: "综合",
      status: "部分完成",
      minutes: 20,
      exercises: [],
      cardio: [{ modality: "椭圆机", minutes: 20, avgHr: 130 }],
      feeling: "疲惫",
      pain: [{ level: 3, location: "右膝" }],
      notes: "时间不够，只做了有氧",
    },
    {
      date: "2026-12-13",
      name: "自行加练：快走",
      type: "有氧",
      status: "自行训练",
      minutes: 40,
      exercises: [],
      cardio: [{ modality: "快走", minutes: 40, intensity: "低" }],
      feeling: "很好",
      pain: [],
    },
  ];
}

export function sampleCheckins() {
  const rows = [
    ["2026-11-15", 82.0, 94, 7.2, 61, 3],
    ["2026-11-22", 81.4, 93.5, 7.0, 62, 4],
    ["2026-11-29", 81.0, 93, 6.5, 61, 3],
    ["2026-12-06", 80.6, 92, 6.2, 62, 4],
  ].map(([date, weight, waist, sleepHours, restingHr, soreness]) => ({ date, weight, waist, sleepHours, restingHr, soreness }));
  const week = [
    ["2026-12-07", 6.5, 66, 4],
    ["2026-12-08", 6.8, 67, 3],
    ["2026-12-09", 7.0, 66, 4],
    ["2026-12-10", 6.2, 68, 5],
    ["2026-12-11", 5.8, 69, 6],
    ["2026-12-12", 80.2, 6.0, 69, 5],
  ];
  for (const row of week) {
    const hasWeight = row.length === 5;
    rows.push({
      date: row[0],
      ...(hasWeight ? { weight: row[1], waist: 91.5 } : {}),
      sleepHours: row[hasWeight ? 2 : 1],
      restingHr: row[hasWeight ? 3 : 2],
      soreness: row[hasWeight ? 4 : 3],
      steps: 7200,
    });
  }
  return rows;
}

export function sampleTests() {
  return [
    { date: "2026-11-15", metric: "30 秒坐站", value: 14, unit: "次" },
    { date: "2026-11-15", metric: "平板支撑", value: 45, unit: "秒" },
    { date: "2026-12-12", metric: "30 秒坐站", value: 17, unit: "次" },
    { date: "2026-12-12", metric: "平板支撑", value: 70, unit: "秒" },
  ];
}

/** 把样例写成文件，返回 { plan, logs, checkins, tests, note } 的路径。目录已存在时先清空。 */
export function writeSample(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const files = {
    plan: ["plan.json", samplePlan()],
    logs: ["logs.json", sampleLogs()],
    checkins: ["checkins.json", sampleCheckins()],
    tests: ["tests.json", sampleTests()],
    note: ["note.md", "下周保持 3 次。周三的课把核心部分补齐；周六这节课先确认是没练还是没记。\n"],
  };
  const paths = {};
  for (const [key, [name, data]] of Object.entries(files)) {
    const path = join(dir, name);
    writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n", "utf8");
    paths[key] = path;
  }
  return paths;
}
