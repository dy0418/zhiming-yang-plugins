// Agent 开发的工程与商业估算，十六个计算，分四组。公式与口径写在各自的 notes 里；
// 输出是数据底稿，不是结论——价格、命中率、自动化率这些输入要标清来源。
import { fixed, int, money, pct } from "./cli.mjs";
import { erlangC, normalQuantile, wilson } from "./stats.mjs";

const CONF_LABEL = "置信水平";
const PER_1M = "（每百万 token）";

export const costCalcs = {
  cost: {
    title: "Token 成本与月度账单",
    brief: "按单次请求的输入输出 token 和每天请求量，估算月成本；输入缓存按份额折算。",
    schema: {
      inTokens: { type: "number", label: "单次输入 token", unit: "个", default: 3000, min: 1 },
      outTokens: { type: "number", label: "单次输出 token", unit: "个", default: 800, min: 1 },
      inPrice: { type: "number", label: `输入价 ${PER_1M}`, default: 3, min: 0.000001, defaultNote: "未提供，按示例价 3 计算——这不是现价，填官网核验过的数字" },
      outPrice: { type: "number", label: `输出价 ${PER_1M}`, default: 15, min: 0.000001, defaultNote: "未提供，按示例价 15 计算——这不是现价，填官网核验过的数字" },
      cachedShare: { type: "percent", label: "输入里命中缓存的比例", min: 0, max: 1, default: 0.5 },
      cachedRatio: { type: "percent", label: "缓存价占全价的比例", min: 0, max: 1, default: 0.1, defaultNote: "未提供，按 10% 计算——各家的缓存折扣不同，以官网为准" },
      rpd: { type: "number", label: "每天请求数", unit: "次", default: 1000, min: 1 },
      days: { type: "number", label: "计费天数", unit: "天", default: 30, min: 1 },
    },
    run(i) {
      const freshIn = i.inTokens * (1 - i.cachedShare);
      const cachedIn = i.inTokens * i.cachedShare;
      const perReq = (freshIn * i.inPrice + cachedIn * i.inPrice * i.cachedRatio + i.outTokens * i.outPrice) / 1e6;
      const perReqNoCache = (i.inTokens * i.inPrice + i.outTokens * i.outPrice) / 1e6;
      const monthly = perReq * i.rpd * i.days;
      const monthlyNoCache = perReqNoCache * i.rpd * i.days;
      const rows = [
        ["单次请求成本", fixed(perReq, 6), `${int(freshIn)} 全价 + ${int(cachedIn)} 缓存输入 + ${int(i.outTokens)} 输出`],
        ["单次请求成本（无缓存）", fixed(perReqNoCache, 6), "全部输入按全价，用于对照"],
        [`月成本（${int(i.days)} 天）`, money(monthly, 0), `${int(i.rpd)} 次/天 × 单次成本`],
        ["月成本（无缓存对照）", money(monthlyNoCache, 0), ""],
        ["缓存省下的月成本", money(monthlyNoCache - monthly, 0), "由缓存份额与缓存折扣带来"],
      ];
      const verdicts = [
        `月成本约 ${money(monthly, 0)}（${int(i.rpd)} 次/天，单次 ${fixed(perReq, 5)}）。价格是输入值：填的是示例默认值时，这只是一个量级，不是报价。`,
        monthly > 0 && perReq * i.rpd * i.days > 0 ? `缓存份额每提高 10 个百分点，月成本约降 ${money((monthlyNoCache - monthly) * 0.1 / Math.max(i.cachedShare, 0.0001), 0)}：把稳定的系统提示和工具定义放在上下文前部，是最大的省钱杠杆。` : "",
      ].filter(Boolean);
      const notes = [
        "多轮会话里历史会累积，长会话的真实输入远大于首轮输入；按会话而不是按请求算更准。",
        "工具循环（一次任务多次调模型）会让请求数翻几倍：把 rpd 理解成「模型调用次数」更贴近账单。",
        "各家定价与缓存折扣不同且常变，写进预算前用官网现价复核。",
      ];
      return { rows, verdicts, notes, json: { perRequest: perReq, perRequestNoCache: perReqNoCache, monthly, monthlyNoCache, cacheSavingMonthly: monthlyNoCache - monthly } };
    },
  },

  cache: {
    title: "提示缓存收益",
    brief: "命中率与缓存折扣已知时，估算缓存每月省多少钱，以及命中率下降说明什么。",
    schema: {
      inTokens: { type: "number", label: "单次输入 token", unit: "个", default: 3000, min: 1 },
      inPrice: { type: "number", label: `输入全价 ${PER_1M}`, default: 3, min: 0.000001 },
      hitRate: { type: "percent", label: "缓存命中率", min: 0, max: 1, required: true },
      discountRatio: { type: "percent", label: "缓存价占全价的比例", min: 0, max: 1, default: 0.1 },
      rpd: { type: "number", label: "每天请求数", unit: "次", default: 1000, min: 1 },
      days: { type: "number", label: "计费天数", unit: "天", default: 30, min: 1 },
    },
    run(i) {
      const savedPerReq = (i.inTokens * i.hitRate * i.inPrice * (1 - i.discountRatio)) / 1e6;
      const monthly = savedPerReq * i.rpd * i.days;
      const rows = [
        ["单次省下", fixed(savedPerReq, 6), `${int(i.inTokens)} 输入 × ${pct(i.hitRate, 0)} 命中 × 全价的 ${pct(1 - i.discountRatio, 0)}`],
        ["每月省下", money(monthly, 0), `${int(i.rpd)} 次/天 × ${int(i.days)} 天`],
        ["每月省下的全价 token", int((i.inTokens * i.hitRate * i.rpd * i.days) / 1000) + "K", ""],
      ];
      const verdicts = [
        `按 ${pct(i.hitRate, 0)} 命中率，每月省约 ${money(monthly, 0)}。`,
        `命中率是体检指标：掉 10 个百分点，每月就少省 ${money((i.inTokens * 0.1 * i.inPrice * (1 - i.discountRatio) * i.rpd * i.days) / 1e6, 0)}，通常意味着前缀在变（时间戳、动态菜单、随机 id 混进了系统提示）。`,
      ];
      const notes = [
        "缓存按前缀匹配：系统提示、工具定义放最前且保持逐字节稳定，再接动态内容。",
        "写了当前时间、随机 id 的前缀永远打不中缓存；把可变内容挪到后部。",
        "各家缓存的最小前缀长度与计费口径不同，先读模型服务商的缓存文档。",
      ];
      return { rows, verdicts, notes, json: { savedPerRequest: savedPerReq, monthly } };
    },
  },

  batch: {
    title: "批处理折扣",
    brief: "把对延迟不敏感的流量挪进批处理接口，估算每月省多少。",
    schema: {
      monthlyCost: { type: "number", label: "当前月成本", required: true, min: 0 },
      share: { type: "percent", label: "可进批处理的流量占比", min: 0, max: 1, default: 0.3 },
      discount: { type: "percent", label: "批处理折扣", min: 0, max: 0.9, default: 0.5, defaultNote: "未提供，按 50% 计算——各家的批处理折扣不同，以官网为准" },
    },
    run(i) {
      const saving = i.monthlyCost * i.share * i.discount;
      const rows = [
        ["每月省下", money(saving, 0), `${money(i.monthlyCost, 0)} × ${pct(i.share, 0)} × ${pct(i.discount, 0)}`],
        ["挪进批处理的流量月成本", money(i.monthlyCost * i.share, 0), ""],
      ];
      const verdicts = [`每月省约 ${money(saving, 0)}；代价是这些请求的结果延迟（常见约定在 24 小时内返回，以各家文档为准）。`];
      const notes = [
        "适合批处理：离线评测、知识库重建、历史数据打标、夜间报表。",
        "不适合：用户在线等待的一切请求。别为了折扣把在线流量也塞进去。",
      ];
      return { rows, verdicts, notes, json: { saving } };
    },
  },

  route: {
    title: "模型路由的混合成本",
    brief: "一部分请求走便宜模型、其余走旗舰模型时，估算混合单价和相对全旗舰的节省。",
    schema: {
      cheapCost: { type: "number", label: "便宜模型单次成本", required: true, min: 0.000001 },
      premiumCost: { type: "number", label: "旗舰模型单次成本", required: true, min: 0.000001 },
      escalateRate: { type: "percent", label: "走旗舰模型的比例", min: 0, max: 1, default: 0.2 },
      retry: { type: "string", label: "升级方式：direct（按比例直接分流）或 retry（先便宜后升级，两次都计费）", default: "direct" },
    },
    run(i) {
      if (i.cheapCost > i.premiumCost) return { rows: [], verdicts: ["便宜模型的单次成本比旗舰还贵，这个路由没有意义，直接用旗舰。"], notes: [], json: {} };
      const blended = i.retry === "retry" ? i.cheapCost + i.premiumCost * i.escalateRate : i.cheapCost * (1 - i.escalateRate) + i.premiumCost * i.escalateRate;
      const saving = i.premiumCost - blended;
      const rows = [
        ["混合单次成本", fixed(blended, 6), i.retry === "retry" ? `每次都先试便宜模型（${fixed(i.cheapCost, 6)}），${pct(i.escalateRate, 0)} 再升级` : `${pct(1 - i.escalateRate, 0)} 走便宜 + ${pct(i.escalateRate, 0)} 走旗舰`],
        ["全旗舰单次成本", fixed(i.premiumCost, 6), "对照"],
        ["单次节省", fixed(saving, 6), `省 ${pct(saving / i.premiumCost, 1)}`],
        ["月节省（按 10 万次/月）", money(saving * 100000, 0), "示例量级，按你的真实量算"],
      ];
      const verdicts = [
        `混合成本是旗舰的 ${pct(blended / i.premiumCost, 1)}，单次省 ${pct(saving / i.premiumCost, 1)}。`,
        "升级比例是质量闸门不是省钱闸门：比例多少应该由评测集上「便宜模型达不到标准」的比例决定，倒过来省钱定比例会把质量算没。",
      ];
      const notes = [
        "retry 方式假设便宜模型的结果可以被廉价判据筛出好坏；判据本身也是一次模型调用时，把它的成本加进 cheapCost。",
        "分流规则写进评测回归：换便宜模型要先跑评测，不是看几天日志。",
      ];
      return { rows, verdicts, notes, json: { blended, saving, savingRate: saving / i.premiumCost } };
    },
  },
};

