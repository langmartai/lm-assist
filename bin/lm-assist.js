#!/usr/bin/env node

/**
 * LM Assist CLI — Cross-platform service manager
 *
 * Usage:
 *   lm-assist start [target]    Start services (all|kernel|non-kernel|components|web|<component-id>)
 *   lm-assist stop [target]     Stop services (non-kernel keeps lm-kernel alive)
 *   lm-assist restart [target]  Smart restart (default) or scoped restart
 *   lm-assist status [target]   Show service & component status (--json supported)
 *   lm-assist logs [core|web]   View service logs
 *   lm-assist version           Show version info
 *   lm-assist storage           Show storage usage
 *   lm-assist log               Show recent hook and MCP logs
 *   lm-assist setup --key KEY   Connect to cloud with API key
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

// Loopback API token — the Core gates every endpoint except /health behind the
// x-api-key header. dev+prod share <dataDir>/api-token, so one token works for both.
function lmAuthHeader() {
  try {
    const dir = process.env.LM_ASSIST_DATA_DIR || path.join(os.homedir(), '.lm-assist');
    const t = fs.readFileSync(path.join(dir, 'api-token'), 'utf8').trim();
    if (t) return { 'x-api-key': t };
  } catch { /* no token file */ }
  return {};
}

// Coerce an API error (string, or a framework {code,message} envelope from an
// older core that predates these routes) into a readable line.
function errText(json) {
  const e = json && json.error;
  if (typeof e === 'string') return e;
  if (e && typeof e.message === 'string') return e.message;
  return e ? JSON.stringify(e) : 'unknown error';
}

/** Always returns the npm package path (prod). Dev mode no longer switches this. */
function getProjectRoot() {
  const fromFilename = path.dirname(path.dirname(__filename));
  if (fromFilename.includes('node_modules')) {
    return fromFilename;
  }
  return findNpmPackage() || fromFilename;
}

/** Read devModeEnabled + devRepoPath from ~/.claude-code-config.json */
function getDevConfig() {
  try {
    const cfgPath = path.join(os.homedir(), '.claude-code-config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    return {
      enabled: !!cfg.devModeEnabled,
      repoPath: cfg.devRepoPath || null,
    };
  } catch {
    return { enabled: false, repoPath: null };
  }
}

function findNpmPackage() {
  // Derive npm global root from node executable path (no process spawn needed)
  // e.g. C:\nvm4w\nodejs\node.exe → C:\nvm4w\nodejs\node_modules\lm-assist
  //      /usr/local/bin/node → /usr/local/lib/node_modules/lm-assist
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'lm-assist'),            // Windows (nvm4w, standard)
    path.join(nodeDir, '..', 'lib', 'node_modules', 'lm-assist'), // Linux/macOS
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'core', 'dist', 'service-manager.js'))) {
      return candidate;
    }
  }
  return null;
}

const projectRoot = getProjectRoot();
const smPath = path.join(projectRoot, 'core', 'dist', 'service-manager');

// Lazy-load service-manager (compiled TypeScript)
let sm;
function loadSm() {
  if (sm) return sm;
  try {
    sm = require(smPath);
    return sm;
  } catch (err) {
    console.error('Error: Could not load service-manager. Is the core built?');
    console.error(`  Expected: ${smPath}.js`);
    console.error(`  Run: cd ${projectRoot} && npm run build:core`);
    process.exit(1);
  }
}

/** True only when npm `latest` is numerically GREATER than `installed` (no downgrade prompts). */
function isNpmGreater(installed, latest) {
  if (!installed || !latest) return false;
  const a = String(installed).split('.').map((n) => parseInt(n, 10) || 0);
  const b = String(latest).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (y > x) return true;
    if (y < x) return false;
  }
  return false;
}

// Lazy-load lifecycle-scope helpers (prefer this bin's own build over global fallback)
let lsMod;
function loadLifecycleScope() {
  if (lsMod) return lsMod;
  const own = path.join(path.dirname(path.dirname(__filename)), 'core', 'dist', 'lifecycle-scope.js');
  const fallback = path.join(projectRoot, 'core', 'dist', 'lifecycle-scope.js');
  lsMod = require(fs.existsSync(own) ? own : fallback);
  return lsMod;
}

// Get command from argv
const command = process.argv[2] || 'help';
const args = process.argv.slice(3);

// Test hatch: require() with LM_ASSIST_NO_RUN=1 exports helpers and skips CLI execution.
if (process.env.LM_ASSIST_NO_RUN === '1') {
  module.exports = {
    isNpmGreater,
    missingProfileHelpers,
    parseLifecycleArgs: (...a) => loadLifecycleScope().parseLifecycleArgs(...a),
  };
  return;
}

const validCommands = ['start', 'stop', 'restart', 'status', 'logs', 'upgrade', 'version', 'storage', 'log', 'setup', 'login', 'logout', 'colab', 'mcp', 'token', 'doctor', 'help'];

if (command === 'help' || command === '--help' || command === '-h') {
  console.log(`
lm-assist - LM Assistant CLI

Usage: lm-assist <command> [options]

Commands:
  start [target]     Start services (default: all). Targets: all|kernel|non-kernel|
                     components|web|hub|<component-id>. Options: --prod|--dev,
                     --all-components, --mode kernel|legacy, --dry-run, --json.
                     (Set LM_HTTPS=1 — env or .env — for the HTTPS terminator.)
  stop [target]      Stop services (default: all). Stopping non-kernel/components/web
                     keeps lm-kernel (Hub/MCP) alive. Options: --prod|--dev, --dry-run.
  restart [target]   Smart restart by default: keeps lm-kernel running when only
                     non-kernel workers or Web UI changed (content-hash fingerprint).
                     Targets: smart|non-kernel|components|web|kernel|hub|all|<id>.
                     Options: --rebuild, --all-components, --dry-run, --prod|--dev, --json.
  status [target]    Show service status and Kernel vs Non-Kernel component table
                     (optional target filter: all|kernel|non-kernel|components|web|<id>,
                     --prod|--dev, --json).
  logs [core|web]    View service logs (last 100 lines, --dev for dev logs)
  log [context|mcp]  View hook and MCP logs (default: both)
  version            Show installed, latest, and plugin versions
  doctor             Check this host's environment (Node>=20.9, git/npm, chokidar pin)
  storage            Show storage usage (~/.lm-assist/)
  storage clean      Delete all lm-assist data and start fresh (-y to skip confirm)
  setup --key KEY    Connect to cloud with an API key
  login [<keypack>]  Enroll this node by redeeming a one-time keypack;
                     or 'login --new-node' on an authed node to mint one.
                     On enroll, registers the hub MCP in Claude Code so new
                     sessions get the worker-role tools (--no-mcp to skip).
                     --mcp-profile P also writes 'lm-assist-P', pinned to that
                     tool loading profile ('lm-assist-hub' is unchanged).
  logout             Remove the hub key and disconnect this node
  mcp add --profile P [--stdio]
                     Add Claude Code entry 'lm-assist-P' pinned to profile P:
                     HTTP via the hub by default, --stdio for the local server.
  mcp remove --profile P
                     Remove that entry.
  mcp antigravity [status|add|remove] [--mode stdio|hub|both] [--profile P]
                     Manage Antigravity / agy CLI MCP servers in ~/.gemini/config/mcp_config.json
                     (alias: mcp agy). Supports local stdio and LangMart Hub proxy.
  mcp gemini [status|add|remove] [--mode stdio|hub|both] [--profile P]
                     Manage Google Gemini Desktop App & CLI MCP servers in ~/.gemini/settings.json
                     (aliases: mcp gemini-cli, mcp gemini-app). Supports local stdio and hub proxy.
  colab [status|login|usage|sessions|logout] [--auth oauth2|adc]
                     Manage Google Colab CLI auth, compute-unit credits, and running VM sessions.
  token rotate --now [--lan-key]
                     Revoke EVERY current api-token (no grace) and mint a new
                     one; --lan-key also replaces the LAN access key. Operator
                     action only, never automatic.
  token lan-key --regenerate
                     Replace the LAN access key (LAN browsers sign in again)
  token status       Token/LAN-key state: timestamps and counts, never a secret
  upgrade [--from S]  Upgrade lm-assist (npm + plugin + restart).
                     --from S installs a specific build instead of npm latest:
                       a local .tgz, an unpacked dir, a bare version, or any
                       npm/git spec. Omit for the published latest.
  help               Show this help message

Examples:
  lm-assist setup --key sk-abc123
  lm-assist login --new-node          # on an authed node: print a keypack
  lm-assist login lmkp_...            # on a fresh node: enroll with the keypack
  lm-assist logout
  lm-assist mcp add --profile basic   # Claude Code entry 'lm-assist-basic' (HTTP via the hub)
  lm-assist mcp add --profile basic --stdio
  lm-assist mcp remove --profile basic
  lm-assist start
  lm-assist start non-kernel
  lm-assist stop non-kernel
  lm-assist restart                          # smart (preserves lm-kernel if unchanged)
  lm-assist restart --dry-run                # preview smart restart plan
  lm-assist restart non-kernel               # hot-restart active workers + Web only
  lm-assist restart scheduler-mission        # hot-restart a single component worker
  lm-assist restart kernel                   # force lm-kernel restart
  lm-assist restart all                      # force full restart (kernel + web)
  lm-assist status
  lm-assist status non-kernel
  lm-assist status scheduler-mission
  lm-assist status --json
  lm-assist version
  lm-assist storage
  lm-assist log
  lm-assist log mcp
  lm-assist logs core
  lm-assist logs core --dev
  lm-assist upgrade
  lm-assist upgrade --from ./lm-assist-0.1.72.tgz
  lm-assist upgrade --from 0.1.72

More info: https://github.com/langmartai/lm-assist
`);
  process.exit(0);
}

if (!validCommands.includes(command)) {
  console.error(`Unknown command: ${command}`);
  console.error('Run "lm-assist help" for usage information');
  process.exit(1);
}

