import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as http from 'node:http';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

test('check-gemini-tasks script renders scheduler status, 5h/weekly quotas, and task queue', async () => {
  const root = path.resolve(__dirname, '..', '..', '..');
  const script = path.join(root, 'skills', 'gemini-task-orchestrate', 'scripts', 'check-gemini-tasks.mjs');

  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    res.setHeader('content-type', 'application/json');
    if (url.startsWith('/gemini-tasks/scheduler/status')) {
      res.end(
        JSON.stringify({
          success: true,
          data: {
            job: {
              id: 'gemini-task-scheduler',
              enabled: false,
              intervalMinutes: 3,
              config: { dryRun: true, maxConcurrentTotal: 3, maxConcurrentPerAccount: 1, maxFiveHourUsedPct: 85, maxWeeklyUsedPct: 92, autoResumeStuck: true },
              lastRunAt: null,
              lastStatus: null,
            },
          },
        }),
      );
      return;
    }
    if (url.startsWith('/gemini-tasks/capacity')) {
      res.end(
        JSON.stringify({
          success: true,
          data: {
            gemini: [
              {
                profile: 'acct-alpha',
                eligible: true,
                activeTaskCount: 1,
                usage: { fiveHourlyUsedPct: 12, weeklyUsedPct: 25 },
                reasons: [],
              },
            ],
            antigravityWeb: [],
            totals: { geminiEligible: 1, geminiAccounts: 1, antigravityEligible: 0, antigravityAccounts: 0 },
          },
        }),
      );
      return;
    }
    if (url.startsWith('/gemini-tasks/active-sessions')) {
      res.end(JSON.stringify({ success: true, data: { sessions: [], counts: { total: 4, tracked: 2, untracked: 2 } } }));
      return;
    }
    if (url.startsWith('/gemini-tasks')) {
      res.end(
        JSON.stringify({
          success: true,
          data: {
            counts: { ready: 1, pending: 1, blocked: 1, running: 1, waiting: 0, completed: 2, failed: 0 },
            items: [
              {
                id: 'gt_demo1',
                title: 'Implement sample endpoint',
                status: 'running',
                assignment: { account: 'acct-alpha' },
                subtaskSummary: { total: 3, completed: 1 },
                stuckReason: 'none',
              },
            ],
          },
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ success: false, error: 'not found' }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const { stdout: textOut } = await execFileAsync(process.execPath, [script, '--port', String(port), '--token', 'test-tok']);
    assert.match(textOut, /DISABLED \| DRY-RUN/);
    assert.match(textOut, /acct-alpha/);
    assert.match(textOut, /5h: 88% rem \(12% used\)/);
    assert.match(textOut, /wk: 75% rem \(25% used\)/);
    assert.match(textOut, /Implement sample endpoint \[1\/3\] @acct-alpha/);
    assert.match(textOut, /Observed Sessions: total=4 \(tracked=2, untracked=2\)/);

    const { stdout: jsonOut } = await execFileAsync(process.execPath, [script, '--port', String(port), '--token', 'test-tok', '--json']);
    const parsed = JSON.parse(jsonOut);
    assert.equal(parsed.capacity.gemini[0].profile, 'acct-alpha');
    assert.equal(parsed.tasks.items[0].id, 'gt_demo1');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
