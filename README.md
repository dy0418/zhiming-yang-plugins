# zhiming.yang-plugins（Cursor 插件市场）

由 `D:\workspace\imooc_agent\plugins` 复制并迁移为 [Cursor 插件市场](https://cursor.com/docs/reference/plugins) 格式，原目录未被修改。

## 目录结构

- `.cursor-plugin/marketplace.json` — 市场清单（含 `owner` 等 Cursor 必填项）
- `<插件名>/.cursor-plugin/plugin.json` — 单包清单（`userConfig` 已转为 `variables`）
- `<插件名>/skills/**/SKILL.md` — Agent 技能（格式与迁移前一致）
- 带 MCP 的插件仍使用根目录 `.mcp.json`（路径变量已改为 Cursor 约定）

## 在 Cursor 里导入

### 重要：Gitee URL 无法被 Cursor 识别

已核对：本仓库清单与 30 个插件的 `.cursor-plugin/plugin.json` 均有效（Gitee 上可正常 `git clone`）。

但 [Cursor 官方文档](https://cursor.com/docs/plugins) 写明，**从仓库 URL 导入团队/个人市场**仅支持：

- **GitHub**
- **GitLab**
- **Bitbucket**
- **Azure DevOps**

**不支持 Gitee**。把 `https://gitee.com/dy0418/zhiming.yang-plugins-marketplace.git` 填进「Import from GitHub / 从仓库导入」通常会失败或列表为空，这不是仓库格式问题，而是平台限制。

### 方式一：从磁盘导入（本机已有克隆时推荐）

1. 克隆或保持本仓库在本地，例如：  
   `C:\Users\Jimmy\.cursor\zhiming.yang-plugins-marketplace`
2. Cursor：**Customize → Plugins → Browse Marketplace → Add Marketplace → Import from Disk**
3. 选择上述目录的**根目录**（内含 `.cursor-plugin/marketplace.json` 的那一层）
4. 在 Personal 分段里应能看到 **zhiming.yang-plugins** 及子插件，按需安装  
5. 更新：在该目录 `git pull` 后，在 Cursor 里移除市场再 Import from Disk，或按 Cursor 当前版本说明刷新

若曾导入旧版市场且「全部插件加载失败」：多半是清单含 Cursor 不认识的字段（已用 `scripts/sanitize-cursor-schema.mjs` 修过）。请 **删除已添加的市场 → 重新 Import from Disk → Developer: Reload Window** 后再安装。

企业版若「从磁盘导入」不可用，需在 Dashboard → **允许导入本地插件** 中打开。

### 方式二：镜像到 GitHub（需要 URL 导入、团队市场时）

1. 在 GitHub 新建空仓库，把本仓库 `git push` 上去（`git remote add github …`）
2. Dashboard → **Plugins & MCPs → New marketplace → Import from a repository**，粘贴 **GitHub** URL  
   或 Customize 里用支持的 Git 托管 URL（不要用 Gitee）

### 方式三：扩展「Team Plugins」

安装 [cursor-team-plugins](https://github.com/mathieugun/cursor-team-plugins) 后，可在扩展里添加 **任意 Git URL**（含 Gitee），与 Cursor 内置市场并行使用。

### 方式四：只试某一个插件

将单个插件目录（含 `.cursor-plugin/plugin.json`）复制到 `~/.cursor/plugins/local/<插件名>/`，执行 **Developer: Reload Window**，在 Customize 中查看。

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