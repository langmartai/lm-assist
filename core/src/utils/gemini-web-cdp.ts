/**
 * Core-side trusted CDP prompt execution for Gemini Web (`https://gemini.google.com/`).
 *
 * Live profiling showed that Gemini Web ignores synthetic DOM `.click()` and
 * `KeyboardEvent` (`isTrusted: false`) when submitting prompts, and keeps `location.href`
 * on `/app` briefly on new chats while embedding `[respId, convId]` in
 * `<response-container jslog="...BardVeMetadataKey:<b64>...">`.
 *
 * This helper executes trusted `Page.bringToFront` + `Input.dispatchKeyEvent` (`Enter`)
 * over CDP, polls for text or generated image/video media completion, and reads back
 * the completed turn + attachments via `hNvQHb`.
 */

import {
  CDPSession,
  evalInTab,
  listTargets,
  navigateTab,
} from './browser-control';
import {
  listGeminiAccounts,
  removeGeminiAccount,
  resolveGeminiAccountPort,
  setDefaultGeminiAccount,
} from './gemini-web-accounts';
import {
  DEFAULT_GEMINI_CDP_PORT,
  geminiWebLogin,
  geminiWebLoginStatus,
} from './gemini-web-login';
import {
  annotateCachePayload,
  getCachedEntry,
  isCacheFresh,
  removeCachedGeminiConversation,
  resolveAccountCacheKey,
  setCachedEntry,
  updateCachedGeminiConversationTitle,
} from './gemini-antigravity-cache';
import { installBanner } from './claudeai-banner';
import { listChromeProfiles } from './claudeai-browser-profile';
import type { BrowserKind } from './claudeai-browser-launch';
import {
  buildGeminiBatchExecuteSnippet,
  normalizeConvId,
  resolveGeminiToolLabel,
  snippetCreateConversation,
  snippetDeleteConversation,
  snippetDownloadAttachment,
  snippetExtensions,
  snippetGetUsage,
  snippetHealthCheck,
  snippetIdentify,
  snippetListAttachments,
  snippetListConversations,
  snippetListGems,
  snippetListModels,
  snippetNotebooks,
  snippetProcessFile,
  snippetReadConversation,
  snippetRenameConversation,
  snippetSavedInfo,
  snippetScheduledTasks,
  snippetSelectTool,
  snippetSubscriptionBanner,
  snippetSwitchModel,
  snippetTurnMetadata,
  snippetUploadAttachment,
  snippetUserProfile,
  type GeminiViaChromeSnippet,
} from './gemini-web-via-chrome';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface GeminiCdpSendOptions {
  port?: number;
  account?: string;
  profile?: string;
  convId?: string;
  createNew?: boolean;
  prompt: string;
  model?: string;
  thinkingLevel?: string | number;
  tool?: string;
  timeoutMs?: number;
}

export interface GeminiCdpSendResult {
  ok: true;
  conversationId: string | null;
  bareId: string | null;
  responseId: string | null;
  text: string;
  turns: unknown[];
  attachments: unknown[];
  domMedia: {
    imgs: Array<{ src: string; alt: string; w: number; h: number }>;
    videos: Array<{ tag: string; src: string; poster: string }>;
  };
  modelSwitch: unknown;
  toolSelect: unknown;
  url: string;
  timedOut: boolean;
}

export interface GeminiCdpSendError {
  ok: false;
  code: string;
  message: string;
  data?: unknown;
}

async function waitForGeminiReady(port: number, tabId: string, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await evalInTab(port, tabId, {
      expression: `(() => {
        const wiz = window.WIZ_global_data;
        const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
        return Boolean(wiz && wiz.SNlM0e && ed);
      })()`,
      timeoutMs: 3000,
    });
    if (r.ok && r.result === true) return true;
    await sleep(300);
  }
  return false;
}

/**
 * Send a prompt inside the authenticated `gemini.google.com` tab on `opts.port`
 * using trusted CDP keyboard input (`Enter`) and wait for text or generated media.
 */