export const designCalcs = {
  context: {
    title: "上下文窗口预算",
    brief: "把系统提示、工具说明、检索内容、历史和输出留白放进窗口，看放不放得下。",
    schema: {
      window: { type: "number", label: "上下文窗口", unit: "token", default: 128000, min: 1000 },
      system: { type: "number", label: "系统提示", unit: "token", default: 2000, min: 0 },
      tools: { type: "number", label: "工具与 schema 说明", unit: "token", default: 3000, min: 0 },
      retrieved: { type: "number", label: "每轮检索进上下文的内容", unit: "token", default: 4000, min: 0 },
      history: { type: "number", label: "对话历史", unit: "token", default: 6000, min: 0 },
      maxOutput: { type: "number", label: "输出留白", unit: "token", default: 4000, min: 1 },
      rounds: { type: "number", label: "一次会话的预期轮数", unit: "轮", default: 8, min: 1 },
    },
    run(i) {
      const base = i.system + i.tools;
      const perRound = i.retrieved + i.history / Math.max(i.rounds, 1);
      const peak = base + perRound * i.rounds + i.maxOutput;
      const headroom = i.window - peak;
      const rows = [
        ["固定开销（系统 + 工具）", int(base), "会话开始就占掉，且是缓存前缀"],
        ["每轮增长（检索 + 历史）", int(perRound), "检索内容与历史逐轮累积"],
        [`峰值占用（${int(i.rounds)} 轮）`, int(peak), "不含压缩的话，会话越长越逼近此值"],
        ["窗口余量", int(headroom), headroom < 0 ? "已经溢出" : `占窗口的 ${pct(peak / i.window, 1)}`],
      ];
      const verdicts = [
        headroom < 0
          ? `峰值 ${int(peak)} 超出窗口 ${int(i.window)}：必须做压缩（compaction）或缩短检索，否则长会话必然截断。`
          : peak > i.window * 0.8
            ? `峰值占用 ${int(peak)}（${pct(peak / i.window, 1)}）已过八成：把压缩阈值设在这个水位之前，别等到撞窗。`
            : `峰值占用 ${pct(peak / i.window, 1)}，有余量。压缩阈值建议设在 ${int(i.window * 0.6)}–${int(i.window * 0.75)} 之间，留出压缩本身的处理空间。`,
        `输出留白 ${int(i.maxOutput)} 必须先扣掉——它不参与你省，少了输出会被截断。`,
      ];
      const notes = [
        "token 数可以用 tokenizer 量，不要拿字数估：中文一个字通常一个多 token，代码和 JSON 密得多。",
        "压缩有损：摘要会丢细节，关键约束（金额、日期、约束条款）要么进结构化状态，要么进长期记忆，别指望摘要记住。",
        "多智能体系统里每个 agent 各有一份窗口，峰值要按每个角色分别算。",
      ];
      return { rows, verdicts, notes, json: { base, perRound, peak, headroom, usageRatio: peak / i.window } };
    },
  },

  latency: {
    title: "延迟预算",
    brief: "串行模型调用与工具往返加起来，看总时长和首响时间落不落在目标里。",
    schema: {
      stages: { type: "number", label: "串行的模型调用次数", unit: "次", default: 3, min: 1 },
      ttftMs: { type: "number", label: "首 token 延迟（每次调用）", unit: "ms", default: 800, min: 1 },
      decodeTps: { type: "number", label: "解码速度", unit: "token/s", default: 60, min: 1 },
      outTokens: { type: "number", label: "每次调用的输出 token", unit: "个", default: 500, min: 1 },
      toolRoundtrips: { type: "number", label: "工具往返次数（非模型时间）", unit: "次", default: 2, min: 0 },
      toolMs: { type: "number", label: "每次工具往返耗时", unit: "ms", default: 500, min: 0 },
      targetMs: { type: "number", label: "总时长目标", unit: "ms", default: 10000, min: 100 },
    },
    run(i) {
      const modelMs = i.ttftMs + (i.outTokens / i.decodeTps) * 1000;
      const total = i.stages * modelMs + i.toolRoundtrips * i.toolMs;
      const first = i.ttftMs + i.toolMs;
      const rows = [
        ["单次模型调用", fixed(modelMs, 0), `${fixed(i.ttftMs, 0)} 首 token + ${int(i.outTokens)} token ÷ ${int(i.decodeTps)} token/s`],
        ["首响时间（近似）", fixed(first, 0), "第一个模型的首 token 加第一次工具往返"],
        ["总时长", fixed(total, 0), `${int(i.stages)} 次调用 × ${fixed(modelMs, 0)} + ${int(i.toolRoundtrips)} 次工具 × ${fixed(i.toolMs, 0)}`],
        ["对照目标", `${fixed(total - i.targetMs, 0)} ms`, total <= i.targetMs ? "达标" : "超目标"],
      ];
      const verdicts = [
        total <= i.targetMs ? `总时长 ${fixed(total / 1000, 1)} s，落在 ${fixed(i.targetMs / 1000, 1)} s 目标内。` : `总时长 ${fixed(total / 1000, 1)} s，超出目标 ${fixed(i.targetMs / 1000, 1)} s：优先减少串行调用次数，其次缩短每次输出。`,
        "用户体感由首响决定：先流式输出「正在做什么」，长任务给出计划与进度，总时长再大也可接受。",
      ];
      const notes = [
        "TTFT 与解码速度随时段、区域、模型负载波动，按官网或实测的 P95 算，不要用厂商标称值。",
        "并行 fan-out 不在这里建模：把并行的部分折算成一次调用的时长再填 stages。",
        "流式输出下，decodeTps 决定的是用户看着字出来的节奏，而不是总时长。",
      ];
      return { rows, verdicts, notes, json: { modelMs, first, total, overTargetMs: total - i.targetMs } };
    },
  },

  rag: {
    title: "知识库切块与检索成本",
    brief: "语料切块数量、每次检索带入的上下文和这笔检索的月成本。",
    schema: {
      docTokens: { type: "number", label: "语料总 token", unit: "个", default: 1000000, min: 100 },
      chunkTokens: { type: "number", label: "切块大小", unit: "token", default: 500, min: 50 },
      overlap: { type: "percent", label: "块间重叠", min: 0, max: 0.9, default: 0.1 },
      topK: { type: "number", label: "每次检索取回的块数", unit: "块", default: 5, min: 1 },
      rpd: { type: "number", label: "每天检索请求数", unit: "次", default: 1000, min: 1 },
      inPrice: { type: "number", label: `输入价 ${PER_1M}`, default: 3, min: 0.000001 },
      days: { type: "number", label: "计费天数", unit: "天", default: 30, min: 1 },
    },
    run(i) {
      const effective = i.chunkTokens * (1 - i.overlap);
      const chunks = Math.ceil(i.docTokens / effective);
      const contextPerQuery = i.topK * i.chunkTokens;
      const perReq = (contextPerQuery * i.inPrice) / 1e6;
      const monthly = perReq * i.rpd * i.days;
      const rows = [
        ["切块数量", int(chunks), `${int(i.docTokens)} ÷ (${int(i.chunkTokens)} × ${pct(1 - i.overlap, 0)})`],
        ["每次检索带入上下文", int(contextPerQuery), `${int(i.topK)} 块 × ${int(i.chunkTokens)}`],
        ["单次检索成本", fixed(perReq, 6), "只算模型输入；嵌入与向量库费用另计"],
        ["月检索成本", money(monthly, 0), `${int(i.rpd)} 次/天 × ${int(i.days)} 天`],
      ];
      const verdicts = [
        `语料约切成 ${int(chunks)} 块。块数在百万级时，嵌入和存储费用要先单独询价。`,
        `每次检索把 ${int(contextPerQuery)} token 塞进上下文：topK 或块大小翻倍，这笔成本就翻倍——先用评测找「够用的最小 topK」。`,
      ];
      const notes = [
        "切块按结构切（标题、段落、表格）比按固定长度切好；表格别从中间截断。",
        "重排（rerank）花的是小模型的钱，换回来的是 top-k 的精度，评测后再决定用不用。",
        "知识更新有节奏：过期内容要么改元数据要么删，检索不会自己发现内容过时了。",
      ];
      return { rows, verdicts, notes, json: { chunks, contextPerQuery, perRequest: perReq, monthly } };
    },
  },

  reliability: {
    title: "复合成功率与所需步内成功率",
    brief: "n 步串行、每步成功率 p 时，整任务的成功率；反推达标需要每步做到多少。",
    schema: {
      steps: { type: "number", label: "串行步数", unit: "步", required: true, min: 1, max: 50 },
      success: { type: "percent", label: "每步成功率", min: 0.01, max: 1, default: 0.95 },
      retries: { type: "number", label: "每步重试次数（失败后再试）", unit: "次", default: 0, min: 0, max: 5 },
      target: { type: "percent", label: "整任务成功率目标（可选）", min: 0.01, max: 1 },
    },
    run(i) {
      const pEff = 1 - (1 - i.success) ** (i.retries + 1);
      const overall = pEff ** i.steps;
      const rows = [
        ["每步有效成功率", pct(pEff, 2), i.retries ? `${pct(i.success, 1)} × 最多 ${int(i.retries + 1)} 次尝试` : "无重试"],
        [`整任务成功率（${int(i.steps)} 步）`, pct(overall, 2), `${pct(pEff, 2)} 的 ${int(i.steps)} 次方——误差按步数复利`],
      ];
      const verdicts = [];
      if (i.target) {
        const required = i.target ** (1 / i.steps);
        rows.push(["达标所需每步成功率", pct(required, 2), `${pct(i.target, 1)} 的 ${int(i.steps)} 次方根`]);
        let r = 0;
        while (r <= 5 && (1 - (1 - i.success) ** (r + 1)) ** i.steps < i.target) r += 1;
        if (r <= 5) rows.push(["靠重试达标所需重试次数", `${int(r)} 次`, `每步最多试 ${int(r + 1)} 次；注意重试放大延迟与成本`]);
        else rows.push(["靠重试达标", "做不到", "重试 5 次仍达不到目标：换更强的模型或拆简任务"]);
        verdicts.push(overall >= i.target ? `当前设计有 ${pct(overall, 1)} 的整任务成功率，达到 ${pct(i.target, 1)} 目标。` : `当前整任务成功率 ${pct(overall, 1)}，达不到 ${pct(i.target, 1)}：要么把每步成功率提到 ${pct(required, 1)}，要么减步数，要么加人审。`);
      } else {
        verdicts.push(`${int(i.steps)} 步串行、每步 ${pct(i.success, 1)}：整任务只有 ${pct(overall, 1)}。步数翻倍，失败率远不止翻倍——这是「演示好看、上线拉胯」的头号原因。`);
      }
      const notes = [
        "步间独立才成立：同一段坏上下文会让每一步一起坏，复合公式会高估。",
        "重试只在失败可检测时有用；模型「自信地做错」重试多少次都一样，那要靠评测和护栏。",
        "把长任务切成可检错的短步，是提高复合成功率最便宜的办法。",
      ];
      return { rows, verdicts, notes, json: { pEff, overall, requiredPerStep: i.target ? i.target ** (1 / i.steps) : null } };
    },
  },
};

