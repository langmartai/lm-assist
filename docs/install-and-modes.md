# Install, upgrade, and dev-vs-prod running modes

> Read before installing on a new host, changing upgrade flow, or debugging which environment is serving. Per-case process detail: [build-pack-install-upgrade.md](./build-pack-install-upgrade.md).
>
> Split out of the repo [CLAUDE.md](../CLAUDE.md) so it is read on demand instead of loaded into every session. Content is unchanged.

### Install/upgrade sources (published vs custom)

Every surface supports both: **published** (`lm-assist@latest`/`@<ver>` from npm) and **custom** (a GitHub-Release tgz, `github:…#ref`, a local `.tgz`, or a source build). The current install is tracked in `~/.lm-assist/install-source.json` (`{kind:'published'|'custom',source,version}`) and shown by `lm-assist version`, `GET /dev-mode/check-update` (`currentSource`/`isCustomBuild`), and the Settings UI. `lm-assist version` only prompts an upgrade when npm latest is GREATER (no downgrade nudges) and warns when on a custom build. Installers (`install.sh`/`install.ps1`) prefer the prebuilt GitHub-Release tgz for the ref, fall back to source-build, and take `--published [<ver>]` for the registry. CLI: `lm-assist upgrade --from <tgz|dir|version|github:…#ref|release-url>`.

### Running Modes: npm Package vs Dev Repo

lm-assist has two independent environments that can run simultaneously on separate ports:

- **Prod (npm package)**: Managed by `lm-assist start/stop/restart`. Runs on ports 3100/3848. Do not modify.
- **Dev (this repo)**: Managed by `./core.sh start/stop/restart`. Runs on ports 3200/3948. Use for development and testing.

The `devModeEnabled` flag in `~/.claude-code-config.json` controls which environment the **MCP server, hook, and statusline** talk to. The Settings → Experiment → Developer Mode toggle switches it.

| `devModeEnabled` | MCP/Hook/Statusline target | Effect |
|-------------------|---------------------------|--------|
| `false` (default) | Prod API (:3100) | Normal operation — plugin tools use the npm-installed prod services |
| `true` | Dev API (:3200) | Plugin tools switch to the dev repo services for testing |

**Important:** `devModeEnabled` only affects which API port the MCP/hook/statusline connect to. It does NOT change which services are running — prod and dev run independently on their own ports.

#### Component launch paths

| Component | Prod (`lm-assist start`) | Dev (`./core.sh start`) |
|-----------|--------------------------|-------------------------|
| **Core API** | `<npm-root>/lm-assist/core/dist/cli.js` → :3100 | `<repo>/core/dist/cli.js` → :3200 |
| **Web UI** | `<npm-root>/lm-assist/web/` → :3848 | `<repo>/web/` → :3948 |
| **MCP Server** | Always runs from plugin cache (`${CLAUDE_PLUGIN_ROOT}`) | Same binary — `devModeEnabled` switches target port |
| **Hook** | Always runs from plugin cache (`${CLAUDE_PLUGIN_ROOT}`) | Same binary — `devModeEnabled` switches target port |
| **Statusline** | `<npm-root>/lm-assist/core/hooks/statusline-worktree.js` | `<repo>/core/hooks/statusline-worktree.js` |

Where `<npm-root>` = e.g. `~/.nvm/versions/node/v20.19.6/lib/node_modules` and `<repo>` = e.g. `/home/ubuntu/lm-assist`.

#### How mode switching works

1. `bin/lm-assist.js` → `getProjectRoot()` checks `~/.claude-code-config.json`
2. If `devModeEnabled && devRepoPath` → uses repo path; otherwise → uses npm package path (`path.dirname(path.dirname(__filename))`)
3. `core/src/service-manager.ts` → same logic in `getRepoRoot()`
4. Both Core API and Web UI resolve their working directory from this root
5. The MCP server and hook always run from the plugin cache (`${CLAUDE_PLUGIN_ROOT}`); they read `devModeEnabled` from config to determine which API port to call (3200 dev / 3100 prod)

#### Upgrade methods

| Method | Command | What it does |
|--------|---------|-------------|
| **Web UI** | Settings → Experiment → "Check for Updates" → "Upgrade" | `POST /dev-mode/upgrade` → spawns detached `core/scripts/upgrade.js` |
| **CLI** | `lm-assist upgrade` | Runs `core/scripts/upgrade.js` in foreground with live output |

**Upgrade script steps** (`core/scripts/upgrade.js`):
1. `claude plugin install lm-assist@langmartai` — update plugin cache (MCP, hooks, slash commands)
2. `fuser -k 3100/tcp && fuser -k 3848/tcp` — kill prod services
3. `npm install -g lm-assist@latest` — update npm package
4. Wait 2s
5. `lm-assist start` — restart services

Log file: `~/.cache/lm-assist/upgrade.log`

### Scoped & Smart Service Management (`start` / `stop` / `restart` / `status`)

