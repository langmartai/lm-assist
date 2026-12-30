# Building & Implementing Universal UI Access Modes (Owner, One-Time & Multi-Time URL-Based)

> Authoritative implementation guide for building, securing, registering, and deploying pluggable Universal UI panes (`ui-apps/*`) across **`lm-assist`** (node runtime + MCP tools) and **`LangMartDesign/ui-gateway`** (internet-facing serving gateway).

---

## 1. Access Modes Overview

Every Universal UI pane runs on its **own isolated app origin** (`https://ui-<ownerSlug>-<uiId>.langmart.ai`) and talks to node/platform APIs exclusively through `window.lmui.call(service, path, opts)` with short-lived, grant-pinned view tokens.

| Mode | Auth Mechanism | Browser / Device Reach | Scope Allowed | Grant Ceiling | Session / Cookie | Status |
|---|---|---|---|---|---|---|
| **1. Owner Access UI** | Standard OAuth/OIDC sign-in on `ui.langmart.ai` | Owner's signed-in browsers (Desktop / iPad / Mobile) | `lm-assist`, `assist-web`, `langmart` (admin), `user` | Declared `ui.grant` + optional runtime `/access/request` | 7-day app-origin cookie | **Shipped** |
| **2. One-Time Access UI (URL-based)** | Single-use opaque `ote_...` code via `POST /registry/uis/:uiId/one-time-entry` → `/auth/app-callback` | Any browser/device with **no OAuth login** (1 click, 1 browser) | `hub-relay` owner scopes only (`lm-assist`); platform/model/product/admin **refused 403** | Strict subset of `ui.grant` via `grantOverride` (e.g., 1 `setId`), pinned in `claims.pinnedGrant` | Short-lived host-only cookie (`60s–3600s`), `scopeKeys: {}`, `/access/*` & `/go/:ui` blocked 403 | **Shipped** (`LangMartDesign@9246d2660`, `lm-assist@8bb2127e`) |
| **3. Multi-Time Access UI (URL-based — DEFAULT)** | Reusable scoped entry URL (`mte_...` or LAN `?lt=`) redeemable up to `maxUses` times or until `expiresAt` / revocation | Multiple tabs/devices (e.g., Phone + iPad + Desktop, link-preview-safe) with **no OAuth login** | `hub-relay` owner scopes only (`lm-assist`); **never** platform/model/product/admin | Strict subset of `ui.grant` via `grantOverride` (pinned per resource), **read/narrow-write only** | Short-lived host-only cookie (`60s–3600s`), `scopeKeys: {}`, `/access/*` & `/go/:ui` blocked 403 | **Shipped (Default)** (`mte_...` internet + LAN `?lt=`) |

### Core Security Invariants (All 3 Modes)
1. **API keys never reach the browser**: The node's `sk-...` platform key lives only in `~/.lm-assist/hub.json` and is used strictly server-to-server for management calls (`/registry/uis/*`).
2. **Zero platform / model-call escalation**: URL-based no-OAuth sessions (`oneTimeEntry` / `multiTimeEntry`) always mint with **`scopeKeys: {}`** and refuse any service whose `SERVICE_CREDENTIAL[service] === 'platform-session-key'` (`403`).
3. **Zero Guest-access conflict**: Platform Guest keys (`userType === 'guest'`) remain refused (`401`) on all `/registry/*` management routes. Opening a scoped app-origin entry URL redeems directly on `ui-<owner>-<uiId>.langmart.ai/auth/app-callback` without redirecting to `ui.langmart.ai/auth/login`, so an existing Guest session on `langmart.ai` is untouched.
4. **Origin & `uiKey` pinning**: `loadSession` (`ui-gateway/src/session/middleware.ts`) fails closed (`session = null`) for scoped URL-entry sessions whenever `resolveAppUiKey(req.headers.host) !== session.uiKey` — preventing cross-UI, parent-origin, or `assist-web` product-scope leakage even in localhost dev.
5. **Double gate on node routes**: Every pane API path must pass **both** the gateway view-token grant (`lmui.config.json`) **and** the node-side `ApiRelayHandler` narrow allowlist (`core/src/hub-client/api-relay-handler.ts`).

---

## 2. Mode 1 — Implementing an Owner Access UI

Use Owner Access when the pane is a standing dashboard or operator tool opened by the node owner on signed-in browsers.

### Step 1: Scaffold the Pane Directory
Create `ui-apps/<uiId>/` with zero build step (plain HTML + CSS + ES5-compatible JS, zero external CDN links so CSP `default-src 'self'` passes):