// Handle upgrade separately — doesn't need service-manager
if (command === 'upgrade') {
  console.log('Upgrading lm-assist...\n');
  const upgradeScript = path.join(path.dirname(path.dirname(__filename)), 'core', 'scripts', 'upgrade.js');
  if (!fs.existsSync(upgradeScript)) {
    console.error('Upgrade script not found at:', upgradeScript);
    process.exit(1);
  }
  // Copy to temp so the script doesn't hold a file lock on the npm package
  // directory (Windows EBUSY when npm tries to rename core/).
  const tmpScript = path.join(os.tmpdir(), `lm-assist-upgrade-${Date.now()}.js`);
  fs.copyFileSync(upgradeScript, tmpScript);
  const { execFileSync } = require('child_process');
  try {
    // Pass through upgrade args (e.g. `--from <tgz|dir|spec>`) so the user can
    // install a specific non-published build instead of npm latest.
    execFileSync(process.execPath, [tmpScript, ...args], {
      stdio: 'inherit',
      env: process.env,
      windowsHide: true,
    });
  } catch (err) {
    process.exit(err.status || 1);
  }
  process.exit(0);
}

// Token admin — runs in-process against this install's data dir; no service-manager
// and no running Core needed (a rotate is a file operation every Core picks up).
// __filename-relative like upgrade/doctor: projectRoot can resolve to the global npm
// package, which would run a different build's token code than this bin ships with.
if (command === 'token') {
  (async () => {
    try {
      const tokenAdmin = path.join(path.dirname(path.dirname(__filename)), 'core', 'dist', 'auth', 'token-admin.js');
      const { runTokenCommand } = require(tokenAdmin);
      process.exit(await runTokenCommand(args));
    } catch (err) {
      console.error(`Error: ${err.message || err}`);
      process.exit(1);
    }
  })();
  return;
}

// Handle doctor separately — just runs the preflight (no service-manager needed)
if (command === 'doctor') {
  // Use __filename-relative path (the repo containing bin/lm-assist.js),
  // matching the upgrade block's pattern — projectRoot may resolve to the
  // global npm package which lacks scripts/preflight.js.
  const preflight = path.join(path.dirname(path.dirname(__filename)), 'scripts', 'preflight.js');
  if (!fs.existsSync(preflight)) {
    console.error('Preflight script not found at:', preflight);
    console.error('(Run from a source checkout, or reinstall lm-assist.)');
    process.exit(1);
  }
  const { execFileSync } = require('child_process');
  try {
    execFileSync(process.execPath, [preflight, '--phase=post-clone', `--repo=${projectRoot}`, ...args], {
      stdio: 'inherit',
      env: process.env,
      windowsHide: true,
    });
  } catch (err) {
    process.exit(err.status || 1);
  }
  process.exit(0);
}

// ─── Helper: format bytes as human-readable ───
function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0) + ' ' + units[i];
}

// ─── Helper: recursively compute directory size ───
function dirSize(dirPath) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dirPath)) {
      const full = path.join(dirPath, entry);
      try {
        const st = fs.statSync(full);
        total += st.isDirectory() ? dirSize(full) : st.size;
      } catch { /* skip */ }
    }
  } catch { /* skip */ }
  return total;
}

// ─── Helper: read last N lines of a file ───
function tailFile(filePath, limit) {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.split('\n').filter(l => l.length > 0);
    return lines.slice(-limit);
  } catch {
    return [];
  }
}