Both `lm-assist` (prod CLI, ports `3100`/`3848`) and `./core.sh` (dev repo CLI, ports `3200`/`3948`) support microkernel-aware scoped lifecycle management while falling back gracefully on monolithic hosts (where `/components` returns `404`):

| Target | Aliases / Flags | Effect |
|---|---|---|
| *(default on `restart`)* | `smart`, `--smart`, `--auto` | Compares content-hash build fingerprints (`kernelHash`, `nonKernelHash`, `webBuildId`) in `~/.cache/lm-assist/runtime-fingerprint-{prod,dev}.json` (falling back to src/dist mtime). Keeps `lm-kernel` running (Hub WS & MCP preserved) whenever kernel files are unchanged. |
| `non-kernel` | `nonkernel`, `workers`, `apps`, `--non-kernel`, `--no-kernel` | Optional component workers + Web UI only. Leaves `lm-kernel` untouched. |
| `components` | `component`, `--components` | Optional component workers only (neither `lm-kernel` nor Web UI). |
| `kernel` | `core`, `api`, `--kernel`, `--core` | Core / `lm-kernel` process only. Preserves `lm-kernel` launch mode if already running as `lm-kernel`. |
| `web` | `ui`, `--web`, `--ui` | Next.js Web UI only. |
| `hub` | `--hub` | Hub WebSocket client connect/disconnect/reconnect. |
| `all` | `full`, `--all`, `--full` | Kernel + Web UI (default for `start`/`stop`; forced full restart on `restart all`). |
| `<component-id>` | `--component <id>`, `--only <t1,t2>` | Specific optional component(s) via `/components/:id/{start,stop,restart,rebuild}` (e.g., `scheduler-mission`, `browser-bridges`). |

Useful flags: `--dry-run` (preview smart/scoped plan without mutating services), `--rebuild` (run `/components/:id/rebuild` before hot-swap), `--all-components` / `--include-stopped` (include stopped optional workers), `--mode kernel|legacy` (choose Core launch mode), `--prod` / `--dev`, and `--json`.

```bash
lm-assist restart                          # Smart restart (keeps lm-kernel alive if unchanged)
lm-assist restart --dry-run                # Preview smart restart plan
lm-assist restart non-kernel               # Hot-restart active workers + Web only
lm-assist restart scheduler-mission        # Hot-restart a single optional component
lm-assist restart kernel                   # Force lm-kernel restart
lm-assist restart all                      # Force full restart (kernel + Web)
lm-assist start non-kernel                 # Start always-on workers + Web
lm-assist stop non-kernel                  # Stop running workers + Web (keep lm-kernel)
lm-assist status                           # Health + Kernel vs Non-Kernel component table
lm-assist status non-kernel                # Show optional workers only
lm-assist status scheduler-mission         # Show single component details
lm-assist status --json                    # Machine-readable status JSON

./core.sh restart                          # Smart restart on dev ports (builds outdated src first)
./core.sh restart non-kernel --dry-run     # Preview dev non-kernel restart
./core.sh status                           # Dev + Prod status with component tables
```

### Bootstrapping from the repo on a fresh host (dev + prod)

**One-command (recommended), per OS** — both run `scripts/preflight.js` first (Node>=20.9, git/npm, chokidar pin) then a prod install (CLI + services :3100/:3848); add `--dev`/`-Dev` for the dev ports (3200/3948):
- Linux/macOS: `curl -fsSL https://raw.githubusercontent.com/langmartai/lm-assist/main/install.sh | bash`
- Windows: `irm https://raw.githubusercontent.com/langmartai/lm-assist/main/install.ps1 | iex`
- Diagnose anytime: `lm-assist doctor` (runs the same preflight; `--json` for machine output).
- Node policy is **guidance-only**: too-old Node prints the nvm / nvm-windows / fnm upgrade command and stops — it never changes your Node.

Verified end-to-end in a clean cloud **CCR** container (Node 22). This is the same procedure the MCP ships through `guide(topic="install")` / `bootstrap` (see `core/src/mcp-server/tools/guide.ts`) so a connector-only host with **no local lm-assist** can self-install. It's an npm **workspace** monorepo (`core` = Node API, `web` = Next.js 16). Requires **Node ≥ 20.9** (the Next 16 web build fails on 18). **Run every `npm` command from the repo ROOT** — workspaces hoist deps; installing inside `core/` or `web/` nests a `node_modules` that shadows the hoist (e.g. the wrong chokidar then resolves from `core/dist`).

**Dev (repo ports — API :3200, Web :3948), from the repo root:**
```bash
npm install --ignore-scripts          # plain `npm install` DIES on onnxruntime-node's native postinstall
                                       # (transitive via @huggingface/transformers / @lancedb):
                                       # "Cannot find module .../global-agent/.../index.js"
node -e "require('chokidar');console.log(require('chokidar/package.json').version)"   # must print 3.6.0, no throw
./core.sh build                        # core TS -> core/dist
./core.sh start                        # Core :3200, then builds + starts Web :3948
curl -s localhost:3200/health          # -> "runningFrom":"dev-repo"
curl -so /dev/null -w '%{http_code}\n' localhost:3948   # -> 307 (= up; see gotcha #3)
```

