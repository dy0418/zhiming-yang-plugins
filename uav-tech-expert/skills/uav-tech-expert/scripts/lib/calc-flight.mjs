// 飞行性能计算：悬停功率与续航、电池配置、通用续航航程、固定翼航程、载重续航折减、图传链路预算。
// 输出是估算：桨盘动量理论加效率链系数，用于定数量级和横向比较；落地前以台架和试飞实测为准。

const G = 9.81;
const RHO = 1.225; // 海平面标准大气密度 kg/m^3

const fixed = (v, digits = 1) => (Number.isFinite(v) ? v.toFixed(digits) : "—");

/** 悬停功率：单桨盘动量理论 P = T*vi/FoM/电效率，vi=sqrt(T/(2ρA))，T 为单桨拉力。 */
export function hoverPowerOf({ mtowKg, rotors, propDiaM, fom, driveEff }) {
  const thrustPerRotor = (mtowKg * G) / rotors;
  const area = (Math.PI * propDiaM * propDiaM) / 4;
  const vi = Math.sqrt(thrustPerRotor / (2 * RHO * area));
  const electric = (mtowKg * G * vi) / fom / driveEff;
  return { thrustPerRotor, area, vi, electric };
}

export const flightCalcs = {
  hover: {
    title: "悬停功率与悬停续航",
    brief: "按桨盘动量理论估算悬停电功率，再除以电池可用能量得到悬停续航。用于多旋翼悬停类任务（航拍、巡检悬停点）的续航定级。",
    schema: {
      mtowKg: { type: "number", label: "最大起飞重量", unit: "kg", required: true, min: 0.05, max: 3000 },
      rotors: { type: "number", label: "旋翼数量", unit: "个", required: true, min: 1, max: 24 },
      propDiaM: { type: "number", label: "单桨直径", unit: "m", required: true, min: 0.05, max: 3 },
      batteryWh: { type: "number", label: "电池能量", unit: "Wh", required: true, min: 1, max: 100000 },
      fom: { type: "number", label: "桨盘品质因数", required: false, default: 0.7, min: 0.3, max: 0.95 },
      driveEff: { type: "number", label: "电系统总效率", typeHint: "电机+电调+线损", required: false, default: 0.85, min: 0.3, max: 1 },
      reservePct: { type: "percent", label: "电量安全余量", required: false, default: 0.2, min: 0, max: 0.6 },
    },
    run(input) {
      const { mtowKg, rotors, propDiaM, batteryWh, fom, driveEff, reservePct } = input;
      const { thrustPerRotor, area, vi, electric } = hoverPowerOf(input);
      const discLoading = mtowKg / (rotors * area);
      const usable = batteryWh * (1 - reservePct);
      const minutes = (usable / electric) * 60;
      return {
        rows: [
          ["单桨拉力", `${fixed(thrustPerRotor)} N`, `总重 ${fixed(mtowKg * G, 0)} N 平摊到 ${rotors} 桨`],
          ["单桨盘面积", `${fixed(area, 3)} m²`, `桨径 ${propDiaM} m`],
          ["桨盘载荷", `${fixed(discLoading, 1)} kg/m²`, "越大越机动、越耗电；>15 kg/m² 悬停效率明显变差"],
          ["悬停诱导速度", `${fixed(vi, 2)} m/s`, "动量理论"],
          ["估算悬停电功率", `${fixed(electric, 0)} W`, `品质因数 ${fom}、电效率 ${fixed(driveEff, 2)}`],
          ["可用电池能量", `${fixed(usable, 0)} Wh`, `扣 ${fixed(reservePct * 100, 0)}% 安全余量（返航+落地）`],
          ["估算悬停续航", `${fixed(minutes)} 分钟`, "不含爬升、风阻与负载变化；悬停是功耗上限口径的任务"],
        ],
        verdicts: [
          `悬停续航估算 ${fixed(minutes)} 分钟。相同电池下，平飞巡航通常比悬停省 10%–30% 的功率，实际任务续航介于巡航与悬停之间。`,
          "输出是数量级估算：桨效率、风、温度、海拔、载荷都会显著影响实测。写进方案时标注「估算」，试飞后用实测替换。",
        ],
      };
    },
  },
  battery: {
    title: "电池串并联与放电能力",
    brief: "按串数、并数和单芯参数算出整包电压、容量、能量、重量和最大持续放电，对照动力系统电流需求核对够不够用。",
    schema: {
      cellsS: { type: "number", label: "串联芯数", unit: "S", required: true, min: 1, max: 24 },
      cellsP: { type: "number", label: "并联组数", unit: "P", required: true, min: 1, max: 20 },
      cellAh: { type: "number", label: "单芯容量", unit: "Ah", required: true, min: 0.05, max: 100 },
      cellV: { type: "number", label: "单芯标称电压", unit: "V", required: false, default: 3.7, min: 3.0, max: 4.5 },
      cellC: { type: "number", label: "单芯持续放电倍率", unit: "C", required: false, default: 25, min: 0.5, max: 200 },
      cellWeightG: { type: "number", label: "单芯重量", unit: "g", required: true, min: 1, max: 5000 },
      maxCurrentA: { type: "number", label: "动力系统最大持续电流", unit: "A", required: false, min: 0, max: 5000 },
    },
    run(input) {
      const { cellsS, cellsP, cellAh, cellV, cellC, cellWeightG, maxCurrentA } = input;
      const packV = cellsS * cellV;
      const packAh = cellAh * cellsP;
      const packWh = packV * packAh;
      const packWeight = (cellWeightG * cellsS * cellsP) / 1000;
      const packA = cellAh * cellC * cellsP;
      const rows = [
        ["整包电压", `${fixed(packV, 1)} V`, `${cellsS}S 标称`],
        ["整包容量", `${fixed(packAh, 2)} Ah`, `${cellsS}S${cellsP}P`],
        ["整包能量", `${fixed(packWh, 0)} Wh`, "按标称电压口径"],
        ["整包重量", `${fixed(packWeight, 2)} kg`, "不含结构件、BMS 与线材"],
        ["最大持续放电", `${fixed(packA, 0)} A`, `${cellC}C × ${fixed(cellAh)}Ah × ${cellsP}P`],
      ];
      if (Number.isFinite(maxCurrentA) && maxCurrentA > 0) {
        const margin = packA / maxCurrentA;
        rows.push(["放电余量", `${fixed(margin, 2)} 倍`, margin < 1.2 ? "余量不足：低于 1.2 倍意味着满油门或高温下可能触发压降与鼓包" : "余量尚可，注意低温下倍率下降"]);
      }
      return {
        rows,
        verdicts: [
          `电池组 ${cellsS}S${cellsP}P：${fixed(packV, 1)} V / ${fixed(packAh, 2)} Ah / ${fixed(packWh, 0)} Wh，重 ${fixed(packWeight, 2)} kg。`,
          "最大起飞重量预算里给电池留出结构件与 BMS 的份额（经验上再加 10%–20%）；低温（0℃ 以下）可用容量和倍率都会明显下降，冬季作业要按 7–8 折预留。",
        ],
      };
    },
  },
  endurance: {
    title: "通用续航与航程",
    brief: "给定电池能量与平均功耗（或巡航功率），算续航和航程。有实测功率数据时用它最准。",
    schema: {
      batteryWh: { type: "number", label: "电池能量", unit: "Wh", required: true, min: 1, max: 100000 },
      powerW: { type: "number", label: "平均功耗", unit: "W", required: true, min: 1, max: 100000 },
      speedKmh: { type: "number", label: "巡航速度", unit: "km/h", required: false, min: 0, max: 400 },
      reservePct: { type: "percent", label: "电量安全余量", required: false, default: 0.2, min: 0, max: 0.6 },
    },
    run(input) {
      const { batteryWh, powerW, speedKmh, reservePct } = input;
      const usable = batteryWh * (1 - reservePct);
      const hours = usable / powerW;
      const rows = [["可用能量", `${fixed(usable, 0)} Wh`, `扣 ${fixed(reservePct * 100, 0)}% 余量`], ["续航", `${fixed(hours * 60)} 分钟`, `${fixed(powerW, 0)} W 平均功耗`]];
      if (Number.isFinite(speedKmh) && speedKmh > 0) rows.push(["航程", `${fixed(hours * speedKmh, 1)} km`, `巡航 ${speedKmh} km/h`]);
      return {
        rows,
        verdicts: [
          `续航 ${fixed(hours * 60)} 分钟${Number.isFinite(speedKmh) && speedKmh > 0 ? `、航程约 ${fixed(hours * speedKmh, 1)} km` : ""}。`,
          "厂商标称续航多用无风半电口径，与本工具的安全余量口径不同：对比产品参数时先统一到同一口径再用。",
        ],
      };
    },
  },
  fwRange: {
    title: "固定翼巡航功率与航程",
    brief: "按升阻比估算固定翼巡航功率：P = W·v / (L/D · η)。适合垂起固定翼巡航段与纯固定翼的航程估算。",
    schema: {
      weightKg: { type: "number", label: "巡航重量", unit: "kg", required: true, min: 0.1, max: 3000 },
      speedMs: { type: "number", label: "巡航速度", unit: "m/s", required: true, min: 5, max: 250 },
      liftDrag: { type: "number", label: "巡航升阻比", required: false, default: 10, min: 3, max: 30 },
      propEff: { type: "number", label: "螺旋桨效率", required: false, default: 0.65, min: 0.3, max: 0.9 },
      motorEff: { type: "number", label: "电机电调效率", required: false, default: 0.85, min: 0.3, max: 1 },
      batteryWh: { type: "number", label: "电池能量", unit: "Wh", required: true, min: 1, max: 100000 },
      reservePct: { type: "percent", label: "电量安全余量", required: false, default: 0.2, min: 0, max: 0.6 },
      vtolPenaltyMin: { type: "number", label: "垂起段耗电折合巡航时间", unit: "min", required: false, default: 0, min: 0, max: 60, defaultNote: "垂起固定翼起降段比巡航费电，折算成巡航分钟数扣掉" },
    },
    run(input) {
      const { weightKg, speedMs, liftDrag, propEff, motorEff, batteryWh, reservePct, vtolPenaltyMin } = input;
      const totalEff = propEff * motorEff;
      const powerW = (weightKg * G * speedMs) / (liftDrag * totalEff);
      const usable = batteryWh * (1 - reservePct);
      const cruiseHours = usable / powerW;
      const hours = Math.max(0, cruiseHours - vtolPenaltyMin / 60);
      const rangeKm = hours * speedMs * 3.6;
      return {
        rows: [
          ["巡航电功率", `${fixed(powerW, 0)} W`, `重量 ${weightKg} kg、${speedMs} m/s、升阻比 ${liftDrag}、总效率 ${fixed(totalEff, 2)}`],
          ["可用能量", `${fixed(usable, 0)} Wh`, `扣 ${fixed(reservePct * 100, 0)}% 余量`],
          ["巡航续航", `${fixed(hours * 60)} 分钟`, vtolPenaltyMin > 0 ? `已扣垂起段折合 ${vtolPenaltyMin} 分钟` : "垂起机型记得给起降段留折算"],
          ["巡航航程", `${fixed(rangeKm, 1)} km`, `${speedMs} m/s ≈ ${fixed(speedMs * 3.6, 0)} km/h`],
        ],
        verdicts: [
          `巡航功率约 ${fixed(powerW, 0)} W，航程约 ${fixed(rangeKm, 1)} km。升阻比每差 1，航程按比例缩水，选型时气动布局的权重不比电池小。`,
          "抗风会显著吃掉地速与航程：顶风作业按风速折减地速后再算一次。",
        ],
      };
    },
  },
  payloadRange: {
    title: "载重续航折减",
    brief: "多旋翼加挂载荷后悬停功率按 T^1.5 增长：算出挂载前后的续航差，回答「挂上这个还能飞多久」。",
    schema: {
      emptyKg: { type: "number", label: "空机重量（含电池）", unit: "kg", required: true, min: 0.05, max: 3000 },
      batteryWh: { type: "number", label: "电池能量", unit: "Wh", required: true, min: 1, max: 100000 },
      rotors: { type: "number", label: "旋翼数量", unit: "个", required: true, min: 1, max: 24 },
      propDiaM: { type: "number", label: "单桨直径", unit: "m", required: true, min: 0.05, max: 3 },
      payloadKg: { type: "number", label: "载荷重量", unit: "kg", required: true, min: 0, max: 2000 },
      fom: { type: "number", label: "桨盘品质因数", required: false, default: 0.7, min: 0.3, max: 0.95 },
      driveEff: { type: "number", label: "电系统总效率", required: false, default: 0.85, min: 0.3, max: 1 },
      reservePct: { type: "percent", label: "电量安全余量", required: false, default: 0.2, min: 0, max: 0.6 },
    },
    run(input) {
      const { emptyKg, payloadKg, batteryWh, reservePct } = input;
      const usable = batteryWh * (1 - reservePct);
      const bare = hoverPowerOf({ mtowKg: emptyKg, rotors: input.rotors, propDiaM: input.propDiaM, fom: input.fom, driveEff: input.driveEff });
      const loaded = hoverPowerOf({ mtowKg: emptyKg + payloadKg, rotors: input.rotors, propDiaM: input.propDiaM, fom: input.fom, driveEff: input.driveEff });
      const bareMin = (usable / bare.electric) * 60;
      const loadedMin = (usable / loaded.electric) * 60;
      return {
        rows: [
          ["空载悬停功率", `${fixed(bare.electric, 0)} W`, `空机 ${emptyKg} kg`],
          ["挂载悬停功率", `${fixed(loaded.electric, 0)} W`, `${emptyKg + payloadKg} kg（+${fixed(payloadKg)} kg）`],
          ["功率增幅", `${fixed(((loaded.electric / bare.electric - 1) * 100))}%`, "悬停功率按重量的 1.5 次幂增长"],
          ["空载悬停续航", `${fixed(bareMin)} 分钟`, ""],
          ["挂载悬停续航", `${fixed(loadedMin)} 分钟`, payloadKg === 0 ? "载荷为 0" : `少飞 ${fixed(bareMin - loadedMin)} 分钟`],
        ],
        verdicts: [
          `挂 ${fixed(payloadKg)} kg 后悬停续航从约 ${fixed(bareMin)} 分钟降到约 ${fixed(loadedMin)} 分钟。`,
          "同样的载荷挂得越高（桨盘越小、桨盘载荷越大），折减越狠：比较两台机的载重能力要看整机重量预算和桨盘，不看单一标称载重。",
        ],
      };
    },
  },
  link: {
    title: "图传链路距离预算",
    brief: "自由空间路径损耗模型下的理论视距通信距离。用于核链路余量，不预测遮挡与干扰下的真实可用距离。",
    schema: {
      freqMhz: { type: "number", label: "工作频率", unit: "MHz", required: true, min: 100, max: 60000 },
      eirpDbm: { type: "number", label: "发射 EIRP", unit: "dBm", required: true, min: 0, max: 60 },
      rxSensDbm: { type: "number", label: "接收灵敏度", unit: "dBm", required: true, min: -120, max: -40 },
      fadeDb: { type: "number", label: "衰落与实现余量", unit: "dB", required: false, default: 15, min: 0, max: 40 },
    },
    run(input) {
      const { freqMhz, eirpDbm, rxSensDbm, fadeDb } = input;
      const budget = eirpDbm - rxSensDbm - fadeDb;
      const fsplKm = Math.pow(10, (budget - 32.44 - 20 * Math.log10(freqMhz)) / 20);
      const rows = [
        ["链路预算", `${fixed(budget, 1)} dB`, `EIRP ${eirpDbm} dBm − 灵敏度 ${rxSensDbm} dBm − 余量 ${fadeDb} dB`],
        ["理论视距距离", `${fixed(fsplKm, 1)} km`, "自由空间模型，无遮挡无干扰"],
      ];
      return {
        rows,
        verdicts: [
          `理论视距 ${fixed(fsplKm, 1)} km。真实可用距离由遮挡、地面反射、同频干扰决定，城区与山地普遍只有理论值的几分之一。`,
          "超视距飞行除链路外还有合规前提：微型必须视距内（条例第32条），实施需经批准的飞行要与空管保持通信联络；发射设备频段与功率要符合无线电管理规定（第15条）。",
        ],
      };
    },
  },
};