// ─── Handle `version` — no service-manager needed ───
if (command === 'version') {
  // Installed version from package.json
  const pkgJsonPath = path.join(path.dirname(path.dirname(__filename)), 'package.json');
  let installedVersion = null;
  try {
    installedVersion = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8')).version;
  } catch { /* not found */ }

  console.log('lm-assist Version Info\n');
  console.log(`  Installed:  ${installedVersion || 'unknown'}`);

  // Install source (best-effort)
  let src = null;
  try { src = require(path.join(projectRoot, 'core', 'dist', 'utils', 'install-source.js')).readInstallSource(); } catch { /* ignore */ }
  if (src) console.log(`  Source:     ${src.source} (${src.kind}${src.kind === 'custom' ? ' build' : ''})`);

  // Latest version from npm registry
  try {
    const { execFileSync } = require('child_process');
    const latest = execFileSync('npm', ['view', 'lm-assist', 'version'], {
      encoding: 'utf-8', timeout: 15000, stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    console.log(`  Latest:     ${latest}`);
    if (installedVersion && latest && isNpmGreater(installedVersion, latest)) {
      console.log(`  Update:     Run "lm-assist upgrade" to update to ${latest}`);
      if (src && src.kind === 'custom') {
        console.log(`              (you're on a CUSTOM build — "lm-assist upgrade" installs npm latest and REPLACES it;`);
        console.log(`               use "lm-assist upgrade --from <your tgz/github ref>" to stay on a custom build)`);
      }
    }
  } catch {
    console.log('  Latest:     (could not check)');
  }

  // Plugin version
  try {
    const pluginsFile = path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json');
    const data = JSON.parse(fs.readFileSync(pluginsFile, 'utf-8'));
    const entries = data?.plugins?.['lm-assist@langmartai'];
    if (Array.isArray(entries) && entries.length > 0) {
      const entry = entries[entries.length - 1];
      console.log(`  Plugin:     ${entry.version || 'unknown'}`);
    } else {
      console.log('  Plugin:     (not installed)');
    }
  } catch {
    console.log('  Plugin:     (not installed)');
  }

  // Node.js version
  console.log(`  Node.js:    ${process.version}`);
  console.log(`  Platform:   ${process.platform} ${os.arch()}`);

  process.exit(0);
}

// ─── Handle `storage` — no service-manager needed ───
if (command === 'storage') {
  const dataDir = process.env.LM_ASSIST_DATA_DIR || path.join(os.homedir(), '.lm-assist');
  const subCommand = args[0]; // 'clean' or undefined

  // ─── storage clean: stop services and delete ~/.lm-assist ───
  if (subCommand === 'clean') {
    (async () => {
      const autoConfirm = args.includes('-y') || args.includes('--yes');

      if (!fs.existsSync(dataDir)) {
        console.log(`Data directory not found: ${dataDir}`);
        process.exit(0);
      }

      const totalSize = formatBytes(dirSize(dataDir));
      console.log(`\nlm-assist Storage Clean\n`);
      console.log(`  Data directory:  ${dataDir}`);
      console.log(`  Total size:      ${totalSize}\n`);
      console.log(`  WARNING: This will permanently delete all lm-assist data including:`);
      console.log(`    - Session cache (LMDB)`);
      console.log(`    - Knowledge documents and identifications`);
      console.log(`    - Vector store (LanceDB index)`);
      console.log(`    - Project settings and configuration`);
      console.log(`    - Logs\n`);

      if (!autoConfirm) {
        const readline = require('readline');
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        const ask = (q) => new Promise((resolve) => rl.question(q, resolve));

        const confirm1 = await ask(`Are you sure you want to delete ${dataDir}? Type 'yes' to confirm: `);
        if (confirm1.trim() !== 'yes') {
          console.log('Cancelled.');
          rl.close();
          process.exit(0);
        }

        const confirm2 = await ask(`Confirm again — type 'yes' to permanently delete all data: `);
        if (confirm2.trim() !== 'yes') {
          console.log('Cancelled.');
          rl.close();
          process.exit(0);
        }
        rl.close();
      } else {
        console.log(`Auto-confirming with -y flag`);
      }

      // Stop services on all known ports
      console.log(`\nStopping services...`);
      const { execFileSync } = require('child_process');
      for (const p of ['3100', '3848', '3200', '3948']) {
        try { execFileSync('fuser', ['-k', `${p}/tcp`], { stdio: 'ignore' }); } catch { /* ok */ }
      }

      // Brief wait for processes to exit
      await new Promise(r => setTimeout(r, 1000));

      console.log(`Deleting ${dataDir}...`);
      fs.rmSync(dataDir, { recursive: true, force: true });
      console.log(`Done. All lm-assist data deleted. Services will rebuild on next start.\n`);

      process.exit(0);
    })();
    return; // Prevent falling through to storage usage display
  }

  // ─── storage (no subcommand): show usage ───
  if (!fs.existsSync(dataDir)) {
    console.log(`lm-assist Storage\n`);
    console.log(`  Data directory not found: ${dataDir}`);
    process.exit(0);
  }

  console.log(`lm-assist Storage (${dataDir})\n`);

  let totalSize = 0;
  try {
    const entries = fs.readdirSync(dataDir).sort();
    for (const name of entries) {
      const fullPath = path.join(dataDir, name);
      try {
        const st = fs.statSync(fullPath);
        if (st.isDirectory()) {
          const size = dirSize(fullPath);
          totalSize += size;
          let fileCount = 0;
          try { fileCount = fs.readdirSync(fullPath).length; } catch {}
          console.log(`  ${name}/`.padEnd(30) + `${formatBytes(size).padStart(10)}  (${fileCount} items)`);
          // Show children one level deep (cap at 20 to avoid flooding)
          try {
            const children = fs.readdirSync(fullPath).sort();
            const maxShow = 20;
            const shown = children.slice(0, maxShow);
            for (const child of shown) {
              const childPath = path.join(fullPath, child);
              try {
                const cst = fs.statSync(childPath);
                const csize = cst.isDirectory() ? dirSize(childPath) : cst.size;
                const suffix = cst.isDirectory() ? '/' : '';
                console.log(`    ${child}${suffix}`.padEnd(28) + `${formatBytes(csize).padStart(10)}`);
              } catch { /* skip */ }
            }
            if (children.length > maxShow) {
              console.log(`    ... and ${children.length - maxShow} more`);
            }
          } catch { /* skip */ }
        } else {
          totalSize += st.size;
          console.log(`  ${name}`.padEnd(30) + `${formatBytes(st.size).padStart(10)}`);
        }
      } catch { /* skip */ }
    }
  } catch (e) {
    console.error(`  Error reading directory: ${e.message}`);
    process.exit(1);
  }

  console.log('  ' + '-'.repeat(38));
  console.log(`  Total`.padEnd(30) + `${formatBytes(totalSize).padStart(10)}`);

  process.exit(0);
}

// ─── Handle `log` — no service-manager needed ───
if (command === 'log') {
  const dataDir = process.env.LM_ASSIST_DATA_DIR || path.join(os.homedir(), '.lm-assist');
  const contextLogPath = path.join(dataDir, 'logs', 'context-inject-hook.log');
  const mcpLogPath = path.join(dataDir, 'logs', 'mcp-calls.jsonl');

  const filter = args.find(a => ['context', 'mcp'].includes(a));
  const limit = 50;

  const showContext = !filter || filter === 'context';
  const showMcp = !filter || filter === 'mcp';

  if (showContext) {
    console.log('=== Context Injection Log (last ' + limit + ' lines) ===\n');
    const lines = tailFile(contextLogPath, limit);
    if (lines.length === 0) {
      console.log('  (no log entries found)');
    } else {
      for (const line of lines) {
        console.log(line);
      }
    }
    if (showMcp) console.log('');
  }

  if (showMcp) {
    console.log('=== MCP Tool Calls (last ' + limit + ' entries) ===\n');
    const lines = tailFile(mcpLogPath, limit);
    if (lines.length === 0) {
      console.log('  (no log entries found)');
    } else {
      for (const line of lines) {
        try {
          const entry = JSON.parse(line);
          const ts = (entry.ts || entry.timestamp) ? new Date(entry.ts || entry.timestamp).toLocaleString() : '';
          const tool = entry.tool || entry.name || '?';
          const dur = entry.durationMs != null ? ` (${entry.durationMs}ms)` : '';
          const err = entry.error ? ` ERROR: ${entry.error}` : '';
          console.log(`  ${ts}  ${tool}${dur}${err}`);
        } catch {
          console.log(`  ${line}`);
        }
      }
    }
  }

  process.exit(0);
}

// ─── Constants ───
const DEFAULT_HUB_URL = 'wss://assist-api.langmart.ai';
const PROD_API_PORT = 3100;
const PROD_WEB_PORT = 3848;

// ─── Helper: read hub.json config ───
function readHubConfig() {
  const dataDir = process.env.LM_ASSIST_DATA_DIR || path.join(os.homedir(), '.lm-assist');
  const configFile = path.join(dataDir, 'hub.json');
  try {
    if (fs.existsSync(configFile)) {
      return JSON.parse(fs.readFileSync(configFile, 'utf-8'));
    }
  } catch { /* ignore */ }
  return {};
}

// ─── Helper: write hub.json config ───
function writeHubConfig(config) {
  const dataDir = process.env.LM_ASSIST_DATA_DIR || path.join(os.homedir(), '.lm-assist');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const configFile = path.join(dataDir, 'hub.json');
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n');
}

// ─── Helpers: Claude Code's ~/.claude.json (user-scope MCP servers) ───
function claudeJsonPath() {
  return path.join(os.homedir(), '.claude.json');
}
// Missing (or empty) → start fresh. Present but not JSON → REFUSE: Claude Code keeps its whole
// state in this file (projects, account), and "start fresh" would overwrite all of it.
function readClaudeJson() {
  const p = claudeJsonPath();
  let raw;
  try { raw = fs.readFileSync(p, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return {};
    throw e;
  }
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch {
    throw new Error(`${p} exists but is not valid JSON — refusing to overwrite it (Claude Code keeps its whole state there). Fix or move it, then re-run.`);
  }
}
// ATOMIC: a temp file in the SAME directory, fsync'd, then renamed over the real one. This runs
// while Claude Code sessions are live (`lm-assist mcp add/remove`), and writeFileSync truncates
// first — a session reading the file in that window saw empty or partial JSON and treated its
// whole state file as corrupt, and a kill / crash / ENOSPC mid-write left it truncated for good.
// realpath first, so a dotfiles symlink keeps pointing at the updated file instead of being
// replaced by a plain one. The file carries the node key in an Authorization header, so the temp
// file is created owner-only (0600, O_EXCL — never through a planted link), and a pre-existing
// group/world-readable file is tightened too. The caller passes the whole read-modified config,
// so every other key is kept.
function writeClaudeJson(cfg) {
  const p = claudeJsonPath();
  let real = p;
  try { real = fs.realpathSync(p); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
  const tmp = `${real}.lm-assist-${process.pid}.tmp`;
  try { fs.unlinkSync(tmp); } catch { /* no stale temp file */ }
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify(cfg, null, 2));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, real);
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* already closed */ } }
    try { fs.unlinkSync(tmp); } catch { /* never created, or already renamed */ }
    throw e;
  }
  try { fs.chmodSync(real, 0o600); } catch { /* best-effort */ }
}
// The helpers ship beside THIS bin (…/core/dist). projectRoot may resolve to a different,
// globally installed build that predates them — the doctor/upgrade blocks avoid it the same way.
function loadClaudeMcpConfig() {
  const own = path.join(path.dirname(path.dirname(__filename)), 'core', 'dist', 'utils', 'claude-mcp-config.js');
  return require(fs.existsSync(own) ? own : path.join(projectRoot, 'core', 'dist', 'utils', 'claude-mcp-config'));
}
// The `mcp` command and `login --mcp-profile` need the PROFILE helpers, which came with --profile.
// loadClaudeMcpConfig's fallback can reach an OLDER build (from a repo checkout with no core build,
// projectRoot is the global npm install) whose module predates them: calling one was an uncaught
// "cfgMod.parseMcpCliArgs is not a function" instead of a message. Exported for the CLI test.
function missingProfileHelpers(mod) {
  const needed = ['parseMcpCliArgs', 'resolveEntryProfile', 'readFlagValue', 'profileRequiredMessage',
    'upsertProfileMcpServer', 'removeProfileMcpServer', 'deriveHubMcpUrl'];
  return needed.filter((n) => !mod || typeof mod[n] !== 'function');
}
function loadProfileMcpHelpers() {
  let mod;
  try { mod = loadClaudeMcpConfig(); } catch (e) {
    throw new Error(`could not load the MCP config helpers (${e.message}). Is the core built?`);
  }
  const missing = missingProfileHelpers(mod);
  if (missing.length) {
    throw new Error(`this build's MCP config helpers predate --profile (missing: ${missing.join(', ')}) — build core (./core.sh build) or upgrade lm-assist`);
  }
  return mod;
}
// The local stdio MCP server — the same resolution as the Settings install
// (claude-code.routes.ts findMcpServerPath): dev mode → the dev repo's build, else this install's.
function localMcpServerPath() {
  const dev = getDevConfig();
  if (dev.enabled && dev.repoPath) {
    const p = path.join(dev.repoPath, 'core', 'dist', 'mcp-server', 'index.js');
    if (fs.existsSync(p)) return p;
  }
  return path.join(projectRoot, 'core', 'dist', 'mcp-server', 'index.js');
}
// The server a PINNED stdio entry runs: THIS bin's own build first, exactly as
// loadClaudeMcpConfig picks its helpers. The CLI that understands --profile ships the server that
// honours LM_MCP_PROFILE; projectRoot can instead resolve to a globally installed npm build
// (getProjectRoot → findNpmPackage) whose server predates LM_MCP_PROFILE, and the pinned entry
// would then silently serve the full surface. Falls back to the Settings-install resolution.
function stdioMcpServerPath() {
  const own = path.join(path.dirname(path.dirname(__filename)), 'core', 'dist', 'mcp-server', 'index.js');
  return fs.existsSync(own) ? own : localMcpServerPath();
}

