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

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CDPSession,
  evalInTab,
  getCookies,
  httpGetJSON,
  listTargets,
  navigateTab,
  sendCDP,
} from './browser-control';

export interface GeminiDownloadCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  session: boolean;
}
import { describeCwdPolicy, isCwdAllowed } from './cwd-allowlist';
import { sensitiveReadReason } from '../file-transfer/fs-inspect';
import {
  listGeminiAccounts,
  removeGeminiAccount,
  resolveGeminiAccountPort,
  setDefaultGeminiAccount,
  setGeminiAccountAutoOpen,
  setGeminiAccountEnabled,
  setGeminiPurposeDefault,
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
  ALLOWED_DOWNLOAD_HOSTS,
  buildGeminiBatchExecuteSnippet,
  normalizeConvId,
  resolveGeminiMode,
  resolveGeminiModelAliases,
  resolveGeminiToolLabel,
  snippetCreateConversation,
  snippetDeleteConversation,
  snippetDownloadAttachment,
  snippetExtensions,
  snippetGetUsage,
  snippetGrantConnectorTools,
  snippetHealthCheck,
  snippetIdentify,
  snippetListAttachments,
  snippetListConnectors,
  snippetListConversations,
  snippetListGems,
  snippetListModels,
  snippetNotebooks,
  snippetProcessFile,
  snippetRefreshConnector,
  snippetReadConversation,
  snippetRenameConversation,
  snippetSavedInfo,
  snippetScheduledTasks,
  snippetSelectTool,
  snippetSubscriptionBanner,
  snippetSwitchMode,
  snippetSwitchModel,
  snippetTurnMetadata,
  snippetUploadAttachment,
  snippetUserProfile,
  validateGeminiDownloadUrl,
  type GeminiChatMode,
  type GeminiViaChromeSnippet,
} from './gemini-web-via-chrome';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Per-CDP-port async mutex so concurrent sends on the same Chrome tab never interleave. */
const portLocks = new Map<number, Promise<void>>();
async function withPortLock<T>(port: number, fn: () => Promise<T>): Promise<T> {
  const prev = portLocks.get(port) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const tail = prev.then(() => gate, () => gate);
  portLocks.set(port, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (portLocks.get(port) === tail) portLocks.delete(port);
  }
}

export interface GeminiNormalizedChatMessage {
  uuid: string;
  sender: 'human' | 'assistant';
  text: string;
  responseId?: string;
  thinking?: string;
  steps?: GeminiTaskStep[];
}

/**
 * Convert `hNvQHb` turns (returned newest-first by Gemini Web) into chronological
 * `ChatMessage[]` (oldest-first, matching `/claude-ai/conversations/:uuid/messages`).
 */
export function geminiTurnsToChatMessages(turns: unknown[]): GeminiNormalizedChatMessage[] {
  if (!Array.isArray(turns) || turns.length === 0) return [];
  const chronological = [...turns].reverse();
  const out: GeminiNormalizedChatMessage[] = [];
  for (let i = 0; i < chronological.length; i++) {
    const t = chronological[i];
    if (!t || typeof t !== 'object') continue;
    const rec = t as {
      responseId?: unknown;
      prompt?: unknown;
      text?: unknown;
      thinking?: unknown;
      steps?: unknown;
    };
    const respId = typeof rec.responseId === 'string' && rec.responseId.trim() ? rec.responseId.trim() : null;
    const base = respId || `turn-${i}`;
    if (typeof rec.prompt === 'string' && rec.prompt.length > 0) {
      out.push({ uuid: `${base}:human`, sender: 'human', text: rec.prompt });
    }
    const thinking = typeof rec.thinking === 'string' && rec.thinking.trim() ? rec.thinking.trim() : undefined;
    const steps: GeminiTaskStep[] | undefined = Array.isArray(rec.steps)
      ? (rec.steps as Array<{ text?: unknown; done?: unknown; kind?: unknown }>)
          .map((s): GeminiTaskStep => {
            const kind: GeminiTaskStep['kind'] =
              s?.kind === 'step' || s?.kind === 'connector' || s?.kind === 'complete' ? s.kind : undefined;
            return {
              text: typeof s?.text === 'string' ? s.text.trim() : '',
              done: s?.done !== false,
              ...(kind ? { kind } : {}),
            };
          })
          .filter((s) => s.text.length > 0)
      : undefined;
    const hasSteps = steps && steps.length > 0;
    if ((typeof rec.text === 'string' && rec.text.length > 0) || thinking || hasSteps) {
      out.push({
        uuid: `${base}:assistant`,
        sender: 'assistant',
        text: typeof rec.text === 'string' ? rec.text : '',
        ...(respId ? { responseId: respId } : {}),
        ...(thinking ? { thinking } : {}),
        ...(hasSteps ? { steps } : {}),
      });
    }
  }
  return out;
}

export interface GeminiTaskStep {
  text: string;
  done: boolean;
  kind?: 'step' | 'connector' | 'complete';
}

export interface GeminiSendProgressEvent {
  type: 'status' | 'delta' | 'thinking' | 'steps';
  stage?: string;
  text?: string;
  fullText?: string;
  convId?: string | null;
  header?: string | null;
  steps?: GeminiTaskStep[];
  waitingForUser?: string | null;
  done?: boolean;
}

export interface GeminiCdpSendOptions {
  port?: number;
  account?: string;
  profile?: string;
  purpose?: string;
  convId?: string;
  createNew?: boolean;
  /** Optional conversation mode (`chat` or `task`) for new conversations. */
  mode?: GeminiChatMode;
  /** Optional title to apply via `MUAZcd` when creating a brand-new conversation (`!convId`). */
  title?: string;
  prompt: string;
  /** Optional `@` mention chip names (e.g. `['Lm Assist']`) inserted via the `@` popup before `prompt`. */
  mentions?: string[];
  /** When true and `mentions` is non-empty, fail closed with `CONNECTOR_MENTION_FAILED` if any mention fails to attach. */
  requireMentions?: boolean;
  /** When false, return immediately after submit + best-effort `convId` discovery without waiting for the full reply. */
  waitForReply?: boolean;
  model?: string;
  thinkingLevel?: string | number;
  tool?: string;
  timeoutMs?: number;
  onProgress?: (ev: GeminiSendProgressEvent) => void;
  signal?: AbortSignal;
}

export interface GeminiCdpSendResult {
  ok: true;
  conversationId: string | null;
  bareId: string | null;
  responseId: string | null;
  account: string | null;
  port: number;
  renamed: boolean;
  text: string;
  turns: unknown[];
  attachments: unknown[];
  domMedia: {
    imgs: Array<{ src: string; alt: string; w: number; h: number }>;
    videos: Array<{ tag: string; src: string; poster: string }>;
  };
  modeSwitch: unknown;
  modelSwitch: unknown;
  toolSelect: unknown;
  mentionsApplied?: Array<{
    name: string;
    matched: string | null;
    ok: boolean;
    chipVerified?: boolean;
    available?: string[];
  }>;
  submitted?: boolean;
  waitForReply?: boolean;
  thinking?: string;
  steps?: GeminiTaskStep[];
  url: string;
  timedOut: boolean;
}

export interface GeminiCdpSendError {
  ok: false;
  code: string;
  message: string;
  data?: unknown;
}

