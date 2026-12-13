// 动作库和课表模板。动作按“动作模式”归类，每个动作写清需要什么器械、难度几级。
// 难度：1 新手可以直接学，2 需要一点基础，3 高阶。配动作时在能用到的器械里选难度不超纲里最难的那个。
// 每个动作的要点、常见错误、退阶和进阶见 references/exercise-library.md。

const ex = (id, name, pattern, primary, secondary, needs, lvl, kind, extra = {}) => ({ id, name, pattern, primary, secondary, needs, needsAny: [], lvl, kind, ...extra });

export const EXERCISES = [
  // ---------- 蹲 ----------
  ex("bw-squat", "徒手深蹲", "squat", ["大腿前侧", "臀"], ["核心"], [], 1, "compound", { note: "蹲到大腿至少与地面平行；蹲不到就扶着门框或坐到椅子上再站起" }),
  ex("box-squat-1l", "单腿箱式深蹲", "squat", ["大腿前侧", "臀"], ["核心"], [], 2, "compound", { note: "坐在椅子或床沿上，一条腿向前伸，单腿站起来；起不来时用手轻扶" }),
  ex("band-squat", "弹力带深蹲", "squat", ["大腿前侧", "臀"], ["核心"], ["band"], 1, "compound", { note: "带子踩在脚下、绕过肩后或用双手握住拉紧" }),
  ex("goblet-squat", "高脚杯深蹲", "squat", ["大腿前侧", "臀"], ["核心"], [], 1, "compound", { needsAny: ["dumbbell", "kettlebell"], note: "一只哑铃或壶铃抱在胸前" }),
  ex("leg-press", "腿举", "squat", ["大腿前侧", "臀"], ["小腿"], ["machine"], 1, "compound"),
  ex("barbell-back-squat", "杠铃颈后深蹲", "squat", ["大腿前侧", "臀"], ["大腿后侧", "核心"], ["barbell"], 2, "compound"),
  ex("pistol", "单腿全蹲（手枪蹲）", "squat", ["大腿前侧", "臀"], ["核心"], [], 3, "compound"),

  // ---------- 髋关节铰链 ----------
  ex("glute-bridge", "臀桥", "hinge", ["臀"], ["大腿后侧"], [], 1, "compound"),
  ex("single-leg-glute-bridge", "单腿臀桥", "hinge", ["臀"], ["大腿后侧"], [], 2, "compound"),
  ex("back-extension", "背部伸展（山羊挺身）", "hinge", ["臀", "大腿后侧"], ["背"], ["machine"], 1, "compound"),
  ex("floor-hip-thrust-db", "哑铃地板臀推", "hinge", ["臀"], ["大腿后侧"], ["dumbbell"], 1, "compound"),
  ex("band-hinge", "弹力带硬拉", "hinge", ["臀", "大腿后侧"], ["背"], ["band"], 1, "compound", { note: "带子踩在脚下，双手握住，屈髋后坐再站直，全程腰背挺直" }),
  ex("hip-thrust", "杠铃臀推", "hinge", ["臀"], ["大腿后侧"], ["barbell", "bench"], 2, "compound"),
  ex("kb-swing", "壶铃摆荡", "hinge", ["臀", "大腿后侧"], ["核心"], ["kettlebell"], 2, "compound"),
  ex("db-rdl", "哑铃罗马尼亚硬拉", "hinge", ["大腿后侧", "臀"], ["背", "核心"], ["dumbbell"], 2, "compound"),
  ex("rdl", "杠铃罗马尼亚硬拉", "hinge", ["大腿后侧", "臀"], ["背", "核心"], ["barbell"], 2, "compound"),
  ex("deadlift", "杠铃硬拉", "hinge", ["大腿后侧", "臀", "背"], ["大腿前侧", "核心"], ["barbell"], 3, "compound"),

  // ---------- 单腿 ----------
  ex("step-up", "上下台阶", "lunge", ["大腿前侧", "臀"], ["小腿", "核心"], [], 1, "compound", { note: "用楼梯或一张结实的凳子；用上面的那条腿发力站起，不要靠下面蹬" }),
  ex("split-squat", "分腿蹲", "lunge", ["大腿前侧", "臀"], ["大腿后侧", "核心"], [], 1, "compound"),
  ex("reverse-lunge", "后撤箭步蹲", "lunge", ["大腿前侧", "臀"], ["核心"], [], 1, "compound"),
  ex("db-lunge", "哑铃箭步蹲", "lunge", ["大腿前侧", "臀"], ["核心"], ["dumbbell"], 1, "compound"),
  ex("bulgarian-bw", "保加利亚分腿蹲（自重）", "lunge", ["大腿前侧", "臀"], ["大腿后侧", "核心"], [], 2, "compound", { note: "后脚背搭在椅子或床沿上" }),
  ex("db-bulgarian", "哑铃保加利亚分腿蹲", "lunge", ["大腿前侧", "臀"], ["大腿后侧", "核心"], ["dumbbell"], 2, "compound"),

  // ---------- 水平推 ----------
  ex("incline-pushup", "上斜俯卧撑（手撑桌沿或床沿）", "hpush", ["胸"], ["肩", "肱三头肌", "核心"], [], 1, "compound"),
  ex("pushup", "俯卧撑", "hpush", ["胸"], ["肩", "肱三头肌", "核心"], [], 1, "compound"),
  ex("decline-pushup", "下斜俯卧撑（脚垫高）", "hpush", ["胸"], ["肩", "肱三头肌", "核心"], [], 2, "compound"),
  ex("band-chest-press", "弹力带推胸", "hpush", ["胸"], ["肩", "肱三头肌"], ["band"], 1, "compound", { note: "带子从背后绕过，两手握住往前推" }),
  ex("db-floor-press", "哑铃地板卧推", "hpush", ["胸"], ["肩", "肱三头肌"], ["dumbbell"], 1, "compound"),
  ex("machine-chest-press", "坐姿推胸", "hpush", ["胸"], ["肩", "肱三头肌"], ["machine"], 1, "compound"),
  ex("db-bench-press", "哑铃卧推", "hpush", ["胸"], ["肩", "肱三头肌"], ["dumbbell", "bench"], 1, "compound"),
  ex("bench-press", "杠铃卧推", "hpush", ["胸"], ["肩", "肱三头肌"], ["barbell", "bench"], 2, "compound"),

  // ---------- 斜上推 ----------
  ex("band-incline-press", "弹力带斜上推", "ipush", ["胸"], ["肩"], ["band"], 1, "compound"),
  ex("incline-db-press", "上斜哑铃卧推", "ipush", ["胸"], ["肩", "肱三头肌"], ["dumbbell", "bench"], 1, "compound"),
  ex("incline-bb-press", "上斜杠铃卧推", "ipush", ["胸"], ["肩", "肱三头肌"], ["barbell", "bench"], 2, "compound"),

  // ---------- 垂直推 ----------
  ex("pike-pushup", "派克俯卧撑", "vpush", ["肩"], ["肱三头肌", "核心"], [], 1, "compound", { note: "臀部抬高、身体折成倒 V，头顶朝地面方向下去" }),
  ex("band-ohp", "弹力带肩推", "vpush", ["肩"], ["肱三头肌"], ["band"], 1, "compound"),
  ex("db-ohp", "哑铃肩推", "vpush", ["肩"], ["肱三头肌"], ["dumbbell"], 1, "compound"),
  ex("machine-ohp", "器械肩推", "vpush", ["肩"], ["肱三头肌"], ["machine"], 1, "compound"),
  ex("barbell-ohp", "杠铃站姿肩推", "vpush", ["肩"], ["肱三头肌", "核心"], ["barbell"], 2, "compound"),
  ex("handstand-pushup", "靠墙倒立撑", "vpush", ["肩"], ["肱三头肌", "核心"], [], 3, "compound"),

  // ---------- 水平拉 ----------
  ex("towel-row", "毛巾划船", "hpull", ["背", "肱二头肌"], ["核心"], [], 1, "compound", { note: "坐在地上，毛巾绕过脚掌，两手抓住往后拉到腹部；腰背挺直" }),
  ex("band-row", "弹力带划船", "hpull", ["背"], ["肱二头肌"], ["band"], 1, "compound", { note: "带子绕过脚掌或固定在门把上" }),
  ex("machine-row", "坐姿划船（器械）", "hpull", ["背"], ["肱二头肌"], ["machine"], 1, "compound"),
  ex("db-row", "单臂哑铃划船", "hpull", ["背"], ["肱二头肌"], ["dumbbell"], 1, "compound"),
  ex("cable-row", "坐姿绳索划船", "hpull", ["背"], ["肱二头肌"], ["cable"], 1, "compound"),
  ex("table-row", "桌下反向划船", "hpull", ["背"], ["肱二头肌", "核心"], [], 2, "compound", { note: "需要一张结实的桌子：躺到桌下，手抓桌沿把身体拉起来。先压一压确认桌子不会翻" }),
  ex("barbell-row", "杠铃划船", "hpull", ["背"], ["肱二头肌", "核心"], ["barbell"], 2, "compound"),

  // ---------- 垂直拉 ----------
  ex("towel-lat-press", "毛巾直臂下压", "vpull", ["背"], [], [], 1, "compound", { note: "站直，一脚踩住毛巾中间，两手握住两端，肘伸直把毛巾往下压到底，停 2 秒" }),
  ex("band-pulldown", "弹力带高位下拉", "vpull", ["背"], ["肱二头肌"], ["band"], 1, "compound", { note: "带子固定在门框上方或绕过门顶" }),
  ex("negative-pullup", "离心引体（只做下放）", "vpull", ["背"], ["肱二头肌", "核心"], ["pullup"], 1, "compound", { note: "踩凳子让下巴过杠，用 3~5 秒慢慢下放" }),
  ex("lat-pulldown", "高位下拉", "vpull", ["背"], ["肱二头肌"], ["cable"], 1, "compound"),
  ex("pullup", "引体向上", "vpull", ["背"], ["肱二头肌", "核心"], ["pullup"], 2, "compound"),

  // ---------- 腿的隔离动作 ----------
  ex("wall-sit", "靠墙静蹲", "quad", ["大腿前侧"], [], [], 1, "hold"),
  ex("band-leg-ext", "弹力带腿屈伸", "quad", ["大腿前侧"], [], ["band"], 1, "isolation"),
  ex("leg-extension", "腿屈伸", "quad", ["大腿前侧"], [], ["machine"], 1, "isolation"),
  ex("band-leg-curl", "弹力带腿弯举", "ham", ["大腿后侧"], ["小腿"], ["band"], 1, "isolation"),
  ex("leg-curl", "腿弯举（器械）", "ham", ["大腿后侧"], ["小腿"], ["machine"], 1, "isolation"),
  ex("db-leg-curl", "哑铃腿弯举（双脚夹哑铃）", "ham", ["大腿后侧"], ["小腿"], ["dumbbell"], 2, "isolation"),
  ex("slider-curl", "滑垫腿弯举（毛巾加光滑地面）", "ham", ["大腿后侧"], ["臀", "背"], [], 2, "compound", { note: "仰卧，脚跟垫毛巾，臀部抬起，用毛巾把脚跟拉近再推远" }),
  ex("nordic-curl", "北欧腘绳肌弯举（离心）", "ham", ["大腿后侧"], ["臀", "背"], [], 3, "compound", { note: "需要有人压住脚踝或把脚勾在重物下面" }),
  ex("calf-raise", "自重提踵", "calf", ["小腿"], [], [], 1, "isolation"),
  ex("db-calf-raise", "哑铃提踵", "calf", ["小腿"], [], ["dumbbell"], 1, "isolation"),
  ex("machine-calf", "器械提踵", "calf", ["小腿"], [], ["machine"], 1, "isolation"),

  // ---------- 核心 ----------
  ex("dead-bug", "死虫式", "core", ["核心"], [], [], 1, "core"),
  ex("crunch", "卷腹", "core", ["核心"], [], [], 1, "core"),
  ex("plank", "平板支撑", "core", ["核心"], ["肩"], [], 1, "hold"),
  ex("cable-crunch", "绳索卷腹", "core", ["核心"], [], ["cable"], 1, "core"),
  ex("hanging-knee-raise", "悬垂举腿", "core", ["核心"], [], ["pullup"], 2, "core"),
  ex("bird-dog", "鸟狗式", "core-rot", ["核心"], ["背", "臀"], [], 1, "core"),
  ex("pallof-band", "弹力带 Pallof 推", "core-rot", ["核心"], [], ["band"], 1, "core", { note: "带子固定在胸口高度，侧站，双手把带子推直，身体不要被带子带得转过去" }),
  ex("pallof-db", "Pallof 推（哑铃，等长）", "core-rot", ["核心"], [], ["dumbbell"], 1, "core"),
  ex("pallof-cable", "绳索 Pallof 推", "core-rot", ["核心"], [], ["cable"], 1, "core"),
  ex("side-plank", "侧平板", "core-side", ["核心"], ["肩"], [], 1, "hold"),
  ex("bear-crawl", "熊爬", "core-carry", ["核心", "肩"], ["大腿前侧"], [], 2, "core"),
  ex("suitcase-db", "单侧农夫行走（哑铃）", "core-carry", ["核心"], ["肩"], ["dumbbell"], 1, "core"),
  ex("suitcase-kb", "单侧农夫行走（壶铃）", "core-carry", ["核心"], ["肩"], ["kettlebell"], 1, "core"),

  // ---------- 手臂和肩的隔离动作 ----------
  ex("towel-curl-iso", "毛巾弯举（等长）", "biceps", ["肱二头肌"], [], [], 1, "isolation", { note: "一脚踩住毛巾，两手握住往上拉，肱二头肌用力到八成，停 5 秒算 1 次" }),
  ex("db-curl", "哑铃弯举", "biceps", ["肱二头肌"], [], ["dumbbell"], 1, "isolation"),
  ex("barbell-curl", "杠铃弯举", "biceps", ["肱二头肌"], [], ["barbell"], 1, "isolation"),
  ex("close-grip-pushup", "窄距俯卧撑", "triceps", ["肱三头肌", "胸"], ["肩"], [], 2, "compound"),
  ex("bench-dip", "凳上臂屈伸", "triceps", ["肱三头肌"], ["肩"], [], 1, "isolation", { note: "肩不舒服就换成窄距俯卧撑或弹力带下压" }),
  ex("band-triceps", "弹力带下压", "triceps", ["肱三头肌"], [], ["band"], 1, "isolation"),
  ex("cable-triceps", "绳索下压", "triceps", ["肱三头肌"], [], ["cable"], 1, "isolation"),
  ex("band-lateral-raise", "弹力带侧平举", "side-delt", ["肩"], [], ["band"], 1, "isolation"),
  ex("db-lateral-raise", "哑铃侧平举", "side-delt", ["肩"], [], ["dumbbell"], 1, "isolation"),
  ex("band-face-pull", "弹力带面拉", "face-pull", ["肩", "背"], [], ["band"], 1, "isolation"),
  ex("cable-face-pull", "绳索面拉", "face-pull", ["肩", "背"], [], ["cable"], 1, "isolation"),
];