// ─── Helper: check if API is healthy ───
async function isApiHealthy(port) {
  try {
    const res = await fetch(`http://localhost:${port}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

// ─── Helper: validate API key against hub ───
async function validateApiKey(apiKey, hubUrl) {
  const httpUrl = (hubUrl || DEFAULT_HUB_URL).replace(/^ws:/, 'http:').replace(/^wss:/, 'https:');
  try {
    const res = await fetch(`${httpUrl}/auth/validate`, {
      headers: { 'Authorization': `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { valid: false, error: `Server returned ${res.status}` };
    const json = await res.json();
    return {
      valid: !!json.valid,
      user: json.user || null,
      error: json.valid ? null : 'Invalid API key',
    };
  } catch (err) {
    return { valid: false, error: err.message || 'Network error' };
  }
}

// ─── Handle `setup` ───
if (command === 'setup') {
  const keyArg = args.find((a, i) => args[i - 1] === '--key') || (() => {
    const kv = args.find(a => a.startsWith('--key='));
    return kv ? kv.substring(kv.indexOf('=') + 1) : null;
  })();

  if (keyArg && keyArg.startsWith('--')) {
    console.error(`Error: --key requires a value. Got flag instead: ${keyArg}`);
    console.error('Usage: lm-assist setup --key YOUR_API_KEY');
    process.exit(1);
  }

  if (!keyArg) {
    console.log(`
lm-assist Cloud Setup

  Connect your local instance to LangMart Cloud for remote access.

  1. Generate an API key at:

     https://assist.langmart.ai/assist

  2. Run setup with your key:

     lm-assist setup --key YOUR_API_KEY
`);
    process.exit(0);
  }

  (async () => {
    try {
      const hubConfig = readHubConfig();
      const hubUrl = hubConfig.hubUrl || process.env.TIER_AGENT_HUB_URL || DEFAULT_HUB_URL;
      const oldKey = hubConfig.apiKey || process.env.TIER_AGENT_API_KEY || null;

      // Check if services are running
      const apiRunning = await isApiHealthy(PROD_API_PORT);

      if (apiRunning) {
        // ── Services running: use the API ──
        // Check current hub status
        try {
          const statusRes = await fetch(`http://localhost:${PROD_API_PORT}/hub/status`, {
            headers: lmAuthHeader(),
            signal: AbortSignal.timeout(5000),
          });
          const statusJson = await statusRes.json();
          const hubStatus = statusJson.data || statusJson;

          // If already connected with same key, report and exit
          // Best-effort check: compare first 12 chars (only for keys > 12 chars to avoid false positives)
          if (hubStatus.connected && hubStatus.authenticated && keyArg.length > 12) {
            const currentPrefix = hubStatus.apiKeyPrefix || '';
            const newPrefix = keyArg.substring(0, 12) + '...';
            if (currentPrefix === newPrefix) {
              console.log(`Already connected to cloud (gateway: ${hubStatus.gatewayId})`);
              process.exit(0);
            }
          }
        } catch { /* status check failed, proceed with setup */ }

        // Validate new key first
        process.stdout.write('Validating API key... ');
        const validation = await validateApiKey(keyArg, hubUrl);
        if (!validation.valid) {
          console.log('FAILED');
          console.error(`  Authentication failed: ${validation.error}`);
          console.log('  API key was not saved.');
          process.exit(1);
        }
        const userName = validation.user?.displayName || validation.user?.display_name || validation.user?.email || '';
        console.log(`OK${userName ? ` (${userName})` : ''}`);

        // Save key via API (server owns hub.json writes when running)
        process.stdout.write('Connecting to cloud... ');
        try {
          const configRes = await fetch(`http://localhost:${PROD_API_PORT}/hub/config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', ...lmAuthHeader() },
            body: JSON.stringify({ apiKey: keyArg, hubUrl, reconnect: true }),
            signal: AbortSignal.timeout(15000),
          });
          const configJson = await configRes.json();

          if (configJson.success && configJson.data) {
            if (configJson.data.authenticated) {
              console.log(`OK (gateway: ${configJson.data.gatewayId || 'pending'})`);
            } else if (configJson.data.connected) {
              console.log('connected (authenticating...)');
            } else {
              // Connection failed after validation succeeded — try rollback
              console.log('FAILED');
              console.error(`  ${configJson.data.message || 'Connection failed'}`);
              if (oldKey && oldKey !== keyArg) {
                process.stdout.write('  Rolling back to previous key... ');
                try {
                  const rollbackRes = await fetch(`http://localhost:${PROD_API_PORT}/hub/config`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', ...lmAuthHeader() },
                    body: JSON.stringify({ apiKey: oldKey, hubUrl, reconnect: false }),
                    signal: AbortSignal.timeout(5000),
                  });
                  console.log(rollbackRes.ok ? 'done' : 'FAILED (could not restore previous key)');
                } catch {
                  console.log('FAILED (could not restore previous key)');
                }
              }
              process.exit(1);
            }
          } else {
            console.log('FAILED');
            const errMsg = typeof configJson.error === 'string'
              ? configJson.error
              : configJson.error?.message || 'Unknown error';
            console.error(`  ${errMsg}`);
            process.exit(1);
          }
        } catch (err) {
          console.log('FAILED');
          console.error(`  ${err.message}`);
          process.exit(1);
        }

      } else {
        // ── Services NOT running: validate key directly, then start services ──

        // Validate new key
        process.stdout.write('Validating API key... ');
        const validation = await validateApiKey(keyArg, hubUrl);
        if (!validation.valid) {
          console.log('FAILED');
          console.error(`  Authentication failed: ${validation.error}`);
          console.log('  API key was not saved.');
          process.exit(1);
        }
        const userName = validation.user?.displayName || validation.user?.display_name || validation.user?.email || '';
        console.log(`OK${userName ? ` (${userName})` : ''}`);

        // Save key to hub.json (preserves existing fields like assistWebPort, apiPort)
        const newConfig = { ...hubConfig, apiKey: keyArg, hubUrl };
        writeHubConfig(newConfig);
        console.log('  API key saved');

        // Start services
        console.log('\nStarting services...');
        const svc = loadSm();
        const result = await svc.startAll();
        console.log(`  API: ${result.core.message}`);
        console.log(`  Web: ${result.web.message}`);

        if (!result.core.success || !result.web.success) {
          console.error('\n  Services failed to start. Run "lm-assist logs core" for details.');
          process.exit(1);
        }

        // Wait for hub to auto-connect (the server reads hub.json on startup)
        process.stdout.write('\nConnecting to cloud... ');
        let connected = false;
        for (let i = 0; i < 10; i++) {
          await new Promise(r => setTimeout(r, 1500));
          try {
            const statusRes = await fetch(`http://localhost:${PROD_API_PORT}/hub/status`, {
              headers: lmAuthHeader(),
              signal: AbortSignal.timeout(3000),
            });
            const statusJson = await statusRes.json();
            const hubStatus = statusJson.data || statusJson;
            if (hubStatus.authenticated) {
              console.log(`OK (gateway: ${hubStatus.gatewayId})`);
              connected = true;
              break;
            }
            if (hubStatus.connected) {
              console.log('connected (authenticating...)');
              connected = true;
              break;
            }
          } catch { /* retry */ }
        }
        if (!connected) {
          console.log('pending');
          console.log('  Hub connection is still establishing. Check with: lm-assist status');
        }
      }

      console.log('');
      console.log(`  Web UI: http://localhost:${PROD_WEB_PORT}`);
      process.exit(0);

    } catch (err) {
      console.error(`Error: ${err.message || err}`);
      process.exit(1);
    }
  })();

  // Prevent falling through to main()
  return;
}

if (command === 'colab') {
  const readline = require('node:readline');
  const sub = (!args[0] || args[0].startsWith('-')) ? 'status' : args[0];
  const authIdx = args.indexOf('--auth');
  const authEq = args.find(a => a.startsWith('--auth='));
  const auth = authEq ? authEq.slice('--auth='.length) : (authIdx >= 0 ? args[authIdx + 1] : undefined);
  if (auth && auth !== 'oauth2' && auth !== 'adc') {
    console.error('--auth must be "oauth2" or "adc"');
    process.exit(1);
  }
  const askLine = (promptText) => new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(promptText, (answer) => { rl.close(); resolve(answer); });
  });

  (async () => {
    try {
      const running = await isApiHealthy(PROD_API_PORT);
      if (!running) {
        console.error('lm-assist services not running. Run `lm-assist start` first.');
        process.exit(1);
      }
      const apiBase = `http://localhost:${PROD_API_PORT}`;
      const qs = auth ? `?auth=${encodeURIComponent(auth)}` : '';

      if (sub === 'status') {
        const res = await fetch(`${apiBase}/colab/overview${qs}`, { headers: lmAuthHeader() });
        const json = await res.json();
        if (!json.success) { console.error(`Colab status failed: ${errText(json)}`); process.exit(1); }
        const { doctor, usage, sessions, activeCount } = json.data;
        console.log(`Colab CLI:   ${doctor?.installed ? `${doctor.version || 'installed'} (${doctor.binary})` : 'not installed'}`);
        if (doctor && !doctor.installed) {
          console.log(`Install:     ${doctor.installHint}`);
          process.exit(0);
        }
        console.log(`Account:     ${doctor?.loggedIn ? `${doctor.email || '(signed in)'} [${doctor.authProvider}, expires ${doctor.expiresIn || '?'}]` : 'not signed in'}`);
        if (doctor?.keyringWarning) console.log(`Keyring:     ${doctor.keyringWarning}`);
        if (!doctor?.loggedIn) {
          console.log(`Next step:   lm-assist colab login`);
          process.exit(0);
        }
        if (usage) {
          console.log(`Credits:     ${usage.computeUnitsBalance ?? '?'} compute units (rate: ${usage.usageRatePerHour ?? '?'}/hr, active assignments: ${usage.activeAssignments ?? '?'})`);
        }
        console.log(`Instances:   ${activeCount}`);
        for (const s of (sessions || [])) {
          console.log(`  - [${s.name}] ${s.hardware} | ${s.shape} | ${s.variant}${s.status ? ` | ${s.status}` : ''} (${s.endpoint})`);
        }
        process.exit(0);
      }

      if (sub === 'usage' || sub === 'credits') {
        const res = await fetch(`${apiBase}/colab/usage${qs}`, { headers: lmAuthHeader() });
        const json = await res.json();
        if (!json.success) { console.error(`Colab usage failed: ${errText(json)}`); process.exit(1); }
        const u = json.data?.usage || {};
        console.log(`Balance:            ${u.computeUnitsBalance ?? '?'} compute units`);
        console.log(`Usage rate:         ${u.usageRatePerHour ?? '?'}/hr`);
        console.log(`Active assignments: ${u.activeAssignments ?? '?'}`);
        process.exit(0);
      }

      if (sub === 'sessions' || sub === 'instances') {
        const res = await fetch(`${apiBase}/colab/sessions${qs}`, { headers: lmAuthHeader() });
        const json = await res.json();
        if (!json.success) { console.error(`Colab sessions failed: ${errText(json)}`); process.exit(1); }
        const list = json.data?.sessions || [];
        if (list.length === 0) {
          console.log('No active Colab sessions.');
        } else {
          for (const s of list) {
            console.log(`[${s.name}] ${s.endpoint} | Hardware: ${s.hardware} | Shape: ${s.shape} | Variant: ${s.variant}${s.status ? ` | Status: ${s.status}` : ''}`);
          }
        }
        process.exit(0);
      }

      if (sub === 'logout') {
        const res = await fetch(`${apiBase}/colab/logout`, {
          method: 'POST',
          headers: { ...lmAuthHeader(), 'Content-Type': 'application/json' },
          body: JSON.stringify(auth ? { auth } : {}),
        });
        const json = await res.json();
        if (!json.success) { console.error(`Colab logout failed: ${errText(json)}`); process.exit(1); }
        console.log((json.data?.stdout || 'Logged out of Colab CLI.').trim());
        process.exit(0);
      }

      if (sub === 'login') {
        const startRes = await fetch(`${apiBase}/colab/login/start`, {
          method: 'POST',
          headers: { ...lmAuthHeader(), 'Content-Type': 'application/json' },
          body: JSON.stringify(auth ? { auth } : {}),
        });
        const startJson = await startRes.json();
        if (!startJson.success) { console.error(`Colab login failed: ${errText(startJson)}`); process.exit(1); }
        const d = startJson.data || {};
        if (d.status === 'already_logged_in') {
          console.log(`Already signed in as ${d.email || 'Google user'} (${d.provider || 'oauth2'}, expires ${d.expiresIn || '?'}).`);
          process.exit(0);
        }
        if (d.status === 'adc_setup_required') {
          console.log('\nADC credentials required. Run:\n');
          console.log(`  ${d.command}\n`);
          process.exit(1);
        }
        if (d.keyringWarning) console.warn(`Warning: ${d.keyringWarning}`);
        console.log('\nOpen this URL in any browser and approve access:\n');
        console.log(`  ${d.authUrl}\n`);
        const code = String(await askLine('Paste the Google authorization code: ')).trim();
        if (!code) { console.error('Authorization code is required.'); process.exit(1); }

        const compRes = await fetch(`${apiBase}/colab/login/complete`, {
          method: 'POST',
          headers: { ...lmAuthHeader(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ loginId: d.loginId, code }),
        });
        const compJson = await compRes.json();
        if (!compJson.success) { console.error(`Colab login failed: ${errText(compJson)}`); process.exit(1); }
        const cd = compJson.data || {};
        console.log(`\nSigned in as ${cd.email || 'Google user'} (${cd.provider || 'oauth2'}, expires ${cd.expiresIn || '?'}).`);
        if (cd.persisted === false && cd.keyringWarning) {
          console.warn(`Warning: ${cd.keyringWarning}`);
        }
        process.exit(0);
      }

      console.error('Usage: lm-assist colab [status|login|usage|sessions|logout] [--auth oauth2|adc]');
      process.exit(1);
    } catch (err) {
      console.error(`Error: ${err.message || err}`);
      process.exit(1);
    }
  })();

  return;
}

