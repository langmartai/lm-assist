/**
 * Pure account quota & concurrency selector for Gemini Web and Antigravity Web.
 *
 * Ranks signed-in accounts by available rolling-window headroom (5h / weekly / daily)
 * and active task count while honoring explicit `preferredAccount` / `targetNode` pins.
 */
import type { GeminiTaskDoc } from './model';

export interface CapacityPolicy {
  maxConcurrentPerAccount: number;
  maxFiveHourUsedPct: number;
  maxWeeklyUsedPct: number;
  maxDailyUsedPct: number;
}

export const DEFAULT_CAPACITY_POLICY: CapacityPolicy = {
  maxConcurrentPerAccount: 1,
  maxFiveHourUsedPct: 85,
  maxWeeklyUsedPct: 92,
  maxDailyUsedPct: 95,
};

export interface AccountUsageMetrics {
  subscriptionTier: string | null;
  fiveHourlyUsedPct: number | null;
  fiveHourlyRemainingCredits: number | null;
  fiveHourlyRefreshAt: string | null;
  weeklyUsedPct: number | null;
  weeklyRemainingCredits: number | null;
  weeklyRefreshAt: string | null;
  dailyUsedPct: number | null;
  dailyRefreshAt: string | null;
  lastUpdated: string | null;
}

export interface AccountCapacityInput {
  profile: string;
  email?: string | null;
  label?: string | null;
  node?: string | null;
  hostname?: string | null;
  port?: number | null;
  enabled?: boolean;
  isDefault?: boolean;
  loggedIn: boolean;
  reachable?: boolean;
  cachedUsage?: { lastUpdated?: string | null; data?: unknown } | null;
}

export interface AccountCandidate {
  runtime: 'gemini' | 'antigravity-web';
  profile: string;
  email: string | null;
  label: string | null;
  node: string | null;
  hostname: string | null;
  port: number | null;
  isDefault: boolean;
  enabled: boolean;
  loggedIn: boolean;
  activeTaskCount: number;
  activeTaskIds: string[];
  usage: AccountUsageMetrics;
  headroomPct: number;
  usageKnown: boolean;
  eligible: boolean;
  reasons: string[];
}

function parsePct(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.min(100, Number(raw.toFixed(2))));
  }
  return null;
}

function parsePool(pool: unknown): { usedPct: number | null; remainingCredits: number | null; refreshAt: string | null } {
  if (!pool || typeof pool !== 'object') {
    return { usedPct: null, remainingCredits: null, refreshAt: null };
  }
  const p = pool as Record<string, unknown>;
  let usedPct = parsePct(p.percentUsed);
  if (usedPct === null && typeof p.percentageUsed === 'number' && Number.isFinite(p.percentageUsed)) {
    usedPct = Math.max(0, Math.min(100, Number((p.percentageUsed * 100).toFixed(2))));
  }
  const remainingCredits =
    typeof p.remainingCredits === 'number' && Number.isFinite(p.remainingCredits) ? p.remainingCredits : null;
  const refreshAt = typeof p.windowRefreshesAt === 'string' ? p.windowRefreshesAt : null;
  return { usedPct, remainingCredits, refreshAt };
}

export function extractGeminiUsageMetrics(
  cachedUsage: { lastUpdated?: string | null; data?: unknown } | null | undefined,
): AccountUsageMetrics {
  const empty: AccountUsageMetrics = {
    subscriptionTier: null,
    fiveHourlyUsedPct: null,
    fiveHourlyRemainingCredits: null,
    fiveHourlyRefreshAt: null,
    weeklyUsedPct: null,
    weeklyRemainingCredits: null,
    weeklyRefreshAt: null,
    dailyUsedPct: null,
    dailyRefreshAt: null,
    lastUpdated: cachedUsage?.lastUpdated ?? null,
  };
  const data = cachedUsage?.data;
  if (!data || typeof data !== 'object') return empty;
  const root = data as Record<string, unknown>;
  const limits = (root.usageLimits && typeof root.usageLimits === 'object'
    ? root.usageLimits
    : root) as Record<string, unknown>;

  const five = parsePool(limits.fiveHourly);
  const week = parsePool(limits.weekly);
  const day = parsePool(limits.daily);
  return {
    subscriptionTier: typeof limits.subscriptionTier === 'string' ? limits.subscriptionTier : null,
    fiveHourlyUsedPct: five.usedPct,
    fiveHourlyRemainingCredits: five.remainingCredits,
    fiveHourlyRefreshAt: five.refreshAt,
    weeklyUsedPct: week.usedPct,
    weeklyRemainingCredits: week.remainingCredits,
    weeklyRefreshAt: week.refreshAt,
    dailyUsedPct: day.usedPct,
    dailyRefreshAt: day.refreshAt,
    lastUpdated: cachedUsage?.lastUpdated ?? null,
  };
}