export async function geminiWebCdpSend(
  opts: GeminiCdpSendOptions,
): Promise<GeminiCdpSendResult | GeminiCdpSendError> {
  if (typeof opts.prompt !== 'string' || !opts.prompt.trim()) {
    return { ok: false, code: 'MISSING_PROMPT', message: 'prompt is required (non-empty string)' };
  }

  let cid: string | null = null;
  let bare: string | null = null;
  if (opts.convId) {
    try {
      cid = normalizeConvId(opts.convId);
      bare = cid.slice(2);
    } catch (e) {
      return { ok: false, code: 'INVALID_CONV_ID', message: (e as Error).message };
    }
  }

  let toolLabel: string | null = null;
  if (opts.tool) {
    try {
      toolLabel = resolveGeminiToolLabel(opts.tool);
    } catch (e) {
      return { ok: false, code: 'INVALID_TOOL', message: (e as Error).message };
    }
  }

  const resolved = resolveGeminiAccountPort({ port: opts.port, account: opts.account, profile: opts.profile });
  if (!resolved.ok) return resolved;
  const port = resolved.port;
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs)
      ? Math.min(Math.max(5000, Math.floor(opts.timeoutMs)), 300_000)
      : (toolLabel === 'Create video' ? 180_000 : 120_000);

  let targets;
  try {
    targets = await listTargets(port);
  } catch (e) {
    return {
      ok: false,
      code: 'DEBUG_PORT_UNREACHABLE',
      message: `CDP port ${port} unreachable: ${(e as Error).message}`,
    };
  }

  const tab = targets.find((t) => t.type === 'page' && /^https?:\/\/([^/]+\.)?gemini\.google\.com(\/|$)/i.test(t.url || ''));
  if (!tab || !tab.webSocketDebuggerUrl) {
    return {
      ok: false,
      code: 'NO_GEMINI_TAB',
      message: `No gemini.google.com page tab found on CDP port ${port}.`,
    };
  }

  // Navigate to target conversation or reset to clean new chat if requested.
  if (bare) {
    const pathCheck = await evalInTab(port, tab.id, {
      expression: 'location.pathname',
      timeoutMs: 3000,
    });
    const curPath = pathCheck.ok && typeof pathCheck.result === 'string' ? pathCheck.result : '';
    if (!curPath.toLowerCase().includes(`/app/${bare}`)) {
      const nav = await navigateTab(port, tab.id, { url: `https://gemini.google.com/app/${bare}` });
      if (!nav.ok) {
        return { ok: false, code: 'NAVIGATE_FAILED', message: nav.error.message };
      }
      await waitForGeminiReady(port, tab.id, 10_000);
    }
  } else if (opts.createNew !== false) {
    const pre = await evalInTab(port, tab.id, {
      expression: `(() => ({
        isConvPath: /\\/app\\/[a-f0-9]{8,32}/i.test(location.pathname),
        respCount: document.querySelectorAll('model-response').length,
      }))()`,
      timeoutMs: 3000,
    });
    const st = pre.ok && pre.result && typeof pre.result === 'object'
      ? (pre.result as { isConvPath?: boolean; respCount?: number })
      : {};
    if (opts.createNew === true || st.isConvPath || (st.respCount || 0) > 0) {
      await evalInTab(port, tab.id, {
        expression: `(() => {
          const nc = document.querySelector('[data-test-id="new-chat-button"] button, [data-test-id="new-chat-button"] a, [data-test-id="new-chat-button"], a[data-test-id="side-nav-sparkle-button"]');
          if (nc && nc.click) nc.click();
          return !!nc;
        })()`,
        timeoutMs: 3000,
      });
      await sleep(700);
      await waitForGeminiReady(port, tab.id, 6000);
    }
  }

  const ready = await waitForGeminiReady(port, tab.id, 5000);
  if (!ready) {
    return {
      ok: false,
      code: 'NOT_LOGGED_IN',
      message: 'Gemini Web page tokens (WIZ_global_data.SNlM0e) or prompt editor not ready.',
    };
  }

  let modelSwitch: unknown = null;
  if (opts.model) {
    const ms = await evalInTab(port, tab.id, {
      expression: snippetSwitchModel(opts.model, { thinkingLevel: opts.thinkingLevel }).snippet,
      timeoutMs: 12_000,
    });
    modelSwitch = ms.ok ? ms.result : null;
    if (!ms.ok || !modelSwitch || !(modelSwitch as { ok?: boolean }).ok) {
      return {
        ok: false,
        code: 'MODEL_SWITCH_FAILED',
        message: 'Failed to switch Gemini model.',
        data: modelSwitch,
      };
    }
  }

  let toolSelect: unknown = null;
  if (toolLabel) {
    const ts = await evalInTab(port, tab.id, {
      expression: snippetSelectTool(toolLabel).snippet,
      timeoutMs: 12_000,
    });
    toolSelect = ts.ok ? ts.result : null;
    if (!ts.ok || !toolSelect || !(toolSelect as { ok?: boolean }).ok) {
      return {
        ok: false,
        code: 'TOOL_SELECT_FAILED',
        message: `Failed to select Gemini tool "${toolLabel}".`,
        data: toolSelect,
      };
    }
  }

  // Snapshot existing response count + responseIds so we detect the new turn cleanly.
  const snapEval = await evalInTab(port, tab.id, {
    expression: `(() => {
      const resps = document.querySelectorAll('model-response');
      const last = resps.length ? resps[resps.length - 1] : null;
      return {
        respCount: resps.length,
        lastText: last ? (last.innerText || '').trim() : '',
      };
    })()`,
    timeoutMs: 5000,
  });
  const snap = (snapEval.ok && snapEval.result && typeof snapEval.result === 'object'
    ? snapEval.result
    : { respCount: 0, lastText: '' }) as { respCount: number; lastText: string };

  const prevRespIds = new Set<string>();
  if (cid) {
    const h = await evalInTab(port, tab.id, {
      expression: snippetReadConversation(cid, { maxTurns: 10 }).snippet,
      timeoutMs: 10_000,
    });
    const hRes = h.ok && h.result && typeof h.result === 'object'
      ? (h.result as { ok?: boolean; turns?: Array<{ responseId?: string | null }> })
      : null;
    if (hRes?.ok && Array.isArray(hRes.turns)) {
      for (const t of hRes.turns) {
        if (t?.responseId) prevRespIds.add(t.responseId);
      }
    }
  }

  // Fill prompt editor, wait briefly for Angular/Quill, then send trusted Enter via CDP.
  const fillEval = await evalInTab(port, tab.id, {
    expression: `(async () => {
      const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
      if (!ed) return { ok: false, error: 'editor_not_found' };
      ed.focus();
      const text = ${JSON.stringify(opts.prompt)};
      if (ed.tagName === 'TEXTAREA') {
        const proto = Object.getPrototypeOf(ed);
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(ed, text);
        else ed.value = text;
        ed.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        ed.textContent = text;
        try { ed.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' })); }
        catch (_e) { ed.dispatchEvent(new Event('input', { bubbles: true })); }
      }
      await new Promise((r) => setTimeout(r, 250));
      ed.focus();
      return { ok: true };
    })()`,
    timeoutMs: 5000,
  });
  if (!fillEval.ok || !(fillEval.result as { ok?: boolean })?.ok) {
    return {
      ok: false,
      code: 'EDITOR_NOT_FOUND',
      message: 'Could not locate or populate Gemini prompt editor.',
    };
  }

  const sess = new CDPSession(tab.webSocketDebuggerUrl);
  try {
    await sess.ready();
    await sess.send('Page.bringToFront', {}, 5000);
    await sleep(100);
    await sess.send(
      'Input.dispatchKeyEvent',
      { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
      5000,
    );
    await sess.send(
      'Input.dispatchKeyEvent',
      { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
      5000,
    );
  } catch (e) {
    return {
      ok: false,
      code: 'CDP_INPUT_FAILED',
      message: `Failed sending trusted Enter key via CDP: ${(e as Error).message}`,
    };
  } finally {
    sess.close();
  }

  // Poll for response completion (text or media).
  interface PollState {
    url: string;
    stop: boolean;
    spin: boolean;
    respCount: number;
    convId: string | null;
    respId: string | null;
    imgs: Array<{ src: string; alt: string; w: number; h: number }>;
    videos: Array<{ tag: string; src: string; poster: string }>;
    lastText: string;
  }

  let state: PollState = {
    url: tab.url,
    stop: false,
    spin: false,
    respCount: snap.respCount,
    convId: cid,
    respId: null,
    imgs: [],
    videos: [],
    lastText: '',
  };
  let timedOut = true;
  let lastDomText = '';
  let stableTextTicks = 0;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await sleep(2000);
    const ev = await evalInTab(port, tab.id, {
      expression: `(() => {
        const stop = Boolean(document.querySelector('button[aria-label*="Stop" i], button.stop-button, mat-icon[fonticon="stop"]'));
        const spin = Boolean(document.querySelector('model-response mat-progress-spinner, model-response mat-progress-bar, .generating, [aria-busy="true"]'));
        const resps = Array.from(document.querySelectorAll('model-response'));
        const last = resps.length ? resps[resps.length - 1] : null;
        let convId = null;
        let respId = null;
        if (last) {
          const rc = last.querySelector('[jslog*="BardVeMetadataKey"]') || last;
          const jslog = rc && rc.getAttribute ? (rc.getAttribute('jslog') || '') : '';
          const jm = jslog.match(/BardVeMetadataKey:([A-Za-z0-9+/=_-]+)/);
          if (jm) {
            try {
              const decoded = JSON.parse(atob(jm[1].replace(/-/g, '+').replace(/_/g, '/')));
              if (Array.isArray(decoded) && Array.isArray(decoded[0])) {
                if (typeof decoded[0][0] === 'string' && decoded[0][0].startsWith('r_')) respId = decoded[0][0];
                if (typeof decoded[0][1] === 'string' && decoded[0][1].startsWith('c_')) convId = decoded[0][1];
              }
            } catch {}
          }
        }
        if (!convId) {
          const pm = location.pathname.match(/\\/app\\/([a-f0-9]{8,32})/i);
          if (pm) convId = 'c_' + pm[1].toLowerCase();
        }
        const imgs = last
          ? Array.from(last.querySelectorAll('img')).map((i) => ({ src: i.currentSrc || i.src || '', alt: i.alt || '', w: i.naturalWidth || 0, h: i.naturalHeight || 0 })).filter((x) => x.src && !x.src.startsWith('data:image/svg'))
          : [];
        const videos = last
          ? Array.from(last.querySelectorAll('video, video source')).map((v) => ({ tag: v.tagName, src: v.currentSrc || v.src || '', poster: v.poster || '' })).filter((x) => x.src)
          : [];
        const lastText = last ? (last.innerText || '').trim() : '';
        return { url: location.href, stop, spin, respCount: resps.length, convId, respId, imgs, videos, lastText };
      })()`,
      timeoutMs: 8000,
    });
    if (!ev.ok || !ev.result || typeof ev.result !== 'object') continue;
    state = ev.result as PollState;

    const isNewTurn =
      state.respCount > snap.respCount ||
      (state.respId !== null && !prevRespIds.has(state.respId)) ||
      (state.convId !== null && cid === null);

    const hasMedia = state.imgs.length > 0 || state.videos.length > 0;
    const isTransientPlaceholder =
      !state.lastText ||
      state.lastText === 'Gemini said' ||
      /creating your|generating your|just a sec|working on it/i.test(state.lastText);

    if (isNewTurn && !state.stop && !state.spin) {
      if (hasMedia) {
        await sleep(1200);
        timedOut = false;
        break;
      }
      if (!isTransientPlaceholder && state.lastText !== snap.lastText) {
        if (state.lastText === lastDomText) stableTextTicks++;
        else {
          lastDomText = state.lastText;
          stableTextTicks = 1;
        }
        if (stableTextTicks >= 2) {
          timedOut = false;
          break;
        }
      }
    }
  }

  const resolvedConvId = state.convId || cid;
  const resolvedBare = resolvedConvId ? resolvedConvId.slice(2) : null;

  let turns: Array<{ responseId?: string | null; text?: string | null }> = [];
  let attachments: unknown[] = [];
  if (resolvedConvId) {
    const readEv = await evalInTab(port, tab.id, {
      expression: snippetReadConversation(resolvedConvId, { maxTurns: 5 }).snippet,
      timeoutMs: 12_000,
    });
    const readRes = readEv.ok && readEv.result && typeof readEv.result === 'object'
      ? (readEv.result as { ok?: boolean; turns?: Array<{ responseId?: string | null; text?: string | null }> })
      : null;
    if (readRes?.ok && Array.isArray(readRes.turns)) {
      turns = readRes.turns;
    }

    const attEv = await evalInTab(port, tab.id, {
      expression: snippetListAttachments(resolvedConvId, { maxTurns: 5 }).snippet,
      timeoutMs: 12_000,
    });
    const attRes = attEv.ok && attEv.result && typeof attEv.result === 'object'
      ? (attEv.result as { ok?: boolean; attachments?: unknown[] })
      : null;
    if (attRes?.ok && Array.isArray(attRes.attachments)) {
      attachments = attRes.attachments;
    }
  }

  const freshTurn = turns.find((t) => t?.responseId && !prevRespIds.has(t.responseId)) || turns[0] || null;
  const cleanedDomText = state.lastText.replace(/^Gemini said\s*/i, '').trim();
  const text = (freshTurn && typeof freshTurn.text === 'string' && freshTurn.text) || cleanedDomText;
  const responseId = (freshTurn && freshTurn.responseId) || state.respId || null;

  return {
    ok: true,
    conversationId: resolvedConvId,
    bareId: resolvedBare,
    responseId,
    text,
    turns,
    attachments,
    domMedia: { imgs: state.imgs, videos: state.videos },
    modelSwitch,
    toolSelect,
    url: state.url,
    timedOut,
  };
}