export const evalCalcs = {
  "eval-sample": {
    title: "评测集样本量",
    brief: "ci 模式：把成功率的置信区间半宽压到目标值；detect 模式：要检出「新版本掉了多少」需要多少样本。",
    schema: {
      mode: { type: "string", label: "ci（估区间）或 detect（检出回归）", default: "ci" },
      planP: { type: "percent", label: "预估的成功率（ci 模式）", min: 0.01, max: 0.99, default: 0.5, defaultNote: "未提供时按 50% 计算（区间最宽、样本量最大的保守取值）" },
      halfWidth: { type: "percent", label: "目标区间半宽（ci 模式）", min: 0.001, max: 0.3, default: 0.05 },
      baseline: { type: "percent", label: "基线成功率（detect 模式）", min: 0.01, max: 0.999, default: 0.9 },
      drop: { type: "percent", label: "要检出的回归幅度（detect 模式）", min: 0.001, max: 0.5, default: 0.05 },
      alpha: { type: "percent", label: "显著性水平", min: 0.001, max: 0.2, default: 0.05 },
      power: { type: "percent", label: "统计功效（detect 模式）", min: 0.5, max: 0.999, default: 0.8 },
    },
    run(i) {
      if (i.mode === "detect") {
        const p1 = i.baseline;
        const p2 = i.baseline - i.drop;
        if (p2 <= 0) return { rows: [], verdicts: ["回归幅度比基线还大，检不出有意义的结果。"], notes: [], json: {} };
        const zA = normalQuantile(1 - i.alpha / 2);
        const zB = normalQuantile(i.power);
        const pBar = (p1 + p2) / 2;
        const numerator = zA * Math.sqrt(2 * pBar * (1 - pBar)) + zB * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2));
        const n = Math.ceil((numerator ** 2) / (p1 - p2) ** 2);
        const rows = [
          ["每个版本至少的样本数", `${int(n)} 条`, `基线 ${pct(p1, 1)}、要检出掉 ${pct(i.drop, 1)}；α=${pct(i.alpha, 0)}、功效 ${pct(i.power, 0)}`],
          ["新旧版本合计", `${int(2 * n)} 条`, "新旧各跑一份"],
        ];
        return { rows, verdicts: [`评测集每个版本至少 ${int(n)} 条，才能在 ${pct(i.power, 0)} 功效下检出 ${pct(i.drop, 1)} 的回归。`, "回归幅度定得越小，样本量按平方涨；先把「业务上算回归」的幅度定下来再算样本。"], notes: ["样本要覆盖任务类型与失败模式，不是同一类任务刷 n 遍。", "LLM 裁判打的分也按这个规模算它的置信区间。"], json: { mode: "detect", nPerVersion: n, total: 2 * n } };
      }
      const z = normalQuantile(1 - i.alpha / 2);
      const n = Math.ceil((z * z * i.planP * (1 - i.planP)) / i.halfWidth ** 2);
      const rows = [
        ["评测集样本数", `${int(n)} 条`, `把区间半宽压到 ${pct(i.halfWidth, 1)}（α=${pct(i.alpha, 0)}，成功率按 ${pct(i.planP, 1)} 估）`],
        ["对照的保守值", int(Math.ceil((z * z * 0.25) / i.halfWidth ** 2)) + " 条", "按 50% 成功率的最大方差估"],
      ];
      return { rows, verdicts: [`评测集至少 ${int(n)} 条，成功率估计的区间半宽才不超过 ${pct(i.halfWidth, 1)}。十来条样本的「评测」只能当冒烟测试。`], notes: ["类别多的系统按任务类型分层抽样，每类单独够量。", "评测集不要混进任何会随版本变化而失效的题；定期清洗并加新题防背题。"], json: { mode: "ci", n } };
    },
  },

  ab: {
    title: "在线 A/B 实验样本量",
    brief: "新旧两版各分多少流量、跑多久，才能分辨出成功率的差异。",
    schema: {
      p1: { type: "percent", label: "对照组成功率", required: true, min: 0.001, max: 0.999 },
      p2: { type: "percent", label: "实验组成功率", required: true, min: 0.001, max: 0.999 },
      alpha: { type: "percent", label: "显著性水平", min: 0.001, max: 0.2, default: 0.05 },
      power: { type: "percent", label: "统计功效", min: 0.5, max: 0.999, default: 0.8 },
      daily: { type: "number", label: "每天可分的会话数", unit: "次", min: 1 },
    },
    run(i) {
      if (i.p1 === i.p2) return { rows: [], verdicts: ["两组成功率相同，没有差异可检出。"], notes: [], json: {} };
      const zA = normalQuantile(1 - i.alpha / 2);
      const zB = normalQuantile(i.power);
      const pBar = (i.p1 + i.p2) / 2;
      const numerator = zA * Math.sqrt(2 * pBar * (1 - pBar)) + zB * Math.sqrt(i.p1 * (1 - i.p1) + i.p2 * (1 - i.p2));
      const n = Math.ceil((numerator ** 2) / (i.p1 - i.p2) ** 2);
      const rows = [
        ["每组样本数", `${int(n)} 次`, `分辨 ${pct(i.p1, 1)} 与 ${pct(i.p2, 1)}`],
        ["合计样本数", `${int(2 * n)} 次`, ""],
      ];
      if (i.daily) rows.push(["预计跑", `${fixed((2 * n) / i.daily, 1)} 天`, `按每天 ${int(i.daily)} 次分流量`]);
      const verdicts = [
        i.daily ? `每组 ${int(n)} 次，按每天 ${int(i.daily)} 次大约跑 ${fixed((2 * n) / i.daily, 1)} 天。实验没跑满之前别看显著性「顺手提前下结论」。` : `每组至少 ${int(n)} 次。`,
        `要检出的差异越小，样本量按平方增长：把差异减半，实验时间约变四倍。`,
      ];
      const notes = ["指标用任务级成功率，不用消息级——一条回复的好坏不等于任务成败。", "分流按用户或会话做，同一会话别同时体验两版。"];
      return { rows, verdicts, notes, json: { nPerArm: n, total: 2 * n, days: i.daily ? (2 * n) / i.daily : null } };
    },
  },

  hitl: {
    title: "人审抽检与达标样本",
    brief: "抽检了若干条、发现若干问题，估计自动放行的错误率；或反过来：要证明错误率低于目标，至少抽多少条。",
    schema: {
      reviewed: { type: "number", label: "已抽检条数", unit: "条", min: 0 },
      errors: { type: "number", label: "抽检发现的问题条数", unit: "条", min: 0 },
      target: { type: "percent", label: "错误率目标", min: 0.0001, max: 0.5, default: 0.02 },
      conf: { type: "percent", label: CONF_LABEL, min: 0.5, max: 0.9999, default: 0.95 },
    },
    run(i) {
      if (i.errors > i.reviewed) return { rows: [], verdicts: ["发现的问题数不能多于抽检数。"], notes: [], json: {} };
      if (i.reviewed > 0) {
        const w = wilson(i.errors, i.reviewed, i.conf);
        const rows = [
          ["观测错误率", pct(w.p, 2), `${int(i.errors)} ÷ ${int(i.reviewed)}`],
          [`${pct(i.conf, 0)} 置信区间`, `${pct(w.low, 2)} – ${pct(w.high, 2)}`, "Wilson 区间"],
          ["错误率上限", pct(w.high, 2), `对照目标 ${pct(i.target, 2)}`],
        ];
        const pass = w.high <= i.target;
        return {
          rows,
          verdicts: [
            pass ? `抽检结果（上限 ${pct(w.high, 2)}）满足错误率 ${pct(i.target, 2)} 的目标：可以维持当前的人审强度。` : `抽检的错误率上限 ${pct(w.high, 2)} 高于目标 ${pct(i.target, 2)}：提高抽检比例，或先修评测里最常见的问题类。`,
          ],
          notes: ["抽检要随机抽，别只抽「看起来正常」的。", "错误率只覆盖被抽到的那类任务；新上线的任务类型要单独抽。"],
          json: { observed: w.p, low: w.low, high: w.high, pass },
        };
      }
      const n = Math.ceil(Math.log(1 - i.conf) / Math.log(1 - i.target));
      return {
        rows: [
          ["连续零问题所需抽检数", `${int(n)} 条`, `以 ${pct(i.conf, 0)} 把握证明错误率不超过 ${pct(i.target, 2)}`],
          ["速算", `${fixed(-Math.log(1 - i.conf), 2)} ÷ ${fixed(i.target, 4)}`, "约等于 3 ÷ 目标错误率"],
        ],
        verdicts: [`要证明自动放行的错误率不超过 ${pct(i.target, 2)}，至少连续抽 ${int(n)} 条、一条问题都不能有；中途发现问题，重新计数并先修问题。`],
        notes: ["目标越严样本越多：0.5% 的目标要约 600 条全对。", "这条只证明「没观察到问题」，不证明「没有问题」——它给的是下限。"],
        json: { n },
      };
    },
  },
};