```text
ui-apps/<uiId>/
├── index.html          # Loads ./assets/lmui.js, optional ../_shared/lmui-kit.js, ./assets/app.js
├── lmui.config.json    # uiId, name, scope, access, exact:true leaf grants
├── README.md           # Security model, grants, deploy command
└── assets/
    ├── lmui.js         # Byte-identical copy of ui-apps/assist-backlog/assets/lmui.js
    ├── app.css         # Responsive (Desktop/iPad/Mobile, 100dvh, safe-area-inset-*, body.embed)
    └── app.js          # Uses window.lmui.call('node', path, opts) only
```

### Step 2: Declare Minimal `exact: true` Grants (`lmui.config.json`)
```json
{
  "uiId": "assist-my-pane",
  "name": "My Scoped Pane",
  "scope": "lm-assist",
  "access": "owner",
  "category": "Workspace",
  "sortOrder": 60,
  "grant": [
    { "service": "node", "pathPrefix": "/my-feature/items/*", "verbs": ["GET"], "exact": true },
    { "service": "node", "pathPrefix": "/my-feature/items/*/action", "verbs": ["POST"], "exact": true }
  ]
}
```
- Prefer `exact: true` leaf grants over broad subtree prefixes.
- Never grant internal management/minting routes (`/ui-pages/register`, `/ui-pages/local-url`, `/ui-pages/one-time-url`, `/file-preview/handoff/consume`).

### Step 3: Add Core Routes & Narrow `ApiRelayHandler` Prefix
1. Implement your route module in `core/src/routes/core/<feature>.routes.ts` and register it in `core/src/routes/core/index.ts`.
2. Add the **narrowest** required prefix to `ALLOWED_API_PREFIXES` in `core/src/hub-client/api-relay-handler.ts` (for example, `/file-preview/sets` rather than `/file-preview`, keeping `/file-preview/handoff/consume` unreachable from the hub relay).
3. Add grant & relay assertions in:
   - `core/src/ui-pages/local-tier/__tests__/grants.test.ts`
   - `core/src/hub-client/__tests__/relay-pane-grants.test.ts`
   - `core/src/__tests__/lmui-shim-identity.test.ts` (verifies `assets/lmui.js` matches canonical copy)

### Step 4: Integrate `lmui-kit` & Conversation Origin Provenance (Recommended)
For AI-initiated panes, attach `UiOriginContext` (`core/src/ui-pages/origin.ts`) and render the shared provenance header (`ui-apps/_shared/lmui-kit.js`) so users immediately see which conversation spawned the pane, the AI's intent, and the live lifecycle pill. See [ai-ui-kit-design.md](./ai-ui-kit-design.md).

### Step 5: Deploy, Serve & Register
```bash
# 1. Build Core (compiles dist + bakes canonical lmui.js shim)
cd core && npm run build

# 2. Deploy pane files to the node's apps root
cp -r ui-apps/<uiId> ~/.lmui/apps/<uiId>

# 3. Ensure uiWebPort (e.g. 5601) is set in ~/.lm-assist/hub.json
# 4. Start lmui dev server on uiWebPort
PORT=5601 node ~/agentic-ui-spec/sdk/lmui.js start

# 5. Sync shims & restart Core (Windows: schtasks /run /tn LmAssistCoreInteractive; Linux: lm-assist restart)
./core.sh panes sync
./core.sh panes check
```
Register via MCP (`ui_register { uiId }`) or Core REST (`POST /ui-pages/register`). Core's boot pass (`syncManagedUis`) and 2-minute heartbeat keep status fresh on `ui-gateway`.

---

## 3. Mode 2 — Implementing a One-Time Access UI (Single-Use No-OAuth URL)

Use One-Time Access when an AI agent needs to hand the user a direct link that opens immediately on **any device/browser** (iPad, Phone, Desktop) with **zero OAuth login**, strictly locked to **one single resource** (e.g., one `setId` in `assist-file-preview`).

### End-to-End Flow
```mermaid
sequenceDiagram
  participant AI as AI Agent (MCP)
  participant Core as lm-assist Core
  participant GW as ui-gateway (SG)
  participant Br as User Browser (any device)

  AI->>Core: MCP tool (e.g. preview_files)
  Core->>Core: Create resource (setId) + build single-resource grantOverride
  Core->>GW: POST /registry/uis/:uiId/one-time-entry (Bearer sk-..., server-only)
  GW->>GW: Verify owner, scope gate (lm-assist only), grantOverride ⊆ ui.grant
  GW-->>Core: 201 { url: "https://ui-<owner>-<uiId>.langmart.ai/auth/app-callback?code=ote_...&returnTo=...", expiresAt, singleUse: true }
  Core-->>AI: Return oneTimeUrl + OAuth fallback url + optional localUrl
  Br->>GW: GET /auth/app-callback?code=ote_...&returnTo=/?set=<setId>
  GW->>GW: Atomic delete code BEFORE createSession(scopeKeys:{}, claims:{oneTimeEntry:true, pinnedGrant})
  GW-->>Br: 302 /?set=<setId> + Set-Cookie (__Host-ui_gw_session, host-only, maxAge=sessionTtlSec)
  Br->>GW: GET / -> injects view token signed ONLY with claims.pinnedGrant
  Br->>GW: GET /data/node/file-preview/sets/<setId> -> relayed to node -> 200
```