/**
 * Snapshot Gemini Web browser status plus signed-in models, conversations, and usage.
 */
export async function geminiWebCdpOverview(
  opts: { port?: number; account?: string; profile?: string; limit?: number } = {},
): Promise<{
  ok: true;
  status: Awaited<ReturnType<typeof geminiWebLoginStatus>>;
  models: unknown[];
  conversations: unknown[];
  usage: unknown;
}> {
  const resolved = resolveGeminiAccountPort({ port: opts.port, account: opts.account, profile: opts.profile });
  const port = resolved.ok ? resolved.port : DEFAULT_GEMINI_CDP_PORT;
  if (!resolved.ok) {
    return {
      ok: true,
      status: {
        ok: false,
        port,
        loggedIn: false,
        email: null,
        policyName: null,
        reason: resolved.code.toLowerCase(),
        pageUrl: null,
        hint: resolved.message,
      },
      models: [],
      conversations: [],
      usage: null,
    };
  }
  const limit =
    typeof opts.limit === 'number' && Number.isFinite(opts.limit)
      ? Math.min(Math.max(1, Math.floor(opts.limit)), 100)
      : 20;

  const status = await geminiWebLoginStatus(port);
  if (!status.ok || !status.loggedIn) {
    return { ok: true, status, models: [], conversations: [], usage: null };
  }

  let models: unknown[] = [];
  let conversations: unknown[] = [];
  let usage: unknown = null;

  try {
    const targets = await listTargets(port);
    const tab = targets.find(
      (t) => t.type === 'page' && /^https?:\/\/([^/]+\.)?gemini\.google\.com(\/|$)/i.test(t.url || ''),
    );
    if (tab) {
      const [mEv, cEv, uEv] = await Promise.all([
        evalInTab(port, tab.id, { expression: snippetListModels().snippet, timeoutMs: 8000 }),
        evalInTab(port, tab.id, { expression: snippetListConversations({ limit }).snippet, timeoutMs: 8000 }),
        evalInTab(port, tab.id, { expression: snippetGetUsage().snippet, timeoutMs: 8000 }),
      ]);
      const mRes = mEv.ok && mEv.result && typeof mEv.result === 'object' ? (mEv.result as { models?: unknown[] }) : null;
      const cRes =
        cEv.ok && cEv.result && typeof cEv.result === 'object' ? (cEv.result as { conversations?: unknown[] }) : null;
      const uRes =
        uEv.ok && uEv.result && typeof uEv.result === 'object'
          ? (uEv.result as { ok?: boolean; features?: unknown[]; usageLimits?: unknown; usageLimitsError?: string })
          : null;
      if (Array.isArray(mRes?.models)) models = mRes.models;
      if (Array.isArray(cRes?.conversations)) conversations = cRes.conversations;
      if (uRes?.ok) {
        usage = {
          usageLimits: uRes.usageLimits ?? null,
          ...(uRes.usageLimitsError ? { usageLimitsError: uRes.usageLimitsError } : {}),
          features: uRes.features ?? [],
        };
      }
    }
  } catch {
    // non-fatal; caller still gets status
  }

  return { ok: true, status, models, conversations, usage };
}