if (command === 'login') {
  const newNode = args.includes('--new-node');
  const ttlIdx = args.indexOf('--ttl');
  const ttl = ttlIdx >= 0 ? parseInt(args[ttlIdx + 1], 10) : null;
  if (ttlIdx >= 0 && (!Number.isInteger(ttl) || ttl <= 0)) {
    console.error('--ttl requires a positive integer (minutes), e.g. --ttl 15');
    process.exit(1);
  }
  // --mcp-profile P: ALSO write 'lm-assist-P' pinned to that tool loading profile. Validated
  // HERE, before anything touches the hub: a keypack is one-time, and finding a typo after
  // redeeming it would burn it. 'lm-assist-hub' is written exactly as before and never re-pinned
  // — the mission controller's mcp__lm-assist-hub__* surface needs every category.
  let mcpProfile = null;
  if (args.some(a => a === '--mcp-profile' || a.startsWith('--mcp-profile='))) {
    if (newNode) { console.error('--mcp-profile applies when enrolling THIS node (lm-assist login <keypack>), not with --new-node.'); process.exit(1); }
    if (args.includes('--no-mcp')) { console.error('--mcp-profile and --no-mcp contradict each other — drop one.'); process.exit(1); }
    let cfgMod;
    try { cfgMod = loadProfileMcpHelpers(); } catch (e) {
      console.error(`--mcp-profile: ${e.message}`);
      process.exit(1);
    }
    const r = cfgMod.resolveEntryProfile(cfgMod.readFlagValue(args, '--mcp-profile').value);
    if (r.error) { console.error(`--mcp-profile: ${r.error}`); process.exit(1); }
    mcpProfile = r.profile;
  }
  const code = args.find(a => a.startsWith('lmkp_'));
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  (async () => {
    try {
      const running = await isApiHealthy(PROD_API_PORT);
      if (newNode) {
        if (!running) { console.error('Services not running. Run `lm-assist start` first.'); process.exit(1); }
        const res = await fetch(`http://localhost:${PROD_API_PORT}/hub/enroll/create`, {
          method: 'POST', headers: { ...lmAuthHeader(), 'Content-Type': 'application/json' },
          body: JSON.stringify(ttl ? { ttlMinutes: ttl } : {}),
        });
        const json = await res.json();
        if (!json.success) { console.error(`Failed to mint enrollment key: ${errText(json)}`); process.exit(1); }
        console.log(`\nOne-time node enrollment key (expires ${json.data.expiresAt}):\n`);
        console.log(`  ${json.data.code}\n`);
        console.log('Run this on the NEW node:\n');
        console.log(`  lm-assist login ${json.data.code}\n`);
        process.exit(0);
      }
      if (!code) {
        console.error('Usage:');
        console.error('  lm-assist login <keypack>     # enroll this node');
        console.error('  lm-assist login --new-node    # mint a keypack on an authed node');
        process.exit(1);
      }
      if (!running) {
        console.log('Starting services...');
        const svc = loadSm();
        await svc.startAll();
        for (let i = 0; i < 10 && !(await isApiHealthy(PROD_API_PORT)); i++) await sleep(1500);
      }
      process.stdout.write('Enrolling node... ');
      const res = await fetch(`http://localhost:${PROD_API_PORT}/hub/login`, {
        method: 'POST', headers: { ...lmAuthHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const json = await res.json();
      if (!json.success) { console.log('FAILED'); console.error(errText(json)); process.exit(1); }
      console.log(json.data.authenticated ? 'OK — authenticated.'
        : json.data.connected ? 'connected, authentication pending...' : 'connection pending...');
      // Register the hub MCP into Claude Code so this node's sessions get the
      // worker-role / orchestration tools (set_role, report_status, decide_gate,
      // ...) at startup — over the always-up hub /mcp endpoint, so there is no
      // local-Core startup-ordering problem. Opt out with --no-mcp.
      if (json.data.authenticated && !args.includes('--no-mcp')) {
        try {
          const { deriveHubMcpUrl, upsertHubMcpServer, upsertProfileMcpServer, HUB_MCP_SERVER_NAME } = loadClaudeMcpConfig();
          const hub = readHubConfig();
          const mcpUrl = deriveHubMcpUrl(hub.hubUrl);
          if (mcpUrl && hub.apiKey) {
            // One read, one write (owner-only — see writeClaudeJson) for both entries.
            let cc = upsertHubMcpServer(readClaudeJson(), { url: mcpUrl, key: hub.apiKey });
            const pinned = mcpProfile
              ? upsertProfileMcpServer(cc, { profile: mcpProfile, transport: 'http', hubMcpUrl: mcpUrl, key: hub.apiKey })
              : null;
            if (pinned) cc = pinned.config;
            writeClaudeJson(cc);
            console.log(`  ✓ Registered '${HUB_MCP_SERVER_NAME}' MCP for Claude Code — worker-role tools load in NEW sessions (${mcpUrl}).`);
            if (pinned) {
              console.log(`  ✓ Registered '${pinned.name}' — the ${pinned.profile} profile (${pinned.entry.url}).`);
              console.log('    Both entries load in every session; keep one per session (project .mcp.json or claude --mcp-config) to save context.');
            }
          } else if (mcpProfile) {
            console.error(`  (note: '--mcp-profile ${mcpProfile}' not written — no hub MCP URL/key in hub.json)`);
          }
        } catch (e) {
          console.error(`  (note: hub MCP not registered for Claude Code: ${e.message})`);
        }
      } else if (mcpProfile) {
        // Asked for BY NAME, so never skipped silently. (--no-mcp with --mcp-profile is refused
        // above, so this is the not-yet-authenticated case.)
        console.error(`  (note: '--mcp-profile ${mcpProfile}' not written — the node is not authenticated yet; run 'lm-assist mcp add --profile ${mcpProfile}' once 'lm-assist status' shows it authenticated)`);
      }
      console.log(`\n  Web UI: http://localhost:${PROD_WEB_PORT}`);
      process.exit(0);
    } catch (err) {
      console.error(`Error: ${err.message || err}`);
      process.exit(1);
    }
  })();
  return;
}

if (command === 'logout') {
  (async () => {
    try {
      const running = await isApiHealthy(PROD_API_PORT);
      if (running) {
        const res = await fetch(`http://localhost:${PROD_API_PORT}/hub/logout`, {
          method: 'POST', headers: { ...lmAuthHeader() },
        });
        const json = await res.json();
        console.log(json.success ? 'Logged out. Hub key removed.' : `Failed: ${errText(json)}`);
        process.exit(json.success ? 0 : 1);
      } else {
        const cfg = readHubConfig();
        delete cfg.apiKey;
        writeHubConfig(cfg);
        const dataDir = process.env.LM_ASSIST_DATA_DIR || path.join(os.homedir(), '.lm-assist');
        try { fs.unlinkSync(path.join(dataDir, 'gateway-id')); } catch { /* none */ }
        console.log('Logged out (services were not running). Hub key removed.');
        process.exit(0);
      }
    } catch (err) {
      console.error(`Error: ${err.message || err}`);
      process.exit(1);
    }
  })();
  return;
}

// ─── Handle `mcp` ───
if (command === 'mcp') {
  if (args[0] === 'antigravity' || args[0] === 'agy') {
    const subAction = args[1] || 'status';
    const agyConfigPath = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
    const findAgyExe = () => {
      try {
        const out = require('child_process').execSync(process.platform === 'win32' ? 'where agy 2>nul' : 'which agy 2>/dev/null', { encoding: 'utf8', timeout: 3000 }).trim();
        if (out) return out.split(/\r?\n/)[0].trim();
      } catch {}
      if (process.platform === 'win32') {
        const local = path.join(os.homedir(), 'AppData', 'Local', 'agy', 'bin', 'agy.exe');
        if (fs.existsSync(local)) return local;
      }
      return null;
    };
    const agyBin = findAgyExe();

    if (subAction === 'status') {
      console.log('Antigravity / agy CLI MCP Integration');
      console.log(`  Config Path:    ${agyConfigPath} (${fs.existsSync(agyConfigPath) ? 'present' : 'missing'})`);
      console.log(`  CLI (agy):      ${agyBin ? agyBin + ' (installed)' : 'not found'}`);
      if (fs.existsSync(agyConfigPath)) {
        try {
          const cfg = JSON.parse(fs.readFileSync(agyConfigPath, 'utf8'));
          const s = cfg.mcpServers || {};
          console.log(`  lm-assist:      ${s['lm-assist'] ? 'active (stdio)' : 'inactive'}`);
          if (s['lm-assist']) console.log(`                  ${s['lm-assist'].command} ${(s['lm-assist'].args || []).join(' ')}`);
          console.log(`  lm-assist-hub:  ${s['lm-assist-hub'] ? 'active (http)' : 'inactive'}`);
          if (s['lm-assist-hub']) console.log(`                  ${s['lm-assist-hub'].url}`);
        } catch {
          console.log('  Config parse error');
        }
      }
      process.exit(0);
    }

    if (subAction === 'add' || subAction === 'activate') {
      let cfgMod;
      try { cfgMod = loadProfileMcpHelpers(); } catch (e) {
        console.error(`Error: ${e.message}`);
        process.exit(1);
      }
      const profileFlag = cfgMod.readFlagValue(args.slice(2), '--profile');
      const profile = (profileFlag.value || 'gemini').trim();
      const modeFlag = cfgMod.readFlagValue(args.slice(2), '--mode');
      const mode = (modeFlag.value || 'both').trim(); // 'stdio' | 'hub' | 'both'

      let data = { mcpServers: {} };
      try {
        if (fs.existsSync(agyConfigPath)) {
          data = JSON.parse(fs.readFileSync(agyConfigPath, 'utf8'));
          if (!data.mcpServers) data.mcpServers = {};
        }
      } catch {
        data = { mcpServers: {} };
      }

      const hub = readHubConfig();
      const hasHub = !!(hub.hubUrl && hub.apiKey);

      if (mode === 'hub' || (mode === 'both' && hasHub)) {
        const hubMcpUrl = cfgMod.deriveHubMcpUrl(hub.hubUrl);
        const endpointUrl = hubMcpUrl ? cfgMod.profileMcpUrl(hubMcpUrl, profile) : 'https://mcp.langmart.ai/mcp/' + profile;
        data.mcpServers['lm-assist-hub'] = {
          url: endpointUrl,
          headers: { Authorization: `Bearer ${hub.apiKey}` },
        };
      }

      if (mode === 'stdio' || mode === 'both' || !hasHub) {
        const serverPath = stdioMcpServerPath().replace(/\\/g, '/');
        data.mcpServers['lm-assist'] = {
          command: 'node',
          args: [serverPath],
          env: { LM_MCP_PROFILE: profile },
        };
      }

      const dir = path.dirname(agyConfigPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(agyConfigPath, JSON.stringify(data, null, 2) + '\n', 'utf8');

      console.log(`✓ Configured Antigravity & agy CLI MCP in ${agyConfigPath}`);
      if (data.mcpServers['lm-assist']) console.log(`  - lm-assist: stdio (profile: ${profile})`);
      if (data.mcpServers['lm-assist-hub']) console.log(`  - lm-assist-hub: http (${data.mcpServers['lm-assist-hub'].url})`);
      if (agyBin) console.log(`  Compatible with agy CLI at ${agyBin}`);
      process.exit(0);
    }

    if (subAction === 'remove' || subAction === 'deactivate') {
      if (!fs.existsSync(agyConfigPath)) {
        console.log(`Config file does not exist: ${agyConfigPath}`);
        process.exit(0);
      }
      try {
        const data = JSON.parse(fs.readFileSync(agyConfigPath, 'utf8'));
        if (data && data.mcpServers) {
          delete data.mcpServers['lm-assist'];
          delete data.mcpServers['lm-assist-hub'];
          fs.writeFileSync(agyConfigPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
        }
        console.log(`✓ Removed lm-assist MCP entries from ${agyConfigPath}`);
      } catch (e) {
        console.error(`Failed to update ${agyConfigPath}: ${e.message}`);
        process.exit(1);
      }
      process.exit(0);
    }

    console.error('Usage: lm-assist mcp antigravity [status|add|remove] [--mode stdio|hub|both] [--profile <name>]');
    process.exit(1);
  }

  if (args[0] === 'gemini' || args[0] === 'gemini-cli' || args[0] === 'gemini-app') {
    const subAction = args[1] || 'status';
    const geminiConfigPath = path.join(os.homedir(), '.gemini', 'settings.json');
    const geminiDesktopConfigPath = process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'gemini', 'settings.json')
      : (process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support', 'gemini', 'settings.json')
        : path.join(os.homedir(), '.config', 'gemini', 'settings.json'));
    const findGeminiAppExe = () => {
      if (process.platform === 'win32') {
        const defaultExe = path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Gemini', 'Gemini.exe');
        if (fs.existsSync(defaultExe)) return defaultExe;
        const parentDir = path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Gemini');
        if (fs.existsSync(parentDir)) {
          try {
            const entries = fs.readdirSync(parentDir);
            for (const entry of entries) {
              if (entry.startsWith('app-')) {
                const versionedExe = path.join(parentDir, entry, 'Gemini.exe');
                if (fs.existsSync(versionedExe)) return versionedExe;
              }
            }
          } catch {}
        }
      } else if (process.platform === 'darwin') {
        const macApp = '/Applications/Google Gemini.app';
        if (fs.existsSync(macApp)) return macApp;
      }
      return null;
    };
    const findGeminiCliExe = () => {
      try {
        const out = require('child_process').execSync(process.platform === 'win32' ? 'where gemini 2>nul' : 'which gemini 2>/dev/null', { encoding: 'utf8', timeout: 3000 }).trim();
        if (out) return out.split(/\r?\n/)[0].trim();
      } catch {}
      return null;
    };
    const geminiAppBin = findGeminiAppExe();
    const geminiCliBin = findGeminiCliExe();

    if (subAction === 'status') {
      console.log('Google Gemini App & CLI MCP Integration');
      console.log(`  CLI Config:     ${geminiConfigPath} (${fs.existsSync(geminiConfigPath) ? 'present' : 'missing'})`);
      console.log(`  Desktop Config: ${geminiDesktopConfigPath} (${fs.existsSync(geminiDesktopConfigPath) ? 'present' : 'missing'})`);
      console.log(`  Desktop App:    ${geminiAppBin ? geminiAppBin + ' (installed)' : 'not found'}`);
      console.log(`  CLI (gemini):   ${geminiCliBin ? geminiCliBin + ' (installed)' : 'not found'}`);
      let s = {};
      if (fs.existsSync(geminiConfigPath)) {
        try {
          const cfg = JSON.parse(fs.readFileSync(geminiConfigPath, 'utf8'));
          s = cfg.mcpServers || {};
        } catch {}
      }
      if (fs.existsSync(geminiDesktopConfigPath)) {
        try {
          const dcfg = JSON.parse(fs.readFileSync(geminiDesktopConfigPath, 'utf8'));
          if (!s['lm-assist'] && dcfg.mcpServers?.['lm-assist']) s['lm-assist'] = dcfg.mcpServers['lm-assist'];
          if (!s['lm-assist-hub'] && dcfg.mcpServers?.['lm-assist-hub']) s['lm-assist-hub'] = dcfg.mcpServers['lm-assist-hub'];
        } catch {}
      }
      console.log(`  lm-assist:      ${s['lm-assist'] ? 'active (stdio)' : 'inactive'}`);
      if (s['lm-assist']) console.log(`                  ${s['lm-assist'].command} ${(s['lm-assist'].args || []).join(' ')}`);
      console.log(`  lm-assist-hub:  ${s['lm-assist-hub'] ? 'active (http)' : 'inactive'}`);
      if (s['lm-assist-hub']) console.log(`                  ${s['lm-assist-hub'].url}`);
      process.exit(0);
    }

    if (subAction === 'add' || subAction === 'activate') {
      let cfgMod;
      try { cfgMod = loadProfileMcpHelpers(); } catch (e) {
        console.error(`Error: ${e.message}`);
        process.exit(1);
      }
      let mode = 'both';
      let profile = 'gemini';
      for (let i = 2; i < args.length; i++) {
        if (args[i] === '--mode' && args[i + 1]) {
          mode = args[i + 1];
          i++;
        } else if (args[i] === '--profile' && args[i + 1]) {
          profile = args[i + 1];
          i++;
        }
      }

      let data = {};
      try {
        if (fs.existsSync(geminiConfigPath)) {
          data = JSON.parse(fs.readFileSync(geminiConfigPath, 'utf8'));
        }
      } catch {}
      if (!data.mcpServers || typeof data.mcpServers !== 'object') {
        data.mcpServers = {};
      }

      let hubCfg = null;
      try {
        const { getHubConfig } = require('../core/dist/hub-client/hub-config');
        hubCfg = getHubConfig();
      } catch {}

      const hasHub = !!(hubCfg && hubCfg.hubUrl && hubCfg.apiKey);
      if (mode === 'hub' || (mode === 'both' && hasHub)) {
        const hubMcpUrl = cfgMod.deriveHubMcpUrl ? cfgMod.deriveHubMcpUrl(hubCfg.hubUrl) : null;
        const endpointUrl = hubMcpUrl ? cfgMod.profileMcpUrl(hubMcpUrl, profile) : 'https://mcp.langmart.ai/mcp/' + profile;
        if (hubCfg && hubCfg.apiKey) {
          data.mcpServers['lm-assist-hub'] = {
            url: endpointUrl,
            headers: {
              Authorization: `Bearer ${hubCfg.apiKey}`,
            },
          };
        }
      }

      if (mode === 'stdio' || mode === 'both' || !hasHub) {
        const mcpServerPath = path.resolve(__dirname, '..', 'core', 'dist', 'mcp-server', 'index.js').replace(/\\/g, '/');
        data.mcpServers['lm-assist'] = {
          command: 'node',
          args: [mcpServerPath],
          env: {
            LM_MCP_PROFILE: profile,
          },
        };
      }

      const dir = path.dirname(geminiConfigPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(geminiConfigPath, JSON.stringify(data, null, 2) + '\n', 'utf8');

      if (geminiDesktopConfigPath) {
        try {
          let dData = {};
          if (fs.existsSync(geminiDesktopConfigPath)) {
            dData = JSON.parse(fs.readFileSync(geminiDesktopConfigPath, 'utf8'));
          }
          if (!dData.mcpServers || typeof dData.mcpServers !== 'object') dData.mcpServers = {};
          if (data.mcpServers['lm-assist']) dData.mcpServers['lm-assist'] = data.mcpServers['lm-assist'];
          if (data.mcpServers['lm-assist-hub']) dData.mcpServers['lm-assist-hub'] = data.mcpServers['lm-assist-hub'];
          const dDir = path.dirname(geminiDesktopConfigPath);
          if (!fs.existsSync(dDir)) fs.mkdirSync(dDir, { recursive: true });
          fs.writeFileSync(geminiDesktopConfigPath, JSON.stringify(dData, null, 2) + '\n', 'utf8');
        } catch {}
      }

      console.log(`✓ Configured Google Gemini App & CLI MCP in:`);
      console.log(`  - CLI Config:     ${geminiConfigPath}`);
      if (geminiDesktopConfigPath) console.log(`  - Desktop Config: ${geminiDesktopConfigPath}`);
      if (data.mcpServers['lm-assist']) console.log(`  - lm-assist: stdio (profile: ${profile})`);
      if (data.mcpServers['lm-assist-hub']) console.log(`  - lm-assist-hub: http (${data.mcpServers['lm-assist-hub'].url})`);
      if (geminiAppBin) console.log(`  Compatible with Gemini Desktop App at ${geminiAppBin}`);
      if (geminiCliBin) console.log(`  Compatible with Gemini CLI at ${geminiCliBin}`);
      process.exit(0);
    }

    if (subAction === 'remove' || subAction === 'deactivate') {
      let removedAny = false;
      if (fs.existsSync(geminiConfigPath)) {
        try {
          const data = JSON.parse(fs.readFileSync(geminiConfigPath, 'utf8'));
          if (data && data.mcpServers) {
            delete data.mcpServers['lm-assist'];
            delete data.mcpServers['lm-assist-hub'];
            fs.writeFileSync(geminiConfigPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
            removedAny = true;
          }
        } catch {}
      }
      if (geminiDesktopConfigPath && fs.existsSync(geminiDesktopConfigPath)) {
        try {
          const dData = JSON.parse(fs.readFileSync(geminiDesktopConfigPath, 'utf8'));
          if (dData && dData.mcpServers) {
            delete dData.mcpServers['lm-assist'];
            delete dData.mcpServers['lm-assist-hub'];
            fs.writeFileSync(geminiDesktopConfigPath, JSON.stringify(dData, null, 2) + '\n', 'utf8');
            removedAny = true;
          }
        } catch {}
      }
      console.log(`✓ Removed lm-assist MCP entries from Gemini configuration`);
      process.exit(0);
    }

    console.error('Usage: lm-assist mcp gemini [status|add|remove] [--mode stdio|hub|both] [--profile <name>]');
    process.exit(1);
  }

  let cfgMod;
  try { cfgMod = loadProfileMcpHelpers(); } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
  const parsed = cfgMod.parseMcpCliArgs(args);
  if (parsed.error) { console.error(parsed.error); process.exit(1); }
  if (!parsed.profile) { console.error(cfgMod.profileRequiredMessage()); process.exit(1); }
  if (parsed.action === 'add') {
    const v = cfgMod.resolveEntryProfile(parsed.profile);
    if (v.error) { console.error(`Error: ${v.error}`); process.exit(1); }
  }
  try {
    const cc = readClaudeJson();
    if (parsed.action === 'remove') {
      const r = cfgMod.removeProfileMcpServer(cc, parsed.profile);
      if (!r.removed) {
        console.log(`No '${r.name}' entry in ${claudeJsonPath()} — nothing to remove.`);
        process.exit(0);
      }
      writeClaudeJson(r.config);
      console.log(`✓ Removed '${r.name}' from ${claudeJsonPath()}. Running Claude Code sessions keep it until they restart.`);
      process.exit(0);
    }
    let target;
    if (parsed.stdio) {
      const serverPath = stdioMcpServerPath();
      if (!fs.existsSync(serverPath)) {
        console.error(`Error: the local MCP server is not built at ${serverPath}.`);
        process.exit(1);
      }
      target = { transport: 'stdio', command: 'node', args: [serverPath] };
    } else {
      const hub = readHubConfig();
      const mcpUrl = cfgMod.deriveHubMcpUrl(hub.hubUrl);
      if (!mcpUrl || !hub.apiKey) {
        console.error('Error: this node is not enrolled with a hub (no hubUrl/apiKey in hub.json), so it has no hub MCP URL.');
        console.error('  Enroll with `lm-assist login <keypack>`, or use --stdio for the local MCP server.');
        process.exit(1);
      }
      target = { transport: 'http', hubMcpUrl: mcpUrl, key: hub.apiKey };
    }
    const r = cfgMod.upsertProfileMcpServer(cc, { profile: parsed.profile, ...target });
    writeClaudeJson(r.config);
    const where = r.entry.type === 'http'
      ? r.entry.url
      : `${r.entry.command} ${r.entry.args.join(' ')} (${cfgMod.PROFILE_PIN_ENV}=${r.profile})`;
    console.log(`✓ Wrote '${r.name}' to ${claudeJsonPath()} — the ${r.profile} profile, ${r.entry.type} → ${where}`);
    console.log('  It loads in NEW Claude Code sessions.');
    console.log(`  Every enabled lm-assist entry loads its own tool list, so '${r.name}' next to '${cfgMod.HUB_MCP_SERVER_NAME}' costs MORE`);
    console.log('  than either alone. Keep one per session (a project .mcp.json, or `claude --mcp-config`).');
    process.exit(0);
  } catch (e) {
    console.error(`Error: ${e.message || e}`);
    process.exit(1);
  }
  return;
}

/**
 * Print component locations after start/restart/status
 */
function printComponents(svc) {
  if (typeof svc.getComponentInfo !== 'function') return;
  const info = svc.getComponentInfo();
  console.log('\nComponent Locations');
  console.log(`  Core API    ${info.api.path}`);
  console.log(`              ${info.api.source}`);
  console.log(`  Web UI      ${info.web.path}`);
  console.log(`              ${info.web.source}`);
  if (info.mcp.installed) {
    console.log(`  MCP Server  ${info.mcp.location}`);
    console.log(`              ${info.mcp.source}`);
  } else {
    console.log('  MCP Server  (not installed)');
  }
  if (info.hook.installed) {
    console.log(`  Hook        ${info.hook.location}`);
    console.log(`              ${info.hook.source}`);
  } else {
    console.log('  Hook        (not installed)');
  }
  if (info.statusline.installed) {
    console.log(`  Statusline  ${info.statusline.location}`);
    console.log(`              ${info.statusline.source}`);
  } else {
    console.log('  Statusline  (not installed)');
  }
}

function printScopedActionResult(label, res) {
  console.log(`  ${label}:`);
  if (res.reasons && res.reasons.length > 0) {
    for (const r of res.reasons) {
      console.log(`    Plan: ${r}`);
    }
  }
  if (res.kernel) {
    const tag = res.kernel.action === 'kept' ? 'Kept' : res.kernel.success ? 'OK' : 'FAILED';
    console.log(`    Kernel/API: ${res.kernel.message} [${tag}]`);
  }
  if (res.componentResults && res.componentResults.length > 0) {
    for (const cr of res.componentResults) {
      if (cr.ok) {
        const gen = cr.component && cr.component.generation != null
          ? ` (gen ${cr.component.generation}${cr.component.pid ? `, PID ${cr.component.pid}` : ''})`
          : (cr.rebuild && cr.rebuild.newGeneration != null ? ` (rebuilt, gen ${cr.rebuild.newGeneration})` : '');
        const st = cr.component ? cr.component.state : (cr.rebuild && cr.rebuild.swapped ? 'swapped' : 'ok');
        console.log(`    Component ${cr.id}: ${st}${gen}`);
      } else {
        console.error(`    Component ${cr.id}: FAILED — ${cr.error || 'unknown error'}`);
      }
    }
  }
  if (res.web) {
    const tag = res.web.action === 'kept' ? 'Kept' : res.web.success ? 'OK' : 'FAILED';
    console.log(`    Web: ${res.web.message} [${tag}]`);
  }
  if (res.hub) {
    console.log(`    Hub: ${res.hub.message}`);
  }
  if (res.notes && res.notes.length > 0) {
    for (const n of res.notes) {
      console.log(`    Note: ${n}`);
    }
  }
  if (res.tmux && !res.tmux.ok) {
    console.error(`    ${res.tmux.message}`);
  } else if (res.tmux && res.tmux.before !== null) {
    console.log(`    ${res.tmux.message}`);
  }
}

function printScopedStatusResult(label, s, ls) {
  const roleTag = s.core.role === 'lm-kernel' ? ' [lm-kernel]' : s.core.role ? ` [${s.core.role}]` : '';
  const verTag = s.core.version ? ` v${s.core.version}` : '';
  const upTag = s.core.uptimeMs != null ? ` up ${ls.formatDurationCompact(s.core.uptimeMs)}` : '';
  const apiStatus = s.core.healthy ? 'Running' : s.core.running ? 'Unhealthy' : 'Stopped';
  const webStatus = s.web.running ? 'Running' : 'Stopped';

  console.log(`  ${label}:`);
  if (s.filter.all || s.filter.includeKernel) {
    console.log(`    API (port ${s.core.port}):  ${apiStatus}${roleTag}${verTag}${upTag}${s.core.pid ? ` (PID ${s.core.pid})` : ''}`);
    if (s.driveable === false) console.log(`    ⚠ NOT DRIVEABLE: ${s.driveWarning}`);
  }
  if (s.filter.all || s.filter.includeWeb) {
    console.log(`    Web (port ${s.web.port}):  ${webStatus}${s.web.pid ? ` (PID ${s.web.pid})` : ''}`);
  }
  if (s.changes && (s.changes.kernelChanged || s.changes.nonKernelChanged || s.changes.webChanged)) {
    const dirty = [];
    if (s.changes.kernelChanged) dirty.push('kernel');
    if (s.changes.nonKernelChanged) dirty.push('non-kernel');
    if (s.changes.webChanged) dirty.push('web');
    console.log(`    Pending changes (${s.changes.source}): ${dirty.join(', ')} — run "lm-assist restart" to apply`);
  }

  if (s.componentsAvailable && s.components.length > 0) {
    if (s.filter.components && s.filter.components.length > 0) {
      for (const id of s.filter.components) {
        const comp = s.components.find((c) => c.id === id);
        if (!comp) {
          console.log(`    Component "${id}": not found`);
        } else {
          for (const line of ls.formatSingleComponentDetail(comp, '    ')) console.log(line);
        }
      }
    } else {
      if (s.componentCounts) {
        const c = s.componentCounts;
        console.log(`    Components:       ${c.ready} ready, ${c.stopped} stopped, ${c.disabled} disabled, ${c.unhealthy} unhealthy (total ${c.total})`);
      }
      const modeFilter = s.filter.all
        ? 'all'
        : s.filter.includeKernel && !s.filter.includeNonKernel
          ? 'kernel'
          : s.filter.includeNonKernel && !s.filter.includeKernel
            ? 'non-kernel'
            : null;
      if (modeFilter) {
        for (const line of ls.formatComponentsSection(s.components, modeFilter, '    ')) {
          console.log(line);
        }
      }
    }
  } else if (s.filter.components && s.filter.components.length > 0) {
    console.log(`    Components:       /components API unavailable (monolithic Core or not running)`);
  }
}

async function main() {
  const svc = loadSm();
  const devCfg = getDevConfig();

  const resolveEnvs = (envFilter) => {
    if (envFilter === 'prod') return ['prod'];
    if (envFilter === 'dev') return ['dev'];
    const list = ['prod'];
    if (devCfg.enabled && devCfg.repoPath) list.push('dev');
    return list;
  };

  switch (command) {
    case 'start': {
      const ls = loadLifecycleScope();
      const scope = ls.parseLifecycleArgs(args);
      if (!scope.ok) {
        console.error(`Error: ${scope.error}`);
        console.error('Usage: lm-assist start [all|kernel|non-kernel|components|web|hub|<component-id>] [--prod|--dev] [--all-components] [--mode kernel|legacy] [--dry-run] [--json]');
        process.exitCode = 1;
        break;
      }
      if (typeof svc.startScoped !== 'function') {
        if (scope.mode !== 'default' && scope.mode !== 'all') {
          console.error('Error: installed service-manager predates scoped start — run a full upgrade/sync.');
          process.exitCode = 1;
          break;
        }
        console.log('Starting lm-assist services...\n');
        const result = await svc.startAll();
        console.log('  Prod:');
        console.log(`    API: ${result.core.message}`);
        console.log(`    Web: ${result.web.message}`);
        if (result.core.success && result.web.success) printComponents(svc);
        else process.exitCode = 1;
        break;
      }

      const envs = resolveEnvs(scope.envFilter);
      const results = [];
      if (!scope.json) console.log(scope.dryRun ? 'Dry-run: start lm-assist services...\n' : 'Starting lm-assist services...\n');
      for (const env of envs) {
        const r = await svc.startScoped(scope, { env, devRepoPath: devCfg.repoPath || undefined });
        results.push(r);
        if (!r.success) process.exitCode = 1;
        if (!scope.json) {
          printScopedActionResult(env === 'dev' ? 'Dev' : 'Prod', r);
          if (envs.length > 1 && env !== envs[envs.length - 1]) console.log('');
        }
      }
      if (scope.json) {
        console.log(JSON.stringify(results.length === 1 ? results[0] : { results }, null, 2));
      } else if (!process.exitCode && !scope.dryRun && (scope.mode === 'default' || scope.mode === 'all')) {
        printComponents(svc);
      }
      break;
    }

    case 'stop': {
      const ls = loadLifecycleScope();
      const scope = ls.parseLifecycleArgs(args);
      if (!scope.ok) {
        console.error(`Error: ${scope.error}`);
        console.error('Usage: lm-assist stop [all|kernel|non-kernel|components|web|hub|<component-id>] [--prod|--dev] [--dry-run] [--json]');
        process.exitCode = 1;
        break;
      }
      if (typeof svc.stopScoped !== 'function') {
        if (scope.mode !== 'default' && scope.mode !== 'all') {
          console.error('Error: installed service-manager predates scoped stop — run a full upgrade/sync.');
          process.exitCode = 1;
          break;
        }
        console.log('Stopping lm-assist services...\n');
        const result = await svc.stopAll();
        console.log('  Prod:');
        console.log(`    API: ${result.core.message}`);
        console.log(`    Web: ${result.web.message}`);
        break;
      }

      const envs = resolveEnvs(scope.envFilter).reverse(); // stop dev before prod
      const results = [];
      if (!scope.json) console.log(scope.dryRun ? 'Dry-run: stop lm-assist services...\n' : 'Stopping lm-assist services...\n');
      for (const env of envs) {
        const r = await svc.stopScoped(scope, { env, devRepoPath: devCfg.repoPath || undefined });
        results.push(r);
        if (!r.success) process.exitCode = 1;
        if (!scope.json) {
          printScopedActionResult(env === 'dev' ? 'Dev' : 'Prod', r);
          if (envs.length > 1 && env !== envs[envs.length - 1]) console.log('');
        }
      }
      if (scope.json) {
        console.log(JSON.stringify(results.length === 1 ? results[0] : { results }, null, 2));
      }
      break;
    }

    case 'restart': {
      const ls = loadLifecycleScope();
      const scope = ls.parseLifecycleArgs(args);
      if (!scope.ok) {
        console.error(`Error: ${scope.error}`);
        console.error('Usage: lm-assist restart [smart|non-kernel|components|web|kernel|hub|all|<component-id>] [--rebuild] [--all-components] [--dry-run] [--prod|--dev] [--json]');
        process.exitCode = 1;
        break;
      }
      if (typeof svc.restartScoped !== 'function') {
        if (scope.mode !== 'default' && scope.mode !== 'all' && scope.mode !== 'smart') {
          console.error('Error: installed service-manager predates scoped restart — run a full upgrade/sync.');
          process.exitCode = 1;
          break;
        }
        console.log('Restarting lm-assist services...\n');
        const result = await svc.restartAll();
        console.log('  Prod:');
        console.log(`    API: ${result.core.message}`);
        console.log(`    Web: ${result.web.message}`);
        if (result.tmux && !result.tmux.ok) {
          console.error(`\n    ${result.tmux.message}`);
          process.exitCode = 1;
        } else if (result.tmux && result.tmux.before !== null) {
          console.log(`    ${result.tmux.message}`);
        }
        if (result.core.success && result.web.success) printComponents(svc);
        else process.exitCode = 1;
        break;
      }

      const envs = resolveEnvs(scope.envFilter);
      const results = [];
      if (!scope.json) {
        const prefix = scope.dryRun ? 'Dry-run: ' : '';
        const modeLabel = (scope.mode === 'default' || scope.mode === 'smart') ? ' (smart)' : ` (${scope.mode})`;
        console.log(`${prefix}Restarting lm-assist services${modeLabel}...\n`);
      }
      for (const env of envs) {
        const r = await svc.restartScoped(scope, { env, devRepoPath: devCfg.repoPath || undefined });
        results.push(r);
        if (!r.success) process.exitCode = 1;
        if (!scope.json) {
          printScopedActionResult(env === 'dev' ? 'Dev' : 'Prod', r);
          if (envs.length > 1 && env !== envs[envs.length - 1]) console.log('');
        }
      }
      if (scope.json) {
        console.log(JSON.stringify(results.length === 1 ? results[0] : { results }, null, 2));
      } else if (!process.exitCode && !scope.dryRun && (scope.mode === 'all' || scope.mode === 'kernel')) {
        printComponents(svc);
      }
      break;
    }

    case 'status': {
      const ls = loadLifecycleScope();
      const scope = ls.parseLifecycleArgs(args);
      if (!scope.ok) {
        console.error(`Error: ${scope.error}`);
        console.error('Usage: lm-assist status [all|kernel|non-kernel|components|web|<component-id>] [--prod|--dev] [--json]');
        process.exitCode = 1;
        break;
      }
      if (typeof svc.statusScoped !== 'function') {
        const s = await svc.status();
        if (scope.json) {
          console.log(JSON.stringify(s, null, 2));
          break;
        }
        console.log('lm-assist Status\n');
        const apiStatus = s.core.healthy ? 'Running' : s.core.running ? 'Unhealthy' : 'Stopped';
        const webStatus = s.web.running ? 'Running' : 'Stopped';
        console.log('  Prod:');
        console.log(`    API (port ${s.core.port}):  ${apiStatus}${s.core.pid ? ` (PID ${s.core.pid})` : ''}`);
        if (s.driveable === false) console.log(`    ⚠ NOT DRIVEABLE: ${s.driveWarning}`);
        console.log(`    Web (port ${s.web.port}):  ${webStatus}${s.web.pid ? ` (PID ${s.web.pid})` : ''}`);
        printComponents(svc);
        break;
      }

      const envs = resolveEnvs(scope.envFilter);
      const results = [];
      if (!scope.json) console.log('lm-assist Status\n');
      for (const env of envs) {
        const s = await svc.statusScoped(scope, { env, devRepoPath: devCfg.repoPath || undefined });
        results.push(s);
        if (!scope.json) {
          printScopedStatusResult(env === 'dev' ? 'Dev' : 'Prod', s, ls);
          if (envs.length > 1 && env !== envs[envs.length - 1]) console.log('');
        }
      }
      if (scope.json) {
        console.log(JSON.stringify(results.length === 1 ? results[0] : { results }, null, 2));
      } else if (scope.mode === 'default' || scope.mode === 'all') {
        printComponents(svc);
      }
      break;
    }

    case 'logs': {
      const isDev = args.includes('--dev');
      const service = args.find(a => ['core', 'web'].includes(a));
      if (!service) {
        console.error('Usage: lm-assist logs [core|web] [--dev]');
        process.exitCode = 1;
        break;
      }
      if (isDev && typeof svc.readDevLog === 'function') {
        const log = svc.readDevLog(service, 100);
        console.log(log);
      } else {
        const log = svc.readLog(service, 100);
        console.log(log);
      }
      break;
    }

  }
}

main().catch((err) => {
  console.error('Error:', err.message || err);
  process.exit(1);
});
