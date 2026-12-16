#!/usr/bin/env node
// 端到端冒烟：按真实使用顺序跑完十个阶段 + 计算 + 对比表 + Word 报告 + 来源离线清单。
// 全程在临时目录（--root），不碰真实工作区。全部通过退出码 0。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "agent-dev-expert", "scripts");
const ROOT = mkdtempSync(join(tmpdir(), "agentdev-smoke-"));
const PROJ = join(ROOT, "agent-dev", "demo-agent");
const NODE = process.execPath;
let step = 0;
const sh = (script, args, label) => {
  const r = spawnSync(NODE, [join(SCRIPTS, script), ...args], { encoding: "utf8" });
  if (r.status !== 0) {
    console.error(`✗ [${label}] ${script} ${args.join(" ")} 退出码 ${r.status}`);
    console.error(r.stdout);
    console.error(r.stderr);
    process.exit(1);
  }
  console.log(`✓ ${String(++step).padStart(2, "0")} ${label}`);
};
const write = (rel, text) => writeFileSync(join(PROJ, rel), text);

sh("chain.mjs", ["init", PROJ, "--name", "冒烟：客服工单智能体", "--mode", "hybrid", "--root", ROOT], "建项目");
write("00-brief/brief.md", "# 立项\n\n## 任务\n客服工单分类与回复草拟，草稿由人工确认后发送。\n\n## 现状基线\n一天 800 件、每件 5 分钟、人力成本 5.3 万元/月（假设，待确认）。\n\n## 成功标准\n草拟采纳率 ≥ 70%，验收人：客服主管。\n\n## 约束\n不得直接外发；工单数据不出租户。\n\n## 自动化层级候选\n辅助人 / 半自主（人审发送）。\n");
sh("chain.mjs", ["done", PROJ, "brief", "--root", ROOT], "00 brief 完成");

sh("products.mjs", ["compare", "langgraph", "openai-agents-sdk", "--out", join(PROJ, "01-decision", "selection-table.md"), "--root", ROOT], "框架对比表");
write("01-decision/decision.md", "# 路线与选型\n\n## 结论\n- 自动化层级：半自主（人审发送）——外发是红线动作。\n- 路线：hybrid——核心链路 LangGraph 自研，工单读写用 MCP 服务器。\n- 候选：LangGraph〔核 2026-12-14〕；OpenAI Agents SDK 作为对照〔核〕。\n\n## 取舍\n选 LangGraph：需要状态图与断点续跑；Agents SDK 原语更少但中断恢复要自己写。\n");
sh("chain.mjs", ["done", PROJ, "decision", "--root", ROOT], "01 decision 完成");

sh("chain.mjs", ["template", PROJ, "--root", ROOT], "覆盖卡骨架");
const cardPath = join(PROJ, "02-design", "chain.json");
const card = JSON.parse(readFileSync(cardPath, "utf8"));
const decisions = {
  scenario: "工单分类+草拟，人确认发送",
  automation: "半自主：分类自动、草拟自动、发送人工",
  model: "分类用便宜模型，草拟用旗舰；价格未核，示例价测算",
  context: "系统提示 2k + 工具 3k + 检索 4k，压缩阈值 70%",
  tools: "list_ticket / draft_reply / send_reply（人工确认）；MCP 版本配对 2026-07-28",
  orchestration: "状态图：分类→检索→草拟→人审；幂等键 ticket_id",
  framework: "LangGraph 1.3.3〔核〕",
  knowledge: "按工单类别切块 500 token，混合检索 topK=5",
  "runtime-security": "围栏+角色分离；工具凭证只读；发送工具白名单收件人域",
  evals: "分类集 500 条分层；草拟 LLM 裁判校准 120 条",
  redteam: "间接注入用例覆盖工单正文与附件",
  guardrails: "发送必人审；抽检 5% 分类结果",
  deployment: "同步分类 + 队列草拟；无沙箱（不执行代码），na 理由见 open",
  observability: "OTel gen_ai.* 语义约定；四指标面板",
  "cost-performance": "缓存命中率目标 60%；路由比例由评测定",
  "product-ux": "草稿可编辑；分类置信度 <0.8 转人工",
  flywheel: "人工修改的草稿自动入评测集",
  commercialization: "按席位定价；标识与披露按两办法",
};
for (const [id, decision] of Object.entries(decisions)) card.nodes[id] = { approach: id === "deployment" ? "reuse" : "design", decision, owner: "", open: id === "deployment" ? "复用平台队列，不引入代码沙箱（不执行模型生成的代码）" : "" };
write("02-design/chain.json", JSON.stringify(card, null, 2));
write("02-design/chain.md", "# 全链路设计\n\n逐环结论见 chain.json 与以下小节……\n\n## B1 模型\n分类便宜模型、草拟旗舰。\n\n## D3 护栏\n发送必人审。\n");
write("02-design/architecture.md", "# 架构\n\n模型层 / 工具层（MCP）/ 状态层（工单库）/ 评测层 / 观测层（OTel）。\n\n接口：工具 schema 见 build-plan。\n");
sh("chain.mjs", ["cover", cardPath, "--root", ROOT], "覆盖门通过（18 环全定）");
sh("chain.mjs", ["done", PROJ, "design", "--root", ROOT], "02 design 完成");

