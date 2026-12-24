/**
 * Gemini Web (`https://gemini.google.com/`) Via-Chrome JS Bridge Routes
 *
 * Mirrors the `/claude-ai/via-chrome/*` family in `claude-ai.routes.ts`:
 * returns self-contained JavaScript snippets to run inside an authenticated
 * `https://gemini.google.com/*` Chrome tab via
 * `mcp__claude-in-chrome__javascript_tool` or `POST /browser/tabs/:id/eval`.
 *
 * Unary operations use same-origin `POST /_/BardChatUi/data/batchexecute`
 * with session tokens from `window.WIZ_global_data`. Chat generation drives
 * the Gemini SPA UI so Chrome handles `SAPISIDHASH`, `X-Server-Token`, and
 * WAA attestation (`waa-pa.clients6.google.com`) natively, then reads back the
 * completed turn via `hNvQHb`.
 */

import * as crypto from 'crypto';
import type * as http from 'http';
import type { RouteHandler, RouteContext } from '../index';
import { scopedTokenFor, type ScopedTokenInfo } from '../../auth/scoped-token';
import {
  buildGeminiBatchExecuteSnippet,
  normalizeConvId,
  resolveGeminiMode,
  snippetHealthCheck,
  snippetListModels,
  snippetListConversations,
  snippetReadConversation,
  snippetRenameConversation,
  snippetDeleteConversation,
  snippetGetUsage,
  snippetUserProfile,
  snippetListGems,
  snippetSavedInfo,
  snippetScheduledTasks,
  snippetExtensions,
  snippetNotebooks,
  snippetSubscriptionBanner,
  snippetTurnMetadata,
  snippetIdentify,
  snippetSendMessage,
  snippetCreateConversation,
  snippetSwitchModel,
  snippetSelectTool,
  snippetUploadAttachment,
  snippetProcessFile,
  snippetListAttachments,
  snippetDownloadAttachment,
  type GeminiViaChromeSnippet,
} from '../../utils/gemini-web-via-chrome';
import {
  geminiTurnsToChatMessages,
  geminiWebCdpAction,
  geminiWebCdpDeleteConversation,
  geminiWebCdpInstallIdleBanner,
  geminiWebCdpOverview,
  geminiWebCdpSend,
} from '../../utils/gemini-web-cdp';
import { resolveGeminiAccountPort } from '../../utils/gemini-web-accounts';
import {
  discoverPeerGeminiSnapshots,
  getLocalGeminiSnapshot,
  hasFabricPeerLink,
  invalidateGeminiPeerCache,
  mergeFleetGeminiAccounts,
  proxyPeerGeminiGet,
  proxyPeerGeminiPost,
  proxyPeerGeminiStreamPost,
  resolveGeminiExecutionTarget,
} from '../../utils/gemini-web-peer';
import { listChromeProfiles } from '../../utils/claudeai-browser-profile';
import type { BrowserKind } from '../../utils/claudeai-browser-launch';
import {
  DEFAULT_GEMINI_CDP_PORT,
  geminiWebLogin,
  geminiWebLoginStatus,
} from '../../utils/gemini-web-login';