export const EX_BY_ID = Object.fromEntries(EXERCISES.map((e) => [e.id, e]));

/** 每个动作模式的候选，按难度从易到难。配动作时取“器械够用、难度不超纲”里最难的，其余的当替换动作。 */
export const CANDIDATES = {
  squat: ["bw-squat", "band-squat", "box-squat-1l", "goblet-squat", "leg-press", "pistol", "barbell-back-squat"],
  hinge: ["glute-bridge", "single-leg-glute-bridge", "back-extension", "floor-hip-thrust-db", "band-hinge", "hip-thrust", "kb-swing", "db-rdl", "rdl", "deadlift"],
  lunge: ["step-up", "split-squat", "reverse-lunge", "db-lunge", "bulgarian-bw", "db-bulgarian"],
  hpush: ["incline-pushup", "pushup", "band-chest-press", "decline-pushup", "db-floor-press", "machine-chest-press", "db-bench-press", "bench-press"],
  ipush: ["band-incline-press", "incline-db-press", "incline-bb-press"],
  vpush: ["pike-pushup", "band-ohp", "db-ohp", "machine-ohp", "handstand-pushup", "barbell-ohp"],
  hpull: ["towel-row", "table-row", "band-row", "machine-row", "db-row", "cable-row", "barbell-row"],
  vpull: ["towel-lat-press", "band-pulldown", "negative-pullup", "lat-pulldown", "pullup"],
  quad: ["wall-sit", "band-leg-ext", "leg-extension"],
  ham: ["band-leg-curl", "slider-curl", "db-leg-curl", "leg-curl"],
  calf: ["calf-raise", "db-calf-raise", "machine-calf"],
  core: ["dead-bug", "crunch", "plank", "cable-crunch", "hanging-knee-raise"],
  "core-rot": ["bird-dog", "pallof-db", "pallof-band", "pallof-cable"],
  "core-carry": ["suitcase-db", "suitcase-kb", "bear-crawl"],
  "core-side": ["side-plank"],
  biceps: ["towel-curl-iso", "db-curl", "barbell-curl"],
  triceps: ["bench-dip", "close-grip-pushup", "band-triceps", "cable-triceps"],
  "side-delt": ["band-lateral-raise", "db-lateral-raise"],
  "face-pull": ["band-face-pull", "cable-face-pull"],
};

