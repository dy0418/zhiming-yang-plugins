// 作业测算：地面采样距离 GSD、航测覆盖、植保作业、巡检作业。
// 1 亩 = 2000/3 ≈ 666.67 平方米。参数给不了全时按提示先量一个样区实测，再用本工具放大。

const MU = 2000 / 3;

const fixed = (v, digits = 1) => (Number.isFinite(v) ? v.toFixed(digits) : "—");
const ceil = (v) => Math.ceil(v - 1e-9);

export const opsCalcs = {
  gsd: {
    title: "地面采样距离（GSD）与单张覆盖",
    brief: "由相机像元、焦距和飞行高度算 GSD 与单张照片的地面覆盖。GSD 是测绘成图精度的第一决定因素。",
    schema: {
      altitudeM: { type: "number", label: "飞行相对高度", unit: "m", required: true, min: 5, max: 12000 },
      focalMm: { type: "number", label: "等效焦距（折算到实际像面）", unit: "mm", required: true, min: 1, max: 1000 },
      pixelPitchUm: { type: "number", label: "像元尺寸", unit: "μm", required: true, min: 0.5, max: 30 },
      imgWpx: { type: "number", label: "照片宽像素", unit: "px", required: true, min: 100, max: 40000 },
      imgHpx: { type: "number", label: "照片高像素", unit: "px", required: true, min: 100, max: 40000 },
    },
    run(input) {
      const { altitudeM, focalMm, pixelPitchUm, imgWpx, imgHpx } = input;
      const gsdCm = (altitudeM * pixelPitchUm * 100) / (focalMm * 1000);
      const widthM = (gsdCm / 100) * imgWpx;
      const heightM = (gsdCm / 100) * imgHpx;
      return {
        rows: [
          ["GSD", `${fixed(gsdCm, 2)} cm/px`, `${altitudeM} m 高度、像元 ${pixelPitchUm} μm、焦距 ${focalMm} mm`],
          ["单张地面覆盖", `${fixed(widthM, 0)} m × ${fixed(heightM, 0)} m`, `${imgWpx}×${imgHpx} px`],
        ],
        verdicts: [
          `GSD ${fixed(gsdCm, 1)} cm/px。常规地形图 1:500 约 5 cm、1:1000 约 10 cm、正射成果验收多以 5–10 cm 起步，具体以委托方标准为准。`,
          "焦距口径要一致：手机与部分相机页给的是等效焦距，传感器与镜头页给的是实际焦距——用错口径 GSD 差好几倍。飞得越高 GSD 越粗，但超过真高 120 米就是管制空域（条例第19条），先核合规再定高度。",
        ],
      };
    },
  },
  survey: {
    title: "航测覆盖与架次",
    brief: "按测区面积、GSD、航向旁向重合度和作业速度，估算照片数、航线条数与需要的架次。",
    schema: {
      areaMu: { type: "number", label: "测区面积", unit: "亩", required: true, min: 0.1, max: 1000000 },
      gsdCm: { type: "number", label: "目标 GSD", unit: "cm/px", required: true, min: 0.5, max: 100 },
      imgWpx: { type: "number", label: "照片宽像素", unit: "px", required: true, min: 100, max: 40000 },
      imgHpx: { type: "number", label: "照片高像素", unit: "px", required: true, min: 100, max: 40000 },
      overlapFront: { type: "percent", label: "航向重合度", required: false, default: 0.8, min: 0.5, max: 0.95 },
      overlapSide: { type: "percent", label: "旁向重合度", required: false, default: 0.7, min: 0.5, max: 0.95 },
      speedMs: { type: "number", label: "作业速度", unit: "m/s", required: false, default: 10, min: 1, max: 60 },
      enduranceMin: { type: "number", label: "单架次可用作业时长", unit: "min", required: true, min: 2, max: 600 },
      turnMin: { type: "number", label: "每条航线转弯与恢复耗时", unit: "min", required: false, default: 0.3, min: 0, max: 10 },
      sortiesPerDay: { type: "number", label: "每天架次", unit: "架次", required: false, default: 6, min: 1, max: 40, defaultNote: "换电与转场节奏按每天 6 架次估算" },
    },
    run(input) {
      const { areaMu, gsdCm, imgWpx, imgHpx, overlapFront, overlapSide, speedMs, enduranceMin, turnMin, sortiesPerDay } = input;
      const gsdM = gsdCm / 100;
      const groundW = gsdM * imgWpx;
      const groundH = gsdM * imgHpx;
      const effFootprint = groundH * (1 - overlapFront) * groundW * (1 - overlapSide);
      const photos = ceil((areaMu * MU) / effFootprint);
      const shotIntervalMin = (groundH * (1 - overlapFront)) / speedMs / 60;
      // 把测区近似成方形估航线数：边长 = sqrt(面积)，旁向推进 = groundW ×（1 − 旁向重合度）
      const sideM = Math.sqrt(areaMu * MU);
      const lineCount = Math.max(1, ceil(sideM / Math.max(groundW * (1 - overlapSide), 0.5)));
      const shootMin = photos * shotIntervalMin;
      const turnsMin = Math.max(0, lineCount - 1) * turnMin;
      const totalMin = shootMin + turnsMin;
      const sorties = Math.max(1, ceil(totalMin / enduranceMin));
      const days = Math.max(1, ceil(sorties / sortiesPerDay));
      return {
        rows: [
          ["单张地面覆盖", `${fixed(groundW, 0)} × ${fixed(groundH, 0)} m`, `GSD ${gsdCm} cm`],
          ["有效间隔", `${fixed(groundH * (1 - overlapFront), 0)} m（航向）× ${fixed(groundW * (1 - overlapSide), 0)} m（旁向）`, `重合度 ${fixed(overlapFront * 100, 0)}% / ${fixed(overlapSide * 100, 0)}%`],
          ["估算照片数", `${photos.toLocaleString("en-US")} 张`, `测区 ${(areaMu * MU).toFixed(0)} m²`],
          ["估算航线条数", `${lineCount} 条`, "方形测区近似"],
          ["拍摄间隔", `${fixed(shotIntervalMin * 60, 1)} s`, `速度 ${speedMs} m/s`],
          ["纯拍摄时长", `${fixed(shootMin)} min`, ""],
          ["转弯耗时", `${fixed(turnsMin)} min`, `每条航线 ${turnMin} min`],
          ["总作业时长", `${fixed(totalMin)} min`, ""],
          ["需要架次", `${sorties} 架次`, `单架次可用 ${enduranceMin} min`],
          ["需要天数", `${days} 天`, `每天 ${sortiesPerDay} 架次`],
        ],
        verdicts: [
          `估算 ${photos.toLocaleString("en-US")} 张照片、${sorties} 架次、${days} 天（假设列在下方）。规划航线用地面站软件为准，本结果用于报价、排期与电量预算。`,
          "转弯耗时、换电节奏和风是最大的误差源：样区先飞 1–2 架次实测，再按比例放大。重合度不足的成图接边会破，宁可多飞不能少拍。",
        ],
        notes: ["拍摄时长按照片间隔累加，转弯时间单列；山区、城市场景按 +30%–50% 预留。"],
      };
    },
  },
  agri: {
    title: "植保作业量与成本",
    brief: "按亩用量、药箱容量、喷幅与作业速度，算单架次覆盖、每小时与每天作业亩数、电池消耗和每亩作业成本。",
    schema: {
      areaMu: { type: "number", label: "总作业面积", unit: "亩", required: true, min: 1, max: 10000000 },
      doseLPerMu: { type: "number", label: "亩用药液量", unit: "L/亩", required: true, min: 0.1, max: 20 },
      tankL: { type: "number", label: "药箱容量", unit: "L", required: true, min: 1, max: 200 },
      swathM: { type: "number", label: "作业喷幅", unit: "m", required: true, min: 1, max: 20 },
      speedMs: { type: "number", label: "作业速度", unit: "m/s", required: false, default: 7, min: 1, max: 20 },
      workHoursDay: { type: "number", label: "每天纯作业时长", unit: "h", required: false, default: 6, min: 0.5, max: 14 },
      fillMin: { type: "number", label: "单次加药换电耗时", unit: "min", required: false, default: 4, min: 0.5, max: 30 },
      sortieMin: { type: "number", label: "单架次作业时长上限", unit: "min", required: false, default: 8, min: 1, max: 60, defaultNote: "农业机单架次普遍 5–10 分钟，以实际机型为准" },
      costPerDay: { type: "number", label: "每天固定成本", unit: "元/天", required: false, min: 0, max: 100000, defaultNote: "人工+车马+电费，按你的实际数字填" },
      pricePerMu: { type: "number", label: "作业单价", unit: "元/亩", required: false, min: 0, max: 1000 },
    },
    run(input) {
      const { areaMu, doseLPerMu, tankL, swathM, speedMs, workHoursDay, fillMin, sortieMin, costPerDay, pricePerMu } = input;
      const muPerSortie = tankL / doseLPerMu;
      const sprayMin = (muPerSortie * MU) / (swathM * speedMs) / 60;
      const cycleMin = Math.min(sprayMin, sortieMin) + fillMin;
      const muPerHour = muPerSortie / (cycleMin / 60);
      const muPerDay = muPerHour * workHoursDay;
      const sorties = ceil(areaMu / muPerSortie);
      const days = ceil(areaMu / muPerDay);
      const rows = [
        ["单架次覆盖", `${fixed(muPerSortie, 1)} 亩`, `${tankL} L ÷ ${doseLPerMu} L/亩`],
        ["单架次喷洒时长", `${fixed(Math.min(sprayMin, sortieMin))} min`, `喷幅 ${swathM} m、速度 ${speedMs} m/s`],
        ["单循环时长", `${fixed(cycleMin)} min`, `含加药换电 ${fillMin} min`],
        ["作业效率", `${fixed(muPerHour, 1)} 亩/小时`, ""],
        ["每天作业量", `${fixed(muPerDay, 0)} 亩`, `每天纯作业 ${workHoursDay} h`],
        ["完成总任务", `${sorties} 架次、约 ${days} 天`, `总面积 ${areaMu} 亩`],
      ];
      if (costPerDay > 0) {
        const costPerMu = costPerDay / muPerDay;
        rows.push(["每亩固定成本", `${fixed(costPerMu, 2)} 元`, `每天成本 ${costPerDay} 元（不含药剂）`]);
        if (pricePerMu > 0) {
          const profitPerDay = (pricePerMu - costPerMu) * muPerDay;
          rows.push(["每天毛利", `${fixed(profitPerDay, 0)} 元`, `单价 ${pricePerMu} 元/亩；毛利不含药剂、折旧与坏账`]);
        }
      }
      return {
        rows,
        verdicts: [
          `约 ${sorties} 架次、${days} 天干完 ${areaMu} 亩。亩用量是效率和效果的第一杠杆：官方场景示例的量级（如水稻除草约 2 升/亩、棉花脱叶剂约 1.5 升/亩）来自厂商页面实测条件，换药、换作物要重测。`,
          "常规农用作业免飞行申请、免运营合格证、免操控员执照，但要操作证书与实名登记（条例第11、16、31条）；单价谈判前先核当地补贴与统防统治口径。",
        ],
        notes: ["效率按循环节奏估算，未计转场、天气空窗与药液配制时间；多机并行按倍数折算但受加药口数量限制。"],
      };
    },
  },
  patrol: {
    title: "巡检覆盖与架次",
    brief: "按线路长度、巡检速度与每点停留时间，算巡检一条线需要的架次与时长，适合电力、河道、管线、道路巡查。",
    schema: {
      routeKm: { type: "number", label: "线路总长", unit: "km", required: true, min: 0.1, max: 10000 },
      cruiseKmh: { type: "number", label: "巡检巡航速度", unit: "km/h", required: true, min: 3, max: 200 },
      points: { type: "number", label: "需停留拍摄点位", unit: "个", required: false, default: 0, min: 0, max: 2000 },
      dwellMin: { type: "number", label: "每点停留时长", unit: "min", required: false, default: 2, min: 0, max: 30 },
      enduranceMin: { type: "number", label: "单架次可用巡检时长", unit: "min", required: true, min: 3, max: 600 },
      returnRatio: { type: "percent", label: "返航与转场折算比例", required: false, default: 0.15, min: 0, max: 0.6, defaultNote: "返航、绕行与转场按纯巡检时长的比例折算" },
    },
    run(input) {
      const { routeKm, cruiseKmh, points, dwellMin, enduranceMin, returnRatio } = input;
      const flyMin = (routeKm / cruiseKmh) * 60;
      const dwellTotal = points * dwellMin;
      const totalMin = (flyMin + dwellTotal) * (1 + returnRatio);
      const sorties = Math.max(1, ceil(totalMin / enduranceMin));
      const perSortieKm = routeKm / sorties;
      return {
        rows: [
          ["纯飞行时长", `${fixed(flyMin)} min`, `${routeKm} km @ ${cruiseKmh} km/h`],
          ["点位停留时长", `${fixed(dwellTotal)} min`, points > 0 ? `${points} 点 × ${dwellMin} min` : "无停留点"],
          ["含返航折算", `${fixed(totalMin)} min`, `+${fixed(returnRatio * 100, 0)}%`],
          ["需要架次", `${sorties} 架次`, `单架次可用 ${enduranceMin} min`],
          ["单架次巡线", `${fixed(perSortieKm, 1)} km`, ""],
        ],
        verdicts: [
          `${routeKm} km 线路约需 ${sorties} 架次，每架次 ${fixed(perSortieKm, 1)} km。起降点选在线路分段处，转场时间比飞行时间更影响日产能。`,
          "巡检多为超视距作业：塔基附近常有管制要素（变电站等公共基础设施上方属管制空域，条例第19条），先核空域再定航线；夜里巡检要开灯光并确认红外负载可用（第32条）。",
        ],
      };
    },
  },
};
