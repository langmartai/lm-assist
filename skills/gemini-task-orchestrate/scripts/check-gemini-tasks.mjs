#!/usr/bin/env node
/**
 * Snapshot monitor for the lm-assist Gemini Task System:
 *   - Scheduler state (`gemini-task-scheduler`)
 *   - Rolling 5h & weekly account quotas (Gemini & Antigravity Web)
 *   - Task queue counts, active/ready/blocked/stuck tasks & sub-task steps
 *   - Observed sessions summary
 *
 * Usage:
 *   node skills/gemini-task-orchestrate/scripts/check-gemini-tasks.mjs [options]
 *
 * Options:
 *   --port <port>     Core API port (default: $API_PORT or 3100)
 *   --host <host>     Core API host (default: 127.0.0.1)
 *   --token <token>   Override x-api-key (default: read ~/.lm-assist/api-token)
 *   --refresh         Force live quota refresh (?refresh=1 on /gemini-tasks/capacity)
 *   --status <st>     Filter tasks by status
 *   --ready-only      Show only ready pending tasks
 *   --json            Emit raw combined JSON instead of formatted text
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function parseArgs(argv) {
  const opts = {
    host: '127.0.0.1',
    port: Number(process.env.API_PORT || '3100'),
    token: null,
    refresh: false,
    status: null,
    readyOnly: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--refresh') opts.refresh = true;
    else if (a === '--ready-only') opts.readyOnly = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--port' && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (a.startsWith('--port=')) opts.port = Number(a.slice(7));
    else if (a === '--host' && argv[i + 1]) opts.host = argv[++i];
    else if (a.startsWith('--host=')) opts.host = a.slice(7);
    else if (a === '--token' && argv[i + 1]) opts.token = argv[++i];
    else if (a.startsWith('--token=')) opts.token = a.slice(8);
    else if (a === '--status' && argv[i + 1]) opts.status = argv[++i];
    else if (a.startsWith('--status=')) opts.status = a.slice(9);
  }
  return opts;
}

function readToken(override) {
  if (override) return override.trim();
  if (process.env.LM_API_TOKEN) return process.env.LM_API_TOKEN.trim();
  try {
    const dataDir = process.env.LM_ASSIST_DATA_DIR || path.join(os.homedir(), '.lm-assist');
    return fs.readFileSync(path.join(dataDir, 'api-token'), 'utf8').trim();
  } catch {
    return '';
  }
}

async function getJson(baseUrl, pathname, headers) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.success === false) {
    const msg =
      typeof body?.error === 'string'
        ? body.error
        : body?.error?.message || `HTTP ${res.status}`;
    throw new Error(`${pathname}: ${msg}`);
  }
  return body?.data ?? body;
}

function fmtRem(usedPct) {
  if (typeof usedPct !== 'number' || !Number.isFinite(usedPct)) return 'n/a';
  const rem = Math.max(0, Math.min(100, 100 - usedPct));
  return `${rem.toFixed(rem % 1 === 0 ? 0 : 1)}% rem (${usedPct.toFixed(usedPct % 1 === 0 ? 0 : 1)}% used)`;
}

function pad(s, n) {
  const str = String(s ?? '');
  return str.length >= n ? str : str + ' '.repeat(n - str.length);
}

function formatReport(snapshot) {
  const lines = [];
  const job = snapshot.scheduler?.job;
  const cfg = job?.config || {};

  lines.push('=== Gemini Task System Snapshot ===');
  lines.push('');
  if (job) {
    const state = job.enabled ? 'ENABLED' : 'DISABLED';
    const mode = cfg.dryRun === false ? 'ARMED LIVE' : 'DRY-RUN';
    lines.push(`Scheduler: ${state} | ${mode} | every ${job.intervalMinutes ?? '?'}m | autoResume=${cfg.autoResumeStuck !== false}`);
    lines.push(
      `  Limits:  total=${cfg.maxConcurrentTotal ?? 3}, perAcct=${cfg.maxConcurrentPerAccount ?? 1}, 5h<=${cfg.maxFiveHourUsedPct ?? 85}%, wk<=${cfg.maxWeeklyUsedPct ?? 92}%, stale=${cfg.staleReportMinutes ?? 10}m, idle=${cfg.stuckIdleMinutes ?? 15}m`,
    );
    if (job.lastRunAt) {
      lines.push(`  LastRun: ${job.lastRunAt} (${job.lastStatus ?? 'unknown'})${job.lastResult ? ` — ${job.lastResult}` : ''}`);
    } else {
      lines.push('  LastRun: never');
    }
  } else {
    lines.push('Scheduler: unavailable (gemini-task-scheduler not found)');
  }

  lines.push('');
  const gem = Array.isArray(snapshot.capacity?.gemini) ? snapshot.capacity.gemini : [];
  const ag = Array.isArray(snapshot.capacity?.antigravityWeb) ? snapshot.capacity.antigravityWeb : [];
  const capTotals = snapshot.capacity?.totals || {};
  lines.push(`Gemini Accounts (${capTotals.geminiEligible ?? gem.filter((a) => a.eligible).length}/${gem.length} eligible):`);
  if (gem.length === 0) {
    lines.push('  (none)');
  } else {
    for (const a of gem) {
      const u = a.usage || {};
      const elig = a.eligible ? 'OK' : 'SKIP';
      const reasons = Array.isArray(a.reasons) && a.reasons.length ? ` [${a.reasons.join('; ')}]` : '';
      lines.push(
        `  ${pad(a.profile || a.label || a.email || '?', 22)} ${pad(elig, 4)} act:${a.activeTaskCount ?? 0}  5h: ${pad(fmtRem(u.fiveHourlyUsedPct), 22)}  wk: ${fmtRem(u.weeklyUsedPct)}${reasons}`,
      );
    }
  }

  if (ag.length > 0) {
    lines.push('');
    lines.push(`Antigravity Web Accounts (${capTotals.antigravityEligible ?? ag.filter((a) => a.eligible).length}/${ag.length} eligible):`);
    for (const a of ag) {
      const u = a.usage || {};
      const elig = a.eligible ? 'OK' : 'SKIP';
      lines.push(
        `  ${pad(a.profile || a.email || '?', 22)} ${pad(elig, 4)} act:${a.activeTaskCount ?? 0}  5h: ${pad(fmtRem(u.fiveHourlyUsedPct), 22)}  wk: ${fmtRem(u.weeklyUsedPct)}`,
      );
    }
  }

  lines.push('');
  const counts = snapshot.tasks?.counts || {};
  const items = Array.isArray(snapshot.tasks?.items) ? snapshot.tasks.items : [];
  lines.push(
    `Tasks: ready=${counts.ready ?? 0}  pending=${counts.pending ?? 0}  blocked=${counts.blocked ?? 0}  running=${counts.running ?? 0}  waiting=${counts.waiting ?? 0}  completed=${counts.completed ?? 0}  failed=${counts.failed ?? 0}`,
  );
  if (items.length > 0) {
    for (const t of items.slice(0, 20)) {
      const st = t.subtaskSummary;
      const steps = st && st.total > 0 ? ` [${st.completed}/${st.total}]` : '';
      const stuck = t.stuckReason && t.stuckReason !== 'none' ? ` STUCK:${t.stuckReason}` : '';
      const acct = t.assignment?.account ? ` @${t.assignment.account}` : '';
      lines.push(`  - ${pad(t.status, 16)} ${t.id} ${t.title}${steps}${acct}${stuck}`);
    }
    if (items.length > 20) {
      lines.push(`  ... and ${items.length - 20} more`);
    }
  } else {
    lines.push('  (no matching tasks)');
  }

  const sc = snapshot.activeSessions?.counts;
  if (sc) {
    lines.push('');
    lines.push(`Observed Sessions: total=${sc.total ?? 0} (tracked=${sc.tracked ?? 0}, untracked=${sc.untracked ?? 0})`);
  }

  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const baseUrl = `http://${opts.host}:${opts.port}`;
  const token = readToken(opts.token);
  const headers = token ? { 'x-api-key': token } : {};

  const taskQs = new URLSearchParams();
  if (opts.status) taskQs.set('status', opts.status);
  if (opts.readyOnly) taskQs.set('readyOnly', 'true');
  const taskPath = `/gemini-tasks${taskQs.toString() ? `?${taskQs}` : ''}`;
  const capPath = `/gemini-tasks/capacity${opts.refresh ? '?refresh=1' : ''}`;

  try {
    const [scheduler, capacity, tasks, activeSessions] = await Promise.all([
      getJson(baseUrl, '/gemini-tasks/scheduler/status', headers).catch((e) => ({ error: e.message })),
      getJson(baseUrl, capPath, headers),
      getJson(baseUrl, taskPath, headers),
      getJson(baseUrl, '/gemini-tasks/active-sessions', headers).catch((e) => ({ error: e.message })),
    ]);

    const snapshot = { scheduler, capacity, tasks, activeSessions };
    if (opts.json) {
      process.stdout.write(JSON.stringify(snapshot, null, 2) + '\n');
    } else {
      process.stdout.write(formatReport(snapshot) + '\n');
    }
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

main();