/** 某个动作模式在现有器械下一个动作都配不出来时，退到这个模式。 */
export const FALLBACK = { ipush: "hpush" };

/** 课表模板。role：main 主项，assist 辅项，accessory 点缀（时间不够时先去掉），core 核心。
 *  only：只在列表里的目标下才排这个动作（比如增肌、练力量时给全身课多加一推一拉）。 */
export const TEMPLATES = {
  "full-A": { name: "全身 A", slots: [
    { p: "squat", role: "main" }, { p: "hinge", role: "main" }, { p: "hpush", role: "main" }, { p: "hpull", role: "main" },
    { p: "vpush", role: "assist" }, { p: "lunge", role: "assist", only: ["muscle", "strength"] }, { p: "core", role: "core" },
  ] },
  "full-B": { name: "全身 B", slots: [
    { p: "hinge", role: "main" }, { p: "lunge", role: "main" }, { p: "ipush", role: "main" }, { p: "vpull", role: "main" },
    { p: "hpull", role: "assist" }, { p: "ham", role: "assist", only: ["muscle", "strength"] }, { p: "core-rot", role: "core" },
  ] },
  "full-C": { name: "全身 C", slots: [
    { p: "squat", role: "main" }, { p: "hinge", role: "main" }, { p: "hpush", role: "main" }, { p: "hpull", role: "main" },
    { p: "vpush", role: "assist" }, { p: "vpull", role: "assist" }, { p: "calf", role: "assist" }, { p: "core", role: "core" },
  ] },
  "upper-A": { name: "上肢 A", slots: [
    { p: "hpush", role: "main" }, { p: "vpull", role: "main" }, { p: "ipush", role: "assist" }, { p: "hpull", role: "assist" },
    { p: "triceps", role: "accessory" }, { p: "biceps", role: "accessory" }, { p: "core", role: "core" },
  ] },
  "lower-A": { name: "下肢 A", slots: [
    { p: "squat", role: "main" }, { p: "hinge", role: "main" }, { p: "lunge", role: "assist" }, { p: "calf", role: "assist" },
    { p: "ham", role: "assist" }, { p: "squat", role: "assist", only: ["muscle", "strength"] }, { p: "core-rot", role: "core" },
  ] },
  "upper-B": { name: "上肢 B", slots: [
    { p: "ipush", role: "main" }, { p: "hpull", role: "main" }, { p: "hpush", role: "assist" }, { p: "vpull", role: "assist" },
    { p: "side-delt", role: "accessory" }, { p: "face-pull", role: "accessory" }, { p: "core", role: "core" },
  ] },
  "lower-B": { name: "下肢 B", slots: [
    { p: "hinge", role: "main" }, { p: "lunge", role: "main" }, { p: "squat", role: "assist" }, { p: "ham", role: "assist" },
    { p: "calf", role: "assist" }, { p: "core-side", role: "core" },
  ] },
  "push-A": { name: "推 A", slots: [
    { p: "hpush", role: "main" }, { p: "vpush", role: "main" }, { p: "ipush", role: "assist" }, { p: "triceps", role: "accessory" },
    { p: "side-delt", role: "accessory" }, { p: "core", role: "core" },
  ] },
  "pull-A": { name: "拉 A", slots: [
    { p: "vpull", role: "main" }, { p: "hpull", role: "main" }, { p: "face-pull", role: "assist" }, { p: "biceps", role: "accessory" },
    { p: "core-rot", role: "core" },
  ] },
  "legs-A": { name: "腿 A", slots: [
    { p: "squat", role: "main" }, { p: "hinge", role: "main" }, { p: "lunge", role: "assist" }, { p: "calf", role: "assist" },
    { p: "ham", role: "assist" }, { p: "core", role: "core" },
  ] },
  "push-B": { name: "推 B", slots: [
    { p: "ipush", role: "main" }, { p: "vpush", role: "assist" }, { p: "hpush", role: "assist" }, { p: "side-delt", role: "accessory" },
    { p: "triceps", role: "accessory" }, { p: "core", role: "core" },
  ] },
  "pull-B": { name: "拉 B", slots: [
    { p: "hpull", role: "main" }, { p: "vpush", role: "assist" }, { p: "face-pull", role: "assist" }, { p: "biceps", role: "accessory" },
    { p: "core-carry", role: "core" },
  ] },
  "legs-B": { name: "腿 B", slots: [
    { p: "hinge", role: "main" }, { p: "lunge", role: "main" }, { p: "ham", role: "assist" }, { p: "quad", role: "assist" },
    { p: "calf", role: "assist" }, { p: "core-side", role: "core" },
  ] },
};

