# Cross-UI Conversation Association (`origin`) & `lmui-kit` Design Spec

> Canonical design specification for all AI-initiated, interactive Universal UI panes in `lm-assist` (`assist-file-preview`, diff review, decision flows, edit-before-run approvals, plan DAG editors, and future interactive surfaces).

## 1. Motivation

AI-initiated Universal UI panes bridge rich visual interaction (image annotation, side-by-side comparison, structured review) with an active AI conversation. Without explicit provenance and shared shell primitives, panes suffer from:

- **Context loss** — users switching between tabs, devices (Desktop / iPad / Phone), or multiple AI chats cannot tell in two seconds which conversation spawned the pane or what the AI is waiting on.
- **Opaque lifecycle** — users cannot tell whether drafts are saved, whether a handoff code is still active, whether the AI has already consumed it, or how close the pane is to TTL expiry.
- **Duplicated chrome** — each pane reinvents headers, countdown badges, modal receipts, and mobile ergonomics from scratch.

This spec establishes:
1. Seven cross-UI design principles for all interactive panes.
2. The Core `UiOriginContext` provenance envelope, strict zero-leak sanitizer, lifecycle state machine, and reverse lookup index (`core/src/ui-pages/origin.ts`).
3. The zero-build `lmui-kit` browser primitive library (`ui-apps/_shared/lmui-kit.js` + `lmui-kit.css`).

---

## 2. The 7 Cross-UI Design Principles

### Principle 1 — Two-Second Orientation (Conversation-First Chrome)
Every AI-initiated pane opens with a compact, single-line **Conversation Provenance Header** above the pane's primary toolbar:
- **Surface badge** identifying the originating AI client (`Gemini Web`, `Antigravity`, `Claude Code`, `Claude.ai`, `Cowork`, or `MCP`).
- **Sanitized conversation title** (plus optional linked `taskTitle` and `turnLabel`).
- **Relative creation timestamp** (e.g., `just now`, `4m ago`).
- **Live lifecycle pill** reflecting the current state (`Active`, `Draft Saved`, `Handoff Ready`, `Consumed by AI`, or `Expired`).
- **`Back to Chat ↗` link** when a validated safe `returnUrl` is available (omitted in strict external-share mode).
- **Collapsible `aiIntent` brief strip** (1–2 lines) stating what the AI is waiting on from the user, collapsible to reclaim vertical space on mobile.

### Principle 2 — Zero-Leak & `exact: true` Leaf Grants by Default
- Panes receive **only** explicit `exact: true` leaf grants in `lmui.config.json` (and single-resource `grantOverride` rules for one-time entry URLs).
- **Zero leakage** across pane JSON, DOM, HTTP headers, downloads, and error messages:
  - Never expose disk paths (Windows `C:\...`, UNC `\\...`, POSIX `/Users/...`, `/home/...`, `/tmp/...`), original filenames, parent folders, email addresses, API tokens/keys, or raw internal UUIDs.
  - All `UiOriginContext` text fields pass through a strict server-side sanitizer before storage and serialization.
  - **Strict external-share mode** (`strictExternalShare: true`) redacts `conversationTitle` and `taskTitle` to neutral labels (e.g. `"AI Session"`) and strips `returnUrl` completely.
  - Pane-facing error responses map strictly to fixed safe codes (`SET_NOT_FOUND`, `ITEM_UNAVAILABLE`, `INTERNAL_ERROR`).

### Principle 3 — Structured Receipts Over Raw Scraped Text
- User actions produce typed, persisted payloads (normalized `[0, 1]` coordinates, structured comments, explicit selections) and one-time cryptographic handoff receipts (`fpc_...`).
- Handoff modals clearly name the target conversation when `origin` is present (e.g., *"Ready for Gemini Web — Photo Lighting Review"*).
- Once consumed by the AI (`consumed_by_ai`) or expired (`expired`), the pane displays an unmistakable receipt banner so users never wonder whether the AI received their feedback.

