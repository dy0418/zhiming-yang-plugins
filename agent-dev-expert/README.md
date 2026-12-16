# agent-dev-expert · Agent 开发全链路技术专家

面向要造 Agent 的工程团队、要引入 Agent 的企业、Agent 创业者与学习者：把一个具体的问题变成有依据的判断，把一个具体的项目变成照着能执行的方案。

## 结构

- **六段十八环**（立项 → 设计 → 构建 → 验证 → 运行 → 产品）是链路地图；**十个阶段**（00-brief … 09-report）是项目流程，带产物门与覆盖门。
- `scripts/chain.mjs`：项目进度与覆盖卡检查（设计阶段的十八环必须全有结论才能标记完成）。
- `scripts/products.mjs`：Agent 全产品登记表（13 品类、83 条，2026-12-14 快照，核/转/线证据标记）。
- `scripts/calc.mjs`：16 个计算器——token 成本、缓存、批处理、路由、上下文预算、延迟、RAG、复合成功率、评测样本、A/B、人审抽检、并发排队、限流、沙箱、观测存储、ROI。
- `scripts/verify.mjs`：来源复核（49 条来源清单，MCP 规范版本钉死在 release 上）。
- `scripts/build-docx.mjs`：方案 Markdown 转 Word。
- `references/`：11 篇专题（链路、流程、产品格局、模式库、评测、安全、合规、答疑、核验规则、脚本指南、生态快照）+ 10 篇阶段手册。

## 事实纪律

版本、规范日期、法规时间线带核验日期（快照 2026-12-14，含：MCP 最新稳定规范 2026-07-28、AutoGen 已归档指向 Microsoft Agent Framework、GLM-5/DeepSeek V4 阵容、中国两办法与 EU AI Act 时间线）；**价格与配额一律不写进结论**，只给核验入口。快照超过 30 天先跑 `verify.mjs`。

## 测试

```shell
node --test "test/*.test.mjs"   # 单元与 CLI 测试
node test/smoke.mjs             # 端到端：建项目 → 覆盖门 → 评测 → 报告 Word
```