function queryPort(q: Record<string, string | undefined>): number | undefined {
  const n = typeof q.port === 'string' ? parseInt(q.port, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function queryInt(q: Record<string, string | undefined>, key: string): number | undefined {
  const n = typeof q[key] === 'string' ? parseInt(q[key] as string, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function queryAccount(q: Record<string, string | undefined>): {
  port?: number;
  node?: string;
  account?: string;
  profile?: string;
  purpose?: string;
  localOnly?: boolean;
  cacheOnly?: boolean;
  preferCache?: boolean;
} {
  return {
    port: queryPort(q),
    node: typeof q.node === 'string' && q.node.trim() ? q.node.trim() : undefined,
    account: typeof q.account === 'string' && q.account.trim() ? q.account.trim() : undefined,
    profile: typeof q.profile === 'string' && q.profile.trim() ? q.profile.trim() : undefined,
    purpose: typeof q.purpose === 'string' && q.purpose.trim() ? q.purpose.trim() : undefined,
    ...(q._localOnly === '1' || q._localOnly === 'true' || q.localOnly === '1' || q.localOnly === 'true'
      ? { localOnly: true }
      : {}),
    ...(q.cacheOnly === '1' || q.cacheOnly === 'true' ? { cacheOnly: true } : {}),
    ...(q.preferCache === '1' || q.preferCache === 'true' ? { preferCache: true } : {}),
  };
}

/**
 * Enforce optional `geminiAccount` pin on `'gemini-web-chat'` scoped tokens.
 * Full-token callers are unrestricted.
 */
function enforceScopedGeminiAccount(
  headers: Record<string, string | string[] | undefined> | undefined,
  requested: { port?: number; account?: string; profile?: string; purpose?: string },
):
  | {
      ok: true;
      scoped: ScopedTokenInfo | null;
      port?: number;
      account?: string;
      profile?: string;
      purpose?: string;
    }
  | { ok: false; code: string; message: string; httpStatus: number } {
  const scoped = scopedTokenFor(headers?.['x-api-key']);
  if (!scoped) {
    return { ok: true, scoped: null, ...requested };
  }
  if (scoped.geminiAccount) {
    const reqKey = (requested.account || requested.profile || '').trim();
    if (reqKey && reqKey.toLowerCase() !== scoped.geminiAccount.toLowerCase()) {
      return {
        ok: false,
        code: 'ACCOUNT_NOT_ALLOWED',
        message: `This scoped token is pinned to Gemini account "${scoped.geminiAccount}".`,
        httpStatus: 403,
      };
    }
    return {
      ok: true,
      scoped,
      port: undefined,
      account: scoped.geminiAccount,
      profile: undefined,
      purpose: undefined,
    };
  }
  return {
    ok: true,
    scoped,
    // Scoped tokens cannot specify raw CDP ports directly; select by account/profile/purpose.
    port: undefined,
    account: requested.account,
    profile: requested.profile,
    purpose: requested.purpose,
  };
}

function actionResult(res: Awaited<ReturnType<typeof geminiWebCdpAction>>) {
  if (!res.ok) {
    return {
      success: false,
      error: { code: res.code, message: res.message },
      ...(res.data !== undefined ? { data: res.data } : {}),
    };
  }
  return { success: true, data: res.data };
}

function wrapSnippet(fn: () => GeminiViaChromeSnippet) {
  try {
    return { success: true, data: fn() };
  } catch (err) {
    return {
      success: false,
      error: { code: 'INVALID_REQUEST', message: (err as Error).message },
    };
  }
}

export function createGeminiWebRoutes(_ctx: RouteContext): RouteHandler[] {
  return [
    // POST /gemini-web/via-chrome/health-check
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/health-check$/,
      handler: async () => ({ success: true, data: snippetHealthCheck() }),
    },

    // POST /gemini-web/via-chrome
    //   Body: { rpcId, args?, sourcePath?, hl?, description?, write?, destructive? }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        if (typeof b.rpcId !== 'string' || !b.rpcId.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_RPC_ID', message: 'body.rpcId is required' },
          };
        }
        if (b.args !== undefined && !Array.isArray(b.args)) {
          return {
            success: false,
            error: { code: 'INVALID_ARGS', message: 'body.args must be an array when provided' },
          };
        }
        return wrapSnippet(() =>
          buildGeminiBatchExecuteSnippet({
            rpcId: b.rpcId as string,
            args: Array.isArray(b.args) ? b.args : [],
            sourcePath: typeof b.sourcePath === 'string' ? b.sourcePath : undefined,
            hl: typeof b.hl === 'string' ? b.hl : undefined,
            description: typeof b.description === 'string' ? b.description : undefined,
            write: typeof b.write === 'boolean' ? b.write : undefined,
            destructive: typeof b.destructive === 'boolean' ? b.destructive : undefined,
          }),
        );
      },
    },

    // POST /gemini-web/via-chrome/models
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/models$/,
      handler: async () => ({ success: true, data: snippetListModels() }),
    },

    // POST /gemini-web/via-chrome/models/switch
    //   Body: { model, thinkingLevel? }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/models\/switch$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        if (typeof b.model !== 'string' || !b.model.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_MODEL', message: 'body.model is required (non-empty string)' },
          };
        }
        const tl = b.thinkingLevel ?? b.thinking_level;
        return wrapSnippet(() =>
          snippetSwitchModel(b.model as string, {
            thinkingLevel: typeof tl === 'string' || typeof tl === 'number' ? tl : undefined,
          }),
        );
      },
    },

    // POST /gemini-web/via-chrome/tools/select
    //   Body: { tool }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/tools\/select$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        if (typeof b.tool !== 'string' || !b.tool.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_TOOL', message: 'body.tool is required (non-empty string)' },
          };
        }
        return wrapSnippet(() => snippetSelectTool(b.tool as string));
      },
    },

    // POST /gemini-web/via-chrome/conversations
    //   Body: { limit?, cursor? }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/conversations$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        return wrapSnippet(() =>
          snippetListConversations({
            limit: typeof b.limit === 'number' ? b.limit : undefined,
            cursor: typeof b.cursor === 'string' ? b.cursor : b.cursor === null ? null : undefined,
          }),
        );
      },
    },

    // POST /gemini-web/via-chrome/conversations/create
    //   Body: { prompt?, model?, thinkingLevel?, tool?, timeoutMs?, showOverlay? }
    //   MUST be registered BEFORE /conversations/:id (first-match-wins router).
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/conversations\/create$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        const tl = b.thinkingLevel ?? b.thinking_level;
        return wrapSnippet(() =>
          snippetCreateConversation({
            prompt: typeof b.prompt === 'string' ? b.prompt : undefined,
            model: typeof b.model === 'string' ? b.model : undefined,
            thinkingLevel: typeof tl === 'string' || typeof tl === 'number' ? tl : undefined,
            tool: typeof b.tool === 'string' ? b.tool : undefined,
            timeoutMs: typeof b.timeoutMs === 'number' ? b.timeoutMs : undefined,
            showOverlay: typeof b.showOverlay === 'boolean'
              ? b.showOverlay
              : (typeof b.show_overlay === 'boolean' ? b.show_overlay : undefined),
          }),
        );
      },
    },

    // POST /gemini-web/via-chrome/conversations/send
    //   Body: { prompt, convId?, tool?, timeoutMs?, showOverlay? }
    //   MUST be registered BEFORE /conversations/:id (first-match-wins router).
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/conversations\/send$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        if (typeof b.prompt !== 'string' || !b.prompt.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_PROMPT', message: 'body.prompt is required (non-empty string)' },
          };
        }
        return wrapSnippet(() =>
          snippetSendMessage(b.prompt as string, {
            convId: typeof b.convId === 'string' ? b.convId : undefined,
            tool: typeof b.tool === 'string' ? b.tool : undefined,
            timeoutMs: typeof b.timeoutMs === 'number' ? b.timeoutMs : undefined,
            showOverlay: typeof b.showOverlay === 'boolean'
              ? b.showOverlay
              : (typeof b.show_overlay === 'boolean' ? b.show_overlay : undefined),
          }),
        );
      },
    },

    // POST /gemini-web/via-chrome/conversations/:id/rename
    //   Body: { title } (or { name })
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/conversations\/(?<id>[^/?]+)\/rename$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        const title = typeof b.title === 'string' ? b.title : (typeof b.name === 'string' ? b.name : '');
        if (!title.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_TITLE', message: 'body.title (or body.name) is required' },
          };
        }
        return wrapSnippet(() => snippetRenameConversation(req.params.id, title));
      },
    },

    // POST /gemini-web/via-chrome/conversations/:id/delete
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/conversations\/(?<id>[^/?]+)\/delete$/,
      handler: async (req) => wrapSnippet(() => snippetDeleteConversation(req.params.id)),
    },

    // POST /gemini-web/via-chrome/conversations/:id/send
    //   Body: { prompt, tool?, timeoutMs?, showOverlay? }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/conversations\/(?<id>[^/?]+)\/send$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        if (typeof b.prompt !== 'string' || !b.prompt.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_PROMPT', message: 'body.prompt is required (non-empty string)' },
          };
        }
        return wrapSnippet(() =>
          snippetSendMessage(b.prompt as string, {
            convId: req.params.id,
            tool: typeof b.tool === 'string' ? b.tool : undefined,
            timeoutMs: typeof b.timeoutMs === 'number' ? b.timeoutMs : undefined,
            showOverlay: typeof b.showOverlay === 'boolean'
              ? b.showOverlay
              : (typeof b.show_overlay === 'boolean' ? b.show_overlay : undefined),
          }),
        );
      },
    },

    // POST /gemini-web/via-chrome/conversations/:id/attachments
    //   Body: { maxTurns? }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/conversations\/(?<id>[^/?]+)\/attachments$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        return wrapSnippet(() =>
          snippetListAttachments(req.params.id, {
            maxTurns: typeof b.maxTurns === 'number' ? b.maxTurns : undefined,
          }),
        );
      },
    },

    // POST /gemini-web/via-chrome/conversations/:id
    //   Body: { maxTurns? }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/conversations\/(?<id>[^/?]+)$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        return wrapSnippet(() =>
          snippetReadConversation(req.params.id, {
            maxTurns: typeof b.maxTurns === 'number' ? b.maxTurns : undefined,
          }),
        );
      },
    },

    // POST /gemini-web/via-chrome/attachments/upload
    //   Body: { filename, contentBase64, mimeType? }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/attachments\/upload$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        if (typeof b.filename !== 'string' || !b.filename.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_FILENAME', message: 'body.filename is required' },
          };
        }
        const b64 = typeof b.contentBase64 === 'string'
          ? b.contentBase64
          : (typeof b.content_base64 === 'string' ? b.content_base64 : '');
        if (!b64.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_CONTENT', message: 'body.contentBase64 is required' },
          };
        }
        return wrapSnippet(() =>
          snippetUploadAttachment({
            filename: b.filename as string,
            contentBase64: b64,
            mimeType: typeof b.mimeType === 'string'
              ? b.mimeType
              : (typeof b.mime_type === 'string' ? b.mime_type : undefined),
          }),
        );
      },
    },

    // POST /gemini-web/via-chrome/attachments/process-file
    //   Body: { blobPath, filename, mimeType }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/attachments\/process-file$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        if (typeof b.blobPath !== 'string' || !b.blobPath.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_BLOB_PATH', message: 'body.blobPath is required' },
          };
        }
        if (typeof b.filename !== 'string' || !b.filename.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_FILENAME', message: 'body.filename is required' },
          };
        }
        if (typeof b.mimeType !== 'string' || !b.mimeType.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_MIME_TYPE', message: 'body.mimeType is required' },
          };
        }
        return wrapSnippet(() =>
          snippetProcessFile({
            blobPath: b.blobPath as string,
            filename: b.filename as string,
            mimeType: b.mimeType as string,
          }),
        );
      },
    },

    // POST /gemini-web/via-chrome/attachments/download
    //   Body: { url }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/attachments\/download$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        if (typeof b.url !== 'string' || !b.url.trim()) {
          return {
            success: false,
            error: { code: 'MISSING_URL', message: 'body.url is required' },
          };
        }
        return wrapSnippet(() => snippetDownloadAttachment(b.url as string));
      },
    },

    // POST /gemini-web/via-chrome/usage
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/usage$/,
      handler: async () => ({ success: true, data: snippetGetUsage() }),
    },

    // POST /gemini-web/via-chrome/profile
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/profile$/,
      handler: async () => ({ success: true, data: snippetUserProfile() }),
    },

    // POST /gemini-web/via-chrome/gems
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/gems$/,
      handler: async () => ({ success: true, data: snippetListGems() }),
    },

    // POST /gemini-web/via-chrome/saved-info
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/saved-info$/,
      handler: async () => ({ success: true, data: snippetSavedInfo() }),
    },

    // POST /gemini-web/via-chrome/scheduled-tasks
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/scheduled-tasks$/,
      handler: async () => ({ success: true, data: snippetScheduledTasks() }),
    },

    // POST /gemini-web/via-chrome/extensions
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/extensions$/,
      handler: async () => ({ success: true, data: snippetExtensions() }),
    },

    // POST /gemini-web/via-chrome/notebooks
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/notebooks$/,
      handler: async () => ({ success: true, data: snippetNotebooks() }),
    },

    // POST /gemini-web/via-chrome/subscription
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/subscription$/,
      handler: async () => ({ success: true, data: snippetSubscriptionBanner() }),
    },

    // POST /gemini-web/via-chrome/turns/:id
    {
      method: 'POST',
      pattern: /^\/gemini-web\/via-chrome\/turns\/(?<id>[^/?]+)$/,
      handler: async (req) => wrapSnippet(() => snippetTurnMetadata(req.params.id)),
    },

    // POST /gemini-web/browser/via-chrome/identify
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/via-chrome\/identify$/,
      handler: async () => {
        try {
          const snippet = snippetIdentify();
          return {
            success: true,
            data: {
              snippet,
              profiles: listChromeProfiles().profiles,
              note: 'Run the snippet in the active Gemini tab; match returned `email` against profiles[].userName.',
            },
          };
        } catch (err) {
          return {
            success: false,
            error: { code: 'INVALID_REQUEST', message: (err as Error).message },
          };
        }
      },
    },

    // POST /gemini-web/browser/install-idle-banner
    //   Body: { port?: number, baseText?: string, noteText?: string }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/install-idle-banner$/,
      handler: async (req) => {
        const b = (req.body || {}) as { port?: number; baseText?: string; noteText?: string };
        return actionResult(
          await geminiWebCdpInstallIdleBanner({
            port: typeof b.port === 'number' && b.port > 0 ? b.port : undefined,
            baseText: typeof b.baseText === 'string' ? b.baseText : undefined,
            noteText: typeof b.noteText === 'string' ? b.noteText : undefined,
          }),
        );
      },
    },

    // POST /gemini-web/browser/login
    //   Body: { profile?, account?, label?, autoOpen?, port?, headless?, browser? }
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/login$/,
      handler: async (req) => {
        const b = (req.body || {}) as {
          profile?: string;
          account?: string;
          label?: string;
          autoOpen?: boolean;
          port?: number;
          headless?: boolean;
          browser?: BrowserKind | 'any-chromium';
        };
        const result = await geminiWebLogin({
          profile: typeof b.profile === 'string' ? b.profile : undefined,
          account: typeof b.account === 'string' ? b.account : undefined,
          label: typeof b.label === 'string' ? b.label : undefined,
          autoOpen: typeof b.autoOpen === 'boolean' ? b.autoOpen : undefined,
          port: typeof b.port === 'number' && b.port > 0 ? b.port : undefined,
          headless: typeof b.headless === 'boolean' ? b.headless : undefined,
          browser: typeof b.browser === 'string' ? b.browser : undefined,
        });
        if (!result.ok) {
          return {
            success: false,
            error: { code: result.code.toUpperCase(), message: result.message, hint: result.hint },
          };
        }
        return { success: true, data: result };
      },
    },

    // GET /gemini-web/browser/login/status?port=9225&account=...
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/login\/status$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('login-status', queryAccount(req.query || {}))),
    },

    // POST /gemini-web/browser/send
    //   Body: { port?, account?, profile?, purpose?, convId?, createNew?, title?, prompt, model?, thinkingLevel?, tool?, timeoutMs? }
    //   Core-side trusted CDP send (uses Input.dispatchKeyEvent Enter + BardVeMetadataKey + hNvQHb).
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/send$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        const acct = enforceScopedGeminiAccount(req.headers, {
          port: typeof b.port === 'number' && b.port > 0 ? b.port : undefined,
          account: typeof b.account === 'string' ? b.account : undefined,
          profile: typeof b.profile === 'string' ? b.profile : undefined,
          purpose: typeof b.purpose === 'string' ? b.purpose : undefined,
        });
        if (!acct.ok) {
          return { success: false, error: { code: acct.code, message: acct.message }, httpStatus: acct.httpStatus };
        }
        const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : undefined;
        if (acct.scoped && title) {
          if (!acct.scoped.listPrefix || !title.startsWith(acct.scoped.listPrefix)) {
            return {
              success: false,
              error: {
                code: 'PREFIX_REQUIRED',
                message: 'Scoped tokens may only assign conversation titles starting with their bound listPrefix.',
              },
              httpStatus: 403,
            };
          }
        }
        const localOnly =
          req.query?._localOnly === '1' ||
          req.query?._localOnly === 'true' ||
          b._localOnly === true ||
          b.localOnly === true;
        const target = await resolveGeminiExecutionTarget({
          localOnly,
          port: acct.port,
          node: typeof b.node === 'string' ? b.node : undefined,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
        });
        if (!target.isLocal && target.peerNode) {
          return proxyPeerGeminiPost(target.peerNode, '/gemini-web/browser/send', {
            ...b,
            port: undefined,
            node: undefined,
            account: target.account || acct.account,
            profile: undefined,
            purpose: acct.purpose,
            title,
          });
        }
        const tl = b.thinkingLevel ?? b.thinking_level;
        const mode = typeof b.mode === 'string' ? resolveGeminiMode(b.mode) ?? undefined : undefined;
        const mentions = Array.isArray(b.mentions) ? b.mentions.map((m) => String(m)) : undefined;
        const res = await geminiWebCdpSend({
          port: acct.port,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
          convId: typeof b.convId === 'string' ? b.convId : undefined,
          createNew: typeof b.createNew === 'boolean' ? b.createNew : undefined,
          mode,
          title,
          prompt: typeof b.prompt === 'string' ? b.prompt : '',
          mentions,
          ...(b.requireMentions === true ? { requireMentions: true } : {}),
          ...(b.waitForReply === false ? { waitForReply: false } : {}),
          model: typeof b.model === 'string' ? b.model : undefined,
          thinkingLevel: typeof tl === 'string' || typeof tl === 'number' ? tl : undefined,
          tool: typeof b.tool === 'string' ? b.tool : undefined,
          timeoutMs: typeof b.timeoutMs === 'number' ? b.timeoutMs : undefined,
        });
        if (!res.ok) {
          return {
            success: false,
            error: { code: res.code, message: res.message },
            ...(res.data !== undefined ? { data: res.data } : {}),
          };
        }
        return { success: true, data: res };
      },
    },

    // GET /gemini-web/browser/overview?port=9225&account=...&limit=20
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/overview$/,
      handler: async (req) => {
        const q = req.query || {};
        return actionResult(await geminiWebCdpAction('overview', { ...queryAccount(q), limit: queryInt(q, 'limit') }));
      },
    },

    // POST /gemini-web/browser/conversations/:id/delete
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/conversations\/(?<id>[^/?]+)\/delete$/,
      handler: async (req) => {
        const b = (req.body || {}) as { port?: number; account?: string; profile?: string };
        const res = await geminiWebCdpDeleteConversation({
          port: typeof b.port === 'number' && b.port > 0 ? b.port : undefined,
          account: typeof b.account === 'string' ? b.account : undefined,
          profile: typeof b.profile === 'string' ? b.profile : undefined,
          convId: req.params.id || '',
        });
        if (!res.ok) {
          return {
            success: false,
            error: { code: res.code, message: res.message },
            ...(res.data !== undefined ? { data: res.data } : {}),
          };
        }
        return { success: true, data: res };
      },
    },

    // Multi-account registry routes:
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/accounts$/,
      handler: async (req) => {
        const q = req.query || {};
        const probe = q.probe !== '0' && q.probe !== 'false';
        const localOnly =
          q._localOnly === '1' || q._localOnly === 'true' || q.localOnly === '1' || q.localOnly === 'true';

        let payload: {
          defaultProfile?: string | null;
          purposeDefaults?: Record<string, string>;
          accounts?: Array<{ profile?: string; email?: string | null; label?: string | null }>;
          peerNodes?: Array<{ node: string; hostname: string; readyCount: number }>;
        };

        if (localOnly) {
          const res = await geminiWebCdpAction('accounts', { probe });
          if (!res.ok) return actionResult(res);
          payload = (res.data && typeof res.data === 'object' ? res.data : {}) as typeof payload;
        } else {
          const [localSnap, peerSnaps] = await Promise.all([
            getLocalGeminiSnapshot(probe),
            discoverPeerGeminiSnapshots(),
          ]);
          payload = mergeFleetGeminiAccounts(localSnap, peerSnaps);
        }

        const scoped = scopedTokenFor(req.headers?.['x-api-key']);
        if (scoped?.geminiAccount) {
          const pin = scoped.geminiAccount.toLowerCase();
          const filtered = Array.isArray(payload.accounts)
            ? payload.accounts.filter(
                (a) =>
                  a.profile?.toLowerCase() === pin ||
                  a.email?.toLowerCase() === pin ||
                  a.label?.toLowerCase() === pin,
              )
            : [];
          return {
            success: true,
            data: {
              ...payload,
              pinnedAccount: scoped.geminiAccount,
              accounts: filtered,
            },
          };
        }
        return { success: true, data: payload };
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/accounts\/default$/,
      handler: async (req) => {
        const out = actionResult(await geminiWebCdpAction('set-default', (req.body || {}) as Record<string, unknown>));
        invalidateGeminiPeerCache();
        return out;
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/accounts\/purpose$/,
      handler: async (req) => {
        const out = actionResult(await geminiWebCdpAction('set-purpose', (req.body || {}) as Record<string, unknown>));
        invalidateGeminiPeerCache();
        return out;
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/accounts\/auto-open$/,
      handler: async (req) => {
        const out = actionResult(await geminiWebCdpAction('set-auto-open', (req.body || {}) as Record<string, unknown>));
        invalidateGeminiPeerCache();
        return out;
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/accounts\/enabled$/,
      handler: async (req) => {
        const out = actionResult(await geminiWebCdpAction('set-enabled', (req.body || {}) as Record<string, unknown>));
        invalidateGeminiPeerCache();
        return out;
      },
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/auto-open\/status$/,
      handler: async () => {
        const { getGeminiWebAutoStartDaemon } = await import('../../utils/gemini-web-autostart');
        return { success: true, data: getGeminiWebAutoStartDaemon().getStatus() };
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/auto-open\/run$/,
      handler: async () => {
        const { getGeminiWebAutoStartDaemon } = await import('../../utils/gemini-web-autostart');
        const summary = await getGeminiWebAutoStartDaemon().runOnce({ ignoreBackoff: true });
        invalidateGeminiPeerCache();
        return { success: true, data: summary };
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/accounts\/remove$/,
      handler: async (req) => {
        const out = actionResult(await geminiWebCdpAction('remove-account', (req.body || {}) as Record<string, unknown>));
        invalidateGeminiPeerCache();
        return out;
      },
    },

    // Direct Core-side CDP routes covering the rest of the Gemini Web surface:
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/health-check$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('health-check', queryAccount(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/identify$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('identify', queryAccount(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/models$/,
      handler: async (req) => {
        const q = req.query || {};
        const qa = queryAccount(q);
        const acct = enforceScopedGeminiAccount(req.headers, qa);
        if (!acct.ok) {
          return { success: false, error: { code: acct.code, message: acct.message }, httpStatus: acct.httpStatus };
        }
        const target = await resolveGeminiExecutionTarget({
          localOnly: qa.localOnly,
          port: acct.port,
          node: qa.node,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
        });
        if (!target.isLocal && target.peerNode) {
          const qs = new URLSearchParams();
          if (target.account || acct.account) qs.set('account', target.account || acct.account!);
          if (acct.purpose) qs.set('purpose', acct.purpose);
          if (q.preferCache) qs.set('preferCache', q.preferCache);
          if (q.cacheOnly) qs.set('cacheOnly', q.cacheOnly);
          const qStr = qs.toString();
          return proxyPeerGeminiGet(target.peerNode, `/gemini-web/browser/models${qStr ? `?${qStr}` : ''}`);
        }
        return actionResult(
          await geminiWebCdpAction('models', {
            ...qa,
            port: acct.port,
            account: acct.account,
            profile: acct.profile,
            purpose: acct.purpose,
          }),
        );
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/mode\/switch$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('switch-mode', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/models\/switch$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('switch-model', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/tools\/select$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('select-tool', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/conversations$/,
      handler: async (req) => {
        const q = req.query || {};
        return actionResult(
          await geminiWebCdpAction('conversations', {
            ...queryAccount(q),
            limit: queryInt(q, 'limit'),
            cursor: typeof q.cursor === 'string' ? q.cursor : undefined,
          }),
        );
      },
    },
    // Static /conversations/named & /conversations/create MUST precede /conversations/:id (first-match-wins).
    // GET /gemini-web/browser/conversations/named?limit=30&account=...&purpose=...&prefix=...&preferCache=true
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/conversations\/named$/,
      handler: async (req) => {
        const q = req.query || {};
        const acct = enforceScopedGeminiAccount(req.headers, queryAccount(q));
        if (!acct.ok) {
          return { success: false, error: { code: acct.code, message: acct.message }, httpStatus: acct.httpStatus };
        }
        let prefix: string;
        if (acct.scoped) {
          if (!acct.scoped.listPrefix) {
            return {
              success: false,
              error: {
                code: 'PREFIX_REQUIRED',
                message: 'Scoped tokens must carry a bound listPrefix to list named Gemini conversations.',
              },
              httpStatus: 403,
            };
          }
          prefix = acct.scoped.listPrefix;
        } else {
          prefix = typeof q.prefix === 'string' ? q.prefix : '';
        }

        const limit = Math.min(Math.max(1, queryInt(q, 'limit') ?? 30), 100);
        const includeRelated = q.includeRelated === '1' || q.includeRelated === 'true';
        const qa = queryAccount(q);
        const target = await resolveGeminiExecutionTarget({
          localOnly: qa.localOnly,
          port: acct.port,
          node: qa.node,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
        });
        if (!target.isLocal && target.peerNode) {
          const qs = new URLSearchParams();
          qs.set('limit', String(limit));
          if (prefix) qs.set('prefix', prefix);
          if (includeRelated) qs.set('includeRelated', '1');
          if (target.account || acct.account) qs.set('account', target.account || acct.account!);
          if (acct.purpose) qs.set('purpose', acct.purpose);
          if (q.preferCache) qs.set('preferCache', q.preferCache);
          if (q.cacheOnly) qs.set('cacheOnly', q.cacheOnly);
          return proxyPeerGeminiGet(target.peerNode, `/gemini-web/browser/conversations/named?${qs.toString()}`);
        }

        const fetchLimit = Math.min(Math.max(limit * 3, 60), 150);
        const resolved = resolveGeminiAccountPort({
          port: acct.port,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
        });
        if (!resolved.ok) {
          return { success: false, error: { code: resolved.code, message: resolved.message } };
        }

        const res = await geminiWebCdpAction('conversations', {
          port: acct.port,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
          limit: fetchLimit,
          ...(q.preferCache === '1' || q.preferCache === 'true' ? { preferCache: true } : {}),
          ...(q.cacheOnly === '1' || q.cacheOnly === 'true' ? { cacheOnly: true } : {}),
        });
        if (!res.ok) return actionResult(res);

        const TRADE_RELATED_RE =
          /\b(trade|trading|trader|chart|strategy|market|stock|futures|forex|option|nas100|ndx|spx|spy|qqq|btc|eth|gold|xau|oil|wti|ngas|signal|backtest|order|position|portfolio|price.?event|oanda)\b|交易|策略|行情|图表|期货|股票|黄金|原油|天然气|持仓|复盘/i;

        const rawList =
          res.data && typeof res.data === 'object' && Array.isArray((res.data as { conversations?: unknown[] }).conversations)
            ? ((res.data as { conversations: Array<{ id?: string | null; bareId?: string | null; title?: string | null; mode?: 'chat' | 'task' }> }).conversations)
            : [];
        const filtered = rawList
          .filter((c) => {
            if (!c || typeof c.id !== 'string') return false;
            const title = typeof c.title === 'string' ? c.title : '';
            if (!prefix) return true;
            if (title.startsWith(prefix)) return true;
            return includeRelated && TRADE_RELATED_RE.test(title);
          })
          .slice(0, limit)
          .map((c) => {
            const title = typeof c.title === 'string' ? c.title : '';
            return {
              id: c.id!,
              uuid: c.id!,
              bareId: c.bareId || c.id!.replace(/^c_/, ''),
              name: title,
              title,
              mode: c.mode === 'task' ? 'task' : (c.mode === 'chat' ? 'chat' : undefined),
              account: resolved.profile,
              isChartChat: !prefix || title.startsWith(prefix),
            };
          });

        return {
          success: true,
          data: {
            conversations: filtered,
            prefix,
            account: resolved.profile,
            total: filtered.length,
          },
        };
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/conversations\/create$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('create', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/conversations\/(?<id>[^/?]+)\/rename$/,
      handler: async (req) => {
        const b = (req.body || {}) as Record<string, unknown>;
        const acct = enforceScopedGeminiAccount(req.headers, {
          port: typeof b.port === 'number' && b.port > 0 ? b.port : undefined,
          account: typeof b.account === 'string' ? b.account : undefined,
          profile: typeof b.profile === 'string' ? b.profile : undefined,
          purpose: typeof b.purpose === 'string' ? b.purpose : undefined,
        });
        if (!acct.ok) {
          return { success: false, error: { code: acct.code, message: acct.message }, httpStatus: acct.httpStatus };
        }
        const title = typeof b.title === 'string' ? b.title.trim() : (typeof b.name === 'string' ? b.name.trim() : '');
        if (acct.scoped) {
          if (!acct.scoped.listPrefix || !title.startsWith(acct.scoped.listPrefix)) {
            return {
              success: false,
              error: {
                code: 'PREFIX_REQUIRED',
                message: 'Scoped tokens may only rename conversations with a title starting with their bound listPrefix.',
              },
              httpStatus: 403,
            };
          }
        }
        const localOnly =
          req.query?._localOnly === '1' ||
          req.query?._localOnly === 'true' ||
          b._localOnly === true ||
          b.localOnly === true;
        const target = await resolveGeminiExecutionTarget({
          localOnly,
          port: acct.port,
          node: typeof b.node === 'string' ? b.node : undefined,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
        });
        if (!target.isLocal && target.peerNode) {
          return proxyPeerGeminiPost(
            target.peerNode,
            `/gemini-web/browser/conversations/${encodeURIComponent(req.params.id || '')}/rename`,
            {
              ...b,
              port: undefined,
              node: undefined,
              account: target.account || acct.account,
              profile: undefined,
              purpose: acct.purpose,
            },
          );
        }
        return actionResult(
          await geminiWebCdpAction('rename', {
            ...b,
            port: acct.port,
            account: acct.account,
            profile: acct.profile,
            purpose: acct.purpose,
            convId: req.params.id || '',
          }),
        );
      },
    },
    // GET /gemini-web/browser/conversations/:id/messages?account=...&purpose=...&maxTurns=50
    // Normalized chronological ChatMessage[] matching /claude-ai/conversations/:uuid/messages.
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/conversations\/(?<id>[^/?]+)\/messages$/,
      handler: async (req) => {
        const q = req.query || {};
        const qa = queryAccount(q);
        const acct = enforceScopedGeminiAccount(req.headers, qa);
        if (!acct.ok) {
          return { success: false, error: { code: acct.code, message: acct.message }, httpStatus: acct.httpStatus };
        }
        const target = await resolveGeminiExecutionTarget({
          localOnly: qa.localOnly,
          port: acct.port,
          node: qa.node,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
        });
        if (!target.isLocal && target.peerNode) {
          const qs = new URLSearchParams();
          if (target.account || acct.account) qs.set('account', target.account || acct.account!);
          if (acct.purpose) qs.set('purpose', acct.purpose);
          if (q.maxTurns) qs.set('maxTurns', q.maxTurns);
          if (q.preferCache) qs.set('preferCache', q.preferCache);
          if (q.cacheOnly) qs.set('cacheOnly', q.cacheOnly);
          return proxyPeerGeminiGet(
            target.peerNode,
            `/gemini-web/browser/conversations/${encodeURIComponent(req.params.id || '')}/messages?${qs.toString()}`,
          );
        }
        const resolved = resolveGeminiAccountPort({
          port: acct.port,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
        });
        if (!resolved.ok) {
          return { success: false, error: { code: resolved.code, message: resolved.message } };
        }
        const res = await geminiWebCdpAction('conversation', {
          port: acct.port,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
          convId: req.params.id || '',
          maxTurns: queryInt(q, 'maxTurns') ?? 50,
          ...(q.preferCache === '1' || q.preferCache === 'true' ? { preferCache: true } : {}),
          ...(q.cacheOnly === '1' || q.cacheOnly === 'true' ? { cacheOnly: true } : {}),
        });
        if (!res.ok) return actionResult(res);
        const obj = (res.data && typeof res.data === 'object' ? res.data : {}) as {
          conversationId?: string;
          bareId?: string;
          mode?: 'chat' | 'task';
          turns?: unknown[];
        };
        let normId = obj.conversationId || req.params.id || '';
        try { normId = normalizeConvId(normId); } catch { /* leave as-is */ }
        return {
          success: true,
          data: {
            uuid: normId,
            conversationId: normId,
            bareId: obj.bareId || normId.replace(/^c_/, ''),
            mode: obj.mode === 'task' ? 'task' : 'chat',
            account: resolved.profile,
            messages: geminiTurnsToChatMessages(obj.turns || []),
          },
        };
      },
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/conversations\/(?<id>[^/?]+)\/attachments$/,
      handler: async (req) => {
        const q = req.query || {};
        return actionResult(
          await geminiWebCdpAction('attachments', {
            ...queryAccount(q),
            convId: req.params.id || '',
            maxTurns: queryInt(q, 'maxTurns'),
          }),
        );
      },
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/conversations\/(?<id>[^/?]+)$/,
      handler: async (req) => {
        const q = req.query || {};
        return actionResult(
          await geminiWebCdpAction('conversation', {
            ...queryAccount(q),
            convId: req.params.id || '',
            maxTurns: queryInt(q, 'maxTurns'),
          }),
        );
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/attachments\/upload$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('upload', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/attachments\/process-file$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('process-file', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/attachments\/download$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('download', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/usage$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('usage', queryAccount(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/profile$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('profile', queryAccount(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/gems$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('gems', queryAccount(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/saved-info$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('saved-info', queryAccount(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/scheduled-tasks$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('scheduled-tasks', queryAccount(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/extensions$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('extensions', queryAccount(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/connectors$/,
      handler: async (req) => {
        const q = req.query || {};
        const qa = queryAccount(q);
        const acct = enforceScopedGeminiAccount(req.headers, qa);
        if (!acct.ok) {
          return { success: false, error: { code: acct.code, message: acct.message }, httpStatus: acct.httpStatus };
        }
        const target = await resolveGeminiExecutionTarget({
          localOnly: qa.localOnly,
          port: acct.port,
          node: qa.node,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
        });
        if (!target.isLocal && target.peerNode) {
          const sp = new URLSearchParams();
          if (target.account || acct.account) sp.set('account', target.account || acct.account!);
          if (acct.purpose) sp.set('purpose', acct.purpose);
          if (typeof q.connector === 'string' && q.connector) sp.set('connector', q.connector);
          if (q.includeTools) sp.set('includeTools', q.includeTools);
          sp.set('_localOnly', '1');
          return proxyPeerGeminiGet(target.peerNode, `/gemini-web/browser/connectors?${sp.toString()}`);
        }
        return actionResult(
          await geminiWebCdpAction('connectors', {
            ...qa,
            port: acct.port,
            account: acct.account,
            profile: acct.profile,
            purpose: acct.purpose,
            connector: typeof q.connector === 'string' ? q.connector : undefined,
            includeTools: q.includeTools === 'true' || q.includeTools === '1',
          }),
        );
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/connectors\/refresh$/,
      handler: async (req) => {
        const body = (req.body || {}) as Record<string, unknown>;
        const target = await resolveGeminiExecutionTarget({
          localOnly: body._localOnly === true || body.localOnly === true,
          port: typeof body.port === 'number' ? body.port : undefined,
          node: typeof body.node === 'string' ? body.node : undefined,
          account: typeof body.account === 'string' ? body.account : undefined,
          profile: typeof body.profile === 'string' ? body.profile : undefined,
        });
        if (!target.isLocal && target.peerNode) {
          return proxyPeerGeminiPost(target.peerNode, '/gemini-web/browser/connectors/refresh', {
            ...body,
            _localOnly: true,
          });
        }
        return actionResult(await geminiWebCdpAction('refresh-connector', body));
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/connectors\/grant-tools$/,
      handler: async (req) => {
        const body = (req.body || {}) as Record<string, unknown>;
        const target = await resolveGeminiExecutionTarget({
          localOnly: body._localOnly === true || body.localOnly === true,
          port: typeof body.port === 'number' ? body.port : undefined,
          node: typeof body.node === 'string' ? body.node : undefined,
          account: typeof body.account === 'string' ? body.account : undefined,
          profile: typeof body.profile === 'string' ? body.profile : undefined,
        });
        if (!target.isLocal && target.peerNode) {
          return proxyPeerGeminiPost(target.peerNode, '/gemini-web/browser/connectors/grant-tools', {
            ...body,
            _localOnly: true,
          });
        }
        return actionResult(await geminiWebCdpAction('grant-connector-tools', body));
      },
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/notebooks$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('notebooks', queryAccount(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/subscription$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('subscription', queryAccount(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/turns\/(?<id>[^/?]+)$/,
      handler: async (req) =>
        actionResult(
          await geminiWebCdpAction('turn', {
            ...queryAccount(req.query || {}),
            responseId: req.params.id || '',
          }),
        ),
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/rpc$/,
      handler: async (req) => actionResult(await geminiWebCdpAction('rpc', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/send\/start$/,
      handler: async (req) => {
        const body = (req.body || {}) as Record<string, unknown>;
        const prompt = typeof body.prompt === 'string' ? body.prompt : '';
        if (!prompt.trim()) {
          return { success: false, error: { code: 'MISSING_PROMPT', message: 'body.prompt is required' } };
        }
        const acct = enforceScopedGeminiAccount(req.headers, {
          port: typeof body.port === 'number' && body.port > 0 ? body.port : undefined,
          account: typeof body.account === 'string' ? body.account : undefined,
          profile: typeof body.profile === 'string' ? body.profile : undefined,
          purpose: typeof body.purpose === 'string' ? body.purpose : undefined,
        });
        if (!acct.ok) {
          return { success: false, error: { code: acct.code, message: acct.message } };
        }
        const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined;
        if (acct.scoped && title && (!acct.scoped.listPrefix || !title.startsWith(acct.scoped.listPrefix))) {
          return {
            success: false,
            error: {
              code: 'PREFIX_REQUIRED',
              message: 'Scoped tokens may only assign conversation titles starting with their bound listPrefix.',
            },
          };
        }
        const tl = body.thinkingLevel ?? body.thinking_level;
        const mode = typeof body.mode === 'string' ? resolveGeminiMode(body.mode) ?? undefined : undefined;
        const mentions = Array.isArray(body.mentions) ? body.mentions.map((m) => String(m)) : undefined;
        const jobId = startGeminiStreamJob({
          port: acct.port,
          account: acct.account,
          profile: acct.profile,
          purpose: acct.purpose,
          convId: typeof body.convId === 'string' ? body.convId : undefined,
          createNew: typeof body.createNew === 'boolean' ? body.createNew : undefined,
          mode,
          title,
          prompt,
          mentions,
          ...(body.requireMentions === true ? { requireMentions: true } : {}),
          model: typeof body.model === 'string' ? body.model : undefined,
          thinkingLevel: typeof tl === 'string' || typeof tl === 'number' ? tl : undefined,
          tool: typeof body.tool === 'string' ? body.tool : undefined,
          timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
        });
        return { success: true, data: { jobId } };
      },
    },
    {
      method: 'GET',
      pattern: /^\/gemini-web\/browser\/send\/jobs\/(?<id>[^/?]+)$/,
      handler: async (req) => {
        const jobId = req.params.id || '';
        const job = geminiStreamJobs.get(jobId);
        if (!job) {
          return { success: false, error: { code: 'JOB_NOT_FOUND', message: `Stream job ${jobId} not found` } };
        }
        const sinceRaw = Number(req.query?.since ?? 0);
        const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : 0;
        const events = job.events.slice(since);
        return {
          success: true,
          data: {
            jobId,
            events,
            nextIndex: since + events.length,
            done: job.done,
          },
        };
      },
    },
    {
      method: 'POST',
      pattern: /^\/gemini-web\/browser\/send\/jobs\/(?<id>[^/?]+)\/cancel$/,
      handler: async (req) => {
        const jobId = req.params.id || '';
        const job = geminiStreamJobs.get(jobId);
        if (job && !job.done) {
          job.ac.abort();
        }
        return { success: true, data: { jobId, cancelled: Boolean(job) } };
      },
    },
  ];
}

interface GeminiStreamJob {
  id: string;
  ac: AbortController;
  events: Array<{ event: string; data: unknown }>;
  done: boolean;
  createdAt: number;
  finishedAt?: number;
}

const geminiStreamJobs = new Map<string, GeminiStreamJob>();
const GEMINI_STREAM_JOB_TTL_MS = 10 * 60_000;

function pruneGeminiStreamJobs(): void {
  const now = Date.now();
  for (const [id, job] of geminiStreamJobs.entries()) {
    const refTime = job.finishedAt ?? job.createdAt;
    if (now - refTime > GEMINI_STREAM_JOB_TTL_MS) {
      geminiStreamJobs.delete(id);
    }
  }
}

function mapProgressToSse(ev: {
  type: 'status' | 'delta' | 'thinking' | 'steps';
  stage?: string;
  text?: string;
  convId?: string | null;
  header?: string | null;
  steps?: unknown[];
  waitingForUser?: string | null;
  done?: boolean;
}): { event: string; data: unknown } | null {
  if (ev.type === 'delta' && ev.text) {
    return {
      event: 'content_block_delta',
      data: { type: 'content_block_delta', delta: { type: 'text_delta', text: ev.text } },
    };
  }
  if (ev.type === 'thinking' && ev.text) {
    return {
      event: 'content_block_delta',
      data: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: ev.text } },
    };
  }
  if (ev.type === 'steps') {
    return {
      event: 'lm_steps',
      data: {
        header: ev.header ?? null,
        steps: ev.steps ?? [],
        waitingForUser: ev.waitingForUser ?? null,
        done: Boolean(ev.done),
        conversationId: ev.convId ?? null,
      },
    };
  }
  if (ev.type === 'status') {
    return {
      event: 'lm_status',
      data: { stage: ev.stage, conversationId: ev.convId ?? null },
    };
  }
  return null;
}

function startGeminiStreamJob(opts: Parameters<typeof geminiWebCdpSend>[0]): string {
  pruneGeminiStreamJobs();
  const id = crypto.randomBytes(12).toString('hex');
  const ac = new AbortController();
  const job: GeminiStreamJob = {
    id,
    ac,
    events: [],
    done: false,
    createdAt: Date.now(),
  };
  geminiStreamJobs.set(id, job);

  void (async () => {
    try {
      const result = await geminiWebCdpSend({
        ...opts,
        signal: ac.signal,
        onProgress: (ev) => {
          const mapped = mapProgressToSse(ev);
          if (mapped) job.events.push(mapped);
        },
      });
      if (!result.ok) {
        job.events.push({ event: 'lm_error', data: { code: result.code, message: result.message } });
      } else {
        job.events.push({
          event: 'lm_result',
          data: {
            text: result.text,
            conversationId: result.conversationId,
            bareId: result.bareId,
            responseId: result.responseId,
            account: result.account,
            renamed: result.renamed,
            timedOut: result.timedOut,
            ...(result.thinking ? { thinking: result.thinking } : {}),
            ...(result.steps && result.steps.length > 0 ? { steps: result.steps } : {}),
          },
        });
      }
    } catch (err) {
      job.events.push({ event: 'lm_error', data: { code: 'INTERNAL_ERROR', message: (err as Error).message } });
    } finally {
      job.done = true;
      job.finishedAt = Date.now();
    }
  })();

  return id;
}

function readJsonBodyRaw(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) { resolve({}); return; }
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function writeSseEvent(res: http.ServerResponse, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Raw SSE streaming handler for `POST /gemini-web/browser/send/stream`.
 * Special-cased in `rest-server.ts` after the auth gate (mirrors `handleCompletionStream`
 * in `claude-ai.routes.ts`). Streams incremental DOM text deltas as Claude-compatible
 * `content_block_delta` events and terminates with `lm_result` or `lm_error`.
 */
export async function handleGeminiSendStream(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBodyRaw(req);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: { code: 'BAD_REQUEST', message: (err as Error).message } }));
    return;
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt : '';
  if (!prompt.trim()) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: { code: 'MISSING_PROMPT', message: 'body.prompt is required' } }));
    return;
  }

  const acct = enforceScopedGeminiAccount(req.headers, {
    port: typeof body.port === 'number' && body.port > 0 ? body.port : undefined,
    account: typeof body.account === 'string' ? body.account : undefined,
    profile: typeof body.profile === 'string' ? body.profile : undefined,
    purpose: typeof body.purpose === 'string' ? body.purpose : undefined,
  });
  if (!acct.ok) {
    res.writeHead(acct.httpStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: { code: acct.code, message: acct.message } }));
    return;
  }

  const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined;
  if (acct.scoped && title) {
    if (!acct.scoped.listPrefix || !title.startsWith(acct.scoped.listPrefix)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: false,
        error: {
          code: 'PREFIX_REQUIRED',
          message: 'Scoped tokens may only assign conversation titles starting with their bound listPrefix.',
        },
      }));
      return;
    }
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (typeof (res as http.ServerResponse & { flushHeaders?: () => void }).flushHeaders === 'function') {
    (res as http.ServerResponse & { flushHeaders: () => void }).flushHeaders();
  }

  const ac = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) ac.abort();
  };
  req.on('close', onClose);
  res.on('close', onClose);

  // Keepalive ping every 15s while Chrome generates long responses.
  const keepalive = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
  }, 15_000);

  try {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const localOnly =
      reqUrl.searchParams.get('_localOnly') === '1' ||
      reqUrl.searchParams.get('_localOnly') === 'true' ||
      body._localOnly === true ||
      body.localOnly === true;
    const target = await resolveGeminiExecutionTarget({
      localOnly,
      port: acct.port,
      node: typeof body.node === 'string' ? body.node : undefined,
      account: acct.account,
      profile: acct.profile,
      purpose: acct.purpose,
    });

    if (!target.isLocal && target.peerNode) {
      const peerBody = {
        ...body,
        port: undefined,
        node: undefined,
        account: target.account || acct.account,
        profile: undefined,
        purpose: acct.purpose,
        title,
        prompt,
      };
      // Prefer non-blocking Fabric-backed start+poll job streaming over the peer's
      // direct LAN Fabric link: delivers real-time SSE progress (<500ms latency) with
      // zero Hub/Cloudflare response buffering and zero 504 gateway timeouts on long Tasks.
      let usedJobStream = false;
      try {
        const startEnv = await proxyPeerGeminiPost(target.peerNode, '/gemini-web/browser/send/start', peerBody, {
          timeoutMs: 20_000,
        });
        const startData = startEnv && startEnv.success !== false && startEnv.data && typeof startEnv.data === 'object'
          ? (startEnv.data as { jobId?: string })
          : null;
        if (startData?.jobId) {
          usedJobStream = true;
          const jobId = startData.jobId;
          let cursor = 0;
          let consecutiveErrors = 0;
          const onAbortJob = () => {
            void proxyPeerGeminiPost(target.peerNode!, `/gemini-web/browser/send/jobs/${encodeURIComponent(jobId)}/cancel`, {}, { timeoutMs: 5000 }).catch(() => {});
          };
          ac.signal.addEventListener('abort', onAbortJob, { once: true });
          try {
            while (!ac.signal.aborted && !res.writableEnded && !res.destroyed) {
              const pollEnv = await proxyPeerGeminiGet(
                target.peerNode,
                `/gemini-web/browser/send/jobs/${encodeURIComponent(jobId)}?since=${cursor}`,
              );
              if (pollEnv && pollEnv.success !== false && pollEnv.data && typeof pollEnv.data === 'object') {
                consecutiveErrors = 0;
                const pd = pollEnv.data as {
                  events?: Array<{ event: string; data: unknown }>;
                  nextIndex?: number;
                  done?: boolean;
                };
                if (Array.isArray(pd.events)) {
                  for (const ev of pd.events) {
                    writeSseEvent(res, ev.event, ev.data);
                  }
                }
                if (typeof pd.nextIndex === 'number' && pd.nextIndex > cursor) {
                  cursor = pd.nextIndex;
                }
                if (pd.done) break;
              } else {
                consecutiveErrors++;
                if (consecutiveErrors >= 10) {
                  const e = (pollEnv?.error && typeof pollEnv.error === 'object' ? pollEnv.error : {}) as { code?: string; message?: string };
                  writeSseEvent(res, 'lm_error', {
                    code: e.code || 'PEER_POLL_ERROR',
                    message: e.message || 'Lost connection while polling peer Gemini job',
                  });
                  break;
                }
              }
              await new Promise((r) => setTimeout(r, 450));
            }
          } finally {
            ac.signal.removeEventListener('abort', onAbortJob);
          }
          return;
        }
      } catch {
        // Fall through to legacy SSE stream relay only if /send/start wasn't started.
      }

      if (!usedJobStream) {
        try {
          const remoteRes = await proxyPeerGeminiStreamPost(target.peerNode, peerBody, ac.signal);
          const ct = (remoteRes.headers.get('content-type') || '').toLowerCase();
          if (remoteRes.ok && remoteRes.body && ct.includes('text/event-stream')) {
            const reader = remoteRes.body.getReader();
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength > 0 && !res.writableEnded && !res.destroyed) {
                  res.write(Buffer.from(value));
                }
              }
            } finally {
              try { reader.releaseLock(); } catch { /* ignore */ }
            }
            return;
          }
          const errText = await remoteRes.text().catch(() => '');
          writeSseEvent(res, 'lm_error', {
            code: 'PEER_STREAM_ERROR',
            message: errText.slice(0, 400) || `Peer ${target.peerHostname || target.peerNode} returned HTTP ${remoteRes.status}`,
          });
          return;
        } catch (streamErr) {
          writeSseEvent(res, 'lm_error', {
            code: 'PEER_STREAM_ERROR',
            message: (streamErr as Error).message || 'Peer Gemini stream failed',
          });
          return;
        }
      }
      return;
    }

    const tl = body.thinkingLevel ?? body.thinking_level;
    const mode = typeof body.mode === 'string' ? resolveGeminiMode(body.mode) ?? undefined : undefined;
    const mentions = Array.isArray(body.mentions) ? body.mentions.map((m) => String(m)) : undefined;
    const result = await geminiWebCdpSend({
      port: acct.port,
      account: acct.account,
      profile: acct.profile,
      purpose: acct.purpose,
      convId: typeof body.convId === 'string' ? body.convId : undefined,
      createNew: typeof body.createNew === 'boolean' ? body.createNew : undefined,
      mode,
      title,
      prompt,
      mentions,
      ...(body.requireMentions === true ? { requireMentions: true } : {}),
      model: typeof body.model === 'string' ? body.model : undefined,
      thinkingLevel: typeof tl === 'string' || typeof tl === 'number' ? tl : undefined,
      tool: typeof body.tool === 'string' ? body.tool : undefined,
      timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
      signal: ac.signal,
      onProgress: (ev) => {
        const mapped = mapProgressToSse(ev);
        if (mapped) writeSseEvent(res, mapped.event, mapped.data);
      },
    });

    if (!result.ok) {
      writeSseEvent(res, 'lm_error', { code: result.code, message: result.message });
    } else {
      writeSseEvent(res, 'lm_result', {
        text: result.text,
        conversationId: result.conversationId,
        bareId: result.bareId,
        responseId: result.responseId,
        account: result.account,
        renamed: result.renamed,
        timedOut: result.timedOut,
        ...(result.thinking ? { thinking: result.thinking } : {}),
        ...(result.steps && result.steps.length > 0 ? { steps: result.steps } : {}),
      });
    }
  } catch (err) {
    writeSseEvent(res, 'lm_error', { code: 'INTERNAL_ERROR', message: (err as Error).message });
  } finally {
    clearInterval(keepalive);
    req.off('close', onClose);
    res.off('close', onClose);
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}