/**
 * Delete a Gemini Web conversation inside the authenticated Chrome tab on `opts.port`.
 */
export async function geminiWebCdpDeleteConversation(opts: {
  port?: number;
  account?: string;
  profile?: string;
  convId: string;
}): Promise<{ ok: true; conversationId: string } | GeminiCdpSendError> {
  let cid: string;
  try {
    cid = normalizeConvId(opts.convId);
  } catch (e) {
    return { ok: false, code: 'INVALID_CONV_ID', message: (e as Error).message };
  }

  const resolved = resolveGeminiAccountPort({ port: opts.port, account: opts.account, profile: opts.profile });
  if (!resolved.ok) return resolved;
  const port = resolved.port;
  let targets;
  try {
    targets = await listTargets(port);
  } catch (e) {
    return {
      ok: false,
      code: 'DEBUG_PORT_UNREACHABLE',
      message: `CDP port ${port} unreachable: ${(e as Error).message}`,
    };
  }

  const tab = targets.find(
    (t) => t.type === 'page' && /^https?:\/\/([^/]+\.)?gemini\.google\.com(\/|$)/i.test(t.url || ''),
  );
  if (!tab) {
    return { ok: false, code: 'NO_GEMINI_TAB', message: `No gemini.google.com page tab found on CDP port ${port}.` };
  }

  const ev = await evalInTab(port, tab.id, {
    expression: snippetDeleteConversation(cid).snippet,
    timeoutMs: 10_000,
  });
  const resObj = ev.ok && ev.result && typeof ev.result === 'object' ? (ev.result as { ok?: boolean; error?: string }) : null;
  if (!ev.ok || !resObj?.ok) {
    return {
      ok: false,
      code: 'DELETE_FAILED',
      message: !ev.ok ? ev.error.message : (resObj?.error || `Failed to delete ${cid}`),
      data: resObj,
    };
  }
  return { ok: true, conversationId: cid };
}