**Prod (CLI ports — API :3100, Web :3848), also from the repo root:**
```bash
npm pack                               # the `prepare` script builds core+web -> lm-assist-<ver>.tgz (~28 MB)
npm install -g ./lm-assist-*.tgz       # installs the `lm-assist` CLI + compiles native better-sqlite3 (~46s)
                                       # (CLI already there? -> lm-assist upgrade --from ./lm-assist-*.tgz)
lm-assist start                        # Core :3100 + Web :3848
curl -s localhost:3100/health          # -> "runningFrom":"npm"
```

Dev + prod run **simultaneously** — separate port spaces (3200/3948 vs 3100/3848), no conflict (`./core.sh status` shows both).

**Gotchas (verified in the container):**

| # | Gotcha | Symptom | Fix |
|---|--------|---------|-----|
| 1 | `onnxruntime-node` native postinstall (transitive via `@huggingface/transformers` / `@lancedb`) | `npm install` dies: `Cannot find module .../global-agent/.../index.js` | **dev:** `npm install --ignore-scripts`. **prod** (`npm install -g ./tgz`) does NOT need it — the prod-only dep tree installs clean. |
| 2 | `--ignore-scripts` skips the better-sqlite3 native build | `better-sqlite3/build/Release/better_sqlite3.node` absent | Core still boots healthy (sqlite is lazy / worker-thread loaded); only matters if you use the SQL data backend. The prod global-install compiles it anyway. |
| 3 | `./core.sh` web "Failed to start" / "Not Running" | the probe wants 200 on `/`, but the app **307-redirects** `/` → `/sessions` | False negative — ignore it; `curl :3948` → 307 means it's up. |
| 4 | chokidar must be `^3.6.0` (see the pin section in CLAUDE.md) | **v5** is ESM-only → `ERR_REQUIRE_ESM` → Core never binds :3200/:3100 (v4 is dual-format but unvalidated here) | the repo + its `npm pack` tgz carry the pin (safe). Only `npm install -g lm-assist@latest` from the registry re-breaks it. |
| 5 | `lm-assist upgrade` (no flag) reinstalls from npm | overwrites a local-tgz / source build with npm `latest` (possibly older / chokidar-broken) | use `lm-assist upgrade --from ./<tgz>` to keep your source build. |
| 6 | **Git source-build is unsupported** — `npm install -g github:…#ref`, `lm-assist upgrade --from github:…`, and `node_upgrade({ref})` all clone-and-build, running a full dep install **with scripts** that DIES on onnxruntime-node's postinstall (`global-agent` MODULE_NOT_FOUND). | `node_upgrade`/`lm-assist upgrade` from a git ref restarts the node on the OLD build (no LinkedIn/whatever change lands). | **Deploy a prebuilt tarball, never a git ref.** Build it with `./core.sh pack` (= `npm install --ignore-scripts && npm pack`), then `npm install -g ./<tgz>` or `node_upgrade source=<abs .tgz on the target node>` (its Windows EBUSY robocopy fallback handles the in-use install dir). |
| 7 | **`node_upgrade` with no `node` hits the hub's DEFAULT node** — the most-recently-connected one, chosen at the hub (`assist-api /internal/mcp-relay`), which this repo cannot change. Measured 2026-07-28: the default resolved to the Windows box while the caller was working on 117. | An upgrade replaces the build on a machine you never named, and the `⟦…⟧` provenance footer only tells you *after* its services have restarted. | `node_upgrade` now **refuses** a call with no `node`, and refuses one that lands on a node other than the one named (hub fallback, or the node belongs to the other connector's fleet). Always pass `node=<hostId \| hostname from list_nodes>`. It also echoes hub/cluster/node/current→intended build *before* dispatching. |
| 8 | A local `.tgz` `source` that does not exist on the target is **destructive, not inert** — `upgrade.js` `resolveSource()` falls through to an npm spec, and `main()` kills every service (step 2) *before* installing (step 3). | The node is left with Core/Web down and no new build, while the tool already answered `Upgrade started` (the route spawns detached with `stdio:'ignore'` and cannot see the child die). | `node_upgrade` now checks the path exists **on the target** before dispatching. `source` is a path on the machine being upgraded, not the one you are calling from — build it there with `./core.sh pack` or copy it across. URLs and `github:` specs are not disk-checked. |

The hub is a **separate, user-confirmed step**: bootstrapping writes no hub credentials and connects to nothing — `lm-assist setup --key <KEY>` runs only on explicit user instruction (both Core instances report Hub Client *Not configured* until then, and the local services still work).