async function waitForGeminiReady(
  port: number,
  tabId: string,
  timeoutMs = 10_000,
  opts: { expectNewApp?: boolean } = {},
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const expectNewApp = Boolean(opts.expectNewApp);
  while (Date.now() < deadline) {
    const r = await evalInTab(port, tabId, {
      expression: `(() => {
        const wiz = window.WIZ_global_data;
        const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
        if (!wiz || !wiz.SNlM0e || !ed) return false;
        if (${JSON.stringify(expectNewApp)}) {
          if (/\\/app\\/[a-f0-9]{8,32}/i.test(location.pathname)) return false;
          if (document.querySelectorAll('model-response').length > 0) return false;
        }
        return true;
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

  const resolved = resolveGeminiAccountPort({
    port: opts.port,
    account: opts.account,
    profile: opts.profile,
    purpose: opts.purpose,
  });
  if (!resolved.ok) return resolved;
  const port = resolved.port;
  const cacheMeta = resolveGeminiCacheMeta(resolved);
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs)
      ? Math.min(Math.max(5000, Math.floor(opts.timeoutMs)), 600_000)
      : (opts.mode === 'task' ? 300_000 : toolLabel === 'Create video' ? 180_000 : 120_000);

  return withPortLock(port, async () => {
  const emit = (ev: GeminiSendProgressEvent) => {
    try { opts.onProgress?.(ev); } catch { /* ignore listener errors */ }
  };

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

  // Occluded/background Chrome windows have document.visibilityState === 'hidden',
  // which causes Gemini Angular UI (new-chat, mode switcher, Task submit) to ignore
  // clicks/Enter. Emulate focus for the entire setup + submit lifecycle without
  // stealing desktop focus.
  const preSess = new CDPSession(tab.webSocketDebuggerUrl);
  let preSessOpen = false;
  const closePreSess = async () => {
    if (!preSessOpen) return;
    preSessOpen = false;
    try { await preSess.send('Emulation.setFocusEmulationEnabled', { enabled: false }, 2000); } catch { /* ignore */ }
    preSess.close();
  };
  try {
    await preSess.ready();
    preSessOpen = true;
    await preSess.send('Emulation.setFocusEmulationEnabled', { enabled: true }, 3000);
  } catch {
    await closePreSess();
  }

  emit({ type: 'status', stage: 'navigating', convId: cid });

  try {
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
      const clickedNc = await evalInTab(port, tab.id, {
        expression: `(() => {
          const nc = document.querySelector('[data-test-id="new-chat-button"] button, [data-test-id="new-chat-button"] a, [data-test-id="new-chat-button"], a[data-test-id="side-nav-sparkle-button"], button[aria-label*="New chat" i], a[aria-label*="New chat" i]');
          if (nc && nc.click) { nc.click(); return true; }
          return false;
        })()`,
        timeoutMs: 3000,
      });
      if (clickedNc.ok && clickedNc.result === true) {
        await sleep(700);
        await waitForGeminiReady(port, tab.id, 6000, { expectNewApp: true });
      }
      const post = await evalInTab(port, tab.id, {
        expression: `(() => ({
          isConvPath: /\\/app\\/[a-f0-9]{8,32}/i.test(location.pathname),
          isNonHomePath: !/^\\/app\\/?$/i.test(location.pathname),
          respCount: document.querySelectorAll('model-response').length,
        }))()`,
        timeoutMs: 3000,
      });
      const pst = post.ok && post.result && typeof post.result === 'object'
        ? (post.result as { isConvPath?: boolean; isNonHomePath?: boolean; respCount?: number })
        : {};
      if (pst.isConvPath || pst.isNonHomePath || (pst.respCount || 0) > 0) {
        await navigateTab(port, tab.id, { url: 'https://gemini.google.com/app' });
        await sleep(600);
        await waitForGeminiReady(port, tab.id, 12_000, { expectNewApp: true });
      }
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

  const resolvedMode = opts.mode ? resolveGeminiMode(opts.mode) : null;
  if (opts.mode && !resolvedMode) {
    return {
      ok: false,
      code: 'INVALID_MODE',
      message: 'mode must be "chat" or "task".',
    };
  }

  let modeSwitch: unknown = null;
  if (resolvedMode) {
    if (cid) {
      // Gemini locks Chat vs Task when a conversation is created; skip silently on follow-ups.
      modeSwitch = { ok: true, skipped: 'existing_conversation', requestedMode: resolvedMode };
    } else {
      let mds = await evalInTab(port, tab.id, {
        expression: snippetSwitchMode(resolvedMode).snippet,
        timeoutMs: 12_000,
      });
      modeSwitch = mds.ok ? mds.result : null;
      if (!mds.ok || !modeSwitch || !(modeSwitch as { ok?: boolean }).ok) {
        // Retry once after ensuring we're cleanly on /app (handles mid-navigation or late hydration).
        const errCode = (modeSwitch as { error?: string } | null)?.error;
        if (!mds.ok || errCode === 'mode_locked_in_conversation' || errCode === 'mode_toggle_not_found' || errCode === 'mode_switch_unconfirmed') {
          if (errCode === 'mode_locked_in_conversation' || errCode === 'mode_toggle_not_found') {
            await navigateTab(port, tab.id, { url: 'https://gemini.google.com/app' });
            await sleep(800);
          } else {
            await sleep(800);
          }
          await waitForGeminiReady(port, tab.id, 10_000, { expectNewApp: true });
          mds = await evalInTab(port, tab.id, {
            expression: snippetSwitchMode(resolvedMode).snippet,
            timeoutMs: 12_000,
          });
          modeSwitch = mds.ok ? mds.result : null;
        }
      }
      if (!mds.ok || !modeSwitch || !(modeSwitch as { ok?: boolean }).ok) {
        const detail =
          (modeSwitch as { error?: string; message?: string } | null)?.error ||
          (!mds.ok ? mds.error.message : null);
        return {
          ok: false,
          code: 'MODE_SWITCH_FAILED',
          message: detail
            ? `Failed to switch Gemini mode to "${resolvedMode}" (${detail}).`
            : `Failed to switch Gemini mode to "${resolvedMode}".`,
          data: modeSwitch,
        };
      }
    }
  }

  let modelSwitch: unknown = null;
  const effectiveThinkingLevel = resolvedMode === 'task' ? undefined : opts.thinkingLevel;
  if (opts.model || (effectiveThinkingLevel !== undefined && String(effectiveThinkingLevel).trim() !== '')) {
    const aliases = opts.model ? resolveGeminiModelAliases(opts.model) : [];
    const isAuto = aliases[0] === 'Auto';
    if (resolvedMode === 'task' && !cid && isAuto) {
      // Task mode hides the "Auto" model option in Gemini Web; let Task mode keep its default model.
      modelSwitch = { ok: true, skipped: 'auto_unavailable_in_task_mode', requestedModel: opts.model };
    } else {
      const tlToUse = isAuto ? undefined : effectiveThinkingLevel;
      const hasTlToUse = tlToUse !== undefined && String(tlToUse).trim() !== '';
      if (opts.model || hasTlToUse) {
        const ms = await evalInTab(port, tab.id, {
          expression: snippetSwitchModel(opts.model || '', { thinkingLevel: hasTlToUse ? tlToUse : undefined }).snippet,
          timeoutMs: 12_000,
        });
        modelSwitch = ms.ok ? ms.result : null;
        const msObj = (modelSwitch && typeof modelSwitch === 'object')
          ? (modelSwitch as { ok?: boolean; error?: string; availableOptions?: string[] })
          : null;
        if (!ms.ok || !msObj || !msObj.ok) {
          if (msObj?.error === 'mode_button_not_found' || (resolvedMode === 'task' && msObj?.error === 'model_not_found')) {
            // Some Gemini accounts/views hide the model picker button (or omit certain models in Task mode);
            // keep Gemini's active default model instead of aborting the send.
            modelSwitch = {
              ok: true,
              skipped: msObj.error,
              requestedModel: opts.model ?? null,
              ...(msObj.availableOptions ? { availableOptions: msObj.availableOptions } : {}),
            };
          } else {
            return {
              ok: false,
              code: 'MODEL_SWITCH_FAILED',
              message: msObj?.error
                ? `Failed to switch Gemini model (${msObj.error}).`
                : 'Failed to switch Gemini model.',
              data: modelSwitch,
            };
          }
        }
      }
    }
  }

  let toolSelect: unknown = null;
  if (toolLabel) {
    if (resolvedMode === 'task' && toolLabel === 'Create image') {
      // In Task mode, "Create image" is not in the Upload & tools menu;
      // sending an image-generation prompt invokes Nano Banana · generate_image natively.
      toolSelect = {
        ok: true,
        skipped: 'native_in_task_mode',
        requestedTool: toolLabel,
        note: 'Task mode invokes Nano Banana (generate_image) natively from the prompt without select-tool.',
      };
    } else {
      if (modeSwitch || modelSwitch) {
        await sleep(250);
      }
      let ts = await evalInTab(port, tab.id, {
        expression: snippetSelectTool(toolLabel).snippet,
        timeoutMs: 15_000,
      });
      toolSelect = ts.ok ? ts.result : null;
      const tsObj = (toolSelect && typeof toolSelect === 'object')
        ? (toolSelect as { ok?: boolean; error?: string; availableTools?: unknown[] })
        : null;
      if (!ts.ok || !tsObj || !tsObj.ok) {
        // Retry once after a short settle to ride out post-mode/model-switch overlay teardown.
        const transient =
          !ts.ok ||
          tsObj?.error === 'tools_button_not_found' ||
          (tsObj?.error === 'tool_not_found' && (!Array.isArray(tsObj.availableTools) || tsObj.availableTools.length === 0));
        if (transient) {
          await sleep(500);
          ts = await evalInTab(port, tab.id, {
            expression: snippetSelectTool(toolLabel).snippet,
            timeoutMs: 15_000,
          });
          toolSelect = ts.ok ? ts.result : null;
        }
      }
      if (!ts.ok || !toolSelect || !(toolSelect as { ok?: boolean }).ok) {
        const errHint =
          (toolSelect as { hint?: string; message?: string; error?: string } | null)?.hint ||
          (toolSelect as { message?: string } | null)?.message ||
          (!ts.ok ? ts.error.message : null);
        return {
          ok: false,
          code: 'TOOL_SELECT_FAILED',
          message: errHint
            ? `Failed to select Gemini tool "${toolLabel}": ${errHint}`
            : `Failed to select Gemini tool "${toolLabel}".`,
          data: toolSelect,
        };
      }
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

  const mentionList = Array.isArray(opts.mentions)
    ? opts.mentions.map((m) => String(m || '').replace(/^@+/, '').trim()).filter(Boolean)
    : [];
  const mentionsApplied: Array<{
    name: string;
    matched: string | null;
    ok: boolean;
    chipVerified?: boolean;
    available?: string[];
  }> = [];

  // Fill prompt editor (with optional @ mention chips via two-step CDP Input.insertText),
  // wait briefly for Angular/Quill, then send trusted Enter via CDP.
  const sess = new CDPSession(tab.webSocketDebuggerUrl);
  try {
    await sess.ready();
    // Gemini Task mode refuses to submit while document.visibilityState === 'hidden'
    // (common on occluded/background Windows Chrome windows). Focus emulation flips
    // visibilityState to 'visible' without stealing desktop focus.
    try { await sess.send('Emulation.setFocusEmulationEnabled', { enabled: true }, 3000); } catch { /* ignore */ }
    await sess.send('Page.bringToFront', {}, 5000);
    await sleep(120);

    const clearEditorClean = async () => {
      await evalInTab(port, tab.id, {
        expression: `(() => {
          const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
          if (!ed) return false;
          ed.focus();
          if (ed.tagName === 'TEXTAREA') {
            ed.value = '';
            ed.dispatchEvent(new Event('input', { bubbles: true }));
          } else {
            try {
              document.execCommand('selectAll', false);
              document.execCommand('delete', false);
            } catch (_e) {}
          }
          return true;
        })()`,
        timeoutMs: 3000,
      }).catch(() => {});
    };

    const pressEscape = async () => {
      await sess.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 3000).catch(() => {});
      await sess.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, 3000).catch(() => {});
    };

    if (mentionList.length > 0) {
      // Clear editor safely without assigning innerHTML (TrustedHTML policy on gemini.google.com).
      const clearEv = await evalInTab(port, tab.id, {
        expression: `(() => {
          const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
          if (!ed) return { ok: false };
          ed.focus();
          if (ed.tagName === 'TEXTAREA') {
            ed.value = '';
            ed.dispatchEvent(new Event('input', { bubbles: true }));
          } else {
            try {
              document.execCommand('selectAll', false);
              document.execCommand('delete', false);
            } catch (_e) {}
          }
          ed.focus();
          return { ok: true };
        })()`,
        timeoutMs: 5000,
      });
      if (!clearEv.ok || !(clearEv.result as { ok?: boolean })?.ok) {
        return {
          ok: false,
          code: 'EDITOR_NOT_FOUND',
          message: 'Could not locate or clear Gemini prompt editor for @ mentions.',
        };
      }
      await sleep(120);

      const chipSelectorJs = JSON.stringify(
        '[contenteditable="false"], [data-mention], [data-extension-id], [class*="mention"], [class*="chip"], [class*="extension"], tool-chip, at-mention',
      );
      const itemSelectorJs = JSON.stringify(
        'button.at-mentions-v2-item, .at-mentions-v2-panel [role="menuitem"], .at-mentions-v2-panel [role="option"], [role="listbox"] [role="option"]',
      );
      const panelItemSelectorJs = JSON.stringify(
        'button.at-mentions-v2-item, .at-mentions-v2-panel [role="menuitem"], .at-mentions-v2-panel [role="option"]',
      );

      for (const mentionName of mentionList) {
        const filterToken = mentionName.split(/\s+/)[0] || mentionName;
        // Focus editor, snapshot pre-mention chip count, and place caret at end before inserting '@'.
        const snapEv = await evalInTab(port, tab.id, {
          expression: `(() => {
            const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
            if (!ed) return { ok: false, chipCount: 0 };
            ed.focus();
            if (ed.tagName !== 'TEXTAREA') {
              const sel = window.getSelection();
              if (sel) {
                sel.selectAllChildren(ed);
                sel.collapseToEnd();
              }
            }
            const chipCount = ed.tagName === 'TEXTAREA' ? 0 : ed.querySelectorAll(${chipSelectorJs}).length;
            return { ok: true, chipCount };
          })()`,
          timeoutMs: 3000,
        });
        const preChipCount =
          snapEv.ok && snapEv.result && typeof snapEv.result === 'object'
            ? Number((snapEv.result as { chipCount?: number }).chipCount || 0)
            : 0;
        await sleep(60);

        // Step 1: insert bare '@' to trigger .at-mentions-v2-panel (single-shot '@Name' does NOT open it).
        await sess.send('Input.insertText', { text: '@' }, 5000);

        const tryPickMentionOnce = async (): Promise<{
          ok: boolean;
          matched: string | null;
          itemCount: number;
          available: string[];
        }> => {
          const ev = (await sess.send(
            'Runtime.evaluate',
            {
              expression: `(() => {
                const norm = (s) => String(s || '').toLowerCase().replace(/[-_\\s]+/g, ' ').trim();
                const want = norm(${JSON.stringify(mentionName)});
                const items = Array.from(document.querySelectorAll(${itemSelectorJs}))
                  .filter((el) => {
                    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                    return !r || (r.width > 0 && r.height > 0);
                  });
                if (!items.length) return { ok: false, matched: null, itemCount: 0, available: [] };
                const getLabel = (el) => {
                  const nameEl = el.querySelector('.at-mentions-v2-item-name, .extension-name, .title, span');
                  const primary = (nameEl && nameEl.textContent ? nameEl.textContent : '').trim();
                  const full = (el.textContent || '').replace(/\\s+/g, ' ').trim();
                  return { primary: primary || full, full };
                };
                const available = items.slice(0, 15).map((el) => getLabel(el).primary).filter(Boolean);
                let best = null;
                let bestLabel = null;
                for (const el of items) {
                  const { primary, full } = getLabel(el);
                  if (norm(primary) === want || norm(full) === want) {
                    best = el; bestLabel = primary; break;
                  }
                }
                if (!best) {
                  for (const el of items) {
                    const { primary, full } = getLabel(el);
                    if (norm(primary).startsWith(want) || norm(full).startsWith(want)) {
                      best = el; bestLabel = primary; break;
                    }
                  }
                }
                if (!best) {
                  for (const el of items) {
                    const { primary, full } = getLabel(el);
                    if (norm(primary).includes(want) || norm(full).includes(want)) {
                      best = el; bestLabel = primary; break;
                    }
                  }
                }
                if (!best) return { ok: false, matched: null, itemCount: items.length, available };
                if (best.scrollIntoView) best.scrollIntoView({ block: 'nearest' });
                best.click();
                return { ok: true, matched: bestLabel, itemCount: items.length, available };
              })()`,
              userGesture: true,
              returnByValue: true,
            },
            5000,
          )) as { result?: { value?: { ok?: boolean; matched?: string | null; itemCount?: number; available?: string[] } } };
          const val = ev?.result?.value;
          return {
            ok: Boolean(val?.ok),
            matched: typeof val?.matched === 'string' ? val.matched : null,
            itemCount: Number(val?.itemCount || 0),
            available: Array.isArray(val?.available) ? val!.available : [],
          };
        };

        const pollPickMention = async (maxWaitMs: number) => {
          const deadline = Date.now() + maxWaitMs;
          let last = { ok: false, matched: null as string | null, itemCount: 0, available: [] as string[] };
          while (Date.now() < deadline) {
            await sleep(150);
            last = await tryPickMentionOnce();
            if (last.ok) return last;
          }
          return last;
        };

        let pick = await pollPickMention(2200);
        if (!pick.ok) {
          // Spaces dismiss Gemini's @ mention popup; type only the first token and retry polling.
          await sess.send('Input.insertText', { text: filterToken }, 5000);
          pick = await pollPickMention(1500);
        }

        if (pick.ok) {
          const matchedLabel = pick.matched ?? mentionName;
          const verifyDeadline = Date.now() + 1500;
          const retryAt = Date.now() + 600;
          let retried = false;
          let chipVerified = false;

          while (Date.now() < verifyDeadline) {
            await sleep(150);
            const vEv = await evalInTab(port, tab.id, {
              expression: `(() => {
                const norm = (s) => String(s || '').toLowerCase().replace(/[-_\\s]+/g, ' ').trim();
                const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
                const panelOpen = Array.from(document.querySelectorAll(${panelItemSelectorJs})).some((el) => {
                  const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                  return Boolean(r && r.width > 0 && r.height > 0);
                });
                if (!ed) return { panelOpen, chipVerified: false };
                const rawText = ed.tagName === 'TEXTAREA' ? (ed.value || '') : (ed.textContent || '');
                const normText = norm(rawText);
                const wantMatched = norm(${JSON.stringify(matchedLabel)});
                const wantName = norm(${JSON.stringify(mentionName)});
                const filterTok = norm(${JSON.stringify(filterToken)});
                const trimmedRaw = rawText.trimEnd();
                const endsWithRawAt = trimmedRaw.endsWith('@') || (filterTok.length > 0 && trimmedRaw.toLowerCase().endsWith('@' + filterTok));
                let chipHit = false;
                if (ed.tagName !== 'TEXTAREA') {
                  const chips = Array.from(ed.querySelectorAll(${chipSelectorJs}));
                  if (chips.length > ${preChipCount}) chipHit = true;
                  if (!chipHit) {
                    chipHit = chips.some((c) => {
                      const ct = norm(c.textContent || '');
                      return (wantMatched && ct.includes(wantMatched)) || (wantName && ct.includes(wantName));
                    });
                  }
                }
                const textHit =
                  ((wantMatched && normText.includes(wantMatched)) || (wantName && normText.includes(wantName))) &&
                  !endsWithRawAt;
                return { panelOpen, chipVerified: !panelOpen && (chipHit || textHit) };
              })()`,
              timeoutMs: 3000,
            });
            const vRes = (vEv.ok && vEv.result && typeof vEv.result === 'object'
              ? vEv.result
              : { panelOpen: false, chipVerified: false }) as { panelOpen?: boolean; chipVerified?: boolean };
            if (vRes.chipVerified) {
              chipVerified = true;
              break;
            }
            if (vRes.panelOpen && !retried && Date.now() >= retryAt) {
              retried = true;
              const rePick = await tryPickMentionOnce();
              if (!rePick.ok) {
                await sess.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, 3000).catch(() => {});
                await sess.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, 3000).catch(() => {});
              }
            }
          }

          mentionsApplied.push({
            name: mentionName,
            matched: matchedLabel,
            ok: chipVerified,
            chipVerified,
            ...(pick.available.length > 0 ? { available: pick.available } : {}),
          });
          await sleep(200);
        } else {
          mentionsApplied.push({
            name: mentionName,
            matched: null,
            ok: false,
            chipVerified: false,
            ...(pick.available.length > 0 ? { available: pick.available } : {}),
          });
          // Dismiss popup if open and add a trailing space so prompt text stays separate.
          await pressEscape();
          await sess.send('Input.insertText', { text: ' ' }, 3000);
          await sleep(150);
        }
      }

      if (opts.requireMentions === true && mentionsApplied.some((m) => !m.ok || m.chipVerified === false)) {
        await pressEscape();
        await clearEditorClean();
        const failed = mentionsApplied.filter((m) => !m.ok || m.chipVerified === false).map((m) => m.name);
        return {
          ok: false,
          code: 'CONNECTOR_MENTION_FAILED',
          message: `Failed to attach and verify required @ mention connector(s): ${failed.join(', ')}`,
          data: { mentionsApplied },
        };
      }

      // Append prompt text AFTER the inserted inline-chip spans (NO selectAll!).
      const appendEval = await evalInTab(port, tab.id, {
        expression: `(async () => {
          const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
          if (!ed) return { ok: false, error: 'editor_not_found' };
          ed.focus();
          const rawText = ${JSON.stringify(opts.prompt)};
          const existing = ed.tagName === 'TEXTAREA' ? (ed.value || '') : (ed.textContent || '');
          const text = existing.length > 0 && !/\\s$/.test(existing) ? ' ' + rawText : rawText;
          if (ed.tagName === 'TEXTAREA') {
            const proto = Object.getPrototypeOf(ed);
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            const next = existing + text;
            if (desc && desc.set) desc.set.call(ed, next);
            else ed.value = next;
            ed.dispatchEvent(new Event('input', { bubbles: true }));
          } else {
            const sel = window.getSelection();
            if (sel) {
              sel.selectAllChildren(ed);
              sel.collapseToEnd();
            }
            document.execCommand('insertText', false, text);
          }
          await new Promise((r) => setTimeout(r, 250));
          ed.focus();
          return { ok: true };
        })()`,
        timeoutMs: 5000,
      });
      if (!appendEval.ok || !(appendEval.result as { ok?: boolean })?.ok) {
        return {
          ok: false,
          code: 'EDITOR_NOT_FOUND',
          message: 'Could not append prompt text after @ mentions.',
        };
      }

      // Pre-submit mention integrity check: ensure required @ mention chips survived appendEval.
      if (opts.requireMentions === true) {
        const expected = mentionsApplied.map((m) => m.matched || m.name);
        const integrityEv = await evalInTab(port, tab.id, {
          expression: `(() => {
            const norm = (s) => String(s || '').toLowerCase().replace(/[-_\\s]+/g, ' ').trim();
            const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
            if (!ed) return { ok: false, missing: ${JSON.stringify(expected)} };
            const normText = norm(ed.tagName === 'TEXTAREA' ? (ed.value || '') : (ed.textContent || ''));
            const chipTexts = ed.tagName === 'TEXTAREA'
              ? []
              : Array.from(ed.querySelectorAll(${chipSelectorJs})).map((c) => norm(c.textContent || ''));
            const missing = [];
            for (const label of ${JSON.stringify(expected)}) {
              const want = norm(label);
              const hit = chipTexts.some((t) => want && t.includes(want)) || (want && normText.includes(want));
              if (!hit) missing.push(label);
            }
            return { ok: missing.length === 0, missing };
          })()`,
          timeoutMs: 3000,
        });
        const integ = (integrityEv.ok && integrityEv.result && typeof integrityEv.result === 'object'
          ? integrityEv.result
          : { ok: false, missing: expected }) as { ok?: boolean; missing?: string[] };
        if (!integ.ok) {
          await pressEscape();
          await clearEditorClean();
          return {
            ok: false,
            code: 'CONNECTOR_MENTION_FAILED',
            message: `Required @ mention connector(s) lost after prompt append: ${(integ.missing || expected).join(', ')}`,
            data: { reason: 'mention_lost_after_prompt_append', missing: integ.missing || expected, mentionsApplied },
          };
        }
      }
    } else {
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
            ed.focus();
            let inserted = false;
            try {
              document.execCommand('selectAll', false);
              inserted = Boolean(document.execCommand('insertText', false, text));
            } catch (_e) { inserted = false; }
            if (!inserted || !(ed.textContent || '').trim()) {
              ed.textContent = text;
              try { ed.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' })); }
              catch (_e) { ed.dispatchEvent(new Event('input', { bubbles: true })); }
            }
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
    }

    await sess.send('Page.bringToFront', {}, 5000);
    await sleep(120);
    // Re-focus editor after Page.bringToFront (some Windows Chrome profiles lose focus on bringToFront)
    await evalInTab(port, tab.id, {
      expression: `(() => {
        const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
        if (ed && ed.focus) ed.focus();
        return Boolean(ed);
      })()`,
      timeoutMs: 3000,
    });
    await sleep(60);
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
    await sleep(400);

    // Fallback: if Enter did not submit (e.g. Windows Chrome profile dropping CDP key events),
    // click the Send button via Runtime.evaluate with userGesture: true (never hangs on occluded windows).
    const tryFallbackClick = async () => {
      await sess.send(
        'Runtime.evaluate',
        {
          expression: `(() => {
            const stop = document.querySelector('button[aria-label*="Stop" i], button.stop-button, mat-icon[fonticon="stop"]');
            if (stop && stop.getBoundingClientRect().width > 0) return 'already_submitted';
            const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
            const txt = ed ? (ed.tagName === 'TEXTAREA' ? ed.value : ed.textContent || '').trim() : '';
            if (!txt) return 'editor_empty';
            const btn = document.querySelector('gem-icon-button.send-button button, button[aria-label*="Send" i], button.send-button, button[mattooltip*="Send" i]');
            if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return 'no_send_btn';
            btn.click();
            return 'clicked_send';
          })()`,
          userGesture: true,
          returnByValue: true,
        },
        5000,
      );
    };
    await tryFallbackClick();
    await sleep(500);

    // Verify submit actually started; if editor still holds the unsubmitted prompt, retry once and fail fast
    // rather than stalling for the full response timeout.
    const checkSubmitted = async (): Promise<boolean> => {
      const sv = await evalInTab(port, tab.id, {
        expression: `(() => {
          const stop = document.querySelector('button[aria-label*="Stop" i], button.stop-button, mat-icon[fonticon="stop"]');
          if (stop && stop.getBoundingClientRect().width > 0) return true;
          const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
          const txt = ed ? (ed.tagName === 'TEXTAREA' ? ed.value : ed.textContent || '').trim() : '';
          if (!txt) return true;
          if (document.querySelectorAll('model-response').length > ${snap.respCount}) return true;
          return false;
        })()`,
        timeoutMs: 3000,
      });
      return sv.ok && sv.result === true;
    };
    if (!(await checkSubmitted())) {
      try { await sess.send('Emulation.setFocusEmulationEnabled', { enabled: true }, 3000); } catch { /* ignore */ }
      await evalInTab(port, tab.id, {
        expression: `(() => {
          const ed = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea');
          if (ed && ed.focus) ed.focus();
        })()`,
        timeoutMs: 3000,
      });
      await sleep(100);
      await sess.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, 5000);
      await sess.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, 5000);
      await sleep(400);
      await tryFallbackClick();
      await sleep(600);
      if (!(await checkSubmitted())) {
        return {
          ok: false,
          code: 'SUBMIT_FAILED',
          message: 'Prompt was placed in the Gemini editor but did not submit.',
        };
      }
    }
  } catch (e) {
    return {
      ok: false,
      code: 'CDP_INPUT_FAILED',
      message: `Failed sending trusted prompt submit via CDP: ${(e as Error).message}`,
    };
  } finally {
    sess.close();
  }

  // Non-blocking launch mode: poll briefly ONLY for minted convId/respId, rename best-effort,
  // and return immediately so `withPortLock(port)` releases in seconds.
  if (opts.waitForReply === false) {
    let quickConvId: string | null = cid;
    let quickRespId: string | null = null;
    let quickUrl = tab.url;
    const quickDeadline = Date.now() + Math.min(timeoutMs, 15_000);
    while (Date.now() < quickDeadline && !quickConvId) {
      await sleep(600);
      const qev = await evalInTab(port, tab.id, {
        expression: `(() => {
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
          return { url: location.href, convId, respId };
        })()`,
        timeoutMs: 4000,
      });
      if (qev.ok && qev.result && typeof qev.result === 'object') {
        const qr = qev.result as { url?: string; convId?: string | null; respId?: string | null };
        if (qr.url) quickUrl = qr.url;
        if (qr.convId) quickConvId = qr.convId;
        if (qr.respId) quickRespId = qr.respId;
      }
    }
    let quickRenamed = false;
    const quickTitle = typeof opts.title === 'string' ? opts.title.trim() : '';
    if (quickTitle && !cid && quickConvId) {
      try {
        const renEv = await evalInTab(port, tab.id, {
          expression: snippetRenameConversation(quickConvId, quickTitle).snippet,
          timeoutMs: 8_000,
        });
        if (renEv.ok && (renEv.result as { ok?: boolean } | null)?.ok !== false) {
          quickRenamed = true;
          updateCachedGeminiConversationTitle(cacheMeta.accountKey, quickConvId, quickTitle);
        }
      } catch { /* best-effort rename */ }
    }
    return {
      ok: true,
      conversationId: quickConvId,
      bareId: quickConvId ? quickConvId.slice(2) : null,
      responseId: quickRespId,
      account: cacheMeta.profile,
      port,
      renamed: quickRenamed,
      submitted: true,
      waitForReply: false,
      text: '',
      turns: [],
      attachments: [],
      domMedia: { imgs: [], videos: [] },
      modeSwitch,
      modelSwitch,
      toolSelect,
      ...(mentionsApplied.length > 0 ? { mentionsApplied } : {}),
      url: quickUrl,
      timedOut: false,
    };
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
    thinkingText: string;
    hasSparkSteps: boolean;
    taskHeader: string | null;
    taskSteps: GeminiTaskStep[];
    taskDone: boolean;
    waitingForUser: string | null;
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
    thinkingText: '',
    hasSparkSteps: false,
    taskHeader: null,
    taskSteps: [],
    taskDone: false,
    waitingForUser: null,
  };
  let timedOut = true;
  let lastDomText = '';
  let emittedText = '';
  let emittedThinking = '';
  let lastStepsKey = '';
  let latestSteps: GeminiTaskStep[] = [];
  let stableTextTicks = 0;
  let stableWaitingTicks = 0;
  let lastRpcCheckAt = 0;
  let rpcTurnsFromPoll: Array<{ responseId?: string | null; text?: string | null; thinking?: string | null; steps?: GeminiTaskStep[] }> | null = null;
  const pollIntervalMs = opts.onProgress ? 800 : 2000;
  const requiredStableTicks = opts.onProgress ? 3 : 2;
  const deadline = Date.now() + timeoutMs;

  emit({ type: 'status', stage: 'generating', convId: cid });

  while (Date.now() < deadline) {
    if (opts.signal?.aborted) {
      return { ok: false, code: 'ABORTED', message: 'Client aborted Gemini Web send.' };
    }
    await sleep(pollIntervalMs);
    if (opts.signal?.aborted) {
      return { ok: false, code: 'ABORTED', message: 'Client aborted Gemini Web send.' };
    }
    const ev = await evalInTab(port, tab.id, {
      expression: `(() => {
        const isVisible = (el) => {
          if (!el) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const anyVisible = (sel) => Array.from(document.querySelectorAll(sel)).some(isVisible);
        const stop = anyVisible('button[aria-label*="Stop" i], button.stop-button, mat-icon[fonticon="stop"]');
        // Note: Do NOT match generic [aria-busy="true"] — Gemini Web leaves aria-busy="true"
        // permanently on completed .markdown-main-panel and .hotline-card-live-region nodes.
        const spin = anyVisible('model-response mat-progress-spinner, model-response mat-progress-bar, .generating, model-response .loading-indicator');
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
        const mrc = last ? (last.querySelector('model-response-content') || last.querySelector('.markdown-main-panel')) : null;
        const lastText = mrc
          ? (mrc.innerText || '').trim()
          : (last && !last.querySelector('spark-thinking-steps') ? (last.innerText || '').trim() : '');
        const sts = last ? last.querySelector('spark-thinking-steps') : null;
        const hasSparkSteps = Boolean(sts);
        let taskHeader = null;
        let taskDone = false;
        const taskSteps = [];
        if (sts) {
          const hdr = sts.querySelector('.thinking-header');
          taskDone = Boolean(hdr && hdr.classList.contains('done'));
          const hdrTextEl = sts.querySelector('.thinking-header .gds-body-l') || hdr;
          const htxt = hdrTextEl ? (hdrTextEl.textContent || '').replace(/\\s+/g, ' ').trim() : '';
          if (htxt) taskHeader = htxt;
          const rows = Array.from(sts.querySelectorAll('.step-row'));
          for (const row of rows) {
            const stEl = row.querySelector('.step-text') || row;
            const stText = (stEl.textContent || '').replace(/\\s+/g, ' ').trim();
            if (!stText) continue;
            const hasFavicon = Boolean(row.querySelector('.step-marker img'));
            const hasCheck = Boolean(row.querySelector('[fonticon="check_circle"], [data-mat-icon-name="check_circle"]'));
            const kind = hasCheck ? 'complete' : (hasFavicon ? 'connector' : 'step');
            const done = row.classList.contains('is-history') || taskDone || hasCheck;
            taskSteps.push({ text: stText, done, kind });
          }
        }
        // Extract Chat-mode thinking panel text when present (model-thoughts / thoughts-content).
        let thinkingText = '';
        if (last) {
          const mt = last.querySelector('model-thoughts .thoughts-content, model-thoughts .markdown, [data-test-id="thoughts-content"]');
          if (mt) {
            thinkingText = (mt.innerText || mt.textContent || '').trim();
          }
        }
        const waitEl = last ? last.querySelector('spark-waiting-for-user-banner') : null;
        const waitingForUser = waitEl ? (waitEl.innerText || '').replace(/\\s+/g, ' ').trim() || null : null;
        return { url: location.href, stop, spin, respCount: resps.length, convId, respId, imgs, videos, lastText, thinkingText, hasSparkSteps, taskHeader, taskSteps, taskDone, waitingForUser };
      })()`,
      timeoutMs: 8000,
    });
    if (!ev.ok || !ev.result || typeof ev.result !== 'object') continue;
    state = ev.result as PollState;

    const isDistinctDomTurn =
      state.respCount > snap.respCount ||
      (state.respId !== null && !prevRespIds.has(state.respId));
    const isNewTurn =
      isDistinctDomTurn ||
      (state.convId !== null && cid === null);

    if (isNewTurn && (state.taskHeader || (Array.isArray(state.taskSteps) && state.taskSteps.length > 0) || state.waitingForUser)) {
      const stepsArr = Array.isArray(state.taskSteps) ? state.taskSteps : [];
      const stepsKey = JSON.stringify({
        h: state.taskHeader,
        d: state.taskDone,
        w: state.waitingForUser,
        s: stepsArr,
      });
      if (stepsKey !== lastStepsKey) {
        lastStepsKey = stepsKey;
        latestSteps = stepsArr;
        emit({
          type: 'steps',
          header: state.taskHeader,
          steps: stepsArr,
          waitingForUser: state.waitingForUser,
          done: state.taskDone,
          convId: state.convId || cid,
        });
      }
    }

    const hasMedia = state.imgs.length > 0 || state.videos.length > 0;
    const isTransientPlaceholder =
      !state.lastText ||
      state.lastText === 'Gemini said' ||
      /creating your|generating your|just a sec|working on it/i.test(state.lastText);
    const hasFreshDomText = !isTransientPlaceholder && (isDistinctDomTurn || state.lastText !== snap.lastText);

    // Fallback for background/minimized Chrome windows where Chromium throttles Angular
    // rendering: <model-response> either isn't mounted (respCount === 0) OR mounts only
    // the "Gemini said" header with an empty .markdown-main-panel. Poll hNvQHb every ~2s
    // once generation isn't visibly active; hNvQHb only returns a completed turn once done.
    if (!hasFreshDomText && !hasMedia && state.convId && !state.stop && !state.spin && Date.now() - lastRpcCheckAt >= 2000) {
      lastRpcCheckAt = Date.now();
      const rpcEv = await evalInTab(port, tab.id, {
        expression: snippetReadConversation(state.convId, { maxTurns: 3 }).snippet,
        timeoutMs: 6000,
      });
      const rpcRes = rpcEv.ok && rpcEv.result && typeof rpcEv.result === 'object'
        ? (rpcEv.result as { ok?: boolean; turns?: Array<{ responseId?: string | null; text?: string | null }> })
        : null;
      const freshRpcTurn = rpcRes?.ok && Array.isArray(rpcRes.turns)
        ? rpcRes.turns.find((t) => t?.responseId && !prevRespIds.has(t.responseId) && typeof t.text === 'string' && t.text.trim())
        : null;
      if (freshRpcTurn) {
        const cleanedRpc = String(freshRpcTurn.text || '').trim();
        state = {
          ...state,
          respId: freshRpcTurn.responseId || state.respId,
          lastText: cleanedRpc,
        };
        rpcTurnsFromPoll = rpcRes?.turns || null;
        if (cleanedRpc && cleanedRpc.length > emittedText.length) {
          const delta = cleanedRpc.startsWith(emittedText) ? cleanedRpc.slice(emittedText.length) : cleanedRpc;
          emittedText = cleanedRpc;
          emit({ type: 'delta', text: delta, fullText: cleanedRpc, convId: state.convId || cid });
        }
        timedOut = false;
        break;
      }
    }

    if (isNewTurn && typeof state.thinkingText === 'string' && state.thinkingText.length > emittedThinking.length) {
      const cleanedThink = state.thinkingText.trim();
      if (cleanedThink && cleanedThink.length > emittedThinking.length) {
        const delta = cleanedThink.startsWith(emittedThinking)
          ? cleanedThink.slice(emittedThinking.length)
          : cleanedThink;
        emittedThinking = cleanedThink;
        emit({ type: 'thinking', text: delta, fullText: cleanedThink, convId: state.convId || cid });
      }
    }

    if (isNewTurn && hasFreshDomText) {
      const cleaned = state.lastText.replace(/^Gemini said\s*/i, '').trim();
      if (cleaned && cleaned.length > emittedText.length && cleaned.startsWith(emittedText)) {
        const delta = cleaned.slice(emittedText.length);
        emittedText = cleaned;
        emit({ type: 'delta', text: delta, fullText: cleaned, convId: state.convId || cid });
      }
    }

    const taskStillRunning = Boolean(state.hasSparkSteps && !state.taskDone && !state.waitingForUser);
    if (isNewTurn && !state.stop && !state.spin && !taskStillRunning) {
      if (hasMedia) {
        await sleep(1200);
        timedOut = false;
        break;
      }
      if (hasFreshDomText) {
        if (state.lastText === lastDomText) stableTextTicks++;
        else {
          lastDomText = state.lastText;
          stableTextTicks = 1;
        }
        if (stableTextTicks >= requiredStableTicks) {
          timedOut = false;
          break;
        }
      } else if (state.waitingForUser) {
        stableWaitingTicks++;
        if (stableWaitingTicks >= requiredStableTicks) {
          timedOut = false;
          break;
        }
      } else {
        stableWaitingTicks = 0;
      }
    }
  }

  emit({ type: 'status', stage: 'reading', convId: state.convId || cid });

  const resolvedConvId = state.convId || cid;
  const resolvedBare = resolvedConvId ? resolvedConvId.slice(2) : null;

  let turns: Array<{ responseId?: string | null; text?: string | null; thinking?: string | null; steps?: GeminiTaskStep[] }> = rpcTurnsFromPoll || [];
  let attachments: unknown[] = [];
  let renamed = false;
  const requestedTitle = typeof opts.title === 'string' ? opts.title.trim() : '';

  if (resolvedConvId) {
    const tasks: Array<Promise<void>> = [];
    if (!rpcTurnsFromPoll) {
      tasks.push((async () => {
        const readEv = await evalInTab(port, tab.id, {
          expression: snippetReadConversation(resolvedConvId, { maxTurns: 5 }).snippet,
          timeoutMs: 12_000,
        });
        const readRes = readEv.ok && readEv.result && typeof readEv.result === 'object'
          ? (readEv.result as { ok?: boolean; turns?: Array<{ responseId?: string | null; text?: string | null; thinking?: string | null; steps?: GeminiTaskStep[] }> })
          : null;
        if (readRes?.ok && Array.isArray(readRes.turns)) {
          turns = readRes.turns;
        }
      })());
    }
    tasks.push((async () => {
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
    })());
    if (requestedTitle && !cid) {
      tasks.push((async () => {
        try {
          const renEv = await evalInTab(port, tab.id, {
            expression: snippetRenameConversation(resolvedConvId, requestedTitle).snippet,
            timeoutMs: 10_000,
          });
          if (renEv.ok && (renEv.result as { ok?: boolean } | null)?.ok !== false) {
            renamed = true;
            updateCachedGeminiConversationTitle(cacheMeta.accountKey, resolvedConvId, requestedTitle);
          }
        } catch { /* best-effort rename */ }
      })());
    }
    await Promise.all(tasks);
  }

  const freshTurn = turns.find((t) => t?.responseId && !prevRespIds.has(t.responseId)) || turns[0] || null;
  const cleanedDomText = state.lastText.replace(/^Gemini said\s*/i, '').trim();
  const text = (freshTurn && typeof freshTurn.text === 'string' && freshTurn.text) || cleanedDomText || (state.waitingForUser || '');
  const responseId = (freshTurn && freshTurn.responseId) || state.respId || null;
  const thinking = (freshTurn && typeof freshTurn.thinking === 'string' && freshTurn.thinking.trim())
    || emittedThinking.trim()
    || undefined;
  const finalSteps = latestSteps.length > 0
    ? latestSteps
    : (freshTurn && Array.isArray(freshTurn.steps) && freshTurn.steps.length > 0 ? freshTurn.steps : []);

  return {
    ok: true,
    conversationId: resolvedConvId,
    bareId: resolvedBare,
    responseId,
    account: cacheMeta.profile,
    port,
    renamed,
    text,
    turns,
    attachments,
    domMedia: { imgs: state.imgs, videos: state.videos },
    modeSwitch,
    modelSwitch,
    toolSelect,
    ...(mentionsApplied.length > 0 ? { mentionsApplied } : {}),
    ...(thinking ? { thinking } : {}),
    ...(finalSteps.length > 0 ? { steps: finalSteps } : {}),
    url: state.url,
    timedOut,
  };
  } finally {
    await closePreSess();
  }
  });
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
  'connectors',
  'notebooks',
  'subscription',
  'turn',
] as const;

export const GEMINI_WEB_WRITE_ACTIONS = [
  'login',
  'set-default',
  'set-auto-open',
  'set-enabled',
  'remove-account',
  'install-idle-banner',
  'send',
  'create',
  'rename',
  'delete',
  'switch-mode',
  'switch-model',
  'select-tool',
  'upload',
  'process-file',
  'refresh-connector',
  'grant-connector-tools',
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
    const obj = val as {
      error?: unknown;
      reason?: unknown;
      message?: unknown;
      hint?: unknown;
      status?: unknown;
      statusText?: unknown;
      body?: unknown;
    };
    const code = String(obj.error || obj.reason || 'GEMINI_WEB_ERROR').toUpperCase();
    let message: string;
    if (obj.message) {
      message = String(obj.message);
    } else if (typeof obj.status === 'number') {
      const st = `HTTP ${obj.status}${obj.statusText ? ` ${String(obj.statusText)}` : ''}`;
      const bodyStr = typeof obj.body === 'string' && obj.body.trim() ? `: ${obj.body.trim().slice(0, 200)}` : '';
      message = `${st}${bodyStr}`;
    } else {
      message = String(obj.hint || obj.error || obj.reason || 'Gemini Web call failed');
    }
    return { ok: false, code, message, data: val };
  }
  return { ok: true, data: val };
}

const MAX_GEMINI_DOWNLOAD_BYTES = 20 * 1024 * 1024;

/**
 * Pure-JS image dimension parser for PNG, JPEG, WebP, and GIF buffers.
 */
export function parseImageDimensions(buf: Buffer): { width: number | null; height: number | null } {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return { width: null, height: null };

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width at 16, height at 20 (uint32BE)
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }

  // GIF: GIF87a / GIF89a, width at 6, height at 8 (uint16LE)
  if (
    buf.length >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 30 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      return {
        width: buf.readUInt16LE(26) & 0x3fff,
        height: buf.readUInt16LE(28) & 0x3fff,
      };
    }
    if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === 'VP8X' && buf.length >= 30) {
      return {
        width: 1 + buf.readUIntLE(24, 3),
        height: 1 + buf.readUIntLE(27, 3),
      };
    }
  }

  // JPEG: FF D8 ... SOFn markers
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 < buf.length) {
      if (buf[offset] !== 0xff) break;
      while (offset < buf.length && buf[offset] === 0xff) offset++;
      if (offset >= buf.length) break;
      const marker = buf[offset++];
      // Standalone markers without length
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buf.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= buf.length) {
        return {
          height: buf.readUInt16BE(offset + 3),
          width: buf.readUInt16BE(offset + 5),
        };
      }
      offset += segLen;
    }
  }

  return { width: null, height: null };
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const normTarget = process.platform === 'win32' ? path.resolve(targetPath).toLowerCase() : path.resolve(targetPath);
  const normRoot = process.platform === 'win32' ? path.resolve(rootDir).toLowerCase() : path.resolve(rootDir);
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget.startsWith(prefix);
}

function realpathForNewTarget(absPath: string): string {
  const resolved = path.resolve(absPath);
  const tail: string[] = [];
  let cur = resolved;
  while (true) {
    try {
      const real = fs.realpathSync(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return resolved;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * Validate `savePath` for direct-to-disk Gemini media downloads:
 * - Must be an absolute path without null bytes
 * - Must not point at a sensitive/credential file
 * - Must lie inside configured CWD allowlist roots OR the OS temp directory
 */
export function resolveGeminiDownloadSavePath(
  rawPath: string,
): { ok: true; resolvedPath: string } | GeminiCdpSendError {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, code: 'INVALID_SAVE_PATH', message: 'savePath must be a non-empty absolute path.' };
  }
  if (rawPath.includes('\0')) {
    return { ok: false, code: 'INVALID_SAVE_PATH', message: 'savePath contains null bytes.' };
  }
  const trimmed = rawPath.trim();
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, code: 'INVALID_SAVE_PATH', message: `savePath must be an absolute path: "${trimmed}"` };
  }
  const real = realpathForNewTarget(trimmed);
  const secretReason = sensitiveReadReason(real);
  if (secretReason) {
    return {
      ok: false,
      code: 'FORBIDDEN_PATH',
      message: `Refusing to write download to sensitive path "${real}" (${secretReason}).`,
    };
  }
  let realTmp = os.tmpdir();
  try {
    realTmp = fs.realpathSync(os.tmpdir());
  } catch { /* fallback to os.tmpdir() */ }
  if (!isCwdAllowed(real) && !isPathInsideDir(real, realTmp)) {
    return {
      ok: false,
      code: 'FORBIDDEN_PATH',
      message: `savePath "${real}" is outside allowed roots (${describeCwdPolicy()}) and OS temp dir.`,
    };
  }
  try {
    if (fs.existsSync(real) && fs.statSync(real).isDirectory()) {
      return { ok: false, code: 'INVALID_SAVE_PATH', message: `savePath "${real}" is an existing directory.` };
    }
  } catch { /* ignore stat errors on non-existent target */ }
  return { ok: true, resolvedPath: real };
}

export function matchCookiesForUrl(cookies: GeminiDownloadCookie[], targetUrl: URL): string {
  const host = targetUrl.hostname.toLowerCase();
  const pathname = targetUrl.pathname || '/';
  const isHttps = targetUrl.protocol === 'https:';
  const nowSec = Date.now() / 1000;
  const pairs: string[] = [];

  for (const c of cookies) {
    if (!c || !c.name) continue;
    if (c.secure && !isHttps) continue;
    if (typeof c.expires === 'number' && c.expires > 0 && c.expires < nowSec) continue;
    const rawDomain = String(c.domain || '').toLowerCase();
    if (!rawDomain) continue;
    const domain = rawDomain.startsWith('.') ? rawDomain.slice(1) : rawDomain;
    const hostMatches = rawDomain.startsWith('.')
      ? host === domain || host.endsWith(`.${domain}`)
      : host === domain || host.endsWith(`.${domain}`);
    if (!hostMatches) continue;
    const cookiePath = c.path || '/';
    if (!pathname.startsWith(cookiePath)) continue;
    pairs.push(`${c.name}=${c.value}`);
  }
  return pairs.join('; ');
}

function parseContentDispositionFilename(cd: string | null): string | null {
  if (!cd) return null;
  const m = cd.match(/filename\*?=(?:UTF-8''|")?([^";]+)/i);
  if (!m || !m[1]) return null;
  const raw = m[1].replace(/"$/, '').trim();
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export interface NodeDownloadFetchResult {
  ok: true;
  buffer: Buffer;
  status: number;
  statusText: string;
  url: string;
  finalUrl: string;
  contentType: string;
  filename: string | null;
}

/**
 * Fetch an allowlisted HTTPS Google attachment/CDN URL from Node using the
 * browser's authenticated CDP cookies and manual redirect following across
 * `ALLOWED_DOWNLOAD_HOSTS` (handling `lh3.googleusercontent.com/gg/...` ->
 * `lh3.google.com/rd-gg/...` -> `lh3.googleusercontent.com/rd-gg/...` without
 * browser cross-origin CORS failures).
 */
export async function fetchAllowedUrlWithCdpCookies(
  url: string,
  cookies: GeminiDownloadCookie[],
  opts: {
    fetchFn?: typeof fetch;
    maxRedirects?: number;
    maxBytes?: number;
    timeoutMs?: number;
  } = {},
): Promise<NodeDownloadFetchResult | GeminiCdpSendError> {
  let validated;
  try {
    validated = validateGeminiDownloadUrl(url);
  } catch (e) {
    return { ok: false, code: 'INVALID_REQUEST', message: (e as Error).message };
  }
  if (validated.kind !== 'https') {
    return { ok: false, code: 'INVALID_REQUEST', message: 'fetchAllowedUrlWithCdpCookies only accepts https:// URLs.' };
  }

  const fetchFn = opts.fetchFn ?? fetch;
  const maxRedirects = opts.maxRedirects ?? 8;
  const maxBytes = opts.maxBytes ?? MAX_GEMINI_DOWNLOAD_BYTES;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  let currentUrl = validated.cleanUrl;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);

  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const parsed = new URL(currentUrl);
      const host = parsed.hostname.toLowerCase();
      if (parsed.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(host)) {
        return {
          ok: false,
          code: 'DISALLOWED_REDIRECT_HOST',
          message: `Disallowed redirect host: ${parsed.hostname} (allowed: ${Array.from(ALLOWED_DOWNLOAD_HOSTS).join(', ')})`,
          data: { url: validated.cleanUrl, redirectUrl: currentUrl, host },
        };
      }

      const headers: Record<string, string> = {
        Referer: 'https://gemini.google.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      };
      const cookieHeader = matchCookiesForUrl(cookies, parsed);
      if (cookieHeader) headers.Cookie = cookieHeader;

      let res: Response;
      try {
        res = await fetchFn(currentUrl, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: ac.signal,
        });
      } catch (e) {
        return {
          ok: false,
          code: 'FETCH_FAILED',
          message: `Failed to fetch ${currentUrl}: ${(e as Error).message}`,
          data: { url: validated.cleanUrl, currentUrl },
        };
      }

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) {
          return {
            ok: false,
            code: 'HTTP_ERROR',
            message: `HTTP ${res.status} ${res.statusText || 'Redirect'} without Location header`,
            data: { status: res.status, statusText: res.statusText, url: currentUrl },
          };
        }
        try {
          currentUrl = new URL(loc, parsed).toString();
        } catch {
          return {
            ok: false,
            code: 'INVALID_REDIRECT',
            message: `Invalid redirect Location header: ${loc}`,
            data: { status: res.status, url: currentUrl, location: loc },
          };
        }
        continue;
      }

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const statusLine = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
        const detail = body.trim() ? `${statusLine}: ${body.trim().slice(0, 200)}` : statusLine;
        return {
          ok: false,
          code: 'HTTP_ERROR',
          message: detail,
          data: {
            status: res.status,
            statusText: res.statusText,
            url: validated.cleanUrl,
            finalUrl: currentUrl,
            body: body.slice(0, 2000),
          },
        };
      }

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) {
        return {
          ok: false,
          code: 'TOO_LARGE',
          message: `Downloaded asset is ${buf.length} bytes (max ${maxBytes}).`,
          data: { size: buf.length, maxBytes, url: validated.cleanUrl, finalUrl: currentUrl },
        };
      }

      return {
        ok: true,
        buffer: buf,
        status: res.status,
        statusText: res.statusText,
        url: validated.cleanUrl,
        finalUrl: currentUrl,
        contentType: res.headers.get('content-type') || 'application/octet-stream',
        filename: parseContentDispositionFilename(res.headers.get('content-disposition')),
      };
    }

    return {
      ok: false,
      code: 'TOO_MANY_REDIRECTS',
      message: `Exceeded max redirects (${maxRedirects}) downloading ${validated.cleanUrl}`,
      data: { url: validated.cleanUrl, lastUrl: currentUrl },
    };
  } finally {
    clearTimeout(timer);
  }
}

function writeBufferAtomically(targetPath: string, buf: Buffer): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.lm-assist-dl-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, targetPath);
  } catch (e) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore cleanup error */ }
    throw e;
  }
}

/**
 * Upgrade bare `lh3.googleusercontent.com/gg/...` or `lh3.google.com/rd-gg/...`
 * URLs (which default to a 512px downscale) to full resolution by appending `=s0`
 * when no size directive (`=s...`, `=w...`, `=h...`) is already present.
 */
export function upgradeLh3FullResUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'lh3.googleusercontent.com' && host !== 'lh3.google.com') return null;
  if (!/^\/(?:gg|rd-gg|gg-dl|rd-gg-dl)\//i.test(parsed.pathname)) return null;
  const lastSeg = parsed.pathname.split('/').pop() || '';
  const eqIdx = lastSeg.indexOf('=');
  if (eqIdx >= 0) {
    const suffix = lastSeg.slice(eqIdx + 1);
    if (/(?:^|-)(?:s|w|h)\d+/i.test(suffix)) return null;
  }
  parsed.pathname = `${parsed.pathname}=s0`;
  return parsed.toString();
}

export async function geminiWebCdpDownload(opts: {
  port: number;
  url: string;
  savePath?: string;
  timeoutMs?: number;
}): Promise<GeminiWebCdpEvalResult | GeminiCdpSendError> {
  let validated;
  try {
    validated = validateGeminiDownloadUrl(opts.url);
  } catch (e) {
    return { ok: false, code: 'INVALID_REQUEST', message: (e as Error).message };
  }

  let resolvedSavePath: string | null = null;
  if (opts.savePath !== undefined && opts.savePath !== null && String(opts.savePath).trim() !== '') {
    const sp = resolveGeminiDownloadSavePath(String(opts.savePath));
    if (!sp.ok) return sp;
    resolvedSavePath = sp.resolvedPath;
  }

  const timeoutMs = opts.timeoutMs ?? 30_000;
  let downloaded: {
    buffer: Buffer;
    status: number;
    statusText: string;
    url: string;
    finalUrl: string;
    contentType: string;
    filename: string | null;
  } | null = null;

  const evalInTabDownload = async (): Promise<
    | { ok: true; buffer: Buffer; status: number; statusText: string; url: string; finalUrl: string; contentType: string; filename: string | null }
    | GeminiCdpSendError
  > => {
    const s = safeSnippet(() => snippetDownloadAttachment(validated.cleanUrl));
    if (!s.ok) return s;
    const ev = await geminiWebCdpEvalSnippet(s.snippet, { port: opts.port, timeoutMs });
    if (!ev.ok) return ev;
    const d = ev.data as {
      base64?: string;
      status?: number;
      statusText?: string;
      url?: string;
      finalUrl?: string;
      contentType?: string;
      filename?: string | null;
    };
    if (!d || typeof d.base64 !== 'string') {
      return { ok: false, code: 'DOWNLOAD_INVALID_PAYLOAD', message: 'In-tab download returned no base64 payload.', data: d };
    }
    return {
      ok: true,
      buffer: Buffer.from(d.base64, 'base64'),
      status: typeof d.status === 'number' ? d.status : 200,
      statusText: typeof d.statusText === 'string' ? d.statusText : 'OK',
      url: d.url || validated.cleanUrl,
      finalUrl: d.finalUrl || d.url || validated.cleanUrl,
      contentType: d.contentType || 'application/octet-stream',
      filename: d.filename ?? null,
    };
  };

  const fetchViaCookies = async (): Promise<NodeDownloadFetchResult | GeminiCdpSendError> => {
    const cookieRes = await getCookies(opts.port, undefined, {});
    if (!cookieRes.ok) {
      return {
        ok: false,
        code: 'CDP_COOKIES_FAILED',
        message: `Failed to read CDP browser cookies on port ${opts.port}: ${cookieRes.error.message}`,
      };
    }
    const fullResUrl = upgradeLh3FullResUrl(validated.cleanUrl);
    if (fullResUrl) {
      const upgraded = await fetchAllowedUrlWithCdpCookies(fullResUrl, cookieRes.cookies, { timeoutMs });
      if (upgraded.ok) return upgraded;
    }
    return fetchAllowedUrlWithCdpCookies(validated.cleanUrl, cookieRes.cookies, { timeoutMs });
  };

  if (validated.kind === 'blob') {
    const res = await evalInTabDownload();
    if (!res.ok) return res;
    downloaded = res;
  } else if (validated.host === 'lh3.googleusercontent.com' || validated.host === 'lh3.google.com') {
    // lh3.googleusercontent.com/gg/... 302-redirects through lh3.google.com/rd-gg/... which is
    // blocked by browser CORS inside gemini.google.com; fetch directly from Node with CDP cookies.
    const res = await fetchViaCookies();
    if (res.ok) {
      downloaded = res;
    } else if (res.code === 'CDP_COOKIES_FAILED') {
      const fallback = await evalInTabDownload();
      if (!fallback.ok) return fallback;
      downloaded = fallback;
    } else {
      return res;
    }
  } else {
    const res = await evalInTabDownload();
    if (res.ok) {
      downloaded = res;
    } else if (res.code === 'FETCH_FAILED' || res.code === 'HTTP_ERROR') {
      const fallback = await fetchViaCookies();
      if (fallback.ok) {
        downloaded = fallback;
      } else {
        return res;
      }
    } else {
      return res;
    }
  }

  if (resolvedSavePath) {
    try {
      writeBufferAtomically(resolvedSavePath, downloaded.buffer);
    } catch (e) {
      return {
        ok: false,
        code: 'DISK_WRITE_FAILED',
        message: `Failed to write downloaded media to "${resolvedSavePath}": ${(e as Error).message}`,
      };
    }
    const { width, height } = parseImageDimensions(downloaded.buffer);
    const sha256 = crypto.createHash('sha256').update(downloaded.buffer).digest('hex');
    return {
      ok: true,
      data: {
        ok: true,
        savedPath: resolvedSavePath,
        bytes: downloaded.buffer.length,
        contentType: downloaded.contentType,
        width,
        height,
        sha256,
        ...(downloaded.filename ? { filename: downloaded.filename } : {}),
        url: downloaded.url,
        ...(downloaded.finalUrl && downloaded.finalUrl !== downloaded.url ? { finalUrl: downloaded.finalUrl } : {}),
      },
    };
  }

  return {
    ok: true,
    data: {
      ok: true,
      status: downloaded.status,
      statusText: downloaded.statusText,
      url: downloaded.url,
      finalUrl: downloaded.finalUrl,
      contentType: downloaded.contentType,
      filename: downloaded.filename,
      size: downloaded.buffer.length,
      base64: downloaded.buffer.toString('base64'),
    },
  };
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
  const purpose = optStr('purpose');

  // Account management actions do not require an active CDP port.
  if (action === 'accounts') {
    const probe = params.probe !== false && params.probe !== '0' && params.probe !== 'false';
    const { defaultProfile, purposeDefaults, accounts } = listGeminiAccounts();
    const attachCachedUsage = <T extends { profile: string; email: string | null; port: number }>(acc: T) => {
      const accountKey = resolveAccountCacheKey({ profile: acc.profile, email: acc.email, port: acc.port });
      const cachedUsage = getCachedEntry('gemini', accountKey, 'usage');
      return {
        ...acc,
        cachedUsage: cachedUsage ? { lastUpdated: cachedUsage.lastUpdated, data: cachedUsage.data } : null,
      };
    };
    if (!probe) {
      return { ok: true, data: { defaultProfile, purposeDefaults, accounts: accounts.map(attachCachedUsage) } };
    }
    const probed = await Promise.all(
      accounts.map(async (acc) => {
        if (acc.enabled === false) {
          return attachCachedUsage({
            ...acc,
            live: {
              reachable: false,
              loggedIn: false,
              reason: 'disabled',
              policyName: null,
              modelCount: null,
              pageUrl: null,
              hint: 'Account is disabled (not checked).',
            },
          });
        }
        const status = await geminiWebLoginStatus(acc.port);
        return attachCachedUsage({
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
        });
      }),
    );
    return { ok: true, data: { defaultProfile, purposeDefaults, accounts: probed } };
  }
  if (action === 'set-default') {
    const key = account || profile || '';
    if (!key.trim()) return { ok: false, code: 'MISSING_ACCOUNT', message: 'account or profile is required' };
    const updated = setDefaultGeminiAccount(key);
    if (!updated) return { ok: false, code: 'ACCOUNT_NOT_FOUND', message: `Unknown Gemini Web account/profile "${key}"` };
    return { ok: true, data: { defaultProfile: updated.profile, account: updated } };
  }
  if (action === 'set-purpose') {
    const p = purpose || '';
    if (!p.trim()) return { ok: false, code: 'MISSING_PURPOSE', message: 'purpose is required (e.g. "trade-chat")' };
    const key = account || profile || null;
    const res = setGeminiPurposeDefault(p, key);
    if (!res.ok) return res;
    return { ok: true, data: res };
  }
  if (action === 'set-auto-open') {
    const key = account || profile || '';
    if (!key.trim()) return { ok: false, code: 'MISSING_ACCOUNT', message: 'account or profile is required' };
    if (typeof params.autoOpen !== 'boolean') {
      return { ok: false, code: 'INVALID_AUTO_OPEN', message: 'autoOpen (boolean) is required' };
    }
    const updated = setGeminiAccountAutoOpen(key, params.autoOpen);
    if (!updated) return { ok: false, code: 'ACCOUNT_NOT_FOUND', message: `Unknown Gemini Web account/profile "${key}"` };
    return { ok: true, data: { profile: updated.profile, autoOpen: updated.autoOpen !== false, account: updated } };
  }
  if (action === 'set-enabled') {
    const key = account || profile || '';
    if (!key.trim()) return { ok: false, code: 'MISSING_ACCOUNT', message: 'account or profile is required' };
    if (typeof params.enabled !== 'boolean') {
      return { ok: false, code: 'INVALID_ENABLED', message: 'enabled (boolean) is required' };
    }
    const updated = setGeminiAccountEnabled(key, params.enabled);
    if (!updated) return { ok: false, code: 'ACCOUNT_NOT_FOUND', message: `Unknown Gemini Web account/profile "${key}"` };
    return { ok: true, data: { profile: updated.profile, enabled: updated.enabled !== false, account: updated } };
  }
  if (action === 'remove-account') {
    const key = account || profile || '';
    if (!key.trim()) return { ok: false, code: 'MISSING_ACCOUNT', message: 'account or profile is required' };
    const closeBrowser = params.closeBrowser !== false;
    const deleteProfileDir = params.deleteProfileDir === true;
    const resolvedBefore = resolveGeminiAccountPort({ account: key });
    let browserClosed = false;
    if (closeBrowser && resolvedBefore.ok && resolvedBefore.account?.port) {
      try {
        const ver = await httpGetJSON<{ webSocketDebuggerUrl?: string }>(
          `http://127.0.0.1:${resolvedBefore.account.port}/json/version`,
          800,
        );
        if (ver?.webSocketDebuggerUrl) {
          await sendCDP(ver.webSocketDebuggerUrl, 'Browser.close', {}, 2500).catch(() => undefined);
          await sleep(600);
          browserClosed = true;
        }
      } catch {
        // Browser already closed or unreachable
      }
    }
    const removed = removeGeminiAccount(key, { deleteProfileDir });
    if (!removed) return { ok: false, code: 'ACCOUNT_NOT_FOUND', message: `Unknown Gemini Web account/profile "${key}"` };
    return {
      ok: true,
      data: {
        removed,
        browserClosed,
        profileDirDeleted: Boolean(removed.profileDirDeleted),
      },
    };
  }
  if (action === 'login') {
    const res = await geminiWebLogin({
      profile,
      account,
      label: optStr('label'),
      autoOpen: typeof params.autoOpen === 'boolean' ? params.autoOpen : undefined,
      port: rawPort,
      headless: typeof params.headless === 'boolean' ? params.headless : undefined,
      browser: typeof params.browser === 'string' ? (params.browser as BrowserKind | 'any-chromium') : undefined,
    });
    if (!res.ok) return { ok: false, code: res.code.toUpperCase(), message: res.message };
    return { ok: true, data: res };
  }

  // Resolve target port from explicit port, account/profile, purpose binding, or registry default.
  const resolved = resolveGeminiAccountPort({ port: rawPort, account, profile, purpose });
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
      return geminiWebCdpDownload({
        port,
        url,
        savePath: optStr('savePath'),
        timeoutMs: timeoutMs ?? 30_000,
      });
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
    case 'connectors': {
      const s = safeSnippet(() =>
        snippetListConnectors({
          connector: optStr('connector'),
          includeTools: params.includeTools === true || params.includeTools === 'true',
        }),
      );
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs: timeoutMs ?? 20_000 });
    }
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
      const modeRaw = optStr('mode');
      const mode = modeRaw ? resolveGeminiMode(modeRaw) ?? undefined : undefined;
      if (modeRaw && !mode) return { ok: false, code: 'INVALID_MODE', message: 'mode must be "chat" or "task"' };
      const mentions = Array.isArray(params.mentions) ? params.mentions.map((m) => String(m)) : undefined;
      const requireMentions = params.requireMentions === true || params.requireMentions === 'true';
      const waitForReply = params.waitForReply === false || params.waitForReply === 'false' ? false : undefined;
      const res = await geminiWebCdpSend({
        port,
        account: cacheMeta.profile ?? undefined,
        convId: optStr('convId'),
        createNew: typeof params.createNew === 'boolean' ? params.createNew : undefined,
        mode,
        title: optStr('title'),
        prompt: str('prompt'),
        mentions,
        ...(requireMentions ? { requireMentions: true } : {}),
        ...(waitForReply === false ? { waitForReply: false } : {}),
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
      const modeRaw = optStr('mode');
      const mode = modeRaw ? resolveGeminiMode(modeRaw) ?? undefined : undefined;
      if (modeRaw && !mode) return { ok: false, code: 'INVALID_MODE', message: 'mode must be "chat" or "task"' };
      const mentions = Array.isArray(params.mentions) ? params.mentions.map((m) => String(m)) : undefined;
      if (!prompt.trim()) {
        const tl = params.thinkingLevel ?? params.thinking_level;
        const s = safeSnippet(() =>
          snippetCreateConversation({
            mode,
            model: optStr('model'),
            thinkingLevel: typeof tl === 'string' || typeof tl === 'number' ? tl : undefined,
            tool: optStr('tool'),
          }),
        );
        if (!s.ok) return s;
        return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs });
      }
      const res = await geminiWebCdpSend({
        port,
        createNew: true,
        mode,
        title: optStr('title'),
        prompt,
        mentions,
        ...(params.requireMentions === true || params.requireMentions === 'true' ? { requireMentions: true } : {}),
        ...(params.waitForReply === false || params.waitForReply === 'false' ? { waitForReply: false } : {}),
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
    case 'switch-mode': {
      const mode = str('mode');
      if (!mode.trim()) return { ok: false, code: 'MISSING_MODE', message: 'mode is required ("chat" or "task")' };
      const s = safeSnippet(() => snippetSwitchMode(mode));
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs });
    }
    case 'switch-model': {
      const model = str('model');
      const tl = params.thinkingLevel ?? params.thinking_level;
      const hasTl = tl !== undefined && tl !== null && String(tl).trim() !== '';
      if (!model.trim() && !hasTl) {
        return { ok: false, code: 'MISSING_MODEL', message: 'model or thinkingLevel is required' };
      }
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
    case 'refresh-connector': {
      const connector = optStr('connector');
      const serverId = optStr('serverId');
      if (!connector && !serverId) {
        return { ok: false, code: 'MISSING_CONNECTOR', message: 'connector (name or URL) or serverId is required' };
      }
      const s = safeSnippet(() => snippetRefreshConnector({ connector, serverId }));
      if (!s.ok) return s;
      return geminiWebCdpEvalSnippet(s.snippet, { port, timeoutMs: timeoutMs ?? 30_000 });
    }
    case 'grant-connector-tools': {
      const connector = optStr('connector');
      const serverId = optStr('serverId');
      if (!connector && !serverId) {
        return { ok: false, code: 'MISSING_CONNECTOR', message: 'connector (name or URL) or serverId is required' };
      }
      const rawState = optStr('state')?.toLowerCase();
      const state = rawState === 'ask' || rawState === 'always_ask' || rawState === 'state_always_ask' ? 'ask' : 'allow';
      const tools = Array.isArray(params.tools) ? params.tools.map((t) => String(t)) : undefined;
      const s = safeSnippet(() => snippetGrantConnectorTools({ connector, serverId, state, tools }));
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

export interface GeminiTaskDomSnapshot {
  url: string;
  convId: string | null;
  lastText: string;
  taskHeader: string | null;
  taskDone: boolean;
  taskSteps: Array<{ text: string; done: boolean; kind: 'step' | 'connector' | 'complete' }>;
  waitingForUser: string | null;
  approvalButtons: string[];
  hasSparkSteps: boolean;
  isGenerating: boolean;
}

/**
 * Read-only DOM inspection of a Gemini Task conversation tab.
 * Used to enrich opaque `googleusercontent.com/action_card_content/...` stubs returned by
 * `hNvQHb` with rendered task steps, waiting banners, visible approval buttons, and live generating state.
 */
export async function geminiWebCdpInspectTaskDom(opts: {
  account?: string;
  profile?: string;
  purpose?: string;
  port?: number;
  convId: string;
  navigateIfNeeded?: boolean;
}): Promise<{ ok: true; data: GeminiTaskDomSnapshot } | { ok: false; code: string; message: string }> {
  let cid: string;
  let bare: string;
  try {
    cid = normalizeConvId(opts.convId);
    bare = cid.replace(/^c_/, '');
  } catch (e) {
    return { ok: false, code: 'INVALID_CONV_ID', message: (e as Error).message };
  }

  const resolved = resolveGeminiAccountPort({
    port: opts.port,
    account: opts.account,
    profile: opts.profile,
    purpose: opts.purpose,
  });
  if (!resolved.ok) return resolved;
  const port = resolved.port;

  return withPortLock(port, async () => {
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
      return { ok: false, code: 'NO_GEMINI_TAB', message: `No gemini.google.com tab found on CDP port ${port}.` };
    }

    if (opts.navigateIfNeeded !== false) {
      const pathCheck = await evalInTab(port, tab.id, { expression: 'location.pathname', timeoutMs: 3000 });
      const curPath = pathCheck.ok && typeof pathCheck.result === 'string' ? pathCheck.result : '';
      if (!curPath.toLowerCase().includes(`/app/${bare.toLowerCase()}`)) {
        const nav = await navigateTab(port, tab.id, { url: `https://gemini.google.com/app/${bare}` });
        if (!nav.ok) return { ok: false, code: 'NAVIGATE_FAILED', message: nav.error.message };
        await waitForGeminiReady(port, tab.id, 10_000);
        await sleep(600);
      }
    }

    const ev = await evalInTab(port, tab.id, {
      expression: `(() => {
        const resps = Array.from(document.querySelectorAll('model-response'));
        const last = resps.length ? resps[resps.length - 1] : null;
        const stop = Boolean(document.querySelector('button[aria-label*="Stop" i], button.stop-button'));
        const spin = Boolean(last && last.querySelector('mat-progress-spinner, .spinner, .loading-indicator, [aria-busy="true"]'));
        const mrc = last ? (last.querySelector('model-response-content') || last.querySelector('.markdown-main-panel')) : null;
        const lastText = mrc ? (mrc.innerText || '').trim().slice(0, 2000) : '';
        const sts = last ? last.querySelector('spark-thinking-steps') : null;
        const hasSparkSteps = Boolean(sts);
        let taskHeader = null;
        let taskDone = false;
        const taskSteps = [];
        if (sts) {
          const hdr = sts.querySelector('.thinking-header');
          taskDone = Boolean(hdr && hdr.classList.contains('done'));
          const hdrTextEl = sts.querySelector('.thinking-header .gds-body-l') || hdr;
          const htxt = hdrTextEl ? (hdrTextEl.textContent || '').replace(/\\s+/g, ' ').trim() : '';
          if (htxt) taskHeader = htxt;
          const rows = Array.from(sts.querySelectorAll('.step-row'));
          for (const row of rows) {
            const stEl = row.querySelector('.step-text') || row;
            const stText = (stEl.textContent || '').replace(/\\s+/g, ' ').trim();
            if (!stText) continue;
            const hasFavicon = Boolean(row.querySelector('.step-marker img'));
            const hasCheck = Boolean(row.querySelector('[fonticon="check_circle"], [data-mat-icon-name="check_circle"]'));
            const kind = hasCheck ? 'complete' : (hasFavicon ? 'connector' : 'step');
            const done = row.classList.contains('is-history') || taskDone || hasCheck;
            taskSteps.push({ text: stText, done, kind });
          }
        }
        const waitEl = last ? last.querySelector('spark-waiting-for-user-banner') : null;
        const waitingForUser = waitEl ? (waitEl.innerText || '').replace(/\\s+/g, ' ').trim() || null : null;
        const seenBtns = new Set();
        const approvalButtons = [];
        const scope = last || document;
        for (const b of Array.from(scope.querySelectorAll('button'))) {
          const label = (b.innerText || '').replace(/\\s+/g, ' ').trim();
          if (!label || label.length > 40) continue;
          if (!/^(?:don'?t allow|allow once|always allow|approve|confirm|deny)$/i.test(label)) continue;
          const rect = b.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          if (!seenBtns.has(label)) {
            seenBtns.add(label);
            approvalButtons.push(label);
          }
        }
        const pm = location.pathname.match(/\\/app\\/([a-f0-9]{8,32})/i);
        const convId = pm ? ('c_' + pm[1].toLowerCase()) : null;
        const isGenerating = Boolean(stop || spin || (hasSparkSteps && !taskDone && !waitingForUser && approvalButtons.length === 0));
        return { url: location.href, convId, lastText, taskHeader, taskDone, taskSteps, waitingForUser, approvalButtons, hasSparkSteps, isGenerating };
      })()`,
      timeoutMs: 8000,
    });

    if (!ev.ok || !ev.result || typeof ev.result !== 'object') {
      return { ok: false, code: 'INSPECT_FAILED', message: ev.ok ? 'empty DOM inspection result' : ev.error.message };
    }
    return { ok: true, data: ev.result as GeminiTaskDomSnapshot };
  });
}