export const GEMINI_WEB_READ_ACTIONS = [
  'accounts',
  'overview',
  'login-status',
  'health-check',
  'identify',
  'models',
  'conversations',
  'conversation',
  'attachments',
  'download',
  'usage',
  'profile',
  'gems',
  'saved-info',
  'scheduled-tasks',
  'extensions',
  'notebooks',
  'subscription',
  'turn',
] as const;

export const GEMINI_WEB_WRITE_ACTIONS = [
  'login',
  'set-default',
  'remove-account',
  'install-idle-banner',
  'send',
  'create',
  'rename',
  'delete',
  'switch-model',
  'select-tool',
  'upload',
  'process-file',
  'rpc',
] as const;

export type GeminiWebReadAction = (typeof GEMINI_WEB_READ_ACTIONS)[number];
export type GeminiWebWriteAction = (typeof GEMINI_WEB_WRITE_ACTIONS)[number];

export interface GeminiWebCdpEvalResult {
  ok: true;
  data: unknown;
}

/**
 * Evaluate a `GeminiViaChromeSnippet` inside the active `gemini.google.com` tab
 * on `opts.port` (default 9225) over CDP. Normalizes unreachable ports, missing
 * tabs, eval errors, and snippet-reported `{ ok: false }` envelopes.
 */
export async function geminiWebCdpEvalSnippet(
  snippet: Pick<GeminiViaChromeSnippet, 'snippet'>,
  opts: { port?: number; timeoutMs?: number } = {},
): Promise<GeminiWebCdpEvalResult | GeminiCdpSendError> {
  const port =
    typeof opts.port === 'number' && Number.isFinite(opts.port) && opts.port > 0
      ? Math.floor(opts.port)
      : DEFAULT_GEMINI_CDP_PORT;
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs)
      ? Math.min(Math.max(1000, Math.floor(opts.timeoutMs)), 120_000)
      : 15_000;

  let targets;
  try {
    targets = await listTargets(port);
  } catch (e) {
    return {
      ok: false,
      code: 'DEBUG_PORT_UNREACHABLE',
      message: `CDP port ${port} unreachable: ${(e as Error).message}`,
    };
  }

  const tab = targets.find(
    (t) => t.type === 'page' && /^https?:\/\/([^/]+\.)?gemini\.google\.com(\/|$)/i.test(t.url || ''),
  );
  if (!tab) {
    return {
      ok: false,
      code: 'NO_GEMINI_TAB',
      message: `No gemini.google.com page tab found on CDP port ${port}.`,
    };
  }

  const ev = await evalInTab(port, tab.id, {
    expression: snippet.snippet,
    timeoutMs,
  });
  if (!ev.ok) {
    return {
      ok: false,
      code: 'CDP_EVAL_FAILED',
      message: ev.error.message,
    };
  }
  const val = ev.result;
  if (val && typeof val === 'object' && 'ok' in val && (val as { ok?: unknown }).ok === false) {
    const obj = val as { error?: unknown; reason?: unknown; message?: unknown; hint?: unknown };
    const code = String(obj.error || obj.reason || 'GEMINI_WEB_ERROR').toUpperCase();
    const message = String(obj.message || obj.hint || obj.error || obj.reason || 'Gemini Web call failed');
    return { ok: false, code, message, data: val };
  }
  return { ok: true, data: val };
}

/**
 * Install the persistent `lm-assist-gemini-idle` banner over CDP.
 */
export async function geminiWebCdpInstallIdleBanner(opts: {
  port?: number;
  baseText?: string;
  noteText?: string;
} = {}): Promise<{ ok: true; data: Record<string, unknown> } | GeminiCdpSendError> {
  const port =
    typeof opts.port === 'number' && Number.isFinite(opts.port) && opts.port > 0
      ? Math.floor(opts.port)
      : DEFAULT_GEMINI_CDP_PORT;
  const baseText =
    typeof opts.baseText === 'string' && opts.baseText.length > 0
      ? opts.baseText
      : 'lm-assist · managed Gemini browser';
  const noteText =
    typeof opts.noteText === 'string' && opts.noteText.length > 0
      ? opts.noteText
      : "This browser was opened by lm-assist for Gemini Web access. Don't navigate away or close — incoming lm-assist requests run inside this tab.";
  try {
    const result = await installBanner(port, {
      id: 'lm-assist-gemini-idle',
      title: baseText,
      status: 'Idle. Waiting for next lm-assist request.',
      statusKind: 'ok',
      note: noteText,
      theme: 'dark',
      match: { include: ['gemini.google.com', '*.google.com', 'accounts.google.com'] },
      onMismatch: {
        action: 'redirect',
        redirectTo: 'https://gemini.google.com/app',
        redirectAfterMs: 1800,
      },
    });
    return { ok: true, data: { ...result, banner: { baseText, noteText } } };
  } catch (e) {
    return { ok: false, code: 'INTERNAL_ERROR', message: (e as Error).message };
  }
}

function safeSnippet(fn: () => GeminiViaChromeSnippet): { ok: true; snippet: GeminiViaChromeSnippet } | GeminiCdpSendError {
  try {
    return { ok: true, snippet: fn() };
  } catch (e) {
    return { ok: false, code: 'INVALID_REQUEST', message: (e as Error).message };
  }
}

function parseBoolParam(v: unknown): boolean {
  return v === true || v === 'true' || v === '1';
}

function resolveGeminiCacheMeta(resolved: {
  port: number;
  profile: string | null;
  account: { profile: string; email: string | null; port: number } | null;
}): { accountKey: string; profile: string | null; email: string | null; port: number } {
  let acc = resolved.account;
  if (!acc) {
    const all = listGeminiAccounts().accounts;
    acc = all.find((a) => a.port === resolved.port) ?? null;
  }
  const profile = acc?.profile ?? resolved.profile ?? null;
  const email = acc?.email ?? null;
  const accountKey = resolveAccountCacheKey({ profile, email, port: resolved.port });
  return { accountKey, profile, email, port: resolved.port };
}

