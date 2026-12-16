// 法规合规计算：分类定级（条例第 62 条）、飞行合规检查（第 8-43 条）、飞行申请时间线（第 26/29/30 条）。
// 全部规则按 2026-12-14 从国家法律法规数据库下载的《无人驾驶航空器飞行管理暂行条例》原文录入；
// 引用时条号跟着规则走，条文原文以数据库为准（出处见数据文件 sources.json 的 flk-uav-regulation 条目）。

const CN = "《无人驾驶航空器飞行管理暂行条例》";

/** 条例第 62 条的分类边界 */
export const CLASS_RULES = {
  微型: { 空机重量: "<0.25", 最大平飞速度: "≤40 km/h", 最大飞行真高: "≤50 m" },
  轻型: { 空机重量: "≤4 kg", 最大起飞重量: "≤7 kg", 最大平飞速度: "≤100 km/h" },
  小型: { 空机重量: "≤15 kg", 最大起飞重量: "≤25 kg" },
  中型: { 最大起飞重量: "≤150 kg" },
  大型: { 最大起飞重量: ">150 kg" },
};

/** 判定空机重量、起飞重量、速度、真高落在哪一类。微型必须证实（速度/真高缺任一即从严排除），轻型及以上按重量口径判。 */
export function classifyOf({ emptyKg, mtowKg, speedKmh, maxHeightM }) {
  const steps = [];
  const miss = [];
  if (!Number.isFinite(emptyKg)) miss.push("空机重量");
  if (!Number.isFinite(mtowKg)) miss.push("最大起飞重量");
  const speedOk = (cap, strict) => (Number.isFinite(speedKmh) ? speedKmh <= cap : !strict);
  const micro = emptyKg < 0.25 && speedOk(40, true) && Number.isFinite(maxHeightM) && maxHeightM <= 50;
  steps.push(`微型（空机<0.25 kg 且 ≤40 km/h 且 真高≤50 m）：${micro ? "命中" : "不符合"}`);
  const light = !micro && emptyKg <= 4 && mtowKg <= 7 && speedOk(100, false);
  steps.push(`轻型（空机≤4 kg 且 MTOW≤7 kg 且 ≤100 km/h，非微型）：${micro ? "跳过（已命中微型）" : light ? "命中" : "不符合"}`);
  const small = !light && emptyKg <= 15 && mtowKg <= 25;
  steps.push(`小型（空机≤15 kg 且 MTOW≤25 kg，非微轻）：${micro || light ? "跳过（已命中更轻分类）" : small ? "命中" : "不符合"}`);
  const medium = !small && mtowKg <= 150;
  steps.push(`中型（MTOW≤150 kg，非微轻小）：${micro || light || small ? "跳过（已命中更轻分类）" : medium ? "命中" : "不符合"}`);
  const large = !medium;
  const className = micro ? "微型" : light ? "轻型" : small ? "小型" : medium ? "中型" : "大型";
  if (miss.length) steps.push(`未提供${miss.join("、")}：无法判定，补全后重算`);
  else if (!Number.isFinite(speedKmh) || !Number.isFinite(maxHeightM)) steps.push("速度或真高未提供：微型从严排除（微型必须证实三项条件），轻型及以上按重量口径判定；补全后可再确认");
  return { className, large, steps };
}

const duty = (rows, area, requirement, basis, note = "") => rows.push([area, requirement, basis, note]);

