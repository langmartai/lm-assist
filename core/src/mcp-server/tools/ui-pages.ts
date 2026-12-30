/**
 * Pluggable-UI MCP tools — the full UI-page lifecycle over MCP, no browser, no CLI:
 * register a uiId (worker id auto-wired) → serve from this host → check serving status →
 * manage grants → unregister. Thin wrappers over the /ui-pages/* loopback routes
 * (routes/core/ui-pages.routes.ts); the state contract and respawn logic live in
 * ui-pages/manager.ts.
 *
 * Wiring: EXPANDED_TOOL_DEFS + EXPANDED_HANDLERS (expanded.ts), TOOL_SCOPES (configure.ts),
 * use-case in bootstrap + guide("ui-pages").
 */
import { ok, err, workerGet, workerPost, workerDelete, type McpToolResult } from './_passthrough';

export const uiPagesToolDef = {
  name: 'ui_pages',
  description:
    'Serving status of every pluggable UI page hosted on this node (the local lmui dev servers ' +
    'the hub /ui-* route relays to). Reports uiWebPort + whether the route is configured, the ' +
    'preferred app directory for new UIs, and per page: alive (pid), serving (HTTP probe), ' +
    'reachableViaHub (port matches uiWebPort), stale (dead + not respawnable) with the reason, ' +
    'plus the gateway-issued URL + uiKey of a registered page. ' +
    'Dead-but-respawnable pages auto-respawn when the Core boots. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object' as const, properties: {} },
};

export const uiPagesControlToolDef = {
  name: 'ui_pages_control',
  description:
    'Control one pluggable UI page\'s local server on this node. `stop` SIGTERMs the recorded ' +
    'pid (verified as an lmui process) and parks the page (a Core restart does NOT respawn it); ' +
    '`start` resurrects a parked or dead page. `autostart-on`/`autostart-off` set whether the ' +
    'boot respawn brings THIS page back (default on; the running instance is untouched — this ' +
    'governs what happens at the next Core start/reboot). `respawn-dead` re-runs the boot sweep. ' +
    'WRITE — manages a local process / its boot policy.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      uiId: { type: 'string', description: 'The UI id (from ui_pages / ui_list).' },
      action: { type: 'string', enum: ['start', 'stop', 'autostart-on', 'autostart-off', 'respawn-dead'], description: 'What to do.' },
    },
    required: ['uiId', 'action'],
  },
};

export const uiEnableToolDef = {
  name: 'ui_enable',
  description:
    'Enable or disable one of your pluggable UI REGISTRATIONS on the platform gateway. ' +
    'Disabled = the public URL stops serving (404/disabled for everyone, including you) while ' +
    'the registration, grants and local files all remain — the reversible off-switch. For the ' +
    'local server / boot behavior on this node use ui_pages_control instead. WRITE.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      uiId: { type: 'string', description: 'The UI id.' },
      enabled: { type: 'boolean', description: 'true = serve it; false = refuse serving platform-wide.' },
    },
    required: ['uiId', 'enabled'],
  },
};

export const uiRegisterToolDef = {
  name: 'ui_register',
  description:
    'Register a pluggable UI page on the platform UI gateway, served FROM THIS NODE: claims the ' +
    'uiId within YOUR account (ids are unique per owner — a name someone else took is still ' +
    'yours), binds it to you (owner-only serving), and auto-wires this node\'s worker id so the ' +
    'gateway relays file requests here. The gateway forms the hostname and returns the public ' +
    'URL + uiKey; no DNS step exists. Serve the files with the lmui SDK ' +
    '(agentic-ui-spec) on this host\'s uiWebPort, then check ui_pages. Optional grant = the ' +
    'declared data-plane access rules. Re-registering your own uiId updates it. WRITE.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      uiId: { type: 'string', description: 'Lowercase letters/digits/hyphens, at most 51 chars (the rest of the hostname is the gateway\'s).' },
      name: { type: 'string', description: 'Display name (defaults to uiId).' },
      scope: { type: 'string', description: 'Data-plane scope: "lm-assist" (default, this node\'s API) or "langmart" (platform API).' },
      grant: {
        type: 'array',
        description: 'Declared grant RULES (bare array, at least one — the gateway requires it), e.g. [{"service":"platform","pathPrefix":"/api/models","verbs":["GET"]}]. Services must belong to the scope (langmart→platform, lm-assist→node). More access can be requested at runtime.',
      },
      category: { type: 'string', description: 'Host-nav group (advisory, AUIS 2.11). Omit = the generic group.' },
      sortOrder: { type: 'number', description: 'Host-nav position within/across groups (advisory; default 100; ordered sortOrder,name).' },
    },
    required: ['uiId', 'grant'],
  },
};