async function withGeminiCache(
  resource: string,
  cacheMeta: { accountKey: string; profile: string | null; email: string | null; port: number },
  params: Record<string, unknown>,
  fetcher: () => Promise<GeminiWebCdpEvalResult | GeminiCdpSendError>,
  opts: {
    itemId?: string | null;
    transformCached?: (data: unknown) => unknown;
    skipCache?: boolean;
  } = {},
): Promise<GeminiWebCdpEvalResult | GeminiCdpSendError> {
  const cacheOnly = parseBoolParam(params.cacheOnly);
  const preferCache = parseBoolParam(params.preferCache);
  const noCache = parseBoolParam(params.noCache) || opts.skipCache === true;
  const maxAgeMs =
    typeof params.maxAgeMs === 'number' && Number.isFinite(params.maxAgeMs) && params.maxAgeMs > 0
      ? params.maxAgeMs
      : undefined;

  if (!noCache && (cacheOnly || preferCache)) {
    const cached = getCachedEntry('gemini', cacheMeta.accountKey, resource, opts.itemId);
    if (cached && (cacheOnly || isCacheFresh(cached, maxAgeMs))) {
      const payload = opts.transformCached ? opts.transformCached(cached.data) : cached.data;
      return {
        ok: true,
        data: annotateCachePayload(payload, {
          fromCache: true,
          stale: false,
          lastUpdated: cached.lastUpdated,
        }),
      };
    }
    if (cacheOnly) {
      return {
        ok: false,
        code: 'CACHE_MISS',
        message: `No cached Gemini Web "${resource}" entry for account "${cacheMeta.accountKey}".`,
      };
    }
  }

  const live = await fetcher();
  if (live.ok) {
    if (!noCache) {
      const saved = setCachedEntry('gemini', cacheMeta.accountKey, resource, live.data, {
        profile: cacheMeta.profile,
        email: cacheMeta.email,
        port: cacheMeta.port,
        itemId: opts.itemId,
      });
      return {
        ok: true,
        data: annotateCachePayload(live.data, {
          fromCache: false,
          stale: false,
          lastUpdated: saved.lastUpdated,
        }),
      };
    }
    return live;
  }

  if (!noCache) {
    const cached = getCachedEntry('gemini', cacheMeta.accountKey, resource, opts.itemId);
    if (cached) {
      const payload = opts.transformCached ? opts.transformCached(cached.data) : cached.data;
      return {
        ok: true,
        data: annotateCachePayload(payload, {
          fromCache: true,
          stale: true,
          lastUpdated: cached.lastUpdated,
          liveError: { code: live.code, message: live.message },
        }),
      };
    }
  }
  return live;
}

/**
 * Execute any Gemini Web read or write action directly against the browser CDP
 * port. Shared by `/gemini-web/browser/*` routes and the MCP tool layer.
 */