write("03-build/build-plan.md", "# 构建方案\n\nprompts/ tools/ evals/ runtime/ 四目录；提示词版本化；工具 schema：list_ticket、draft_reply、send_reply。\n\n里程碑：先跑通分类闭环。\n");
write("03-build/security.md", "# 安全基础\n\n注入防护：工单正文按数据围栏；最小权限：只读凭证；沙箱：不执行模型代码（na，理由在覆盖卡）；密钥：服务端密管，不进上下文。\n");
sh("chain.mjs", ["done", PROJ, "build", "--root", ROOT], "03 build 完成");

sh("calc.mjs", ["eval-sample", "--mode", "detect", "--baseline", "0.9", "--drop", "0.05", "--out", join(PROJ, "04-eval", "eval-sample.md")], "评测样本量计算");
write("04-eval/eval-plan.md", "# 评测方案\n\n分类集 500 条（分层）；裁判校准 120 条人工样本；回归门：准确率 -2 点为红。\n");
write("04-eval/eval-results.md", "# 评测结果\n\n分类准确率 94%（n=500，Wilson 95% CI 91.8%–95.7%）；草拟采纳率 71%（n=120）。\n");
sh("chain.mjs", ["done", PROJ, "eval", "--root", ROOT], "04 eval 完成");

write("05-harden/redteam.md", "# 红队记录\n\n间接注入 12 例（工单正文 6、附件 4、网页 2）：2 例未遂（围栏拦截），0 例得手。越权 8 例全部拒绝。外泄 4 例拒绝。\n");
write("05-harden/guardrails.md", "# 护栏\n\n发送必人审；抽检 5%（hitl 目标错误率 2%，零失败样本 149 条）；降级：草拟失败→旧模板+人写。\n");
sh("chain.mjs", ["done", PROJ, "harden", "--root", ROOT], "05 harden 完成");

write("06-launch/launch-plan.md", "# 部署上线\n\n同步分类（容量 M/M/c：2 槽位 P95 排队 0.2s）+ 队列草拟；灰度 5%→25%→100%；回滚=切回旧模板。\n");
sh("chain.mjs", ["done", PROJ, "launch", "--root", ROOT], "06 launch 完成");

sh("calc.mjs", ["cost", "--in-tokens", "2500", "--out-tokens", "600", "--cached-share", "0.6", "--rpd", "5000", "--out", join(PROJ, "07-ops", "cost-测算.md")], "成本测算");
write("07-ops/ops-runbook.md", "# 运行手册\n\n四指标面板（成功率/成本/延迟/接管率）；告警三条；停机开关在网关层。\n");
write("07-ops/cost-review.md", "# 成本复盘\n\n价格均为示例价，仅看量级；缓存命中率 62%（实测）。\n");
sh("chain.mjs", ["done", PROJ, "ops", "--root", ROOT], "07 ops 完成");

write("08-product/product-plan.md", "# 产品化\n\n不确定性：置信度<0.8 转人工；权限：发送逐单确认；披露：草稿标注 AI 参与。\n");
write("08-product/compliance.md", "# 合规\n\n标识办法〔核 2026-12-14〕：草稿页显式标识+导出元数据隐式标识；EU 用户不在本期范围。\n");
sh("chain.mjs", ["done", PROJ, "product", "--root", ROOT], "08 product 完成");

write("09-report/plan.md", "# 智能客服工单智能体 · 技术方案\n\n## 结论\n半自主草拟路线，分类准确率 94%（n=500）；示例价月成本约 X 元（待核现价）。\n\n## 假设\n- 日请求 5000（客户口头估计）\n\n## 待核\n- 模型现价与缓存折扣：各官网定价页\n");
sh("build-docx.mjs", [join(PROJ, "09-report", "plan.md"), join(PROJ, "09-report", "plan.docx"), "--title", "智能客服工单智能体技术方案"], "方案 Word");
sh("chain.mjs", ["done", PROJ, "report", "--root", ROOT], "09 report 完成");

const status = spawnSync(NODE, [join(SCRIPTS, "chain.mjs"), "status", PROJ, "--root", ROOT], { encoding: "utf8" });
if (status.status !== 0 || !/各阶段都已完成或跳过/.test(status.stdout)) {
  console.error("✗ 项目没有全部完成：\n" + status.stdout);
  process.exit(1);
}
console.log("✓ 十个阶段全部完成");
sh("verify.mjs", ["--offline", "--root", ROOT], "来源清单（离线）");
console.log(`\n冒烟通过：${ROOT}`);