export const uiListToolDef = {
  name: 'ui_list',
  description:
    'List YOUR registered pluggable UI pages from the platform UI gateway, merged with this ' +
    'node\'s local serving state — one call answers "registered, and is its server alive here?". ' +
    'Also returns pages serving locally but not registered (localOnly). Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object' as const, properties: {} },
};

export const uiGrantsToolDef = {
  name: 'ui_grants',
  description:
    'Access state of one of your pluggable UIs: the scope catalog, the declared (registration) ' +
    'grant, and every runtime-approved grant, as the UI gateway sees them. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: { uiId: { type: 'string', description: 'The UI id.' } },
    required: ['uiId'],
  },
};

export const uiGrantReleaseToolDef = {
  name: 'ui_grant_release',
  description:
    'Release runtime-approved access from one of your pluggable UIs — one rule when service + ' +
    'pathPrefix are given, or ALL runtime grants when omitted. The declared (registration) grant ' +
    'is not affected. WRITE.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      uiId: { type: 'string', description: 'The UI id.' },
      service: { type: 'string', description: 'Rule service (omit with pathPrefix to release everything).' },
      pathPrefix: { type: 'string', description: 'Rule path prefix.' },
    },
    required: ['uiId'],
  },
};

export const uiUnregisterToolDef = {
  name: 'ui_unregister',
  description:
    'Delete one of your pluggable UI registrations from the platform UI gateway. The subdomain ' +
    'stops resolving to a UI; local files on this node are untouched (stop the server with ' +
    'ui_pages_control). WRITE — removes the registration.',
  inputSchema: {
    type: 'object' as const,
    properties: { uiId: { type: 'string', description: 'The UI id to unregister.' } },
    required: ['uiId'],
  },
};

export const uiScreenshotToolDef = {
  name: 'ui_screenshot',
  description:
    'Upload a screenshot for one of your pluggable UIs to the platform (stored per UI, shown ' +
    'on the management pages). Pass a LOCAL image file path (png/jpg/webp, ≤12MB) — the ' +
    'gateway auto-resizes oversized captures (≤1280px wide, webp). WRITE.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      uiId: { type: 'string', description: 'The UI id the screenshot belongs to.' },
      path: { type: 'string', description: 'Absolute path of the image file on this node.' },
    },
    required: ['uiId', 'path'],
  },
};

export const uiMultiTimeUrlToolDef = {
  name: 'ui_multi_time_url',
  description:
    'DEFAULT internet no-OAuth access mode: mint a bounded, revocable multi-use internet entry ' +
    'URL (mte_...) for one of your registered lm-assist pluggable UIs (works across multiple ' +
    'tabs/devices and survives chat-app HEAD prefetchers with zero OAuth login). Enforces the ' +
    'exact same security lockdowns as ui_one_time_url: scope "lm-assist" only, pinned grantOverride ' +
    '(subset of declared grant), empty scopeKeys, host-only cookie pinned to uiKey, and /access/* ' +
    '+ /go/:ui blocked 403. Returns linkId (for revocation via ui_entry_link_revoke), url, maxUses, ' +
    'and expiry. WRITE.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      uiId: { type: 'string', description: 'The registered lm-assist UI id.' },
      params: {
        type: 'object',
        description: 'Optional deep-link query params (reserved keys lt/embed/theme/code/token/returnTo are dropped).',
      },
      maxUses: { type: 'number', description: 'Maximum redemptions allowed (gateway clamps 2–50, default 10).' },
      ttlSec: { type: 'number', description: 'Entry-link lifetime in seconds (gateway clamps 60–86400, default 3600).' },
      sessionTtlSec: { type: 'number', description: 'Redeemed session lifetime in seconds (gateway clamps 60–3600, default 1800).' },
      grantOverride: {
        type: 'array',
        description: 'Optional narrower subset of declared grant rules to pin into every redeemed session.',
      },
    },
    required: ['uiId'],
  },
};