### Server-Side Contract (`ui-gateway`)
- **Endpoint**: `POST /registry/uis/:uiId/one-time-entry` (`ui-gateway/src/registry/admin-routes.ts`)
- **Auth**: Owner session or `Bearer sk-...` platform API key (guests rejected `401` by `apiKeyPrincipal`).
- **Request Body**:
  ```json
  {
    "returnTo": "/?set=fp_abc123",
    "ttlSec": 300,
    "sessionTtlSec": 1800,
    "grantOverride": [
      { "service": "node", "pathPrefix": "/file-preview/sets/fp_abc123", "verbs": ["GET"], "exact": true },
      { "service": "node", "pathPrefix": "/file-preview/sets/fp_abc123/items/*", "verbs": ["GET"], "exact": true },
      { "service": "node", "pathPrefix": "/file-preview/sets/fp_abc123/handoff", "verbs": ["POST"], "exact": true },
      { "service": "node", "pathPrefix": "/file-preview/sets/fp_abc123/comments", "verbs": ["POST"], "exact": true }
    ]
  }
  ```
- **Guardrails enforced by `ui-gateway/src/session/one-time-entry.ts`**:
  - `isOneTimeEntryScopeAllowed(ui.scope)`: refuses `scopeNeedsPlatformKey`, `isProductScope` (`assist-web`), `isAdminOnlyScope` (`langmart`) with `403 ONE_TIME_ENTRY_SCOPE_FORBIDDEN`.
  - `isGrantSubset(grantOverride, ui.grant)`: every rule must be a strict subset of the UI's declared grant (never wider, never runtime-approved grants); otherwise `403 GRANT_OVERRIDE_FORBIDDEN`.
  - `validateReturnTo`: relative path starting with single `/` only (`<= 2048` chars, no `//`, `\`, or control chars).
  - TTL clamps: `ttlSec` ∈ `[30, 900]` (default `300`); `sessionTtlSec` ∈ `[60, 3600]` (default `1800`).
  - `redeemHandoff`: deletes the `ote_...` (192-bit) code synchronously **before** `createSession`.
  - Session lockdown: `loadSession` requires `resolveAppUiKey(host) === session.uiKey`; `/access/*` & `/go/:ui` return `403 ONE_TIME_SESSION_RESTRICTED`; `/auth/me` returns `{ oneTimeEntry: true }`; `GET /` and `POST /viewtoken/remint` mint view tokens strictly with `getPinnedGrant(session)` (never `effectiveGrant`).

### Node-Side Wiring (`lm-assist`)
1. Call internal Core route `POST /ui-pages/one-time-url` (`core/src/routes/core/ui-pages.routes.ts`) — **never** grant this route to any pane:
   ```ts
   const res = await callCore('POST', '/ui-pages/one-time-url', {
     uiId: 'assist-my-pane',
     params: { id: resourceId },
     ttlSec: 300,
     sessionTtlSec: 1800,
     grantOverride: buildScopedGrantOverride(resourceId),
   });
   ```
2. Always return **both** `oneTimeUrl` (primary) and `url` (OAuth fallback), plus graceful fallback if an older gateway returns `404`.
3. **Link-prefetch caveat**: Messaging apps (WhatsApp, iMessage, Slack) sometimes prefetch URLs and consume a single-use code before the user clicks. Use **Multi-Time Access (§4)** when links will be shared in chat apps or opened across multiple devices.

---

## 4. Mode 3 — Implementing a Multi-Time Access UI (URL-Based, Multi-Browser / Multi-Device)

Use Multi-Time Access when a single URL must work across **multiple clicks, reloads, or devices** (e.g., Phone + iPad + Desktop, or chat apps that prefetch links) without requiring OAuth login, while preserving the **exact same least-privilege isolation** as One-Time Access.

### Option A: Available Today on LAN (`POST /ui-pages/local-url`)
On the same LAN, `lm-assist` already ships a multi-use node-local entry token (`?lt=<token>`, 10-min TTL):
```http
POST /ui-pages/local-url
{ "uiId": "assist-file-preview", "params": { "set": "fp_abc123" } }
```
- Returns `http://<LAN-IP>:<localUiPort>/ui/<uiId>/?lt=<token>&set=...`.
- No hub/OAuth required, works on any LAN device; limited to the local network.

### Option B: Internet-Facing Multi-Time Scoped Entry URL (`ui-gateway` + `lm-assist` Implementation Spec)

To support multi-use internet URLs safely without weakening `one-time-entry`, extend `ui-gateway` and `lm-assist` with **explicitly bounded, revocable multi-use entry links**:

#### 1. `ui-gateway` — Persistent/Bounded Entry Store & Endpoints
- **Token format**: `mte_${randomBytes(24).toString('base64url')}` (192-bit opaque token, never `sk-...`, clearly distinct from `ote_...`).
- **Storage**: Persist in Postgres table `ui_gateway_entry_links` (so links survive gateway restarts and support fleet revocation):
  ```sql
  CREATE TABLE ui_gateway_entry_links (
    id              TEXT PRIMARY KEY,          -- opaque link handle (lnk_...) for revocation/listing
    token_hash      TEXT NOT NULL UNIQUE,      -- sha256(mte_...) — never store raw token
    ui_key          TEXT NOT NULL,
    owner_user_id   TEXT NOT NULL,
    return_to       TEXT NOT NULL,
    pinned_grant    JSONB NOT NULL,            -- strict subset of ui.grant
    max_uses        INTEGER NOT NULL,          -- clamped [2..50] (default 10; 0/unlimited forbidden)
    use_count       INTEGER NOT NULL DEFAULT 0,
    session_ttl_sec INTEGER NOT NULL,          -- clamped [60..3600]
    expires_at      TIMESTAMPTZ NOT NULL,      -- clamped [60s..86400s] (default 3600s)
    revoked_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  ```
- **Mint endpoint**: `POST /registry/uis/:uiId/multi-time-entry` (same owner-only auth as `one-time-entry`):
  - Accepts `{ returnTo?, ttlSec?, sessionTtlSec?, maxUses?, grantOverride? }`.
  - Enforces the **exact same gates** as `one-time-entry`:
    1. Owner-only auth (`userType === 'guest'` refused `401`).
    2. `isOneTimeEntryScopeAllowed(ui.scope)` (`lm-assist` hub-relay only; refuses `platform`/`assist-web`/`langmart` with `403`).
    3. `isGrantSubset(grantOverride, ui.grant)` (strict subset of declared grant; `grantOverride` SHOULD be required for multi-resource panes so links stay pinned to one resource).
    4. `validateReturnTo(returnTo)` (relative single-`/` path only).
  - Returns `201`:
    ```json
    {
      "linkId": "lnk_...",
      "url": "https://ui-<owner>-<uiId>.langmart.ai/auth/app-callback?code=mte_...&returnTo=...",
      "expiresAt": "2026-12-31T06:00:00.000Z",
      "ttlSec": 3600,
      "maxUses": 10,
      "singleUse": false
    }
    ```
- **Revoke & list endpoints** (owner-only):
  - `GET /registry/uis/:uiId/entry-links` — list active links (`linkId`, `useCount`, `maxUses`, `expiresAt`, `revokedAt`, never raw token).
  - `DELETE /registry/uis/:uiId/entry-links/:linkId` — set `revoked_at = now()` (optionally also delete active sessions minted from that `linkId`).
- **Atomic redemption in `/auth/app-callback`**:
  - Detect `mte_` prefix → run atomic conditional SQL update:
    ```sql
    UPDATE ui_gateway_entry_links
       SET use_count = use_count + 1
     WHERE token_hash = $1
       AND ui_key = $2
       AND revoked_at IS NULL
       AND expires_at > now()
       AND use_count < max_uses
    RETURNING id, owner_user_id, return_to, pinned_grant, session_ttl_sec;
    ```
  - If 0 rows returned → fail closed (`410` expired/exhausted/revoked).
  - **Bot/Prefetch safety**: Ignore `HEAD` requests on `/auth/app-callback` (return `204` or `405` without incrementing `use_count`).
  - Mint host-only cookie with `scopeKeys: {}` and `claims: { oneTimeEntry: true, multiTimeEntry: true, entryLinkId: row.id, pinnedGrant: row.pinned_grant, uiKey }`. Setting `oneTimeEntry: true` automatically inherits **every** lockdown guard (`loadSession` `hostUiKey` pinning, `/access/*` & `/go/:ui` 403 block, `pinnedGrant`-only view tokens, zero platform/model API access).

#### 2. `lm-assist` Core & MCP Wiring (Shipped Default)
- Internal-only Core routes `POST /ui-pages/multi-time-url`, `GET /ui-pages/entry-links/:uiId`, and `DELETE /ui-pages/entry-links/:uiId/:linkId` forward to `ui-gateway` (`/registry/uis/:uiId/multi-time-entry` & `/entry-links`), keeping the node's `sk-...` key strictly server-side.
- Exposed as MCP tools `ui_multi_time_url` (default), `ui_entry_links`, and `ui_entry_link_revoke` across both `admin` and `gemini` profiles.
- `preview_files` defaults to `accessMode: "multi-time"` (`maxUses: 10`, `entryTtlSec: 3600`) with single-set `grantOverride` pinning and graceful fallback to `one-time` → OAuth `url` if an older gateway returns `404`.
- `POST /ui-pages/multi-time-url`, `POST /ui-pages/one-time-url`, `GET /ui-pages/entry-links/*`, and `DELETE /ui-pages/entry-links/*` are all asserted in `mustNot` in `core/src/ui-pages/local-tier/__tests__/grants.test.ts` so no pane can ever mint or manage entry URLs.

---

## 5. Verification & Troubleshooting Checklist

| Symptom | Root Cause | Fix |
|---|---|---|
| Browser shows `HTTP 502` on pane data fetch | Node `ApiRelayHandler` missing route prefix (`Path not allowed`) | Add narrow prefix to `ALLOWED_API_PREFIXES` in `core/src/hub-client/api-relay-handler.ts`, run `relay-pane-grants.test.ts`, rebuild & restart Core |
| `403 GRANT_OVERRIDE_FORBIDDEN` when minting URL | `grantOverride` rule not a strict subset of `ui.grant` registered on `ui-gateway` | Update `ui-apps/<uiId>/lmui.config.json`, copy to `~/.lmui/apps/<uiId>/`, re-register or let `syncManagedUis` sync `ui.grant` |
| `403 ONE_TIME_ENTRY_SCOPE_FORBIDDEN` | UI scope is `langmart`, `assist-web`, or `user` (uses platform key) | Only `scope: "lm-assist"` (`hub-relay` only) UIs may mint no-OAuth entry URLs |
| One-time URL says expired/invalid on first click | Messaging app link-preview prefetched the URL, or TTL (`<= 900s`) elapsed | Re-mint URL, paste directly into browser, or use Multi-Time Access (§4) |
| Pane stops working after 15 minutes | Installed `~/.lmui/apps/<uiId>/assets/lmui.js` drifted from Core's canonical shim | Run `./core.sh panes sync && ./core.sh panes check` and reload browser tab |
| `POST` body arrives double-encoded / fails validation | Pane called `JSON.stringify(obj)` before passing `body` to `window.lmui.call()` | Pass a plain JS object as `body` — `lmui.js` serializes JSON automatically |

### Required Test Suites Before Shipping Any Pane or Access Change
- **`lm-assist/core`**:
  - `npx tsx --test src/ui-pages/local-tier/__tests__/grants.test.ts`
  - `npx tsx --test src/hub-client/__tests__/relay-pane-grants.test.ts`
  - `npx tsx --test src/__tests__/lmui-shim-identity.test.ts src/__tests__/ui-shim-sync.test.ts`
  - `npx tsx --test src/__tests__/ui-pages-one-time-url.test.ts`
- **`LangMartDesign/ui-gateway`** (on Linux host with deps installed):
  - `npm run build && npm test` (especially `one-time-entry.test.ts`, `api-key.test.ts`, `product-scope.test.ts`, `admin-only-scope.test.ts`)

---

## Related Documentation
- [ui-panes-deploy.md](./ui-panes-deploy.md) — Pane deployment, `lmui.js` shim drift sync, and `assist-web` vs `lm-assist` serving rails
- [ai-ui-kit-design.md](./ai-ui-kit-design.md) — Cross-UI `origin` provenance envelope and `lmui-kit` shared primitives
- [components.md](./components.md) — Full `lm-assist` component & route map
- MCP Playbooks & Maps: `guide("ui-pages")` (Claude `/assist-content` map) and `guide("ui-access")` (Gemini `/gemini-playbooks` map, shipped in `bootstrap()`)
- `LangMartDesign/ui-spec/SPEC.md` — Normative Pluggable UI Specification (PUIS)
- `LangMartDesign/docs/UI-ACCESS-MODES-IMPLEMENTATION-GUIDE.md` — Gateway-side companion guide
