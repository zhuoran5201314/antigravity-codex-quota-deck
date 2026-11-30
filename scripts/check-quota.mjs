#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const COSPAN_DIR = path.join(os.homedir(), '.cospan');
export const COSPAN_CONFIG_PATH = path.join(COSPAN_DIR, 'config.json');
export const QUOTA_POLICY_PATH = path.join(COSPAN_DIR, 'quota-policy.json');
export const CODEX_SESSIONS_DIR = path.join(os.homedir(), '.codex', 'sessions');
export const TRAJECTORIES_DIR = path.join(COSPAN_DIR, 'trajectories');

export const ALLOWED_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);
export const ALLOWED_PERMS = new Set(['readonly', 'writable']);

export const DEFAULT_POLICY = Object.freeze({
  warnThreshold: 20,
  stopThreshold: 10,
  downgradeEffort: 'low',
  defaultPermission: 'readonly',
  oneTimeBypass: false,
});

function atomicWriteJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function safeReadJson(filePath, fallback) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function formatCountdown(resetsAtSec, nowSec = Math.floor(Date.now() / 1000)) {
  if (!Number.isFinite(resetsAtSec) || resetsAtSec <= 0) return '未知';
  const diff = Math.floor(resetsAtSec - nowSec);
  if (diff <= 0) return '已重置';
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  if (days > 0) return `${days}天 ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

function normalizeWindow(win, nowSec) {
  if (!win || typeof win !== 'object') return null;
  const resetsAt = Number(win.resets_at || 0);
  const windowMinutes = Number(win.window_minutes || 0);
  const resetPassed = resetsAt > 0 && nowSec >= resetsAt;
  const rawUsed = Number(win.used_percent ?? 0);
  const usedPercent = resetPassed ? 0 : Math.max(0, Math.min(100, Number(rawUsed.toFixed(1))));
  const remainingPercent = Number((100 - usedPercent).toFixed(1));
  return {
    usedPercent,
    remainingPercent,
    windowMinutes,
    resetsAt: resetsAt || null,
    resetPassed,
    resetsInText: formatCountdown(resetsAt, nowSec),
  };
}

function collectRecentSessionFiles(rootDir, maxFiles = 12) {
  const results = [];
  if (!fs.existsSync(rootDir)) return results;

  function walk(dir, depth) {
    if (results.length >= maxFiles * 3 || depth > 5) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const stat = fs.statSync(full);
          results.push({ path: full, mtimeMs: stat.mtimeMs });
        } catch {
          // skip unreadable file
        }
      }
    }
  }

  walk(rootDir, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, maxFiles);
}

export function readCodexQuotaSnapshot(nowSec = Math.floor(Date.now() / 1000)) {
  const files = collectRecentSessionFiles(CODEX_SESSIONS_DIR, 12);
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file.path, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line || !line.includes('"rate_limits"')) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const rl = parsed?.payload?.rate_limits;
      if (!rl || (!rl.primary && !rl.secondary)) continue;

      const primary = normalizeWindow(rl.primary, nowSec);
      const secondary = normalizeWindow(rl.secondary, nowSec);
      const credits = rl.credits
        ? {
            hasCredits: Boolean(rl.credits.has_credits),
            unlimited: Boolean(rl.credits.unlimited),
            balance:
              rl.credits.balance != null ? Number(Number(rl.credits.balance).toFixed(2)) : null,
          }
        : null;

      return {
        found: true,
        sourceFile: file.path,
        snapshotAt: parsed.timestamp || new Date(file.mtimeMs).toISOString(),
        planType: rl.plan_type || null,
        primary,
        secondary,
        credits,
        rateLimitReachedType: rl.rate_limit_reached_type || null,
      };
    }
  }

  return {
    found: false,
    sourceFile: null,
    snapshotAt: null,
    planType: null,
    primary: null,
    secondary: null,
    credits: null,
    rateLimitReachedType: null,
  };
}

export function readCospanConfig() {
  const raw = safeReadJson(COSPAN_CONFIG_PATH, {});
  const codex = raw?.defaults?.codex || {};
  return {
    raw,
    model: typeof codex.model === 'string' && codex.model.trim() ? codex.model.trim() : 'gpt-6.2-sol',
    effort: ALLOWED_EFFORTS.has(codex.effort) ? codex.effort : 'high',
  };
}

export function writeCospanConfig({ model, effort }) {
  const current = safeReadJson(COSPAN_CONFIG_PATH, {});
  if (!current.defaults || typeof current.defaults !== 'object') current.defaults = {};
  if (!current.defaults.codex || typeof current.defaults.codex !== 'object') {
    current.defaults.codex = {};
  }
  if (typeof model === 'string' && model.trim()) {
    current.defaults.codex.model = model.trim();
  }
  if (typeof effort === 'string' && ALLOWED_EFFORTS.has(effort)) {
    current.defaults.codex.effort = effort;
  }
  atomicWriteJson(COSPAN_CONFIG_PATH, current);
  return readCospanConfig();
}

export function readQuotaPolicy() {
  const raw = safeReadJson(QUOTA_POLICY_PATH, {});
  let warnThreshold = Number(raw.warnThreshold ?? DEFAULT_POLICY.warnThreshold);
  let stopThreshold = Number(raw.stopThreshold ?? DEFAULT_POLICY.stopThreshold);
  if (!Number.isFinite(warnThreshold)) warnThreshold = DEFAULT_POLICY.warnThreshold;
  if (!Number.isFinite(stopThreshold)) stopThreshold = DEFAULT_POLICY.stopThreshold;
  warnThreshold = Math.max(5, Math.min(90, Math.round(warnThreshold)));
  stopThreshold = Math.max(1, Math.min(warnThreshold - 1, Math.round(stopThreshold)));

  return {
    warnThreshold,
    stopThreshold,
    downgradeEffort: ALLOWED_EFFORTS.has(raw.downgradeEffort)
      ? raw.downgradeEffort
      : DEFAULT_POLICY.downgradeEffort,
    defaultPermission: ALLOWED_PERMS.has(raw.defaultPermission)
      ? raw.defaultPermission
      : DEFAULT_POLICY.defaultPermission,
    oneTimeBypass: Boolean(raw.oneTimeBypass),
  };
}

export function writeQuotaPolicy(patch = {}) {
  const cur = readQuotaPolicy();
  const next = { ...cur, ...patch };
  let warn = Number(next.warnThreshold);
  let stop = Number(next.stopThreshold);
  if (!Number.isFinite(warn)) warn = cur.warnThreshold;
  if (!Number.isFinite(stop)) stop = cur.stopThreshold;
  warn = Math.max(5, Math.min(90, Math.round(warn)));
  stop = Math.max(1, Math.min(warn - 1, Math.round(stop)));

  const sanitized = {
    warnThreshold: warn,
    stopThreshold: stop,
    downgradeEffort: ALLOWED_EFFORTS.has(next.downgradeEffort)
      ? next.downgradeEffort
      : cur.downgradeEffort,
    defaultPermission: ALLOWED_PERMS.has(next.defaultPermission)
      ? next.defaultPermission
      : cur.defaultPermission,
    oneTimeBypass: Boolean(next.oneTimeBypass),
  };
  atomicWriteJson(QUOTA_POLICY_PATH, sanitized);
  return sanitized;
}

export function evaluateQuotaGuard({
  quota,
  cospanConfig,
  policy,
  consumeBypass = false,
} = {}) {
  const q = quota || readCodexQuotaSnapshot();
  const cfg = cospanConfig || readCospanConfig();
  const pol = policy || readQuotaPolicy();

  const rem5h = q.primary ? q.primary.remainingPercent : null;
  const rem7d = q.secondary ? q.secondary.remainingPercent : null;

  let effectiveRemaining = null;
  let bottleneck = null;
  if (rem5h !== null && rem7d !== null) {
    if (rem5h <= rem7d) {
      effectiveRemaining = rem5h;
      bottleneck = '5h';
    } else {
      effectiveRemaining = rem7d;
      bottleneck = '7d';
    }
  } else if (rem5h !== null) {
    effectiveRemaining = rem5h;
    bottleneck = '5h';
  } else if (rem7d !== null) {
    effectiveRemaining = rem7d;
    bottleneck = '7d';
  }

  let action = 'allow';
  let effectiveEffort = cfg.effort;
  let reason = '额度充裕，按配置正常调用';
  let bypassConsumed = false;

  if (effectiveRemaining === null) {
    action = 'allow';
    reason = '尚未检测到本地 Codex 额度快照，按配置正常调用';
  } else if (effectiveRemaining < pol.stopThreshold) {
    if (pol.oneTimeBypass) {
      action = 'bypass';
      effectiveEffort = pol.downgradeEffort;
      reason = `已启用单次放行（${bottleneck === '5h' ? '5小时' : '7天周'}窗口剩余 ${effectiveRemaining}% < ${pol.stopThreshold}%），本次以 ${pol.downgradeEffort} 放行`;
      if (consumeBypass) {
        writeQuotaPolicy({ oneTimeBypass: false });
        bypassConsumed = true;
      }
    } else {
      action = 'block';
      effectiveEffort = null;
      reason = `${bottleneck === '5h' ? '5小时' : '7天周'}窗口剩余 ${effectiveRemaining}%（低于熔断线 ${pol.stopThreshold}%），已停止派发新任务`;
    }
  } else if (effectiveRemaining < pol.warnThreshold) {
    action = 'downgrade';
    effectiveEffort = pol.downgradeEffort;
    reason = `${bottleneck === '5h' ? '5小时' : '7天周'}窗口剩余 ${effectiveRemaining}%（处于 ${pol.stopThreshold}%–${pol.warnThreshold}% 区间），已自动降档为 ${pol.downgradeEffort}`;
  }

  return {
    action,
    effectiveRemaining,
    bottleneck,
    configuredModel: cfg.model,
    configuredEffort: cfg.effort,
    effectiveModel: cfg.model,
    effectiveEffort,
    defaultPermission: pol.defaultPermission,
    warnThreshold: pol.warnThreshold,
    stopThreshold: pol.stopThreshold,
    oneTimeBypass: bypassConsumed ? false : pol.oneTimeBypass,
    bypassConsumed,
    reason,
  };
}

export function readRecentCodexJobs(limit = 5) {
  const jobs = [];
  if (!fs.existsSync(TRAJECTORIES_DIR)) return jobs;

  let repoDirs;
  try {
    repoDirs = fs.readdirSync(TRAJECTORIES_DIR, { withFileTypes: true });
  } catch {
    return jobs;
  }

  for (const repoEntry of repoDirs) {
    if (!repoEntry.isDirectory()) continue;
    const jobsDir = path.join(TRAJECTORIES_DIR, repoEntry.name, 'jobs');
    if (!fs.existsSync(jobsDir)) continue;
    let files;
    try {
      files = fs.readdirSync(jobsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith('.json') || !f.name.startsWith('codex-')) continue;
      const full = path.join(jobsDir, f.name);
      const data = safeReadJson(full, null);
      if (!data || typeof data !== 'object') continue;
      const updatedMs =
        Date.parse(data.finished_at || data.updated_at || data.started_at || '') ||
        (() => {
          try {
            return fs.statSync(full).mtimeMs;
          } catch {
            return 0;
          }
        })();
      const rawPrompt = String(data.prompt || data.summary || data.id || f.name).replace(/\s+/g, ' ').trim();
      jobs.push({
        id: data.id || f.name.replace(/\.json$/, ''),
        status: String(data.status || 'unknown').toUpperCase(),
        model: data.model || data.resolved_model || 'gpt-6.2-sol',
        effort: data.effort || data.resolved_effort || '-',
        readonly: Boolean(data.readonly),
        promptExcerpt: rawPrompt.length > 44 ? rawPrompt.slice(0, 44) + '…' : rawPrompt,
        updatedAt: updatedMs ? new Date(updatedMs).toISOString() : null,
        updatedMs,
        durationMs: typeof data.duration_ms === 'number' ? data.duration_ms : null,
        totalTokens: data.usage?.total_tokens ?? null,
      });
    }
  }

  jobs.sort((a, b) => b.updatedMs - a.updatedMs);
  return jobs.slice(0, limit).map(({ updatedMs: _omit, ...rest }) => rest);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const consumeBypass = process.argv.includes('--consume-bypass');
  const quota = readCodexQuotaSnapshot();
  const cospanConfig = readCospanConfig();
  const policy = readQuotaPolicy();
  const guard = evaluateQuotaGuard({ quota, cospanConfig, policy, consumeBypass });
  console.log(
    JSON.stringify(
      {
        quota,
        policy: readQuotaPolicy(),
        cospanConfig: { model: cospanConfig.model, effort: cospanConfig.effort },
        guard,
      },
      null,
      2
    )
  );
}