export const uiEntryLinksToolDef = {
  name: 'ui_entry_links',
  description:
    'List active and recent multi-time entry links (linkId, useCount/maxUses, expiresAt, revokedAt, ' +
    'never raw tokens) for one of your registered pluggable UIs. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      uiId: { type: 'string', description: 'The registered UI id.' },
    },
    required: ['uiId'],
  },
};

export const uiEntryLinkRevokeToolDef = {
  name: 'ui_entry_link_revoke',
  description:
    'Immediately revoke a multi-time entry link by linkId (from ui_multi_time_url / ui_entry_links) ' +
    'so further redemptions fail closed with 410. WRITE.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      uiId: { type: 'string', description: 'The registered UI id.' },
      linkId: { type: 'string', description: 'The entry link handle (lnk_...) to revoke.' },
    },
    required: ['uiId', 'linkId'],
  },
};

export const uiOneTimeUrlToolDef = {
  name: 'ui_one_time_url',
  description:
    'Mint a single-use, no-OAuth internet entry URL (ote_...) for one of your registered ' +
    'lm-assist pluggable UIs (strict single-click alternative to the default ui_multi_time_url). ' +
    'The gateway locks the redeemed session to scope "lm-assist" only, pins grantOverride (if ' +
    'provided, must be a subset of the UI\'s declared grant), blocks /access/* and /go/:ui, and ' +
    'atomically deletes the entry code on first use. WRITE.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      uiId: { type: 'string', description: 'The registered lm-assist UI id.' },
      params: {
        type: 'object',
        description: 'Optional deep-link query params (reserved keys lt/embed/theme/code/token/returnTo are dropped).',
      },
      ttlSec: { type: 'number', description: 'Entry-code lifetime in seconds (gateway clamps 30–900, default 300).' },
      sessionTtlSec: { type: 'number', description: 'Redeemed session lifetime in seconds (gateway clamps 60–3600, default 1800).' },
      grantOverride: {
        type: 'array',
        description: 'Optional narrower subset of declared grant rules to pin into the one-time session.',
      },
    },
    required: ['uiId'],
  },
};

export const uiLocalUrlToolDef = {
  name: 'ui_local_url',
  description:
    'Mint a reusable 10-minute LAN entry URL (http://<lan-ip>:<localUiPort>/ui/<uiId>/?lt=...) ' +
    'for a pluggable UI currently served on this node (LAN-only multi-time access, zero ' +
    'OAuth/hub dependency). WRITE.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      uiId: { type: 'string', description: 'The UI id served locally on this node (see ui_pages).' },
      params: {
        type: 'object',
        description: 'Optional deep-link query params (same contract as lmui.goto()).',
      },
    },
    required: ['uiId'],
  },
};

export const UI_PAGES_TOOL_DEFS = [
  uiPagesToolDef, uiPagesControlToolDef, uiEnableToolDef, uiRegisterToolDef, uiListToolDef,
  uiGrantsToolDef, uiGrantReleaseToolDef, uiUnregisterToolDef, uiScreenshotToolDef,
  uiMultiTimeUrlToolDef, uiEntryLinksToolDef, uiEntryLinkRevokeToolDef,
  uiOneTimeUrlToolDef, uiLocalUrlToolDef,
] as const;

interface PageStatus {
  uiId: string; uiKey?: string; origin?: string; service: string; pid: number; port: number; dir: string; log: string;
  startedAt: string; alive: boolean; serving: boolean; reachableViaHub: boolean;
  stale: boolean; autoStart?: boolean; issue?: string;
}