### Principle 4 — Shared `lmui-kit` Shell Primitives Alongside `assets/lmui.js`
- Panes remain **plain ES5-compatible JS + CSS** with **zero bundler required** and **relative asset paths only** (`assets/lmui.js`, `assets/lmui-kit.js`, `assets/lmui-kit.css`, `assets/app.js`, `assets/app.css`) so they work identically under both the hub gateway (`/ui/<id>/...`) and local LAN tier.
- `assets/lmui.js` stays **byte-identical** across every pane in `ui-apps/*` (enforced by `core/src/__tests__/lmui-shim-identity.test.ts`).
- Shared UI kit primitives live canonically in `ui-apps/_shared/lmui-kit.js` and `ui-apps/_shared/lmui-kit.css` and are synced into each adopting pane's `assets/` directory (verified by unit tests).

### Principle 5 — Dual-Mode Ergonomics (Desktop Keyboard + Mobile/iPad Touch)
- **Desktop**: full keyboard navigation (`←`/`→`, `Esc`, `+`/`-`/`0`, `R`, `V`/`B`/`P`/`L`, `Ctrl/Cmd+Z`, `Ctrl/Cmd+Y`), wheel zoom, `Shift` range select, `Ctrl/Cmd` toggle select.
- **Mobile & iPad**: `viewport-fit=cover` with `env(safe-area-inset-*)` padding, thumb-reachable sticky bottom trays/bars, non-conflicting 2-finger pinch-zoom vs. 1-finger annotation, long-press selection, and `>=44px` minimum tap targets on touch viewports.

### Principle 6 — Non-Destructive Auto-Saved Drafts
- Comments, notes, and annotations persist non-destructively (never mutating original source files) via debounced and immediate auto-save.
- Every editable panel displays an explicit save-state pill (`Saving…` → `Saved` / `Save failed`) and provides Undo/Redo (`Ctrl+Z` / `Ctrl+Y`) for destructive canvas edits.

### Principle 7 — Explicit Lifecycle & Expiry State Machine
Every interactive pane follows a single, deterministic lifecycle:

```text
Loading ──► Active (waiting_for_user) ──► Draft Saved (local edits saved)
                                      │
                                      ▼
                                Handoff Ready (handoff_ready)
                                  │         │
                                  ▼         ▼
                          Consumed by AI   Expired (expired)
                         (consumed_by_ai)
```

- **Amber warning (`< 5m` / `300s`)**: When TTL drops below 5 minutes, expiry badges shift to amber warning styling to prompt completion.
- **Hard expiry (`<= 0s`)**: Expiry badges show `Expired`, lifecycle transitions to `expired`, and submit/handoff buttons disable cleanly with an explanatory receipt state.

---

## 3. Core `UiOriginContext` Schema (`core/src/ui-pages/origin.ts`)

### 3.1 TypeScript Interface

```ts
export type UiOriginSurface =
  | 'gemini-web'
  | 'antigravity'
  | 'claude-code'
  | 'claude-ai'
  | 'cowork'
  | 'mcp';

export type UiHandoffStatus =
  | 'waiting_for_user'
  | 'handoff_ready'
  | 'consumed_by_ai'
  | 'expired';

export interface UiOriginContext {
  surface: UiOriginSurface;
  conversationTitle: string;
  taskTitle?: string;
  aiIntent?: string;
  turnLabel?: string;
  createdAt: number; // epoch ms
  returnUrl?: string;
  handoffStatus: UiHandoffStatus;
}

export interface UiOriginInput {
  surface?: UiOriginSurface | string;
  conversationTitle?: string;
  taskTitle?: string;
  aiIntent?: string;
  turnLabel?: string;
  createdAt?: number;
  returnUrl?: string;
  handoffStatus?: UiHandoffStatus;
  /** Internal-only lookup key (NEVER serialized into pane JSON or DOM). */
  conversationKey?: string;
  /** Internal-only task lookup key (NEVER serialized into pane JSON or DOM). */
  taskId?: string;
  /** Redact titles to neutral labels and omit returnUrl for external sharing. */
  strictExternalShare?: boolean;
}
```

