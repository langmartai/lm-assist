# assist-file-preview

Responsive, multi-format **Selected-File Remote Preview** pane for `lm-assist` Universal UI.

## Security Model & Grants

This pane is strictly **read-only** and holds only **two exact leaf `GET` rules** in `lmui.config.json`:

```json
[
  { "service": "node", "pathPrefix": "/file-preview/sets/*", "verbs": ["GET"], "exact": true },
  { "service": "node", "pathPrefix": "/file-preview/sets/*/items/*", "verbs": ["GET"], "exact": true }
]
```

It cannot:
- create preview sets (`POST /file-preview/sets`),
- list other preview sets (`GET /file-preview/sets`),
- delete preview sets (`DELETE /file-preview/sets/:setId`),
- browse directories or request arbitrary disk paths.

## Viewer Registry

`assets/app.js` exposes `window.assistFilePreview.registerViewer(kind, { supportsZoom, render })`:

- **`image`** (Phase 1): Authenticated blob loading, zoom (`+`/`-`/wheel/pinch/double-tap), pan, 90° rotation, swipe next/prev, keyboard shortcuts (`←`/`→`/`Esc`/`0`/`R`), filmstrip thumbnails, and download.
- **`markdown` & `text`**: Safe plain-text rendering hooks (`textContent`, never `innerHTML`) ready to be extended with richer viewers.
- **`other`**: Metadata and download fallback.

## Usage

Create a preview set using the `preview_files` MCP tool (included in the `gemini` profile), then open the returned `url` (via `ui-gateway` on `langmart.ai`) or LAN `localUrl` on Desktop, iPad, or Mobile.

## Deploy

Copy into the node's lmui apps directory and register it with `ui_register` (or `lmui register`):

```bash
cp -r ui-apps/assist-file-preview ~/.lmui/apps/assist-file-preview
```

Keep `assets/lmui.js` byte-identical with `ui-apps/assist-backlog/assets/lmui.js`.
