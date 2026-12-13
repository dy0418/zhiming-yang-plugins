// 智能与数据层的四个估算：端到端时延与动作分块、训练算力、遥操作数据量与采集排期、仿真吞吐。
// 时延是按各段耗时相加的预算；算力、数据量、吞吐都是数量级估算，用来说明方案可行性和资源需求。
import { fixed, int, money, pct } from "./cli.mjs";

export const brainCalcs = {
  latency: {
    title: "端到端时延与动作分块估算",
    brief: "把视觉-语言-动作模型一次推理的各段耗时加起来，和动作分块能覆盖的时间比较，判断机器人会不会断流、指令会滞后多少。",
    schema: {
      senseMs: { type: "number", label: "相机曝光与读出", unit: "ms", min: 0, default: 33 },
      preprocessMs: { type: "number", label: "图像预处理与编码", unit: "ms", min: 0, default: 10 },
      uplinkMs: { type: "number", label: "上传到计算单元", unit: "ms", min: 0, default: 0 },
      prefillTokens: { type: "number", label: "预填充 token 数（视觉加语言提示）", unit: "个", min: 0 },
      prefillTps: { type: "number", label: "预填充速度", unit: "token/s", min: 1 },
      prefillMs: { type: "number", label: "预填充耗时（直接给出时不填上面两项）", unit: "ms", min: 0, default: 0 },
      actionTokens: { type: "number", label: "每次推理输出的动作 token 数", unit: "个", required: true, min: 1 },
      decodeTps: { type: "number", label: "解码速度", unit: "token/s", required: true, min: 0.1 },
      postMs: { type: "number", label: "动作解码与下发", unit: "ms", min: 0, default: 5 },
      actionsPerChunk: { type: "number", label: "一次推理对应的动作步数", unit: "步", required: true, min: 1 },
      actionHz: { type: "number", label: "动作步频", unit: "Hz", required: true, min: 0.1 },
      targetSpeed: { type: "number", label: "任务里物体或机器人的相对速度", unit: "m/s", min: 0, default: 0 },
    },
    run(i) {
      let prefill = i.prefillMs;
      let prefillNote = "取输入值";
      if (!prefill && i.prefillTokens && i.prefillTps) {
        prefill = (i.prefillTokens / i.prefillTps) * 1000;
        prefillNote = `${int(i.prefillTokens)} token ÷ ${int(i.prefillTps)} token/s`;
      } else if (!prefill && i.prefillTokens && !i.prefillTps) {
        return { rows: [], verdicts: ["填了预填充 token 数就要填预填充速度，或者直接填预填充耗时。"], notes: [], json: {} };
      }
      const decode = (i.actionTokens / i.decodeTps) * 1000;
      const inference = prefill + decode + i.postMs;
      const latency = i.senseMs + i.preprocessMs + i.uplinkMs + inference;
      const stepMs = 1000 / i.actionHz;
      const horizon = i.actionsPerChunk * stepMs;
      const stall = Math.max(0, inference - horizon);
      const maxAge = latency + horizon - stepMs;
      const maxError = i.targetSpeed * (maxAge / 1000);
      const duty = horizon / Math.max(horizon, inference);
      const rows = [
        ["预填充耗时", `${fixed(prefill, 1)} ms`, prefillNote],
        ["解码耗时", `${fixed(decode, 1)} ms`, `${int(i.actionTokens)} token ÷ ${fixed(i.decodeTps, 1)} token/s`],
        ["一次推理耗时", `${fixed(inference, 1)} ms`, `预填充 + 解码 + 下发 ${fixed(i.postMs, 1)} ms`],
        ["端到端时延", `${fixed(latency, 1)} ms`, `从曝光到第一条动作下发：${fixed(i.senseMs, 1)} + ${fixed(i.preprocessMs, 1)} + ${fixed(i.uplinkMs, 1)} + ${fixed(inference, 1)}`],
        ["动作分块覆盖时长", `${fixed(horizon, 1)} ms`, `${fixed(i.actionsPerChunk, 0)} 步 × ${fixed(stepMs, 1)} ms`],
        ["断流时长", `${fixed(stall, 1)} ms`, stall > 0 ? "动作执行完了新指令还没到，机器人要停下来等" : "动作块够覆盖推理周期"],
        ["执行效率", pct(duty, 0), "同步模式下有动作执行的时间占比"],
        ["最大指令年龄", `${fixed(maxAge, 1)} ms`, "这块动作的最后一步执行时，它依据的画面已经是多久以前拍的"],
        ...(i.targetSpeed ? [["对应的位置滞后", `${fixed(maxError * 100, 1)} cm`, `目标以 ${fixed(i.targetSpeed, 2)} m/s 运动时，按最大指令年龄算出的位移`]] : []),
      ];
      const verdicts = [];
      if (stall > 0) verdicts.push(`动作分块比推理周期短 ${fixed(stall, 1)} ms，机器人会断流。可选：加长动作块、减少动作 token 数、提高解码速度（量化、蒸馏、换动作头），或采用「边执行边推理」的异步方式。`);
      verdicts.push(`最坏情况下指令依据的是 ${fixed(maxAge / 1000, 2)} 秒前的画面。${i.targetSpeed ? `目标在移动，位置滞后可达 ${fixed(maxError * 100, 1)} cm；` : ""}动态任务对时延敏感，需要更低时延或在线修正。`);
      const notes = [
        "时延按各段串行相加，是偏保守的估计；流水线并行能压缩一部分，但首条动作的指令年龄不会低于端到端时延。",
        "推理速度随批量变化：这里按单路、实时的批量算，训练或离线评测时报告的速度通常来自更大的批量，不能直接套用。",
        "异步模式下机器人不断流，但指令年龄不变；上面按同步模式计算执行效率。",
      ];
      return { rows, verdicts, notes, json: { prefillMs: prefill, decodeMs: decode, inferenceMs: inference, latencyMs: latency, horizonMs: horizon, stallMs: stall, duty, maxAgeMs: maxAge, maxErrorM: i.targetSpeed ? maxError : null } };
    },
  },

  train: {
    title: "训练算力估算",
    brief: "按「每token大约需要 6 × 参数量 次浮点运算」的经验公式，把数据时长换成 token 数，估算微调或训练一轮需要的 GPU 时和墙钟时间。",
    schema: {
      paramsB: { type: "number", label: "参与训练的参数量", unit: "十亿", required: true, min: 0.001 },
      hours: { type: "number", label: "训练数据时长", unit: "h", required: true, min: 0.01 },
      fps: { type: "number", label: "数据采样帧率", unit: "帧/s", required: true, min: 0.1 },
      tokensPerFrame: { type: "number", label: "每帧 token 数（视觉、本体状态、动作合计）", unit: "个", required: true, min: 1 },
      epochs: { type: "number", label: "训练轮数", unit: "轮", min: 0.01, default: 1 },
      flopsPerParam: { type: "number", label: "每个 token 每个参数的浮点运算次数", unit: "次", min: 1, max: 12, default: 6 },
      gpus: { type: "number", label: "GPU 数量", unit: "张", required: true, min: 1 },
      achievedTflops: { type: "number", label: "单卡实际达到的算力", unit: "TFLOPS", required: true, min: 0.1 },
      utilization: { type: "percent", label: "多卡规模效率", min: 0.05, max: 1, default: 0.7 },
    },
    run(i) {
      const tokens = i.hours * 3600 * i.fps * i.tokensPerFrame;
      const totalFlops = i.flopsPerParam * i.paramsB * 1e9 * tokens * i.epochs;
      const perGpuHour = i.achievedTflops * 1e12 * 3600 * i.utilization;
      const gpuHours = totalFlops / perGpuHour;
      const wallDays = gpuHours / i.gpus / 24;
      const rows = [
        ["总 token 数", int(tokens / 1e6) + " M", `${fixed(i.hours, 1)} h × 3600 s × ${fixed(i.fps, 1)} 帧/s × ${int(i.tokensPerFrame)} token`],
        ["总浮点运算量", `${fixed(totalFlops / 1e21, 3)} × 10²¹`, `${fixed(i.flopsPerParam, 1)} × ${fixed(i.paramsB, 2)}×10⁹ 参数 × token 数 × ${fixed(i.epochs, 2)} 轮`],
        ["单卡每小时可用算力", `${fixed(perGpuHour / 1e15, 1)} × 10¹⁵`, `${fixed(i.achievedTflops, 0)} TFLOPS × 3600 s × 规模效率 ${pct(i.utilization, 0)}`],
        ["需要的 GPU 时", `${int(gpuHours)} GPU·h`, "总浮点运算量 ÷ 单卡每小时算力"],
        ["墙钟时间", `${fixed(wallDays * 24, 1)} h`, `${int(i.gpus)} 张卡并行，约 ${fixed(wallDays, 2)} 天`],
        ["折合每千小时数据", `${fixed((gpuHours / i.hours) * 1000)} GPU·h`, "便于按数据量线性外推"],
      ];
      const verdicts = [`一轮训练大约需要 ${int(gpuHours)} GPU·h；${int(i.gpus)} 张卡并行约 ${fixed(wallDays * 24, 1)} 小时。${wallDays > 14 ? "周期超过两周，要先缩小数据量或参数量做小规模验证。" : ""}`];
      const notes = [
        "每个 token 的浮点运算次数取 6 是常见的前向加反向经验值，和框架实现有关；只算参数相关的矩阵运算，没有算注意力随序列长度的额外开销。",
        "单卡实际算力远低于峰值：以官方峰值乘 30% 到 50% 估算比较稳妥，填这里的是实际达到的值。",
        "低秩适配（LoRA）等方法只更新一小部分参数，但前向和反向仍要过整个模型，省不下这么多算力，不要直接按可训练参数量代入。",
      ];
      return { rows, verdicts, notes, json: { tokens, totalFlops, gpuHours, wallHours: wallDays * 24 } };
    },
  },

  data: {
    title: "遥操作数据量与采集排期估算",
    brief: "按相机码率和状态记录频率算每小时数据的体积，再按目标时长、单台每天有效时长和合格率，算需要多少采集工位、多少人和多少存储。",
    schema: {
      cameras: { type: "array", label: "相机清单", unit: "", fields: ["name", "width", "height", "fps", "bpp"], requiredFields: ["name", "width", "height", "fps"], fieldTypes: { name: "string", width: "number", height: "number", fps: "number", bpp: "number" } },
      streams: { type: "array", label: "其他数据流", unit: "", fields: ["name", "mbps"], requiredFields: ["name", "mbps"], fieldTypes: { name: "string", mbps: "number" } },
      stateHz: { type: "number", label: "机器人状态的记录频率", unit: "Hz", min: 0, default: 0 },
      stateDims: { type: "number", label: "每个状态量的维数", unit: "维", min: 0, default: 0 },
      stateBytes: { type: "number", label: "每个状态量的字节数", unit: "B", min: 1, default: 4 },
      hoursTarget: { type: "number", label: "目标合格数据时长", unit: "h", required: true, min: 0.1 },
      hoursPerDay: { type: "number", label: "单台每天的有效采集时长", unit: "h", min: 0.1, default: 4 },
      yield: { type: "percent", label: "合格率", min: 0.01, max: 1, default: 0.7, defaultNote: "未提供时按 70% 计算（采到的数据里可用的比例）" },
      daysPerWeek: { type: "number", label: "每周工作天数", unit: "天", min: 1, max: 7, default: 6 },
      weeks: { type: "number", label: "可用周期", unit: "周", min: 0.1 },
      stations: { type: "number", label: "采集工位数（给定工位算周期时不填可用周期）", unit: "个", min: 1 },
      operatorsPerStation: { type: "number", label: "每个工位的操作人数", unit: "人", min: 0, default: 1 },
      costPerHour: { type: "number", label: "每采集一小时的综合成本", unit: "元", min: 0, default: 0 },
    },
    run(i) {
      const streamRows = [];
      let mbps = 0;
      for (const cam of i.cameras ?? []) {
        // 每像素比特数默认 0.1：1080p、30 帧时约 6 Mbps，相当于中等码率的 H.264
        const bpp = cam.bpp ?? 0.1;
        const rate = (cam.width * cam.height * cam.fps * bpp) / 1e6;
        mbps += rate;
        streamRows.push([cam.name, `${int(cam.width)}×${int(cam.height)} @ ${fixed(cam.fps, 0)} 帧/s`, fixed(bpp, 2), fixed(rate, 2)]);
      }
      for (const stream of i.streams ?? []) {
        mbps += stream.mbps;
        streamRows.push([stream.name, "按码率计", "—", fixed(stream.mbps, 2)]);
      }
      const stateMbps = i.stateHz && i.stateDims ? ((i.stateHz * i.stateDims * i.stateBytes * 8) / 1e6) : 0;
      if (stateMbps) streamRows.push(["机器人状态", `${fixed(i.stateHz, 0)} Hz × ${int(i.stateDims)} 维 × ${i.stateBytes} B`, "—", fixed(stateMbps, 4)]);
      const total = mbps + stateMbps;
      const gbPerHour = (total * 3600) / 8 / 1000;
      const totalTb = (i.hoursTarget * gbPerHour) / 1000;
      const perStationWeek = i.hoursPerDay * i.daysPerWeek * i.yield;
      let stations;
      let weeks;
      if (i.weeks && !i.stations) {
        stations = Math.ceil(i.hoursTarget / (perStationWeek * i.weeks));
        weeks = i.weeks;
      } else if (i.stations) {
        stations = i.stations;
        weeks = i.hoursTarget / (perStationWeek * i.stations);
      } else {
        return { rows: [], verdicts: ["可用周期和采集工位至少填一个。"], notes: [], json: {} };
      }
      const people = stations * i.operatorsPerStation;
      const collected = i.hoursTarget / i.yield;
      const cost = collected * i.costPerHour;
      const rows = [
        ["总码率", `${fixed(total, 2)} Mbps`, "各路数据流之和，见下表"],
        ["每小时数据量", `${fixed(gbPerHour, 2)} GB/h`, "码率 × 3600 秒 ÷ 8"],
        ["目标时长对应的存储", `${fixed(totalTb, 1)} TB`, `不含备份与中间副本；留一倍冗余要翻倍`],
        ["单个工位每周的合格数据", `${fixed(perStationWeek, 2)} h`, `${fixed(i.hoursPerDay, 1)} h/天 × ${fixed(i.daysPerWeek, 0)} 天 × 合格率 ${pct(i.yield, 0)}`],
        ["需要的采集工位", `${int(stations)} 个`, `目标 ${fixed(i.hoursTarget, 0)} h 合格数据`],
        ["需要的周期", `${fixed(weeks, 1)} 周`, ""],
        ["需要的操作人员", `${int(people)} 人`, `${int(stations)} 个工位 × ${fixed(i.operatorsPerStation, 1)} 人`],
        ["实际要采集的时长", `${int(collected)} h`, `目标 ÷ 合格率；按 ${pct(i.yield, 0)} 的合格率，有 ${pct(1 - i.yield, 0)} 的采集量会被丢掉`],
        ...(i.costPerHour ? [["采集成本", `¥${money(cost)}`, `实际采集时长 × 每小时 ¥${money(i.costPerHour)}`]] : []),
      ];
      const verdicts = [
        `要在 ${fixed(weeks, 1)} 周内拿到 ${fixed(i.hoursTarget, 0)} 小时合格数据，需要 ${int(stations)} 个采集工位、${int(people)} 名操作员，并准备至少 ${fixed(totalTb, 1)} TB 的原始存储。`,
      ];
      if (i.yield < 0.5) verdicts.push(`合格率只有 ${pct(i.yield, 0)}：先查采集规程和设备，再谈加人加工位。`);
      const notes = [
        "相机码率按「宽 × 高 × 帧率 × 每像素比特数」估算；存无损或原始格式时数据量会大一个数量级以上。",
        "采集周期按单班计算；两班倒可以把每周合格数据翻倍。",
        "合格率指采到的数据里能进训练集的比例，没算返工重采。",
      ];
      const table = streamRows.length ? { head: ["数据流", "规格", "每像素比特", "码率 Mbps"], rows: streamRows } : null;
      return { rows, verdicts, notes, table, json: { totalMbps: total, gbPerHour, totalTb, stations, weeks, people, collectedHours: collected, cost } };
    },
  },

  sim: {
    title: "仿真吞吐估算",
    brief: "按并行环境数、每个环境每秒实际推进的步数和控制频率，算一天能仿真多少小时的经验、多少个回合，以及跑完目标回合数要几天。",
    schema: {
      gpus: { type: "number", label: "GPU 数量", unit: "张", required: true, min: 1 },
      envsPerGpu: { type: "number", label: "每张卡并行环境数", unit: "个", required: true, min: 1 },
      stepsPerSec: { type: "number", label: "每个环境每秒实际推进的步数", unit: "步/s", required: true, min: 0.01 },
      controlHz: { type: "number", label: "控制频率（每个仿真秒的步数）", unit: "Hz", required: true, min: 0.1 },
      utilization: { type: "percent", label: "有效占比", min: 0.01, max: 1, default: 0.5, defaultNote: "未提供时按 50% 计算（重置、采样、日志等开销之外的比例）" },
      episodeSec: { type: "number", label: "每个回合的仿真时长", unit: "s", required: true, min: 0.01 },
      episodesTarget: { type: "number", label: "目标回合数", unit: "个", min: 1 },
    },
    run(i) {
      const stepsPerSec = i.gpus * i.envsPerGpu * i.stepsPerSec * i.utilization;
      const simHoursPerDay = ((stepsPerSec / i.controlHz) * 86400) / 3600;
      const speedup = stepsPerSec / i.controlHz;
      const episodesPerDay = (simHoursPerDay * 3600) / i.episodeSec;
      const days = i.episodesTarget ? i.episodesTarget / episodesPerDay : null;
      const rows = [
        ["总步频", `${int(stepsPerSec)} 步/s`, `${int(i.gpus)} 张卡 × ${int(i.envsPerGpu)} 个环境 × ${fixed(i.stepsPerSec, 1)} 步/s × 有效占比 ${pct(i.utilization, 0)}`],
        ["仿真加速比", `${int(speedup)} 倍`, "每秒实际时间对应的仿真秒数"],
        ["每天仿真时长", `${int(simHoursPerDay)} h/天`, ""],
        ["每天回合数", int(episodesPerDay), `每个回合 ${fixed(i.episodeSec, 1)} s`],
        ...(days !== null ? [["跑完目标需要", `${fixed(days, 2)} 天`, `${int(i.episodesTarget)} 个回合`]] : []),
      ];
      const verdicts = [
        `这套配置一天能仿真约 ${int(simHoursPerDay)} 小时、${int(episodesPerDay)} 个回合。${days !== null && days > 7 ? `目标要跑 ${fixed(days, 1)} 天，先减回合数或加卡做小规模验证。` : ""}`,
      ];
      const notes = [
        "每个环境每秒实际步数取决于物理复杂度、渲染是否开启和网络推理：纯刚体可达上百步，带渲染和策略推理通常只有几十步。这里要填实测值或保守值。",
        "仿真时长不等于有效数据：回合里成功的、状态多样的部分才能用于训练。",
      ];
      return { rows, verdicts, notes, json: { stepsPerSec, speedup, simHoursPerDay, episodesPerDay, days } };
    },
  },
};
