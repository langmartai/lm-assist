/**
 * Gmail session keep-alive.
 *
 * The connector drives a logged-in mail.google.com session that lives in a
 * persistent Chrome profile. Google can idle-expire a session that sees no
 * activity, which would silently break every tool until the user re-runs
 * gmail_login. This module runs a low-frequency timer that issues one
 * lightweight authenticated request (see cdp-client.keepSessionWarm) so Google
 * registers recent activity.
 *
 * It is started ONCE from createGmailRoutes (Core boot). It is intentionally
 * quiet: when the driver browser is not running it skips silently (nothing to
 * keep warm); it only logs when the session has DROPPED (logged out) so the
 * signal is actionable. Each successful tick also refreshes the account summary (see ./summary), so
 * `checkedAt` stays current without a caller asking. Interval is configurable via GMAIL_KEEPALIVE_MIN
 * (minutes; default 15; set 0 to disable).
 */

import { keepSessionWarm, gmailSummary } from './cdp-client';
import { listGmailAccounts } from './accounts';
import { withGmailAccount } from './config';

type Logger = (...a: unknown[]) => void;

let started = false;
let timer: NodeJS.Timeout | null = null;

/** Start the keep-alive timer (idempotent). Only checks enabled Gmail accounts. */
export function startGmailKeepAlive(log: Logger = (...a) => console.error('[gm-keepalive]', ...a)): void {
  if (started) return;
  const min = Number(process.env.GMAIL_KEEPALIVE_MIN ?? '15');
  if (!Number.isFinite(min) || min <= 0) {
    log('disabled (GMAIL_KEEPALIVE_MIN <= 0)');
    return;
  }
  started = true;
  const intervalMs = Math.max(1, min) * 60_000;

  const lastLoggedInByProfile = new Map<string, boolean>();
  const tick = async () => {
    const enabledAccounts = listGmailAccounts().accounts.filter((a) => a.enabled);
    if (enabledAccounts.length === 0) return;

    for (const acc of enabledAccounts) {
      await withGmailAccount({ port: acc.port, profile: acc.profile }, async () => {
        try {
          const r = await keepSessionWarm();
          const prev = lastLoggedInByProfile.get(acc.profile);
          if (!r.loggedIn && prev !== false) {
            log(`WARNING: Gmail session (${acc.profile}) is NOT logged in — re-run gmail_login to restore.`);
          } else if (r.loggedIn && prev === false) {
            log(`Gmail session (${acc.profile}) restored (logged in again).`);
          }
          lastLoggedInByProfile.set(acc.profile, r.loggedIn);
          if (r.loggedIn) {
            try {
              await gmailSummary();
            } catch {
              /* a summary refresh must never break the keep-alive */
            }
          }
        } catch {
          // Driver browser not reachable — stay quiet.
        }
      });
    }
  };

  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  // First warm-up shortly after boot (let the browser settle), non-blocking.
  const first = setTimeout(tick, 30_000);
  first.unref?.();
  log(`started (every ${min} min)`);
}

/** Stop the keep-alive timer (for tests / shutdown). */
export function stopGmailKeepAlive(): void {
  if (timer) clearInterval(timer);
  timer = null;
  started = false;
}