export async function geminiWebCdpAction(
  action: string,
  params: Record<string, unknown> = {},
): Promise<GeminiWebCdpEvalResult | GeminiCdpSendError> {
  const rawPort =
    typeof params.port === 'number' && Number.isFinite(params.port) && params.port > 0
      ? Math.floor(params.port)
      : undefined;
  const timeoutMs =
    typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs)
      ? Math.floor(params.timeoutMs)
      : undefined;
  const str = (k: string): string => (typeof params[k] === 'string' ? (params[k] as string) : '');
  const optStr = (k: string): string | undefined => (typeof params[k] === 'string' ? (params[k] as string) : undefined);
  const optNum = (k: string): number | undefined =>
    typeof params[k] === 'number' && Number.isFinite(params[k]) ? (params[k] as number) : undefined;
  const account = optStr('account');
  const profile = optStr('profile');

  // Account management actions do not require an active CDP port.
  if (action === 'accounts') {
    const probe = params.probe !== false && params.probe !== '0' && params.probe !== 'false';
    const { defaultProfile, accounts } = listGeminiAccounts();
    if (!probe) {
      return { ok: true, data: { defaultProfile, accounts } };
    }
    const probed = await Promise.all(
      accounts.map(async (acc) => {
        const status = await geminiWebLoginStatus(acc.port);
        return {
          ...acc,
          email: status.email || acc.email,
          live: {
            reachable: status.ok,
            loggedIn: status.loggedIn,
            reason: status.reason,
            policyName: status.policyName,
            modelCount: status.modelCount ?? null,
            pageUrl: status.pageUrl,
            hint: status.hint ?? null,
          },
        };
      }),
    );
    return { ok: true, data: { defaultProfile, accounts: probed } };
  }
  if (action === 'set-default') {
    const key = account || profile || '';
    if (!key.trim()) return { ok: false, code: 'MISSING_ACCOUNT', message: 'account or profile is required' };
    const updated = setDefaultGeminiAccount(key);
    if (!updated) return { ok: false, code: 'ACCOUNT_NOT_FOUND', message: `Unknown Gemini Web account/profile "${key}"` };
    return { ok: true, data: { defaultProfile: updated.profile, account: updated } };
  }
  if (action === 'remove-account') {
    const key = account || profile || '';
    if (!key.trim()) return { ok: false, code: 'MISSING_ACCOUNT', message: 'account or profile is required' };
    const removed = removeGeminiAccount(key);
    if (!removed) return { ok: false, code: 'ACCOUNT_NOT_FOUND', message: `Unknown Gemini Web account/profile "${key}"` };
    return { ok: true, data: { removed } };
  }
  if (action === 'login') {
    const res = await geminiWebLogin({
      profile,
      account,
      port: rawPort,
      headless: typeof params.headless === 'boolean' ? params.headless : undefined,
      browser: typeof params.browser === 'string' ? (params.browser as BrowserKind | 'any-chromium') : undefined,
    });
    if (!res.ok) return { ok: false, code: res.code.toUpperCase(), message: res.message };
    return { ok: true, data: res };
  }

  // Resolve target port from explicit port, account/profile, or registry default.
  const resolved = resolveGeminiAccountPort({ port: rawPort, account, profile });
  if (!resolved.ok) return resolved;
  const port = resolved.port;
  const cacheMeta = resolveGeminiCacheMeta(resolved);

  switch (action) {
    case 'overview': {
      return withGeminiCache('overview', cacheMeta, params, async () => {
        const data = await geminiWebCdpOverview({ port, limit: optNum('limit') });
        if (!data.status?.ok || !data.status?.loggedIn) {
          return {
            ok: false,
            code: String(data.status?.reason || 'UNREACHABLE').toUpperCase(),
            message: data.status?.hint || data.status?.reason || 'Gemini Web overview unavailable',
            data,
          };
        }
        // Also populate per-resource caches so subsequent calls benefit immediately
        const meta = {
          profile: cacheMeta.profile,
          email: data.status.email || cacheMeta.email,
          port,
        };
        if (Array.isArray(data.conversations) && data.conversations.length > 0) {
          setCachedEntry('gemini', cacheMeta.accountKey, 'conversations', { ok: true, conversations: data.conversations }, meta);
        }
        if (Array.isArray(data.models) && data.models.length > 0) {
          setCachedEntry('gemini', cacheMeta.accountKey, 'models', { ok: true, models: data.models }, meta);
        }
        if (data.usage) {
          setCachedEntry('gemini', cacheMeta.accountKey, 'usage', { ok: true, ...(data.usage as Record<string, unknown>) }, meta);
        }
        return { ok: true, data };
      });
    }
    case 'login-status': {
      const status = await geminiWebLoginStatus(port);
      if (!status.ok) {
        return { ok: false, code: status.reason.toUpperCase(), message: status.hint || status.reason, data: status };
      }
      return { ok: true, data: status };
    }
    case 'health-check':
      return geminiWebCdpEvalSnippet(snippetHealthCheck(), { port, timeoutMs });
    case 'identify': {
      const r = await geminiWebCdpEvalSnippet(snippetIdentify(), { port, timeoutMs });
      if (!r.ok) return r;
      return {
        ok: true,
        data: {
          ...(r.data && typeof r.data === 'object' ? (r.data as Record<string, unknown>) : { result: r.data }),
          profiles: listChromeProfiles().profiles,
        },
      };
    }
    case 'models':
      return withGeminiCache('models', cacheMeta, params, () =>
        geminiWebCdpEvalSnippet(snippetListModels(), { port, timeoutMs }),
      );
    case 'conversations': {
      const limit = optNum('limit');
      const cursor = typeof params.cursor === 'string' ? params.cursor : params.cursor === null ? null : undefined;
      return withGeminiCache(
        'conversations',
        cacheMeta,
        params,
        () => geminiWebCdpEvalSnippet(snippetListConversations({ limit, cursor }), { port, timeoutMs }),
        {
          // Only cache page-1 (uncursored) conversation lists
          skipCache: Boolean(cursor),
          transformCached: (cachedData) => {
            if (limit && cachedData && typeof cachedData === 'object' && Array.isArray((cachedData as { conversations?: unknown[] }).conversations)) {
              const obj = cachedData as Record<string, unknown> & { conversations: unknown[] };
              return { ...obj, conversations: obj.conversations.slice(0, limit) };
            }
            return cachedData;
          },
        },
      );
    }
    case 'conversation': {
      const convId = str('convId');
      if (!convId.trim()) return { ok: false, code: 'MISSING_CONV_ID', message: 'convId is required' };
      const s = safeSnippet(() => snippetReadConversation(convId, { maxTurns: optNum('maxTurns') }));
      if (!s.ok) return s;
      let normId = convId;
      try { normId = normalizeConvId(convId); } catch { /* validated above */ }
      return withGeminiCache(
        'conversation',
        cacheMeta,
        params,
        () => geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs }),
        { itemId: normId },
      );
    }
    case 'attachments': {
      const convId = str('convId');
      if (!convId.trim()) return { ok: false, code: 'MISSING_CONV_ID', message: 'convId is required' };
      const s = safeSnippet(() => snippetListAttachments(convId, { maxTurns: optNum('maxTurns') }));
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs });
    }
    case 'download': {
      const url = str('url');
      if (!url.trim()) return { ok: false, code: 'MISSING_URL', message: 'url is required' };
      const s = safeSnippet(() => snippetDownloadAttachment(url));
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs: timeoutMs ?? 30_000 });
    }
    case 'usage':
      return withGeminiCache('usage', cacheMeta, params, () =>
        geminiWebCdpEvalSnippet(snippetGetUsage(), { port, timeoutMs }),
      );
    case 'profile':
      return withGeminiCache('profile', cacheMeta, params, () =>
        geminiWebCdpEvalSnippet(snippetUserProfile(), { port, timeoutMs }),
      );
    case 'gems':
      return geminiWebCdpEvalSnippet(snippetListGems(), { port, timeoutMs });
    case 'saved-info':
      return geminiWebCdpEvalSnippet(snippetSavedInfo(), { port, timeoutMs });
    case 'scheduled-tasks':
      return geminiWebCdpEvalSnippet(snippetScheduledTasks(), { port, timeoutMs });
    case 'extensions':
      return geminiWebCdpEvalSnippet(snippetExtensions(), { port, timeoutMs });
    case 'notebooks':
      return geminiWebCdpEvalSnippet(snippetNotebooks(), { port, timeoutMs });
    case 'subscription':
      return withGeminiCache('subscription', cacheMeta, params, () =>
        geminiWebCdpEvalSnippet(snippetSubscriptionBanner(), { port, timeoutMs }),
      );
    case 'turn': {
      const responseId = str('responseId');
      if (!responseId.trim()) return { ok: false, code: 'MISSING_RESPONSE_ID', message: 'responseId is required' };
      const s = safeSnippet(() => snippetTurnMetadata(responseId));
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs });
    }
    case 'install-idle-banner':
      return geminiWebCdpInstallIdleBanner({
        port,
        baseText: optStr('baseText'),
        noteText: optStr('noteText'),
      });
    case 'send': {
      const res = await geminiWebCdpSend({
        port,
        convId: optStr('convId'),
        createNew: typeof params.createNew === 'boolean' ? params.createNew : undefined,
        prompt: str('prompt'),
        model: optStr('model'),
        thinkingLevel:
          typeof params.thinkingLevel === 'string' || typeof params.thinkingLevel === 'number'
            ? params.thinkingLevel
            : undefined,
        tool: optStr('tool'),
        timeoutMs,
      });
      if (!res.ok) return res;
      return { ok: true, data: res };
    }
    case 'create': {
      const prompt = str('prompt');
      if (!prompt.trim()) {
        const s = safeSnippet(() => snippetCreateConversation({}));
        if (!s.ok) return s;
        return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs });
      }
      const res = await geminiWebCdpSend({
        port,
        createNew: true,
        prompt,
        model: optStr('model'),
        thinkingLevel:
          typeof params.thinkingLevel === 'string' || typeof params.thinkingLevel === 'number'
            ? params.thinkingLevel
            : undefined,
        tool: optStr('tool'),
        timeoutMs,
      });
      if (!res.ok) return res;
      return { ok: true, data: res };
    }
    case 'rename': {
      const convId = str('convId');
      const title = str('title') || str('name');
      if (!convId.trim()) return { ok: false, code: 'MISSING_CONV_ID', message: 'convId is required' };
      if (!title.trim()) return { ok: false, code: 'MISSING_TITLE', message: 'title is required (non-empty string)' };
      const s = safeSnippet(() => snippetRenameConversation(convId, title));
      if (!s.ok) return s;
      const res = await geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs });
      if (res.ok) {
        let normId = convId;
        try { normId = normalizeConvId(convId); } catch { /* ignore */ }
        updateCachedGeminiConversationTitle(cacheMeta.accountKey, normId, title);
      }
      return res;
    }
    case 'delete': {
      const convId = str('convId');
      if (!convId.trim()) return { ok: false, code: 'MISSING_CONV_ID', message: 'convId is required' };
      const res = await geminiWebCdpDeleteConversation({ port, convId });
      if (!res.ok) return res;
      removeCachedGeminiConversation(cacheMeta.accountKey, res.conversationId);
      return { ok: true, data: res };
    }
    case 'switch-model': {
      const model = str('model');
      if (!model.trim()) return { ok: false, code: 'MISSING_MODEL', message: 'model is required (non-empty string)' };
      const tl = params.thinkingLevel ?? params.thinking_level;
      const s = safeSnippet(() =>
        snippetSwitchModel(model, {
          thinkingLevel: typeof tl === 'string' || typeof tl === 'number' ? tl : undefined,
        }),
      );
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs });
    }
    case 'select-tool': {
      const tool = str('tool');
      if (!tool.trim()) return { ok: false, code: 'MISSING_TOOL', message: 'tool is required (non-empty string)' };
      const s = safeSnippet(() => snippetSelectTool(tool));
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs });
    }
    case 'upload': {
      const filename = str('filename');
      const b64 = str('contentBase64') || str('content_base64');
      if (!filename.trim()) return { ok: false, code: 'MISSING_FILENAME', message: 'filename is required' };
      if (!b64.trim()) return { ok: false, code: 'MISSING_CONTENT', message: 'contentBase64 is required' };
      const s = safeSnippet(() =>
        snippetUploadAttachment({
          filename,
          contentBase64: b64,
          mimeType: optStr('mimeType') || optStr('mime_type'),
        }),
      );
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs: timeoutMs ?? 30_000 });
    }
    case 'process-file': {
      const blobPath = str('blobPath');
      const filename = str('filename');
      const mimeType = str('mimeType');
      if (!blobPath.trim()) return { ok: false, code: 'MISSING_BLOB_PATH', message: 'blobPath is required' };
      if (!filename.trim()) return { ok: false, code: 'MISSING_FILENAME', message: 'filename is required' };
      if (!mimeType.trim()) return { ok: false, code: 'MISSING_MIME_TYPE', message: 'mimeType is required' };
      const s = safeSnippet(() => snippetProcessFile({ blobPath, filename, mimeType }));
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs: timeoutMs ?? 30_000 });
    }
    case 'rpc': {
      const rpcId = str('rpcId');
      if (!rpcId.trim()) return { ok: false, code: 'MISSING_RPC_ID', message: 'rpcId is required' };
      if (params.args !== undefined && !Array.isArray(params.args)) {
        return { ok: false, code: 'INVALID_ARGS', message: 'args must be an array when provided' };
      }
      const s = safeSnippet(() =>
        buildGeminiBatchExecuteSnippet({
          rpcId,
          args: Array.isArray(params.args) ? params.args : [],
          sourcePath: optStr('sourcePath'),
          hl: optStr('hl'),
          description: optStr('description'),
          write: true,
        }),
      );
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs });
    }
    default:
      return { ok: false, code: 'UNKNOWN_ACTION', message: `Unknown Gemini Web action: ${action}` };
  }
}