function accountKeyMatches(cand: Pick<AccountCapacityInput, 'profile' | 'email' | 'label'>, key: string): boolean {
  const k = key.trim().toLowerCase();
  if (!k) return false;
  return (
    cand.profile.toLowerCase() === k ||
    Boolean(cand.email && cand.email.toLowerCase() === k) ||
    Boolean(cand.label && cand.label.toLowerCase() === k)
  );
}

function activeTasksForAccount(
  tasks: readonly GeminiTaskDoc[],
  account: Pick<AccountCapacityInput, 'profile' | 'email' | 'label'>,
  runtimeFilter: 'gemini' | 'antigravity-web',
): GeminiTaskDoc[] {
  return tasks.filter((t) => {
    if (t.removed) return false;
    if (t.status !== 'running' && t.status !== 'waiting_for_user') return false;
    if (!t.assignment) return false;
    if (runtimeFilter === 'gemini') {
      if (t.assignment.runtime !== 'gemini-task' && t.assignment.runtime !== 'gemini-chat') return false;
    } else if (t.assignment.runtime !== 'antigravity-web') {
      return false;
    }
    if (!t.assignment.account) return false;
    return accountKeyMatches(account, t.assignment.account);
  });
}

function computeHeadroom(usage: AccountUsageMetrics): { headroomPct: number; usageKnown: boolean } {
  const rem: number[] = [];
  if (usage.fiveHourlyUsedPct !== null) rem.push(Math.max(0, 100 - usage.fiveHourlyUsedPct));
  if (usage.weeklyUsedPct !== null) rem.push(Math.max(0, 100 - usage.weeklyUsedPct));
  if (usage.dailyUsedPct !== null) rem.push(Math.max(0, 100 - usage.dailyUsedPct));
  if (rem.length === 0) {
    // Unknown usage on a logged-in account gets a neutral score so it can still be scheduled
    // behind accounts with confirmed higher headroom.
    return { headroomPct: 50, usageKnown: false };
  }
  return { headroomPct: Number(Math.min(...rem).toFixed(2)), usageKnown: true };
}

export function evaluateGeminiAccounts(
  accounts: readonly AccountCapacityInput[],
  allTasks: readonly GeminiTaskDoc[],
  policy: Partial<CapacityPolicy> = {},
): AccountCandidate[] {
  const p: CapacityPolicy = { ...DEFAULT_CAPACITY_POLICY, ...policy };
  return accounts.map((acc) => {
    const enabled = acc.enabled !== false;
    const usage = extractGeminiUsageMetrics(acc.cachedUsage);
    const active = activeTasksForAccount(allTasks, acc, 'gemini');
    const { headroomPct, usageKnown } = computeHeadroom(usage);
    const reasons: string[] = [];
    if (!enabled) reasons.push('disabled');
    if (!acc.loggedIn) reasons.push('not-logged-in');
    if (acc.reachable === false) reasons.push('unreachable');
    if (active.length >= p.maxConcurrentPerAccount) {
      reasons.push(`at-concurrency-limit (${active.length}/${p.maxConcurrentPerAccount})`);
    }
    if (usage.fiveHourlyUsedPct !== null && usage.fiveHourlyUsedPct >= p.maxFiveHourUsedPct) {
      reasons.push(`5h-limit (${usage.fiveHourlyUsedPct}% >= ${p.maxFiveHourUsedPct}%)`);
    }
    if (usage.weeklyUsedPct !== null && usage.weeklyUsedPct >= p.maxWeeklyUsedPct) {
      reasons.push(`weekly-limit (${usage.weeklyUsedPct}% >= ${p.maxWeeklyUsedPct}%)`);
    }
    if (usage.dailyUsedPct !== null && usage.dailyUsedPct >= p.maxDailyUsedPct) {
      reasons.push(`daily-limit (${usage.dailyUsedPct}% >= ${p.maxDailyUsedPct}%)`);
    }
    return {
      runtime: 'gemini',
      profile: acc.profile,
      email: acc.email ?? null,
      label: acc.label ?? null,
      node: acc.node ?? null,
      hostname: acc.hostname ?? null,
      port: acc.port ?? null,
      isDefault: Boolean(acc.isDefault),
      enabled,
      loggedIn: acc.loggedIn,
      activeTaskCount: active.length,
      activeTaskIds: active.map((t) => t.name),
      usage,
      headroomPct,
      usageKnown,
      eligible: reasons.length === 0,
      reasons,
    };
  });
}

export interface AntigravityRateLimitSnapshotInput {
  profile: string;
  email?: string | null;
  node?: string | null;
  port?: number | null;
  planName?: string | null;
  lastUpdated?: string | null;
  lowestFiveHourPercent?: number | null;
  earliestFiveHourResetAt?: string | null;
  lowestWeeklyPercent?: number | null;
  earliestWeeklyResetAt?: string | null;
}

