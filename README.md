# Codex Quota Deck (`codex-quota-deck`)

Google Antigravity 左侧边栏插件：实时监控本机 Codex 剩余额度（5 小时窗口、7 天周窗口与 Credits 余额），支持在侧边栏直接切换下次调用的默认模型与推理强度（实时写回 `~/.cospan/config.json`），并配合全局守卫规则自动执行分级降档与熔断保护。

## 运行界面预览

![Codex Quota Deck 运行界面预览](docs/preview.png)

## 核心能力

- **纯 Codex 额度监控（零 Token 消耗）**：只读扫描本机 `~/.codex/sessions/` 最新会话快照，展示 5 小时 / 7 天剩余百分比、精确重置倒计时与 Credits 余额。
- **调用参数实时控制**：在左侧「插件 → Codex 额度」面板中切换默认模型（`gpt-6.2-sol`、`sol`、`terra`、`astra`、`luna`、`inherit`）与推理强度（`low` / `medium` / `high` / `xhigh`）。
- **自动额度守卫规则**（判定口径 `min(5h剩余, 7天剩余)`）：
  - `>= 20%`：正常调用
  - `10%–20%`：自动降档为 `low` 并主动提醒剩余额度与重置倒计时
  - `< 10%`：熔断停止派发新任务并提醒，支持在看板中一键「单次放行」
- **零外部依赖**：纯 Node.js（`>= 20`）标准库 + 离线原生前端，跨 Windows / macOS / Linux 通用。

## 快速部署（任意电脑）

### 前置条件
- Node.js `>= 20.0.0`
- 本机已登录的 Codex CLI 与已安装的 [Cospan](https://github.com/keli-wen/cospan)

### 安装步骤

1. 将本仓库完整放入 Antigravity 全局插件目录（确保目录名仅一层 `codex-quota-deck`）：
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\codex-quota-deck`
   - **macOS / Linux**：`~/.gemini/config/plugins/codex-quota-deck`
2. 运行一键适配脚本（自动将 `sidecar.json` 绑定到当前电脑的 `node` 绝对路径并初始化策略文件）：
   ```bash
   # Windows (PowerShell)
   node "$env:USERPROFILE\.gemini\config\plugins\codex-quota-deck\setup.mjs"

   # macOS / Linux
   node ~/.gemini/config/plugins/codex-quota-deck/setup.mjs
   ```
3. 可选本地自测：
   ```bash
   node ~/.gemini/config/plugins/codex-quota-deck/sidecars/deck/server.mjs --test
   ```
4. 完全退出并重启 Antigravity，即可在左侧「插件」栏看到 **`Codex 额度`** 入口。
