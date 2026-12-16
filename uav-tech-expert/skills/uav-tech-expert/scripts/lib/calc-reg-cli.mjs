// 法规合规子命令的参数表与包装：classify（分类定级）、flightCheck（飞行合规检查）、deadline（申请时间线）。
// 规则本体在 calc-reg.mjs；这里只负责把命令行输入收进来、把布尔型 0/1 转成布尔并核对枚举值。
import { fail } from "./cli.mjs";
import { CLASS_RULES, classifyOf, flightCheck, timelineOf } from "./calc-reg.mjs";

const flag = (label, note) => ({ type: "number", label, required: false, default: 0, min: 0, max: 1, defaultNote: note ?? "填 1 表示是，0 或不填表示否" });
const boolOf = (v) => Number(v) === 1;

const CONSEQUENCES = {
  微型: ["无需适航许可，但要符合强制性国家标准（第8条）", "实名登记（第10条）；飞行中广播识别信息（第24条）", "无需操控员执照；全程视距内飞行（第17、32条）", "仅限真高 50 米以下（超界即入管制空域，第19、62条）"],
  轻型: ["无需适航许可，但要符合强制性国家标准（第8条）", "实名登记（第10条）；广播识别信息（第24条）", "无需执照；在管制空域内飞行须完全民事行为能力并培训合格（第17条）", "适飞空域=管制空域以外（真高 120 米以上即管制，第19条）；上方 300 米内融合飞行须批准（第22条）"],
  小型: ["无需适航许可，但要符合强制性国家标准（第8条）", "实名登记（第10条）；广播识别信息（第24条）", "操控员须取得执照（第16条）", "单位使用须运营合格证（第11条）；经营性或非经营性均须投保责任险（第12条）", "真高 300 米内融合飞行须经批准（第22条）"],
  中型: ["设计、生产、进口、飞行、维修须取得适航许可（第8条）", "实名登记（第10条）；向监管平台报送识别信息（第24条）", "操控员执照（第16条）；单位运营合格证（第11条）；责任险（第12条）", "真高 300 米内融合飞行须经批准（第22条）；MTOW≤150 kg 的农用机按农用规则豁免运营合格证与执照（第11、16条）"],
  大型: ["适航许可（第8条）", "实名登记（第10条）；报送识别信息（第24条）", "操控员执照（第16条）；单位运营合格证（第11条）；责任险（第12条）", "取得适航许可的大型无人机方可经批准融合飞行（第22条）"],
};