function pageLine(p: PageStatus): string {
  const state = p.stale ? 'STALE' : !p.alive ? 'dead' : !p.serving ? 'not-serving' : p.reachableViaHub ? 'serving' : 'serving (port mismatch)';
  const auto = p.autoStart === false ? 'autostart OFF' : 'autostart on';
  // uiId first because that is what a human types and what lmui.config.json declares; the
  // uiKey is machine addressing and only worth a trailing note.
  const key = p.uiKey ? `  (uiKey ${p.uiKey})` : '';
  const url = p.origin ? `\n    url: ${p.origin}` : '';
  return `  ${p.uiId}${key}  [${state}]  ${auto}  pid ${p.pid}  port ${p.port}${url}\n    repo: ${p.dir}${p.issue ? `\n    ⚠ ${p.issue}` : ''}`;
}

async function handleUiPages(): Promise<McpToolResult> {
  try {
    const d = await workerGet<{ uiWebPort: number | null; routeActive: boolean; uiAppsDir: string; pages: PageStatus[] }>('/ui-pages');
    const head = `uiWebPort: ${d.uiWebPort ?? 'NOT SET (no /ui-* route — set uiWebPort in hub.json and restart the Core)'} · route ${d.routeActive ? 'active' : 'inactive'}\npreferred app dir for new UIs: ${d.uiAppsDir}`;
    if (!d.pages.length) return ok(`${head}\n\nNo UI pages on this node (no ~/.lmui/dev-*.json state files). Scaffold one with the agentic-ui-spec lmui SDK, then ui_register it.`);
    return ok(`${head}\n\nPages (${d.pages.length}):\n${d.pages.map(pageLine).join('\n')}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiPagesControl(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const d = await workerPost<{ detail?: string; results?: Array<{ uiId: string; action: string; reason?: string }> }>(
      '/ui-pages/control', { uiId: String(args.uiId || ''), action: String(args.action || '') });
    if (d.results) return ok('Respawn sweep:\n' + d.results.map((r) => `  ${r.uiId}: ${r.action}${r.reason ? ` (${r.reason})` : ''}`).join('\n'));
    return ok(d.detail || 'done');
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiRegister(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const body: Record<string, unknown> = { uiId: String(args.uiId || '') };
    if (args.name) body.name = String(args.name);
    if (args.scope) body.scope = String(args.scope);
    if (args.grant !== undefined) body.grant = args.grant;
    if (args.category) body.category = String(args.category);
    if (args.sortOrder !== undefined) body.sortOrder = Number(args.sortOrder);
    const d = await workerPost<{ gatewayStatus: number; response: unknown; uiKey: string | null; url: string | null }>('/ui-pages/register', body);
    if (d.gatewayStatus >= 300) return err(`gateway refused (${d.gatewayStatus}): ${JSON.stringify(d.response)}`);
    const key = d.uiKey ? `\nuiKey (how the gateway addresses it): ${d.uiKey}` : '';
    return ok(`Registered ${body.uiId} → ${d.url || '(url unknown)'}${key}\nNext: serve the files on this node (lmui start on uiWebPort), then verify with ui_pages. Owner-only: only YOUR signed-in browser can open it.`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiList(): Promise<McpToolResult> {
  try {
    const d = await workerGet<{
      gatewayStatus: number;
      uis: Array<{ uiId: string; uiKey?: string; name?: string; enabled?: boolean; scope?: string; url: string | null; local: PageStatus | null }>;
      localOnly: PageStatus[];
    }>('/ui-pages/registry');
    if (d.gatewayStatus >= 300) return err(`gateway refused (${d.gatewayStatus}) — is this node's API key valid?`);
    const lines = d.uis.map((u) => {
      const local = u.local ? (u.local.serving ? `serving locally (pid ${u.local.pid}, port ${u.local.port})` : u.local.stale ? 'local state STALE' : 'local server dead') : 'no local server on this node';
      // Lead with the name + uiId a human recognises; the uiKey trails as addressing detail.
      const label = u.name && u.name !== u.uiId ? `${u.uiId} — ${u.name}` : u.uiId;
      const key = u.uiKey ? `  uiKey=${u.uiKey}` : '';
      return `  ${label}${u.enabled === false ? ' [disabled]' : ''}  scope=${u.scope || '?'}${key}  ${u.url || ''}\n    ${local}`;
    });
    const localOnly = d.localOnly.length
      ? `\n\nServing locally but NOT registered (register with ui_register):\n${d.localOnly.map((p) => `  ${p.uiId} (port ${p.port})`).join('\n')}`
      : '';
    return ok(`Registered UIs (${d.uis.length}):\n${lines.join('\n') || '  (none)'}${localOnly}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiGrants(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const d = await workerGet<{ scopes: unknown; grants: unknown }>(`/ui-pages/grants/${encodeURIComponent(String(args.uiId || ''))}`);
    return ok(JSON.stringify(d, null, 2));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiGrantRelease(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const body: Record<string, unknown> = { uiId: String(args.uiId || '') };
    if (args.service) body.service = String(args.service);
    if (args.pathPrefix) body.pathPrefix = String(args.pathPrefix);
    const d = await workerPost<{ gatewayStatus: number; response: unknown }>('/ui-pages/grants/release', body);
    if (d.gatewayStatus >= 300) return err(`gateway refused (${d.gatewayStatus}): ${JSON.stringify(d.response)}`);
    return ok(`Released: ${JSON.stringify(d.response)}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiUnregister(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const d = await workerDelete<{ gatewayStatus: number; response: unknown }>(`/ui-pages/registry/${encodeURIComponent(String(args.uiId || ''))}`);
    if (d.gatewayStatus >= 300) return err(`gateway refused (${d.gatewayStatus}): ${JSON.stringify(d.response)}`);
    return ok(`Unregistered ${args.uiId}. Local files + server on this node untouched (ui_pages_control to stop it).`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiScreenshot(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const d = await workerPost<{ ok?: boolean; width?: number; height?: number; bytes?: number }>(
      '/ui-pages/screenshot', { uiId: String(args.uiId || ''), path: String(args.path || '') });
    return ok(`Screenshot stored for ${args.uiId}: ${d.width}×${d.height}, ${d.bytes} bytes (auto-resized server-side). Visible on the /manage page and assist UI Pages.`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiEnable(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const d = await workerPost<{ enabled: boolean }>('/ui-pages/enable', { uiId: String(args.uiId || ''), enabled: args.enabled === true });
    return ok(`${args.uiId} is now ${d.enabled ? 'ENABLED — public URL serves again' : 'DISABLED — public URL refuses for everyone; registration, grants and files kept'}.`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiOneTimeUrl(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const body: Record<string, unknown> = { uiId: String(args.uiId || '').trim() };
    if (args.params && typeof args.params === 'object' && !Array.isArray(args.params)) {
      body.params = args.params;
    }
    if (typeof args.ttlSec === 'number' && Number.isFinite(args.ttlSec)) {
      body.ttlSec = Math.trunc(args.ttlSec);
    }
    if (typeof args.sessionTtlSec === 'number' && Number.isFinite(args.sessionTtlSec)) {
      body.sessionTtlSec = Math.trunc(args.sessionTtlSec);
    }
    if (args.grantOverride !== undefined) {
      body.grantOverride = args.grantOverride;
    }
    const d = await workerPost<{ url: string; expiresAt: string | null; ttlSec: number | null; singleUse: boolean }>(
      '/ui-pages/one-time-url',
      body,
    );
    const meta = [
      d.ttlSec != null ? `ttl=${d.ttlSec}s` : null,
      d.expiresAt ? `expiresAt=${d.expiresAt}` : null,
      'singleUse=true',
    ].filter(Boolean).join(' · ');
    return ok(`One-time URL for ${body.uiId} (${meta}):\n${d.url}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiLocalUrl(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const body: Record<string, unknown> = { uiId: String(args.uiId || '').trim() };
    if (args.params && typeof args.params === 'object' && !Array.isArray(args.params)) {
      body.params = args.params;
    }
    const d = await workerPost<{ url: string; expiresInSec: number }>('/ui-pages/local-url', body);
    return ok(`Local LAN URL for ${body.uiId} (expiresInSec=${d.expiresInSec}):\n${d.url}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiMultiTimeUrl(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const body: Record<string, unknown> = { uiId: String(args.uiId || '').trim() };
    if (args.params && typeof args.params === 'object' && !Array.isArray(args.params)) {
      body.params = args.params;
    }
    if (typeof args.maxUses === 'number' && Number.isFinite(args.maxUses)) {
      body.maxUses = Math.trunc(args.maxUses);
    }
    if (typeof args.ttlSec === 'number' && Number.isFinite(args.ttlSec)) {
      body.ttlSec = Math.trunc(args.ttlSec);
    }
    if (typeof args.sessionTtlSec === 'number' && Number.isFinite(args.sessionTtlSec)) {
      body.sessionTtlSec = Math.trunc(args.sessionTtlSec);
    }
    if (args.grantOverride !== undefined) {
      body.grantOverride = args.grantOverride;
    }
    const d = await workerPost<{
      linkId: string | null;
      url: string;
      expiresAt: string | null;
      ttlSec: number | null;
      sessionTtlSec: number | null;
      maxUses: number | null;
      singleUse: boolean;
    }>('/ui-pages/multi-time-url', body);
    const meta = [
      d.linkId ? `linkId=${d.linkId}` : null,
      d.maxUses != null ? `maxUses=${d.maxUses}` : null,
      d.ttlSec != null ? `ttl=${d.ttlSec}s` : null,
      d.expiresAt ? `expiresAt=${d.expiresAt}` : null,
      'singleUse=false',
    ].filter(Boolean).join(' · ');
    return ok(`Multi-time URL for ${body.uiId} (${meta}):\n${d.url}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiEntryLinks(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const uiId = String(args.uiId || '').trim();
    const d = await workerGet<{
      uiId?: string;
      uiKey?: string;
      links?: Array<{
        linkId: string;
        returnTo: string;
        useCount: number;
        maxUses: number;
        expiresAt: string;
        revokedAt: string | null;
        active: boolean;
      }>;
    }>(`/ui-pages/entry-links/${encodeURIComponent(uiId)}`);
    const links = d.links || [];
    if (!links.length) return ok(`No multi-time entry links for ${uiId}.`);
    const lines = links.map(
      (l) =>
        `  ${l.linkId}  [${l.active ? 'active' : l.revokedAt ? 'revoked' : 'inactive'}]  uses ${l.useCount}/${l.maxUses}  returnTo=${l.returnTo}  expiresAt=${l.expiresAt}`,
    );
    return ok(`Entry links for ${uiId} (${links.length}):\n${lines.join('\n')}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUiEntryLinkRevoke(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const uiId = String(args.uiId || '').trim();
    const linkId = String(args.linkId || '').trim();
    await workerDelete(`/ui-pages/entry-links/${encodeURIComponent(uiId)}/${encodeURIComponent(linkId)}`);
    return ok(`Revoked entry link ${linkId} for ${uiId}.`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

export const UI_PAGES_HANDLERS: Record<string, (args: Record<string, unknown>) => Promise<McpToolResult>> = {
  ui_pages: handleUiPages,
  ui_enable: handleUiEnable,
  ui_pages_control: handleUiPagesControl,
  ui_register: handleUiRegister,
  ui_list: handleUiList,
  ui_grants: handleUiGrants,
  ui_grant_release: handleUiGrantRelease,
  ui_unregister: handleUiUnregister,
  ui_screenshot: handleUiScreenshot,
  ui_multi_time_url: handleUiMultiTimeUrl,
  ui_entry_links: handleUiEntryLinks,
  ui_entry_link_revoke: handleUiEntryLinkRevoke,
  ui_one_time_url: handleUiOneTimeUrl,
  ui_local_url: handleUiLocalUrl,
};
