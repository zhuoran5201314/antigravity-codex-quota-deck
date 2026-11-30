# Codex 额度自动守卫与参数同步规则

当你准备通过 `cospan` 向 `codex` 派发任何任务（`send` / `ask` / `continue`）之前，**必须先运行一次零 Token 消耗的额度守卫检查脚本**：

```bash
node "~/.gemini/config/plugins/codex-quota-deck/scripts/check-quota.mjs" --consume-bypass
```

（在 Windows PowerShell 中使用 `node "$env:USERPROFILE\.gemini\config\plugins\codex-quota-deck\scripts\check-quota.mjs" --consume-bypass`；若只是帮用户查询额度而不派发任务，去掉 `--consume-bypass`。）

## 严格按脚本返回的 JSON `guard` 字段执行

1. **优先级顺序**：
   - 用户在当前对话中明确指定的模型/推理强度/权限 > 额度守卫自动降档/熔断 > 看板写入 `~/.cospan/config.json` 与 `~/.cospan/quota-policy.json` 的默认配置。
2. **`guard.action === "allow"`（`min(5h剩余, 7天剩余) >= warnThreshold`，默认 `>= 20%`）**：
   - 正常调用 `cospan`。若用户未在当次消息中显式指定，则遵循 `guard.effectiveModel`、`guard.effectiveEffort` 与 `guard.defaultPermission`（`readonly` 时附带 `--readonly`）。
3. **`guard.action === "downgrade"`（介于 `stopThreshold` 与 `warnThreshold` 之间，默认 `10%–20%`）**：
   - 自动将本次调用的推理强度降档为 `--effort <guard.effectiveEffort>`（默认 `low`）。
   - 在回复用户时**主动提醒**当前 Codex 5 小时剩余百分比、7 天周剩余百分比、距重置倒计时，以及“已自动降低推理强度以节省额度”。
4. **`guard.action === "block"`（低于 `stopThreshold`，默认 `< 10%` 且未开启单次放行）**：
   - **立即停止派发本次 Codex 任务，不得调用 `codex`**。
   - 明确提醒用户当前 5 小时 / 7 天剩余百分比、重置倒计时与 Credits 余额，并询问用户：是改由 Antigravity 直接完成，还是在左侧「Codex 额度」看板中点击「单次放行」（或直接回复确认放行）后再调用。
5. **`guard.action === "bypass"`（用户在看板中点击了「单次放行」）**：
   - 放行本次调用并默认使用 `--effort <guard.effectiveEffort>`（`low`），`--consume-bypass` 会自动将该一次性开关重置为 `false`。
