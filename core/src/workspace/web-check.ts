/**
 * Headless Chromium web check tool (`web_check`) — non-Claude browser E2E
 * verification powered by `puppeteer-core` (already bundled in core) and the
 * repo's existing Chromium detector (`findBrowser`).
 *
 * Opens an isolated temp profile, navigates to an http/https URL, captures
 * console errors/warnings, uncaught page errors, failed network requests,
 * title, visible text excerpt, optional waitFor/fill/click/evalExpr, and an
 * optional screenshot (guarded by cwd-allowlist + sensitive-path checks).
 * Always closes the browser and removes the temp profile dir in `finally`.
 */

import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { findBrowser } from '../utils/claudeai-browser-launch';
import { sensitiveReadReason } from '../file-transfer/fs-inspect';
import { describeCwdPolicy, isCwdAllowed } from '../utils/cwd-allowlist';
import { validateHttpUrl } from './http-probe';
import { WorkspaceError, type WebCheckOptions, type WebCheckResult } from './types';

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_TEXT = 4000;
const MAX_TEXT = 20_000;

function clamp(raw: unknown, def: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(Math.floor(n), min), max);
}

function validateScreenshotPath(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  const reason = sensitiveReadReason(resolved);
  if (reason) throw new WorkspaceError('PATH_BLOCKED', `Refused screenshot path "${resolved}": ${reason}`);
  if (!isCwdAllowed(path.dirname(resolved))) {
    throw new WorkspaceError(
      'CWD_NOT_ALLOWED',
      `Screenshot path "${resolved}" is outside allowed roots: ${describeCwdPolicy()}`,
    );
  }
  return resolved;
}

export async function webCheck(opts: WebCheckOptions): Promise<WebCheckResult> {
  const parsed = validateHttpUrl(opts.url);
  const t0 = Date.now();
  const baseEmpty: WebCheckResult = {
    available: false,
    url: parsed.toString(),
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
    failedRequests: [],
    durationMs: 0,
  };

  let puppeteer: any;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    puppeteer = require('puppeteer-core');
  } catch (e) {
    return {
      ...baseEmpty,
      reason: `puppeteer-core unavailable: ${e instanceof Error ? e.message : String(e)}`,
      durationMs: Date.now() - t0,
    };
  }

  const browserInfo = findBrowser('any-chromium');
  if (!browserInfo?.binary) {
    return {
      ...baseEmpty,
      reason: 'No Chromium-based browser (Chrome/Edge/Chromium/Brave) found on this host.',
      durationMs: Date.now() - t0,
    };
  }

  const timeoutMs = clamp(opts.timeoutMs, DEFAULT_TIMEOUT_MS, 2000, MAX_TIMEOUT_MS);
  const maxTextChars = clamp(opts.maxTextChars, DEFAULT_MAX_TEXT, 200, MAX_TEXT);
  const screenshotPath = opts.screenshotPath ? validateScreenshotPath(opts.screenshotPath) : undefined;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-web-check-'));

  const consoleErrors: string[] = [];
  const consoleWarnings: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: Array<{ url: string; status?: number; failure?: string }> = [];

  let browser: any = null;
  try {
    const launchArgs = [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-dev-shm-usage',
    ];
    if (process.platform === 'linux') launchArgs.push('--no-sandbox', '--disable-setuid-sandbox');

    browser = await puppeteer.launch({
      executablePath: browserInfo.binary,
      headless: true,
      userDataDir,
      args: launchArgs,
      timeout: timeoutMs,
    });

    const page = await browser.newPage();
    page.setDefaultTimeout(timeoutMs);
    const width = clamp(opts.viewport?.width, 1280, 320, 3840);
    const height = clamp(opts.viewport?.height, 800, 240, 2160);
    await page.setViewport({ width, height });

    page.on('console', (msg: any) => {
      const type = msg.type?.();
      const text = String(msg.text?.() || '').slice(0, 500);
      if (type === 'error' && consoleErrors.length < 50) consoleErrors.push(text);
      else if (type === 'warning' && consoleWarnings.length < 50) consoleWarnings.push(text);
    });
    page.on('pageerror', (err: any) => {
      if (pageErrors.length < 50) pageErrors.push(String(err?.message || err).slice(0, 500));
    });
    page.on('response', (res: any) => {
      const status = typeof res.status === 'function' ? res.status() : 0;
      if (status >= 400 && failedRequests.length < 50) {
        failedRequests.push({ url: String(res.url?.() || ''), status });
      }
    });
    page.on('requestfailed', (req: any) => {
      if (failedRequests.length < 50) {
        failedRequests.push({
          url: String(req.url?.() || ''),
          failure: String(req.failure?.()?.errorText || 'failed'),
        });
      }
    });

    const navRes = await page.goto(parsed.toString(), { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (opts.waitFor) {
      await page.waitForSelector(String(opts.waitFor), { timeout: timeoutMs });
    }
    if (Array.isArray(opts.fill)) {
      for (const item of opts.fill) {
        if (!item?.selector || typeof item.value !== 'string') continue;
        await page.waitForSelector(String(item.selector), { timeout: timeoutMs });
        await page.fill?.(String(item.selector), item.value)
          ?? (await page.$eval(String(item.selector), (el: any, val: string) => { el.value = val; }, item.value));
      }
    }
    if (opts.click) {
      await page.waitForSelector(String(opts.click), { timeout: timeoutMs });
      await page.click(String(opts.click));
    }

    const title = await page.title().catch(() => '');
    const finalUrl = page.url();
    const rawText: string = await page.evaluate('document.body ? document.body.innerText : ""').catch(() => '');
    const textExcerpt = rawText.length > maxTextChars ? rawText.slice(0, maxTextChars) + '…' : rawText;

    let evalResult: unknown;
    if (typeof opts.evalExpr === 'string' && opts.evalExpr.trim()) {
      const rawVal = await page.evaluate(opts.evalExpr);
      const encoded = JSON.stringify(rawVal);
      evalResult = encoded && encoded.length > 8000 ? encoded.slice(0, 8000) + '…' : rawVal;
    }

    if (screenshotPath) {
      await fsp.mkdir(path.dirname(screenshotPath), { recursive: true });
      await page.screenshot({ path: screenshotPath, fullPage: opts.fullPage === true });
    }

    return {
      available: true,
      url: parsed.toString(),
      finalUrl,
      status: navRes ? navRes.status() : null,
      title,
      textExcerpt,
      ...(evalResult !== undefined ? { evalResult } : {}),
      consoleErrors,
      consoleWarnings,
      pageErrors,
      failedRequests,
      ...(screenshotPath ? { screenshotPath } : {}),
      durationMs: Date.now() - t0,
    };
  } finally {
    if (browser) {
      try { await browser.close(); } catch { /* ignore */ }
    }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
