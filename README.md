# zhiming.yang-plugins（Cursor 插件市场）

由 `D:\workspace\imooc_agent\plugins` 复制并迁移为 [Cursor 插件市场](https://cursor.com/docs/reference/plugins) 格式，原目录未被修改。

## 目录结构

- `.cursor-plugin/marketplace.json` — 市场清单（含 `owner` 等 Cursor 必填项）
- `<插件名>/.cursor-plugin/plugin.json` — 单包清单（`userConfig` 已转为 `variables`）
- `<插件名>/skills/**/SKILL.md` — Agent 技能（格式与迁移前一致）
- 带 MCP 的插件仍使用根目录 `.mcp.json`（路径变量已改为 Cursor 约定）

## 在 Cursor 里导入

### 方式一：Git 仓库 URL（推荐）

1. 在本目录初始化 Git 并推到 GitHub / GitLab 等可访问的远端。
2. Cursor：**Customize → Plugins → Import marketplace**，粘贴仓库 URL。
3. 团队分发：Dashboard → **Settings → Plugins → Team Marketplaces → Import Marketplace**。

### 方式二：仅本地试用单个插件

将某个插件文件夹复制到 Cursor 本地插件目录后重载（以官方文档为准），或在该仓库中只安装其中一个子目录对应的包。

## 迁移说明（与 ZCode 的差异）

| 项目 | 本市场（Cursor） |
|------|------------------|
| MCP 插件根路径 | `${CURSOR_PLUGIN_ROOT}` |
| 工作区目录 | `${workspaceFolder}`（原 `${CLAUDE_PROJECT_DIR}`） |
| 插件持久化数据 | `${CURSOR_PLUGIN_ROOT}/.plugin-data`（原 `${CLAUDE_PLUGIN_DATA}`） |
| 用户配置 | 清单中的 `variables` + `${VAR}`（原 `userConfig` / `${user_config.*}`） |

带 MCP 的插件安装后，请在 **Plugins → Configure** 中填写密钥与通道配置（如 `industry-briefing`、`role-voice-tts`、`stock-investment-analyst` 等）。

## 重新执行迁移脚本

若又从 ZCode 源目录覆盖了本目录的副本，可在市场根目录执行：

```bash
node scripts/migrate-to-cursor.mjs
```

（脚本会删除根目录 `marketplace.json` 与各包下的 `.zcode-plugin/`，仅适用于**本 Cursor 市场目录**，不要对 `D:\workspace\imooc_agent\plugins` 运行。）