export const opsCalcs = {
  capacity: {
    title: "并发与排队",
    brief: "按到达率、单次处理时长和并发槽位数，用 M/M/c 排队模型估算等待时间。",
    schema: {
      rps: { type: "number", label: "到达率（请求/秒）", required: true, min: 0.0001 },
      serviceSec: { type: "number", label: "单次处理时长", unit: "s", required: true, min: 0.01 },
      servers: { type: "number", label: "并发槽位数", unit: "个", required: true, min: 1 },
      targetWaitSec: { type: "number", label: "排队等待目标", unit: "s", default: 5, min: 0.1 },
    },
    run(i) {
      const mu = 1 / i.serviceSec;
      const { rho, pw } = erlangC(i.rps, mu, i.servers);
      if (!Number.isFinite(pw)) {
        return {
          rows: [["利用率", pct(rho, 1), `${fixed(i.rps * i.serviceSec, 2)} 个并发需求 ÷ ${int(i.servers)} 槽`]],
          verdicts: [`利用率 ${pct(rho, 1)} ≥ 100%：队列发散，请求会无限堆积。加并发槽、加速处理或限流入。`],
          notes: ["M/M/c 假设泊松到达、指数服务时长；真实流量有峰谷，按峰值到达率算。"],
          json: { rho, diverged: true },
        };
      }
      const wq = pw / (i.servers * mu - i.rps);
      const w = wq + i.serviceSec;
      const rows = [
        ["利用率", pct(rho, 1), `${fixed(i.rps * i.serviceSec, 2)} ÷ ${int(i.servers)}`],
        ["来了要排队的概率", pct(pw, 1), "Erlang C"],
        ["平均排队时间", fixed(wq, 2), "s"],
        ["平均总时长（排队 + 处理）", fixed(w, 2), "s"],
        ["队列里平均请求数", fixed(i.rps * wq, 2), ""],
      ];
      const verdicts = [
        rho > 0.85 ? `利用率 ${pct(rho, 1)} 已经偏高（>85%）：平均等待 ${fixed(wq, 1)} s 只是均值，峰值时段会长得多。要么加槽位，要么准备排队与降级。` : wq > i.targetWaitSec ? `平均排队 ${fixed(wq, 1)} s 超过目标 ${fixed(i.targetWaitSec, 1)} s：把并发槽加到 ${int(Math.ceil(i.servers * (wq / i.targetWaitSec)))} 个量级再验证。` : `平均排队 ${fixed(wq, 1)} s，等待在目标内；利用率 ${pct(rho, 1)}。`,
        "模型调用的服务时长波动极大（2 秒到 2 分钟都有），长尾任务请走异步队列，别占同步并发槽。",
      ];
      const notes = ["Erlang C 对小时级波动不敏感，只给均态；日峰、周峰要单独算。", "限流、重试风暴与优先级队列都不在模型里，工程上要另配。"];
      return { rows, verdicts, notes, json: { rho, pw, wqSec: wq, totalSec: w, queueDepth: i.rps * wq } };
    },
  },

  quota: {
    title: "限流预算",
    brief: "服务商的 RPM/TPM 限额换算成每秒能发多少请求，看你要的量放不放得下。",
    schema: {
      rpmLimit: { type: "number", label: "RPM 限额", unit: "次/分", default: 500, min: 1 },
      tpmLimit: { type: "number", label: "TPM 限额", unit: "token/分", default: 30000, min: 1 },
      avgTokens: { type: "number", label: "单次请求平均 token（输入 + 输出）", unit: "个", default: 5000, min: 1 },
      neededRps: { type: "number", label: "需要的请求速率", unit: "次/s", default: 0.5, min: 0.0001 },
    },
    run(i) {
      const capRpm = i.rpmLimit / 60;
      const capTpm = i.tpmLimit / i.avgTokens / 60;
      const cap = Math.min(capRpm, capTpm);
      const bottleneck = capRpm <= capTpm ? "RPM" : "TPM";
      const rows = [
        ["RPM 允许的速率", fixed(capRpm, 2), "次/s"],
        ["TPM 允许的速率", fixed(capTpm, 2), `${int(i.tpmLimit)} ÷ ${int(i.avgTokens)} ÷ 60`],
        ["实际可发速率", fixed(cap, 2), `瓶颈在 ${bottleneck}`],
        ["需求速率", fixed(i.neededRps, 2), ""],
        ["余量", `${fixed(cap - i.neededRps, 2)} 次/s`, cap >= i.neededRps ? `余量 ${pct((cap - i.neededRps) / Math.max(cap, 0.0001), 0)}` : "不足"],
      ];
      const verdicts = [
        cap >= i.neededRps * 2 ? `限额支持 ${fixed(cap, 1)} 次/s，需求 ${fixed(i.neededRps, 2)} 次/s，余量充足。` : cap >= i.neededRps ? `限额勉强够：${fixed(cap, 2)} 对 ${fixed(i.neededRps, 2)} 次/s。峰值会撞限，申请提额或做排队。` : `限额不够：需求 ${fixed(i.neededRps, 2)} 次/s 超过限额支持的 ${fixed(cap, 2)} 次/s，瓶颈在 ${bottleneck}。申请提额、压单次 token 或上多账号池（注意合规）。`,
        `瓶颈在 ${bottleneck}：${bottleneck === "TPM" ? "压缩上下文、砍 topK、缓存命中都能直接抬高上限。" : "把短请求合并、长任务异步化，能少占 RPM。"}`,
      ];
      const notes = ["RPM/TPM 常按模型与档位不同分别限额，以控制台的当前限额为准。", "撞限的返回不是报错是降速：客户端要按 429 与 Retry-After 处理，重试要带退避。"];
      return { rows, verdicts, notes, json: { capRps: cap, bottleneck, headroom: cap - i.neededRps } };
    },
  },

  sandbox: {
    title: "沙箱会话成本",
    brief: "按会话时长、规格与闲置开销，估算沙箱跑 agent 代码的单次与月度成本。",
    schema: {
      sessionsDay: { type: "number", label: "每天会话数", unit: "次", default: 200, min: 1 },
      sessionSec: { type: "number", label: "平均会话时长", unit: "s", default: 60, min: 1 },
      vmHourly: { type: "number", label: "沙箱单价", default: 0.05, min: 0.000001, defaultNote: "未提供，按示例 0.05/vCPU·时计算——各服务商不同，以官网现价为准" },
      vcpus: { type: "number", label: "每个会话的 vCPU 数", unit: "个", default: 2, min: 0.25 },
      overhead: { type: "number", label: "供给开销系数（1.3 = 计费时长多 30%）", min: 1, max: 5, default: 1.3, defaultNote: "未提供，按 1.3 计算：实测会话计费时长通常大于纯执行时长" },
      days: { type: "number", label: "计费天数", unit: "天", default: 30, min: 1 },
    },
    run(i) {
      const perSession = i.vmHourly * i.vcpus * (i.sessionSec / 3600) * i.overhead;
      const monthly = perSession * i.sessionsDay * i.days;
      const rows = [
        ["单会话成本", fixed(perSession, 6), `${fixed(i.vmHourly, 4)} × ${fixed(i.vcpus, 2)} vCPU × ${int(i.sessionSec)} s × ${pct(i.overhead, 0)} 开销`],
        [`月成本（${int(i.days)} 天）`, money(monthly, 0), `${int(i.sessionsDay)} 次/天`],
      ];
      const verdicts = [
        `单会话约 ${fixed(perSession, 4)}，月约 ${money(monthly, 0)}。`,
        "真正的成本大头常不是执行而是闲置：agent 挂着浏览器或终端不干活也在计费，空闲超时回收（如 30–60 s）要做成硬性配置。",
      ];
      const notes = ["沙箱按会话独占：并发的会话数就是同时开着的沙箱数，容量与费用一起涨。", "能复用的会话（同一任务的连续步骤）比每次新开便宜，但要防状态串味。"];
      return { rows, verdicts, notes, json: { perSession, monthly } };
    },
  },

  trace: {
    title: "观测数据量与存储成本",
    brief: "按会话量、每会话 span 数和保留期，估算追踪数据的体积与存储月费。",
    schema: {
      sessionsDay: { type: "number", label: "每天会话数", unit: "次", default: 10000, min: 1 },
      spansPerSession: { type: "number", label: "每会话 span 数", unit: "个", default: 40, min: 1 },
      spanKb: { type: "number", label: "每个 span 的平均大小", unit: "KB", default: 3, min: 0.1, defaultNote: "未提供，按 3 KB 估：span 里常塞了完整 prompt，实际可能大得多" },
      retentionDays: { type: "number", label: "保留期", unit: "天", default: 30, min: 1 },
      days: { type: "number", label: "计费天数", unit: "天", default: 30, min: 1 },
      pricePerGbMonth: { type: "number", label: "存储单价", default: 0.1, min: 0.000001, defaultNote: "未提供，按示例 0.1/GB·月计算——以所选平台现价为准" },
    },
    run(i) {
      const gbPerDay = (i.sessionsDay * i.spansPerSession * i.spanKb) / 1e6;
        const stored = gbPerDay * Math.min(i.retentionDays, 90);
        const monthly = stored * i.pricePerGbMonth;
        const ingest = gbPerDay * i.days;
      const rows = [
        ["每天产生", fixed(gbPerDay, 2), "GB"],
        [`${int(i.retentionDays)} 天滚动存储`, fixed(stored, 1), "GB"],
        ["存储月费", money(monthly, 0), `${fixed(stored, 1)} GB × ${fixed(i.pricePerGbMonth, 3)}`],
        ["每月写入量", fixed(ingest, 1), "GB；不少平台按写入量另计费"],
      ];
      const verdicts = [
        `每天 ${fixed(gbPerDay, 2)} GB、滚动 ${fixed(stored, 1)} GB、存储月费约 ${money(monthly, 0)}。`,
        "span 里的完整 prompt 是体积大头：正文截断或哈希化，需要回放时再按 trace id 取原文，体积常能降一个数量级。",
      ];
      const notes = ["观测数据含用户内容，保留期与访问权限要过隐私合规这道关。", "全量采样在起步期合理；量上来后按错误、慢请求、新版本流量做采样。"];
      return { rows, verdicts, notes, json: { gbPerDay, storedGb: stored, monthly, ingestGb: ingest } };
    },
  },
};