export function evaluateAntigravityAccounts(
  snapshots: readonly AntigravityRateLimitSnapshotInput[],
  allTasks: readonly GeminiTaskDoc[],
  policy: Partial<CapacityPolicy> = {},
): AccountCandidate[] {
  const p: CapacityPolicy = { ...DEFAULT_CAPACITY_POLICY, ...policy };
  return snapshots.map((s) => {
    const fiveUsed = typeof s.lowestFiveHourPercent === 'number' ? Math.max(0, 100 - s.lowestFiveHourPercent) : null;
    const weekUsed = typeof s.lowestWeeklyPercent === 'number' ? Math.max(0, 100 - s.lowestWeeklyPercent) : null;
    const usage: AccountUsageMetrics = {
      subscriptionTier: s.planName ?? null,
      fiveHourlyUsedPct: fiveUsed,
      fiveHourlyRemainingCredits: null,
      fiveHourlyRefreshAt: s.earliestFiveHourResetAt ?? null,
      weeklyUsedPct: weekUsed,
      weeklyRemainingCredits: null,
      weeklyRefreshAt: s.earliestWeeklyResetAt ?? null,
      dailyUsedPct: null,
      dailyRefreshAt: null,
      lastUpdated: s.lastUpdated ?? null,
    };
    const active = activeTasksForAccount(allTasks, { profile: s.profile, email: s.email }, 'antigravity-web');
    const { headroomPct, usageKnown } = computeHeadroom(usage);
    const reasons: string[] = [];
    if (active.length >= p.maxConcurrentPerAccount) {
      reasons.push(`at-concurrency-limit (${active.length}/${p.maxConcurrentPerAccount})`);
    }
    if (fiveUsed !== null && fiveUsed >= p.maxFiveHourUsedPct) {
      reasons.push(`5h-limit (${fiveUsed}% >= ${p.maxFiveHourUsedPct}%)`);
    }
    if (weekUsed !== null && weekUsed >= p.maxWeeklyUsedPct) {
      reasons.push(`weekly-limit (${weekUsed}% >= ${p.maxWeeklyUsedPct}%)`);
    }
    return {
      runtime: 'antigravity-web',
      profile: s.profile,
      email: s.email ?? null,
      label: null,
      node: s.node ?? null,
      hostname: null,
      port: s.port ?? null,
      isDefault: false,
      enabled: true,
      loggedIn: true,
      activeTaskCount: active.length,
      activeTaskIds: active.map((t) => t.name),
      usage,
      headroomPct,
      usageKnown,
      eligible: reasons.length === 0,
      reasons,
    };
  });
}

export function sortAccountCandidates(candidates: readonly AccountCandidate[]): AccountCandidate[] {
  return [...candidates].sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    if (b.headroomPct !== a.headroomPct) return b.headroomPct - a.headroomPct;
    if (a.activeTaskCount !== b.activeTaskCount) return a.activeTaskCount - b.activeTaskCount;
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    return a.profile.localeCompare(b.profile);
  });
}

export function selectBestAccountForTask(
  task: Pick<GeminiTaskDoc, 'preferredAccount' | 'targetNode'>,
  candidates: readonly AccountCandidate[],
):
  | { ok: true; account: AccountCandidate; ranked: AccountCandidate[] }
  | { ok: false; reason: string; ranked: AccountCandidate[] } {
  let pool = [...candidates];
  if (task.targetNode && task.targetNode.trim()) {
    const wantNode = task.targetNode.trim().toLowerCase();
    const matched = pool.filter(
      (c) =>
        (c.node && c.node.toLowerCase() === wantNode) ||
        (c.hostname && c.hostname.toLowerCase() === wantNode),
    );
    if (matched.length === 0) {
      return {
        ok: false,
        reason: `no account found on targetNode "${task.targetNode}"`,
        ranked: sortAccountCandidates(pool),
      };
    }
    pool = matched;
  }

  if (task.preferredAccount && task.preferredAccount.trim()) {
    const wantAcc = task.preferredAccount.trim();
    const matched = pool.filter((c) => accountKeyMatches(c, wantAcc));
    const ranked = sortAccountCandidates(matched);
    if (ranked.length === 0) {
      return {
        ok: false,
        reason: `preferredAccount "${wantAcc}" not found`,
        ranked: sortAccountCandidates(pool),
      };
    }
    if (!ranked[0].eligible) {
      return {
        ok: false,
        reason: `preferredAccount "${wantAcc}" unavailable: ${ranked[0].reasons.join(', ')}`,
        ranked,
      };
    }
    return { ok: true, account: ranked[0], ranked };
  }

  const ranked = sortAccountCandidates(pool);
  const pick = ranked.find((c) => c.eligible);
  if (!pick) {
    const detail = ranked.map((c) => `${c.profile}: ${c.reasons.join('/')}`).join('; ') || 'no accounts registered';
    return { ok: false, reason: `no eligible account with available quota (${detail})`, ranked };
  }
  return { ok: true, account: pick, ranked };
}
