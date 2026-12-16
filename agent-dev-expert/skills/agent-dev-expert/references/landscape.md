# 生态快照：2026-12-14

这份快照记录 2026-12-14 对官方原文/release 的核验结果。超过 30 天或关系选型时，先跑 `node scripts/verify.mjs` 复核；「manual」条目只能人工打开核对。价格一律未核验。

## 协议

- **MCP**：最新稳定规范 **2026-07-28**〔核：modelcontextprotocol/modelcontextprotocol release〕；上一稳定版 2025-11-25；规范按日期版本化，客户端与服务器靠版本协商兼容。站点 modelcontextprotocol.io（本机直连超时，规范正文人工打开）。
- **AGENTS.md**：面向编码智能体的仓库说明开放格式，60k+ 开源项目在用〔核：agents.md〕。
- **A2A**：agent 互操作协议〔转：生态早期，未核验当前状态〕。

## 框架（release 均为 2026-12-14 经 GitHub API 核验）

| 框架 | 最新版本 | 发布日 | 状态 |
|---|---|---|---|
| LangGraph | 1.3.3 | 2026-12-12 | 活跃 |
| OpenAI Agents SDK | v0.27.0 | 2026-12-09 | 活跃 |
| Microsoft Agent Framework | python-1.27.0 | 2026-12-08 | 活跃；SK/AutoGen 的继任者，提供迁移指南〔核〕 |
| **AutoGen** | — | — | **已归档，官方建议迁移到 MAF**〔核：官方文档〕 |
| CrewAI | 1.15.52 | 2026-12-11 | 活跃 |
| Google ADK | adk-python v2.16.1 | 2026-12-09 | 活跃；ADK Kotlin 2.0 带 graph workflows〔核〕 |
| Pydantic AI | v2.81.0 | 2026-12-11 | 活跃 |
| Agno | v3.3.3 | 2026-12-11 | 活跃 |
| Mastra | @mastra/core 1.89.0 | 2026-12-10 | 活跃 |
| smolagents | v1.26.0 | 2026-05-29 | 更新偏慢，选型先查活跃度 |
| Claude Agent SDK | pip claude-agent-sdk | — | Python SDK，自动捆绑 Claude Code CLI〔核：README〕 |

## 模型阵容（阵容已核，价格未核）

- **智谱 GLM**〔核：docs.bigmodel.cn〕：GLM-5.4（New）、GLM-5.3-Flash/FlashX、GLM-5.3、GLM-5.2、GLM-OCR、GLM-Image；深度思考、工具调用、上下文缓存、结构化输出、联网搜索、批量处理；Managed Agents（Beta）。
- **DeepSeek**〔核：api-docs.deepseek.com〕：模型名 `deepseek-flash`（由 DeepSeek-V4.1-Flash-1017 服务）与 `deepseek-v4-pro`；旧名（deepseek-v4-flash 等）已退役仍可调用；提供 Anthropic 兼容端点。
- **Qwen**：Qwen3 家族〔核：经 Qwen3Guard 博客证实〕；另有 Qwen3Guard 安全护栏模型（基于 Qwen3、token 流实时判定）〔核〕。在售型号人工核对（qwen.ai 本机超时）。
- **OpenAI / Anthropic / Google**：阵容与上下文窗口人工核对（platform.openai.com 本机 403；docs.claude.com 模型页脚本渲染提不出型号；ai.google.dev 本机超时）〔manual〕。

## 编码智能体

Claude Code〔核〕、Codex CLI〔核〕、OpenCode（任意模型、200+ providers）〔核〕、Aider〔核〕、Windsurf（Cascade；文档含 Agent Client Protocol preview）〔核〕；Cursor、Copilot、Gemini CLI、Cline〔转〕。

## 语音与计算机使用

Pipecat（开源语音/多模态框架，150+ 服务，Pipecat Cloud）〔核〕、LiveKit Agents〔核〕、Vapi（有 MCP server）〔核〕、Retell〔核〕；OpenAI Realtime API〔转〕。Browser Use（浏览器 agent 库，1.0.12）〔核〕；Playwright MCP、Browserbase、Claude Computer Use、OpenAI CUA〔转〕。

## 评测与观测

OpenTelemetry GenAI 语义约定（gen_ai.*）〔核〕；Langfuse（开源可自托管）〔核〕、LangSmith〔核〕、Braintrust〔核〕；W&B Weave、Arize Phoenix、Helicone、AgentOps〔转〕。

## 护栏与运行时

NeMo Guardrails v0.25.0（2026-11-19）〔核〕；Qwen3Guard〔核〕；Guardrails AI、Llama Guard〔转〕。E2B（AI 代码沙箱，开源基础设施）〔核〕；Daytona、Modal、Docker〔转〕。记忆：Letta（0.16.8，更新偏慢）〔核〕、Mem0〔核〕、Zep〔核〕。检索：pgvector〔核〕、Qdrant〔核〕；Weaviate、Milvus、Pinecone〔转〕。低代码平台：n8n 3.5.6〔核〕、Dify 1.21.0〔核〕、Coze〔核〕；Zapier、Make〔转〕。

## 法规时间线

- 《生成式人工智能服务管理暂行办法》：七部门令第 15 号，2023-07-10 公布，**2023-08-15 施行**〔核：网信办原文〕。
- 《人工智能生成合成内容标识办法》：国信办通字〔2025〕2号，2025-03-14 印发，**2025-09-01 施行**〔核：网信办原文〕。
- **EU AI Act**：2024-08-01 生效；大部分条款 **2026-08-02** 开始适用（Art 113），存量合成内容系统须在当日满足 Art 50(2)；Annex III 高风险义务 **2027-12-02**（Art 113(c)）〔核：AI Act Explorer 时间线页；条文以 EUR-Lex 原文为准〕。

## 本机抓取备注（2026-12-14）

直连可达且标记通过：GitHub（页面与 API）、docs.claude.com、openai.github.io、langchain-ai.github.io、microsoft.github.io、docs.pipecat.ai、docs.livekit.io、docs.browser-use.com、e2b.dev、docs.letta.com、docs.mem0.ai、help.getzep.com、qdrant.tech、docs.n8n.io、docs.dify.ai、coze.com、docs.bigmodel.cn、api-docs.deepseek.com、qwenlm.github.io、www.cac.gov.cn、artificialintelligenceact.eu、eur-lex.europa.eu、opentelemetry.io、langfuse.com、docs.smith.langchain.com、braintrust.dev、opencode.ai、docs.windsurf.com、aider.chat、docs.vapi.ai、docs.retellai.com、strandsagents.com、google.github.io。
抓不到：modelcontextprotocol.io 与 qwen.ai、ai.google.dev（连接超时）、platform.openai.com（403）、guardrailsai.com/docs（404）、huggingface.co/docs（超时）。这些进 sources.json 的 manual 或改用仓库 release 核验。