### 3.2 Zero-Leak Sanitization Rules

`sanitizeOriginContext(input, opts)` enforces:
1. **Surface normalization**: Accepts only the 6 canonical `UiOriginSurface` values (case-insensitive / alias-mapped, defaulting to `'mcp'`).
2. **Text scrubbing** (`sanitizeOriginText`):
   - Strips ASCII control characters (`\x00-\x1f`, `\x7f`).
   - Strips email addresses (`user@domain.tld`).
   - Strips Windows drive paths (`C:\...`), UNC paths (`\\server\share\...`), and POSIX home/system paths (`/Users/...`, `/home/...`, `/tmp/...`, `/var/...`, `/etc/...`, `/opt/...`, `/root/...`).
   - Strips secret/token patterns (`sk-...`, `ghp_...`, `gho_...`, `Bearer ...`, `xoxb-...`, `AIza...`, `fpc_...`, `gtk_...`, `AKIA...`, long hex/base64 secrets).
   - Strips raw UUIDs (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`).
   - Collapses whitespace and bounds length: `conversationTitle` <= 96 chars, `taskTitle` <= 96 chars, `aiIntent` <= 280 chars, `turnLabel` <= 32 chars.
   - Falls back to a neutral label (`"AI Session"`) if empty after scrubbing.
3. **Strict external-share redaction** (`strictExternalShare: true`):
   - Replaces `conversationTitle` with `"AI Session"`.
   - Omits `taskTitle` and `returnUrl`.
   - Keeps sanitized `aiIntent` (still scrubbed of paths/emails/secrets/UUIDs) and `handoffStatus`.
4. **`returnUrl` validation** (`sanitizeReturnUrl`):
   - Allows only `https://` URLs on safe known chat hosts or `http://127.0.0.1:*` / `http://localhost:*` local deep links.
   - Rejects `javascript:`, `data:`, `file:`, `vbscript:`, credentials-in-URL (`user:pass@`), and control characters.
   - Omitted entirely when invalid or in `strictExternalShare` mode.
5. **Internal correlation keys**:
   - `conversationKey` and `taskId` are kept strictly server-side in the Core reverse index and **never** appear in `UiOriginContext` returned to panes.

### 3.3 Automatic Lifecycle Transitions

In `file-preview`:
- **`createSet()`**: Initializes `origin.handoffStatus = 'waiting_for_user'` (when `origin` is provided).
- **`POST /file-preview/sets/:setId/handoff`**: Transitions the set's `origin.handoffStatus` to `'handoff_ready'`.
- **`POST /file-preview/handoff/consume`**: Transitions the set's `origin.handoffStatus` to `'consumed_by_ai'` (even if the set has other handoffs, consuming records AI receipt).
- **TTL expiry**: When `expiresAtMs <= now` (or queried after expiry), status resolves to `'expired'`.

### 3.4 Reverse Conversation / Task Index

Core exposes a read helper on `FilePreviewStore` (`listSetsByOrigin({ conversationKey?, taskId?, surface? })`) and an internal-only Core query filter on `GET /file-preview/sets?conversationKey=...&taskId=...&surface=...` (never granted to panes) so conversations, tasks, and dashboards can inspect all preview sets they spawned along with live `handoffStatus` and expiry metadata.

---

## 4. `lmui-kit` Shared Browser Module Contract

### 4.1 Files & Serving Convention
- Canonical source:
  - `ui-apps/_shared/lmui-kit.js`
  - `ui-apps/_shared/lmui-kit.css`
- Pane copies (synced identically into each adopting pane):
  - `ui-apps/<pane>/assets/lmui-kit.js`
  - `ui-apps/<pane>/assets/lmui-kit.css`
- Loaded in `index.html` with relative paths before `assets/app.js`:
  ```html
  <link rel="stylesheet" href="assets/lmui-kit.css">
  <link rel="stylesheet" href="assets/app.css">
  ...
  <script src="assets/lmui.js"></script>
  <script src="assets/lmui-kit.js"></script>
  <script src="assets/app.js"></script>
  ```

### 4.2 Public JS API (`window.lmuiKit`)

All DOM rendering uses `document.createElement` and `textContent` exclusively (zero `innerHTML`).

| Function | Signature | Purpose |
|---|---|---|
| `getSurfaceMeta` | `(surface) => { id, label, shortLabel, tone }` | Maps `UiOriginSurface` to display label and badge tone. |
| `getLifecycleMeta` | `(status) => { id, label, tone, terminal }` | Maps lifecycle status (`loading`, `waiting_for_user`, `draft_saved`, `handoff_ready`, `consumed_by_ai`, `expired`) to pill text and tone. |
| `formatRelativeTime` | `(epochMs, nowMs?) => string` | Compact relative time (`just now`, `3m ago`, `2h ago`, `1d ago`). |
| `formatHandoffTarget` | `(origin, opts?) => string` | Formats target conversation label, e.g. `"Gemini Web — Portrait Review"` or `"Ready for Gemini Web — Portrait Review"`. |
| `computeTtlState` | `(expiresAt, nowMs?) => { remainingSec, expired, warning, label }` | Computes countdown state; `warning: true` when `0 < remainingSec < 300` (<5m amber state). |
| `renderConversationHeader` | `(container, origin, opts?) => HeaderHandle` | Renders the 1-line provenance bar (surface badge, title, optional task/turn badge, relative time, live lifecycle pill, safe `Back to Chat ↗` link) and collapsible `aiIntent` brief strip. Returns `{ updateStatus(status), updateTtl(expiresAt), destroy() }`. |
| `renderReceiptBanner` | `(container, status, opts?) => void` | Renders a clear post-submit `Consumed by AI` or `Expired` receipt banner with optional return-to-chat action. |
| `applyExpiryGuard` | `(expiresAt, opts) => { stop() }` | Ticks every second, updates countdown element, applies `.lmk-ttl-warn` (<5m) / `.lmk-ttl-expired` (<=0s), disables configured submit buttons on expiry, and invokes `onExpire()`. |

---

## 5. Reference Retrofit: `assist-file-preview`

`assist-file-preview` serves as the reference implementation of this spec:
1. Mounts `lmuiKit.renderConversationHeader()` in `#origin-bar` above `.fp-header` whenever `set.origin` is present (hidden gracefully for legacy sets without `origin`).
2. Tracks live lifecycle state (`Loading` → `Active` → `Draft Saved` on comment/annotation save → `Handoff Ready` after minting → `Consumed by AI` when refreshed after AI consume → `Expired` on TTL expiry).
3. Applies `<5m` amber TTL warnings on both the header countdown and handoff modal countdown, and disables handoff submission on expiry.
4. Upgrades the Handoff Modal to display *"Ready for <Surface> — <Title>"* via `lmuiKit.formatHandoffTarget(origin)`, plus a `Back to Chat ↗` button when `origin.returnUrl` is set, and renders `Consumed by AI` / `Expired` receipt banners when terminal.
5. Preserves all 4 exact leaf grants in `lmui.config.json` and `buildFilePreviewGrantOverride(setId)` with zero grant widening and zero filename/path leakage.

---

## 6. Adoption Checklist for Future Interactive Panes

1. Declare only `exact: true` leaf grants in `lmui.config.json` and add `must`/`mustNot` assertions to `core/src/ui-pages/local-tier/__tests__/grants.test.ts`.
2. Accept optional `origin?: UiOriginInput` in the Core store/route and sanitize via `sanitizeOriginContext()`.
3. Copy canonical `assets/lmui.js`, `assets/lmui-kit.js`, and `assets/lmui-kit.css` into the pane's `assets/` directory.
4. Mount `lmuiKit.renderConversationHeader()` at the top of the pane and drive its lifecycle pill on draft save, handoff, consume, and expiry.
5. Ensure mobile `viewport-fit=cover`, safe-area padding, and `>=44px` touch targets.
6. Verify zero leakage (no paths, filenames, emails, tokens, or raw UUIDs in JSON, DOM, headers, or errors).