export const regCalcs = {
  classify: {
    title: "分类定级（条例第62条）",
    brief: "按空机重量、最大起飞重量、最大平飞速度和最大飞行真高判定微型/轻型/小型/中型/大型，并列出各类的合规后果。速度与真高未提供时微型从严排除（微型必须证实三项条件），轻型及以上按重量口径。",
    schema: {
      emptyKg: { type: "number", label: "空机重量", unit: "kg", required: true, min: 0.01, max: 5000 },
      mtowKg: { type: "number", label: "最大起飞重量", unit: "kg", required: true, min: 0.01, max: 10000 },
      speedKmh: { type: "number", label: "最大平飞速度", unit: "km/h", required: false, min: 0, max: 1000 },
      maxHeightM: { type: "number", label: "最大飞行真高", unit: "m", required: false, min: 0, max: 20000 },
    },
    run(input) {
      const { className, steps } = classifyOf(input);
      const rows = steps.map((text, i) => [`判定 ${i + 1}`, text, ""]);
      rows.push(["结论", `${className}（空机 ${input.emptyKg} kg、MTOW ${input.mtowKg} kg）`, `第62条：${Object.entries(CLASS_RULES[className]).map(([k, v]) => `${k}${v}`).join("，")}`]);
      for (const line of CONSEQUENCES[className]) rows.push(["合规后果", line, ""]);
      return {
        rows,
        verdicts: [
          `这台机按条例第 62 条是「${className}」。同一台机改装后（空域保持能力、被监视能力、速度、高度等参数变化）要在监管平台更新信息，并按改装后所属类别的规则管理（第14条）。`,
          "「农用无人驾驶航空器」是另一条并行口径（真高≤30 m、速度≤50 km/h、半径≤2000 m、农林牧渔专用，第62条第八项）：套上定义即可享受常规农用作业的豁免（免申请、免运营合格证、免执照但要操作证书）。用 flightCheck --agriRoutine 1 检查。",
        ],
        notes: ["规则依据：《无人驾驶航空器飞行管理暂行条例》第 2、62 条（2026-12-14 对国家法律法规数据库原文核对）。"],
      };
    },
  },
  flightCheck: {
    title: "飞行合规检查",
    brief: "给定机型分类、人员、空域、用途和场景标志，输出该飞一次要办的全部事项：登记、识别、执照、运营合格证、保险、申请与行为规范，每条带条例条号。结果不等于监管机关的批准。",
    schema: {
      className: { type: "string", label: "机型分类", required: true, enumNote: "微型/轻型/小型/中型/大型；不确定先用 classify 子命令" },
      who: { type: "string", label: "飞行主体", required: false, default: "个人", enumNote: "个人/单位" },
      zone: { type: "string", label: "作业空域", required: false, default: "适飞空域", enumNote: "适飞空域/管制空域" },
      purpose: { type: "string", label: "任务性质", required: false, default: "非经营", enumNote: "经营/非经营" },
      heightM: { type: "number", label: "计划真高", unit: "m", required: false, min: 0, max: 20000 },
      agriRoutine: flag("常规农用作业", "MTOW≤150 kg、适飞空域内农林牧渔作业填 1"),
      night: flag("夜间或低能见度飞行"),
      bvr: flag("超视距飞行"),
      surveying: flag("从事测绘活动"),
      relay: flag("中继飞行", "通过通信基站或互联网中继"),
      hazmat: flag("运载危险品或投放物品", "常规农用作业投放除外"),
      crowd: flag("飞越集会人群上空"),
      movingVehicle: flag("在移动的交通工具上操控"),
      swarm: flag("分布式操作或集群飞行"),
    },
    run(input) {
      if (!["微型", "轻型", "小型", "中型", "大型"].includes(input.className)) fail([`机型分类「${input.className}」不认识：填 微型/轻型/小型/中型/大型，或先用 classify 子命令判定。`]);
      if (!["个人", "单位"].includes(input.who)) fail(["飞行主体填 个人 或 单位。"]);
      if (!["适飞空域", "管制空域"].includes(input.zone)) fail(["作业空域填 适飞空域 或 管制空域。"]);
      if (!["经营", "非经营"].includes(input.purpose)) fail(["任务性质填 经营 或 非经营。"]);
      const { rows, verdicts, notes } = flightCheck({
        ...input,
        night: boolOf(input.night),
        bvr: boolOf(input.bvr),
        agriRoutine: boolOf(input.agriRoutine),
        surveying: boolOf(input.surveying),
        relay: boolOf(input.relay),
        hazmat: boolOf(input.hazmat),
        crowd: boolOf(input.crowd),
        movingVehicle: boolOf(input.movingVehicle),
        swarm: boolOf(input.swarm),
      });
      return { rows, verdicts, notes };
    },
  },
  deadline: {
    title: "飞行申请时间线（条例第26/29/30条）",
    brief: "按计划起飞时刻倒推申请、批复与起飞确认的时点：常规流程（前1日12时申请、前1日21时批复、起飞前1小时确认）或紧急任务口径（前30分钟申请、前10分钟批复）。",
    schema: {
      takeoff: { type: "string", label: "计划起飞时刻", required: true, enumNote: "格式 YYYY-MM-DD HH:mm（本地时间）" },
      mode: { type: "string", label: "申请口径", required: false, default: "常规", enumNote: "常规/紧急；紧急口径适用于反恐维稳、抢险救灾、医疗救护等任务" },
    },
    run(input) {
      const result = timelineOf(input);
      if (!result) fail([`起飞时刻「${input.takeoff}」不是 YYYY-MM-DD HH:mm 格式。`]);
      return result;
    },
  },
};