/** 每周练几次对应哪几节课。减脂、维持，以及新手，以全身课 A、B 为主（每个肌群一周练到两三次）；
 *  有基础的增肌和练力量，三次用全身 A、B、C，四次以上改用分化。 */
export function scheduleCodes(goal, level, days) {
  const noviceOrGeneral = level === "novice" || goal === "fatloss" || goal === "maintain";
  if (days <= 1) return ["full-A"];
  if (days === 2) return ["full-A", "full-B"];
  if (days === 3) return noviceOrGeneral ? ["full-A", "full-B", "full-A"] : ["full-A", "full-B", "full-C"];
  if (days === 4) return ["upper-A", "lower-A", "upper-B", "lower-B"];
  if (days === 5) return ["push-A", "pull-A", "legs-A", "upper-A", "lower-A"];
  return ["push-A", "pull-A", "legs-A", "push-B", "pull-B", "legs-B"];
}

/** 每周几次的课排在周几（周一开始算）。 */
export const WEEKDAYS = {
  1: [1],
  2: [1, 4],
  3: [1, 3, 5],
  4: [1, 2, 4, 5],
  5: [1, 2, 3, 5, 6],
  6: [1, 2, 3, 4, 5, 6],
};

/** 各个目标、各个水平下，每个肌群每周的组数参考区间。这是教练圈的经验口径，
 *  方向来自 Schoenfeld 等 2017 年的量效关系综述（周组数越多肌肉增长越多），不是哪份文件的推荐值。 */
export const VOLUME_BANDS = {
  muscle: { novice: [8, 14], intermediate: [12, 20], advanced: [16, 24] },
  strength: { novice: [8, 14], intermediate: [10, 18], advanced: [12, 20] },
  fatloss: { novice: [4, 12], intermediate: [6, 12], advanced: [8, 14] },
  maintain: { novice: [4, 10], intermediate: [6, 12], advanced: [8, 14] },
};