/** 飞行合规检查的主体。输入齐了返回 { rows, verdicts, notes }；参数问题由 schema 校验层处理。 */
export function flightCheck(input) {
  const { className, who, zone, purpose, heightM, night, agriRoutine, relay, hazmat, crowd, movingVehicle, swarm, surveying, bvr } = input;
  const rows = [];
  const verdicts = [];
  // 第11条豁免口径是「最大起飞重量不超过150千克」的农用机：第62条分类里中型（≤150 kg）和小型都在豁免范围，只有大型不豁免。
  const agriExempt = Boolean(agriRoutine) && className !== "大型";
  const controlled = zone === "管制空域" || (Number.isFinite(heightM) && heightM > 120) || className === "中型" || className === "大型";
  const exemptionScenarios = [
    [relay, "中继飞行（通过通信基站或互联网）"],
    [hazmat, "运载危险品或投放物品（常规农用作业除外）"],
    [crowd, "飞越集会人群上空"],
    [movingVehicle, "在移动的交通工具上操控"],
    [swarm, "分布式操作或集群飞行"],
  ].filter(([flag, name]) => flag);
  const needApplication = controlled || exemptionScenarios.length > 0;

  duty(rows, "登记标识", "所有者实名登记（所有民用无人驾驶航空器，无重量豁免）；涉及境外飞行还要国籍登记", `${CN}第10条`, "在 UOM 平台办理；改装后性能参数变化要及时在平台更新（第14条）");
  if (className !== "微型") duty(rows, "登记标识", "确保能向监管平台报送识别信息；微型、轻型、小型飞行中应广播式自动发送识别信息", `${CN}第24条`, "");
  if (className === "微型" || className === "轻型" || className === "小型") duty(rows, "适航标准", "无需适航许可，但产品要符合强制性国家标准（GB 42590-2023 等）和产品质量法规", `${CN}第8条`, "改装要符合强标，空域保持能力、被监视能力、速度或高度等出厂参数变了要在平台更新");
  if (className === "中型" || className === "大型") duty(rows, "适航标准", "设计、生产、进口、飞行和维修须取得适航许可；重大设计更改后重新申请", `${CN}第8条、第14条`, "");
  if (who === "单位" && className !== "微型") {
    if (agriExempt) duty(rows, "运营资质", "常规农用作业（MTOW≤150 kg，在农林牧渔区域上方适飞空域作业）无需运营合格证", `${CN}第11条`, "同时无需通航经营许可证和运行合格证");
    else duty(rows, "运营资质", "单位使用除微型外无人机从事飞行活动须取得民用无人驾驶航空器运营合格证", `${CN}第11条`, "经营性活动的单位还应当是营利法人");
  }
  if (who === "个人" && purpose === "经营") duty(rows, "运营资质", "经营性飞行活动涉及运营合格证要求，按运营人身份向民用航空管理部门申请", `${CN}第11条`, "个人从事经营性飞行前先确认运营人资质路径");
  if (["小型", "中型", "大型"].includes(className)) {
    duty(rows, "操控资质", "操控员须取得操控员执照：完全民事行为能力、培训考核合格、无相关疾病与吸毒史、近5年无特定故意犯罪刑罚记录", `${CN}第16条`, "无照操控罚 5000 元至 5 万元，情节严重 1 万至 10 万元；超执照范围操控罚 2000 元至 2 万元并暂扣执照 6 至 12 个月（第50条）");
  } else if (agriRoutine) {
    duty(rows, "操控资质", "常规农用作业无需执照，但须由生产者按民航、农业农村部门规定培训考核合格，取得操作证书", `${CN}第16条`, "无操作证书作业由农业农村部门责令停止，罚 1000 元至 1 万元（第50条）");
  } else {
    duty(rows, "操控资质", "微型、轻型无需操控员执照，但要熟练掌握操作方法、了解风险警示和管理制度", `${CN}第17条`, "无/限民事行为能力人只能操控微型（或轻型），且须完全民事行为能力人现场指导；轻型在管制空域飞行还须培训合格");
  }
  if (purpose === "经营" || ["小型", "中型", "大型"].includes(className)) {
    duty(rows, "保险", "依法投保责任保险", `${CN}第12条`, "未投保罚 2000 元至 2 万元，情节严重责令停业整顿直至吊销运营合格证（第48条）");
  }
  if (needApplication) {
    duty(rows, "空域申请", "向空中交通管理机构提出飞行活动申请：拟飞行前1日12时前提交，管理机构飞行前1日21时前答复；起飞前1小时报告并经确认后方可起飞", `${CN}第26条、第30条`, "紧急任务（反恐维稳、抢险救灾、医疗救护等）起飞前30分钟申请、起飞前10分钟前批复；特别紧急可随时申请（第29条）");
    duty(rows, "申请内容", "申请含单位/人员资质、机型与登记信息、任务性质、起降场地、航线高度速度、链路频率、监视能力、应急处置程序等", `${CN}第27条`, "");
    duty(rows, "空域依据", zone === "管制空域" ? "在管制空域内飞行，未经批准不得实施" : "计划高度超过真高 120 米即进入管制空域（或属中型/大型须批准的融合飞行），按批准后实施", `${CN}第19条、第22条`, "中型≤300米、小型≤300米、轻型在适飞空域上方≤300米的融合飞行也须经批准（第22条）");
  } else {
    duty(rows, "空域申请", "微型、轻型、小型在适飞空域内飞行无需提出飞行活动申请", `${CN}第31条`, "适飞空域=管制空域以外空域（第19条）；具体范围以设区的市级以上人民政府公布和航行情报为准");
    if (agriRoutine) duty(rows, "空域申请", "常规农用作业飞行无需申请", `${CN}第31条`, "");
  }
  for (const [, name] of exemptionScenarios) duty(rows, "免申请除外", `虽在适飞空域，但「${name}」仍须按第26条提出飞行活动申请`, `${CN}第31条`, "");
  if (className === "微型") duty(rows, "行为规范", "微型全程保持视距内飞行", `${CN}第32条`, "");
  if (bvr) duty(rows, "行为规范", "超视距飞行要掌握空域内其他航空器动态并采取避撞措施", `${CN}第32条`, "");
  if (night) duty(rows, "行为规范", "夜间或低能见度飞行开启灯光系统并确保良好", `${CN}第32条`, "");
  duty(rows, "行为规范", "随身携带证照备查；飞前检查并更新电子围栏；实时掌握动态，服从空管指挥，飞行结束及时报告；保持安全间隔；饮酒、服用麻醉剂后不得操控", `${CN}第32条`, "违反行为规范罚 1 万元以下，拒不改正 1 万至 5 万元并暂扣证照 1 至 3 个月（第51条）");
  duty(rows, "避让规则", "避让有人驾驶航空器、无动力航空器及地面水上交通；单架避让集群；微型避让其他无人机", `${CN}第33条`, "");
  duty(rows, "禁止行为", "不得违法拍摄军事涉密场所、扰乱单位与公共场所秩序、妨碍执行职务、投放违法物品、危及公私财产与人身安全、非法采集信息、泄露国家秘密或违规向境外提供数据", `${CN}第34条`, "");
  if (surveying) duty(rows, "测绘", "从事测绘活动须先取得测绘资质证书；外国无人机或外国人员操控的不得在境内测绘、电波参数测试", `${CN}第35条`, "违规测绘罚 10 万至 50 万元，情节严重 50 万至 100 万元并可限期出境（第53条）");
  duty(rows, "其他", "不非法拥有、使用无人驾驶航空器反制设备（军队、警察及授权单位在监督下从严使用）", `${CN}第43条`, "非法拥有使用没收并罚 5 万元以下，情节严重 5 万至 20 万元（第52条）");
  if (!Number.isFinite(heightM) && zone !== "管制空域") verdicts.push("未提供计划高度：真高 120 米是适飞与管制的分界线，确定高度后用 classify 或本命令重算。");
  verdicts.push(`按输入判定：${className}${agriRoutine ? "（按常规农用作业口径）" : ""}、${who === "单位" ? "单位" : "个人"}、${zone}；${needApplication ? "需要飞行活动申请，注意时限（用 deadline 子命令算具体时刻）" : "在适飞空域免申请，但登记、识别广播、行为规范等义务仍然全部适用"}。`);
  verdicts.push("本结果是条例原文的规则整理，不等于监管机关的批准；管制空域的具体范围、临时管制和当地细则，以设区的市级以上人民政府公布与航行情报为准（第19条、第20条）。");
  return { rows, verdicts, notes: [`规则依据：${CN}（2024-01-01 施行，已对国家法律法规数据库原文核对，核验日期 2026-12-14）。`] };
}