export const bizCalcs = {
  roi: {
    title: "自动化 ROI 与回本",
    brief: "按任务量、人工耗时、自动化率与 agent 单次成本，估算月节省与回本月数。",
    schema: {
      tasksMonth: { type: "number", label: "每月任务量", unit: "件", required: true, min: 1 },
      minutesPerTask: { type: "number", label: "人工处理单件耗时", unit: "min", required: true, min: 0.1 },
      hourlyCost: { type: "number", label: "人工时薪（含社保公积金等）", required: true, min: 1 },
      automateRate: { type: "percent", label: "可自动化比例", min: 0.01, max: 1, default: 0.7, defaultNote: "未提供，按 70% 计算——这是实测值不是口号，先评测再填" },
      agentCostPerTask: { type: "number", label: "agent 单件成本（token + 沙箱 + 人审摊销）", default: 0.1, min: 0, defaultNote: "未提供，按示例 0.1 计算；用 cost/capacity/sandbox 的结果拼出来" },
      buildCost: { type: "number", label: "一次性建设成本", default: 50000, min: 0 },
      monthlyMaint: { type: "number", label: "月维护成本（模型涨价新、评测运维）", default: 1500, min: 0 },
    },
    run(i) {
      const human = (i.minutesPerTask * i.hourlyCost) / 60;
      const savingPerTask = human - i.agentCostPerTask;
      if (savingPerTask <= 0) {
        return { rows: [["人工单件成本", fixed(human, 3)], ["agent 单件成本", fixed(i.agentCostPerTask, 3)]], verdicts: [`agent 单件成本不低于人工单件成本（${fixed(human, 2)} 对 ${fixed(i.agentCostPerTask, 2)}）：按这个输入，自动化不赚钱。低价值高频任务先做分流，别全量上模型。`], notes: ["人工成本别只算工资：管理、出错返工、峰值加班都要摊进来。"], json: {} };
      }
      const gross = i.tasksMonth * i.automateRate * savingPerTask;
      const net = gross - i.monthlyMaint;
      const payback = net > 0 ? i.buildCost / net : null;
      const rows = [
        ["人工单件成本", fixed(human, 2), `${fixed(i.minutesPerTask, 1)} min × ${money(i.hourlyCost, 0)}/h ÷ 60`],
        ["每件净省", fixed(savingPerTask, 2), `人工 ${fixed(human, 2)} − agent ${fixed(i.agentCostPerTask, 2)}`],
        ["每月毛节省", money(gross, 0), `${int(i.tasksMonth)} × ${pct(i.automateRate, 0)} × ${fixed(savingPerTask, 2)}`],
        ["每月净节省", money(net, 0), `扣维护 ${money(i.monthlyMaint, 0)}`],
        ["回本月数", payback ? fixed(payback, 1) : "收不回", payback ? `${money(i.buildCost, 0)} ÷ ${money(net, 0)}` : "净节省不大于 0"],
      ];
      const verdicts = [
        payback && payback <= 12 ? `约 ${fixed(payback, 1)} 个月回本。` : payback ? `${fixed(payback, 1)} 个月回本：偏长，优先压缩单件成本（缓存、路由、批处理）或砍掉低价值的自动化范围。` : "按当前输入不回本：先重新核算 automateRate 与单件成本。",
        `自动化率 ${pct(i.automateRate, 0)} 是最容易被高估的输入：上线头一个月用它实测，偏差大了重算这份账。`,
      ];
      const notes = [
        "人审成本藏在 agentCostPerTask 里：自动化率越高，抽检比例越要守住，别把人审省掉换成事故。",
        "被替代的人工不是零成本消失：转岗、培训与情绪成本进 buildCost 或管理成本。",
      ];
      return { rows, verdicts, notes, json: { humanPerTask: human, savingPerTask, grossMonthly: gross, netMonthly: net, paybackMonths: payback } };
    },
  },
};
