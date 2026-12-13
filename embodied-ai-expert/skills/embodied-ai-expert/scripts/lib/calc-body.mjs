// 本体层的四个估算：关节力矩与电机选型、电池续航、散热余量、负载下的静态抗倾覆。
// 都是按物理公式的静态估算，不含动态冲击、控制带宽和温升细节；结果用来定数量级和筛选方案，不代替实测。
import { fixed, int, pct } from "./cli.mjs";

const G = 9.80665;
const rad = (deg) => (deg * Math.PI) / 180;

export const bodyCalcs = {
  joint: {
    title: "关节力矩与电机选型估算",
    brief: "按重力加惯性算一个旋转关节的峰值和均方根力矩，再折算到电机侧，得到选电机时需要的峰值、连续力矩和转速。",
    schema: {
      mass: { type: "number", label: "作用在关节上的总质量（连杆加负载）", unit: "kg", required: true, min: 0.001 },
      com: { type: "number", label: "质心到关节轴的距离", unit: "m", required: true, min: 0.0001 },
      inertia: { type: "number", label: "绕关节轴的转动惯量", unit: "kg·m²", min: 0, defaultNote: "未提供时按质点估算（质量 × 距离的平方）" },
      angleDeg: { type: "number", label: "连杆与水平面的夹角", unit: "°", min: 0, max: 90, default: 0 },
      strokeDeg: { type: "number", label: "每次动作转过的角度", unit: "°", min: 0.1, default: 90 },
      maxSpeed: { type: "number", label: "关节最大角速度", unit: "rad/s", required: true, min: 0.01 },
      accel: { type: "number", label: "关节角加速度", unit: "rad/s²", required: true, min: 0.001 },
      cycle: { type: "number", label: "动作循环周期（含停留）", unit: "s", min: 0.01, default: 2 },
      friction: { type: "number", label: "摩擦与阻尼力矩", unit: "N·m", min: 0, default: 0 },
      ratio: { type: "number", label: "减速比", unit: ":1", required: true, min: 1 },
      efficiency: { type: "percent", label: "传动效率", min: 0.1, max: 1, default: 0.85 },
      sf: { type: "number", label: "安全系数", unit: "倍", min: 1, max: 10, default: 1.5 },
    },
    run(i) {
      const pointMass = i.inertia === undefined;
      const inertia = pointMass ? i.mass * i.com ** 2 : i.inertia;
      const stroke = rad(i.strokeDeg);
      const tauG = i.mass * G * i.com * Math.cos(rad(i.angleDeg));
      // 加速到最高速再减到零要走的距离；走不完这段距离就是三角形速度曲线
      const rampDistance = i.maxSpeed ** 2 / i.accel;
      const trapezoid = rampDistance <= stroke;
      const vPeak = trapezoid ? i.maxSpeed : Math.sqrt(i.accel * stroke);
      const ta = vPeak / i.accel;
      const tc = trapezoid ? (stroke - rampDistance) / i.maxSpeed : 0;
      const dwell = Math.max(0, i.cycle - (2 * ta + tc));
      const tauI = inertia * i.accel;
      const phases = [
        [tauG + tauI + i.friction, ta],
        [tauG + i.friction, tc],
        [tauG - tauI + i.friction, ta],
        [tauG, dwell],
      ].filter(([, time]) => time > 0);
      const totalTime = phases.reduce((sum, [, time]) => sum + time, 0);
      const peak = Math.max(...phases.map(([tau]) => Math.abs(tau)));
      const rms = Math.sqrt(phases.reduce((sum, [tau, time]) => sum + tau * tau * time, 0) / totalTime);
      const toMotor = i.ratio * i.efficiency;
      const motorPeak = peak / toMotor;
      const motorRms = rms / toMotor;
      const rpm = (vPeak * i.ratio * 60) / (2 * Math.PI);

      const rows = [
        ["重力力矩", `${fixed(tauG, 2)} N·m`, `质量 × 重力加速度 × 质心距离 × cos(${fixed(i.angleDeg, 1)}°)`],
        ["惯性力矩", `${fixed(tauI, 2)} N·m`, `转动惯量 ${fixed(inertia, 4)} kg·m² × 角加速度；${pointMass ? "转动惯量按质点估算" : "转动惯量取输入值"}`],
        ["速度曲线", trapezoid ? "梯形" : "三角形", trapezoid ? `加速 ${fixed(ta, 3)} s、匀速 ${fixed(tc, 3)} s、减速 ${fixed(ta, 3)} s` : `行程太短，到不了最高速；峰值角速度 ${fixed(vPeak, 3)} rad/s，加减速各 ${fixed(ta, 3)} s`],
        ["停留时间", `${fixed(dwell, 3)} s`, dwell > 0 ? "一个循环里保持不动的时间" : "循环周期不大于动作时间，按连续往复算均方根"],
        ["关节峰值力矩", `${fixed(peak, 2)} N·m`, "加速、匀速、减速、保持四个阶段里绝对值最大的"],
        ["关节均方根力矩", `${fixed(rms, 2)} N·m`, "按整个循环的时间加权，用来选连续转矩和校核发热"],
        ["电机侧峰值力矩", `${fixed(motorPeak, 3)} N·m`, `除以（减速比 × 效率 = ${fixed(toMotor, 2)}）`],
        ["电机侧均方根力矩", `${fixed(motorRms, 3)} N·m`, "同上"],
        ["电机最高转速", `${int(rpm)} rpm`, "峰值角速度 × 减速比"],
        ["电机选型要求", `峰值不低于 ${fixed(motorPeak * i.sf, 3)} N·m，连续不低于 ${fixed(motorRms * i.sf, 3)} N·m`, `各乘安全系数 ${i.sf}`],
      ];
      const verdicts = [];
      if (peak > 2 * tauG) verdicts.push(`峰值力矩是重力力矩的 ${fixed(peak / tauG, 2)} 倍：惯性占比不小，实际选型要核对转动惯量，不要用质点估算值直接定型。`);
      if (tauG > 0 && Math.abs(rms - tauG) / tauG < 0.1) verdicts.push("均方根力矩接近重力力矩：这个关节大部分时间在抗重力，发热由保持力矩决定，连续转矩要留足。");
      verdicts.push(`选型时再核对电机的转矩-转速曲线：${fixed(motorPeak, 3)} N·m 要在 ${int(rpm)} rpm 处还能输出。`);
      const notes = [
        "静态估算：没有计入冲击载荷、齿槽转矩、回差、控制器超调，也没有核算加减速电流和母线电压是否限制转矩。",
        "竖直方向伸缩的直线关节（如丝杠）不能套用本式，要按丝杠导程把直线力换算成力矩。",
      ];
      if (i.friction > 0) notes.push(`摩擦力矩只在运动阶段计入，保持阶段不计；实际静止摩擦方向可能不利，峰值可能再大约 ${fixed(i.friction, 2)} N·m。`);
      return {
        rows,
        verdicts,
        notes,
        json: {
          gravityTorque: tauG, inertiaTorque: tauI, peakTorque: peak, rmsTorque: rms, motorPeak, motorRms, motorRpm: rpm, requiredPeak: motorPeak * i.sf, requiredContinuous: motorRms * i.sf,
        },
      };
    },
  },

  battery: {
    title: "电池续航与换电估算",
    brief: "把各路负载按占空比折成平均功率，再按可用电量算续航、换电频率和放电倍率。",
    schema: {
      batteryWh: { type: "number", label: "电池容量", unit: "Wh", required: true, min: 1 },
      dod: { type: "percent", label: "可用放电深度", min: 0.1, max: 1, default: 0.8 },
      efficiency: { type: "percent", label: "放电与变换效率", min: 0.1, max: 1, default: 0.9 },
      reserveMin: { type: "number", label: "预留续航", unit: "min", min: 0, default: 0 },
      shiftH: { type: "number", label: "一个班次的时长", unit: "h", min: 0.1, default: 8 },
      maxCrate: { type: "number", label: "放电倍率提醒阈值", unit: "C", min: 0.1, default: 2 },
      loads: { type: "array", label: "负载清单", unit: "", fields: ["name", "power", "duty"], requiredFields: ["name", "power"], fieldTypes: { name: "string", power: "number", duty: "number" } },
      avgPower: { type: "number", label: "平均功率（直接给出时不填负载清单）", unit: "W", min: 0.01 },
    },
    run(i) {
      let avgPower = i.avgPower;
      let peakPower = i.avgPower;
      const loadRows = [];
      if (i.loads) {
        avgPower = 0;
        peakPower = 0;
        for (const load of i.loads) {
          const duty = load.duty === undefined ? 1 : load.duty > 1 ? load.duty / 100 : load.duty;
          avgPower += load.power * duty;
          peakPower += load.power;
          loadRows.push([load.name, `${fixed(load.power, 1)} W`, pct(duty, 0), `${fixed(load.power * duty, 1)} W`]);
        }
      } else if (i.avgPower === undefined) {
        return { rows: [], verdicts: ["既没有负载清单也没有平均功率，算不了。"], notes: [], json: {} };
      }
      const usable = i.batteryWh * i.dod * i.efficiency;
      const runtimeH = usable / avgPower;
      const reserveH = i.reserveMin / 60;
      const netH = Math.max(0, runtimeH - reserveH);
      const sets = netH > 0 ? Math.ceil(i.shiftH / netH) : Infinity;
      const crate = peakPower / i.batteryWh;
      const rows = [
        ...(loadRows.length ? [["负载清单", `${i.loads.length} 项`, "见下表", `平均 ${fixed(avgPower, 1)} W`]] : []),
        ["平均功率", `${fixed(avgPower, 1)} W`, loadRows.length ? "各路功率 × 占空比之和" : "取输入值"],
        ["峰值功率", `${fixed(peakPower, 1)} W`, loadRows.length ? "各路功率同时满载之和" : "按平均功率计"],
        ["可用电量", `${fixed(usable, 1)} Wh`, `容量 × 放电深度 ${pct(i.dod, 0)} × 效率 ${pct(i.efficiency, 0)}`],
        ["理论续航", `${fixed(runtimeH, 2)} h`, "可用电量 ÷ 平均功率"],
        ["扣除预留后的可用时长", `${fixed(netH, 2)} h`, i.reserveMin ? `预留 ${fixed(i.reserveMin, 0)} 分钟` : "没有预留"],
        ["每个班次需要的电池组数", sets === Infinity ? "—" : `${sets} 组`, `班次 ${fixed(i.shiftH, 1)} h，含轮换与充电间隔；按同时在线一组算`],
        ["峰值放电倍率", `${fixed(crate, 2)} C`, "峰值功率 ÷ 电池容量"],
      ];
      const verdicts = [];
      if (crate > i.maxCrate) verdicts.push(`峰值放电倍率 ${fixed(crate, 2)} C 超过提醒阈值 ${fixed(i.maxCrate, 1)} C：电池或线束可能限流，实际运动时会掉压，需要核对电芯的持续与脉冲放电能力。`);
      verdicts.push(`官方标注的续航多在空载或轻载条件下测得；按这份负载算出来是 ${fixed(runtimeH, 2)} h，上机前用真实任务实测。`);
      const notes = [
        "平均功率取稳态值；关节启动、爬坡、加热的瞬时功率只体现在峰值倍率里，没有折进续航。",
        "低温下电池可用容量下降，低温场景要另做降额。",
      ];
      const table = loadRows.length ? { head: ["负载", "功率", "占空比", "平均功率"], rows: loadRows } : null;
      return { rows, verdicts, notes, table, json: { avgPower, peakPower, usableWh: usable, runtimeH, netH, batterySets: sets === Infinity ? null : sets, peakCrate: crate } };
    },
  },

  thermal: {
    title: "散热余量估算",
    brief: "把整机发热和外壳能散掉的热量作比较，判断自然散热够不够、需要哪种主动散热。",
    schema: {
      surfaceM2: { type: "number", label: "可参与散热的外壳面积", unit: "m²", required: true, min: 0.001 },
      h: { type: "number", label: "综合换热系数", unit: "W/(m²·K)", min: 0.1, default: 6, defaultNote: "未提供时按密封机壳自然对流加辐射的 6 W/(m²·K) 计算" },
      maxAmbient: { type: "number", label: "最高环境温度", unit: "℃", min: -40, max: 80, default: 40 },
      maxCase: { type: "number", label: "外壳允许的最高温度", unit: "℃", min: -20, max: 150, default: 70 },
      heatSources: { type: "array", label: "热源清单", unit: "", fields: ["name", "power", "toHeat"], requiredFields: ["name", "power"], fieldTypes: { name: "string", power: "number", toHeat: "number" } },
      heatW: { type: "number", label: "总发热功率（直接给出时不填热源清单）", unit: "W", min: 0 },
    },
    run(i) {
      let heat = i.heatW;
      const heatRows = [];
      if (i.heatSources) {
        heat = 0;
        for (const source of i.heatSources) {
          const share = source.toHeat === undefined ? 1 : source.toHeat > 1 ? source.toHeat / 100 : source.toHeat;
          heat += source.power * share;
          heatRows.push([source.name, `${fixed(source.power, 1)} W`, pct(share, 0), `${fixed(source.power * share, 1)} W`]);
        }
      } else if (i.heatW === undefined) {
        return { rows: [], verdicts: ["既没有热源清单也没有总发热功率，算不了。"], notes: [], json: {} };
      }
      const deltaT = i.maxCase - i.maxAmbient;
      const passive = i.h * i.surfaceM2 * deltaT;
      const margin = passive - heat;
      const hNeeded = heat / (i.surfaceM2 * deltaT);
      const kind = hNeeded <= i.h ? "自然散热够用" : hNeeded < 15 ? "需要风扇强制风冷" : hNeeded <= 60 ? "需要热管或均温板把热导到外壳，再加强制风冷" : "风冷难以胜任，考虑液冷或降低功耗";
      const rows = [
        ...(heatRows.length ? [["热源清单", `${i.heatSources.length} 项`, "见下表", `合计 ${fixed(heat, 1)} W`]] : []),
        ["总发热功率", `${fixed(heat, 1)} W`, heatRows.length ? "各热源功率 × 转化为热的比例之和" : "取输入值"],
        ["允许温升", `${fixed(deltaT, 1)} K`, `外壳 ${fixed(i.maxCase, 0)} ℃ − 环境 ${fixed(i.maxAmbient, 0)} ℃`],
        ["现有方案的散热能力", `${fixed(passive, 1)} W`, `${fixed(i.h, 1)} W/(m²·K) × ${fixed(i.surfaceM2, 3)} m² × ${fixed(deltaT, 1)} K`],
        ["余量", `${fixed(margin, 1)} W`, margin >= 0 ? "够用" : "不够"],
        ["需要的换热系数", `${fixed(hNeeded, 1)} W/(m²·K)`, "总发热 ÷（面积 × 允许温升）"],
        ["结论", kind, ""],
      ];
      const table = heatRows.length ? { head: ["热源", "功率", "转化为热的比例", "发热"], rows: heatRows } : null;
      const verdicts = [`按 ${fixed(i.surfaceM2, 3)} m² 外壳算：${kind}。`];
      const notes = [
        "换热系数是经验值：密封机壳自然对流加辐射大约 3–8，强制风冷大约 15–50，数值随风速、表面处理和摆放方式变化。",
        "算的是整机能散掉多少热。芯片到外壳之间还要靠热管、导热垫把热导出来，这一段的热阻决定芯片结温，要另算。",
        "关节电机堵转或长时间保持时的发热没有计入，它决定关节的连续力矩。",
      ];
      return { rows, verdicts, notes, table, json: { heatW: heat, deltaT, passiveW: passive, marginW: margin, hNeeded, verdict: kind } };
    },
  },

  stability: {
    title: "负载下的静态抗倾覆估算",
    brief: "按单脚支撑、负载前伸的最不利姿态，算机器人绕脚尖翻倒前还能承受多大负载。",
    schema: {
      robotMass: { type: "number", label: "机器人整备质量", unit: "kg", required: true, min: 0.1 },
      footLength: { type: "number", label: "单只脚的长度", unit: "m", required: true, min: 0.005 },
      stanceOffset: { type: "number", label: "整机质心投影相对脚中心向前的偏移", unit: "m", min: 0, default: 0 },
      payloadMass: { type: "number", label: "负载质量", unit: "kg", required: true, min: 0 },
      reach: { type: "number", label: "负载质心到脚尖前沿的水平距离", unit: "m", required: true, min: 0.001 },
      sf: { type: "number", label: "安全系数", unit: "倍", min: 1, max: 10, default: 1.5 },
    },
    run(i) {
      const lever = i.footLength / 2 - i.stanceOffset;
      const stabilizing = i.robotMass * G * lever;
      const tipping = i.payloadMass * G * i.reach;
      const ratio = tipping > 0 ? stabilizing / tipping : Infinity;
      const maxPayload = i.robotMass * lever / i.reach;
      const safePayload = maxPayload / i.sf;
      const ok = ratio >= i.sf;
      const rows = [
        ["质心到脚尖翻倒线的力臂", `${fixed(lever, 4)} m`, `脚长的一半 ${fixed(i.footLength / 2, 4)} m 减去前移量 ${fixed(i.stanceOffset, 4)} m`],
        ["抗倾覆力矩", `${fixed(stabilizing, 1)} N·m`, "整机质量 × 重力加速度 × 力臂"],
        ["倾覆力矩", `${fixed(tipping, 1)} N·m`, "负载质量 × 重力加速度 × 前伸距离"],
        ["稳定裕度比", `${fixed(ratio, 2)} 倍`, `要求不低于 ${fixed(i.sf, 2)}`],
        ["刚好翻倒时的负载", `${fixed(maxPayload, 2)} kg`, "裕度比等于 1 时的负载"],
        ["建议的负载上限", `${fixed(safePayload, 2)} kg`, `按安全系数 ${fixed(i.sf, 2)} 折算`],
        ["结论", ok ? "静态不倾覆" : "静态裕度不足", ""],
      ];
      const verdicts = [];
      if (lever <= 0) verdicts.push("质心投影已经越过脚尖：空载就不稳，先改站姿或重心位置。");
      verdicts.push(`这是静态最不利姿态的下界。实际行走时加速度会让有效前伸量更大，双足的动态平衡由控制器决定，真实负载上限以实测为准。`);
      if (!ok) verdicts.push(`负载 ${fixed(i.payloadMass, 2)} kg 前伸 ${fixed(i.reach, 2)} m 时裕度不够：把负载贴近身体、蹲低取物、双脚前后错开站立，或换更大脚掌的机型。`);
      const notes = [
        "按单脚支撑计算；双脚并立支撑多边形更大，但双足行走必然经过单脚支撑相。",
        "没有考虑脚底打滑：水平推力超过摩擦力上限时先滑不翻，湿滑地面另算。",
        "搬运能力同时受关节力矩限制，用 joint 子命令逐个关节核对，取两者中较小的值。",
      ];
      return { rows, verdicts, notes, json: { leverM: lever, stabilizingNm: stabilizing, tippingNm: tipping, ratio, maxPayloadKg: maxPayload, safePayloadKg: safePayload, stable: ok } };
    },
  },
};