const pad = (n) => String(n).padStart(2, "0");
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const parseTakeoff = (s) => {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(String(s).trim());
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
};
const shiftDay12 = (takeoff) => new Date(takeoff.getFullYear(), takeoff.getMonth(), takeoff.getDate() - 1, 12, 0);
const shiftDay21 = (takeoff) => new Date(takeoff.getFullYear(), takeoff.getMonth(), takeoff.getDate() - 1, 21, 0);
const beforeBy = (takeoff, minutes) => new Date(takeoff.getTime() - minutes * 60000);
const nowLabel = (d) => {
  const diff = Math.round((d.getTime() - Date.now()) / 60000);
  if (!Number.isFinite(diff)) return "";
  if (diff < 0) return `已过 ${Math.abs(diff)} 分钟——这条时限已经错过`;
  if (diff >= 60) return `距今 ${Math.floor(diff / 60)} 小时 ${diff % 60} 分钟`;
  return `距今 ${diff} 分钟`;
};

/** 飞行申请时间线：常规（前1日12时申请/21时批复/起飞前1小时确认）与紧急（30分/10分）两条口径 */
export function timelineOf({ takeoff, mode }) {
  const t = parseTakeoff(takeoff);
  if (!t) return null;
  const rows = [];
  const verdicts = [];
  const weekday = "日一二三四五六"[t.getDay()];
  if (mode === "紧急") {
    const applyAt = beforeBy(t, 30);
    const replyAt = beforeBy(t, 10);
    rows.push(["提出飞行活动申请", fmt(applyAt), "计划起飞30分钟前", nowLabel(applyAt)]);
    rows.push(["管理机构批复", fmt(replyAt), "起飞10分钟前作出决定", nowLabel(replyAt)]);
    verdicts.push("紧急任务口径适用于反恐维稳、抢险救灾、医疗救护等任务（第29条）；执行特别紧急任务的，使用单位可以随时提出申请。");
  } else {
    const applyAt = shiftDay12(t);
    const replyAt = shiftDay21(t);
    const confirmAt = beforeBy(t, 60);
    rows.push(["提出飞行活动申请", fmt(applyAt), "拟飞行前1日12时前", nowLabel(applyAt)]);
    rows.push(["预计收到批准/不批准决定", fmt(replyAt), "飞行前1日21时前作出", nowLabel(replyAt)]);
    rows.push(["报告预计起飞时刻并经确认", fmt(confirmAt), "计划起飞1小时前，确认后方可起飞", nowLabel(confirmAt)]);
    verdicts.push(`计划起飞 ${fmt(t)}（周${weekday}）。固定空域常态飞行可走长期飞行活动申请，批准后每次飞行前1日12时前报备案即可（第26条）。`);
    verdicts.push("时限按条例条文口径计算，不因周末节假日顺延；节假日前后要防临时管制（第20条：重大活动提前24小时公告）。");
  }
  verdicts.push("起飞前的确认是独立步骤：拿到批准不等于可以直接起飞，仍须在计划起飞1小时前报告并经确认（第30条）。");
  return { rows, verdicts, notes: ["口径：《无人驾驶航空器飞行管理暂行条例》第26、29、30条（已核原文）。"] };
}
