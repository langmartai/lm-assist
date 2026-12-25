/**
 * Self-contained microkernel-aware lifecycle scope parser, build-fingerprint
 * change detector, smart restart planner, and loopback `/components` client.
 *
 * Deliberately imports NO modules from `./components` or `./kernel` so it
 * compiles and runs identically on both microkernel hosts (`role: "lm-kernel"`)
 * and monolithic `origin/main` hosts (where `/components` returns 404).
 *
 * Also doubles as a small CLI helper (`node core/dist/lifecycle-scope.js ...`)
 * invoked by `core.sh`.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// ─── Types ──────────────────────────────────────────────────

export type TargetMode =
  | 'default'
  | 'smart'
  | 'all'
  | 'kernel'
  | 'non-kernel'
  | 'components'
  | 'web'
  | 'hub'
  | 'custom';

export interface ParsedLifecycleScope {
  ok: boolean;
  error?: string;
  mode: TargetMode;
  /** Explicit component IDs (e.g. `['scheduler-mission']`). */
  components: string[];
  includeKernel: boolean;
  includeAllNonKernelComponents: boolean;
  includeWeb: boolean;
  includeHub: boolean;
  dryRun: boolean;
  rebuild: boolean;
  includeStopped: boolean;
  json: boolean;
  envFilter: 'auto' | 'prod' | 'dev';
  coreMode: 'auto' | 'kernel' | 'legacy';
}

export interface RemoteComponentView {
  id: string;
  title?: string;
  version?: string;
  description?: string;
  kind: string;
  required: boolean;
  builtin?: boolean;
  platformSupported?: boolean;
  enabled: boolean;
  activation: string;
  statefulness: string;
  idleTimeoutMs?: number;
  state: string;
  pid: number | null;
  generation: number;
  ipcEndpoint?: string | null;
  startedAt?: number | null;
  lastUsedAt?: number | null;
  uptimeMs?: number | null;
  activeRequests?: number;
  failures?: number;
  lastError?: string | null;
  hasEntry: boolean;
  hasBuild?: boolean;
  provides?: {
    httpPrefixes?: string[];
    wsPrefixes?: string[];
    mcpToolCount?: number;
    uiTabs?: string[];
  };
}

export interface RemoteComponentsResponse {
  available: boolean;
  status?: number;
  components: RemoteComponentView[];
  counts?: {
    total: number;
    required?: number;
    optional?: number;
    ready: number;
    stopped: number;
    disabled: number;
    unhealthy: number;
  };
  error?: string;
}

export interface CoreHealthInfo {
  ok: boolean;
  role: string;
  pid: number | null;
  version: string | null;
  uptimeMs: number | null;
  projectPath: string | null;
  runningFrom: string | null;
  mcpEnabled: boolean | null;
  components: {
    total: number;
    ready: number;
    stopped: number;
    disabled: number;
    unhealthy: number;
  } | null;
}

export interface BuildFingerprint {
  coreDistDir: string;
  coreSrcDir: string | null;
  webDir: string;
  kernelHash: string;
  nonKernelHash: string;
  coreHash: string;
  kernelFileCount: number;
  nonKernelFileCount: number;
  latestKernelDistMtimeMs: number | null;
  latestNonKernelDistMtimeMs: number | null;
  latestKernelSrcMtimeMs: number | null;
  latestNonKernelSrcMtimeMs: number | null;
  webBuildId: string | null;
  latestWebBuildMtimeMs: number | null;
}

export interface RuntimeFingerprint {
  version: 1;
  envKind: 'prod' | 'dev';
  corePid: number | null;
  coreStartedAtMs: number | null;
  coreDistDir: string;
  webDir: string;
  kernelHash: string;
  nonKernelHash: string;
  coreHash: string;
  webBuildId: string | null;
  recordedAt: string;
}

export interface BuildChanges {
  kernelChanged: boolean | null;
  nonKernelChanged: boolean | null;
  webChanged: boolean | null;
  source: 'fingerprint' | 'src-mtime' | 'dist-mtime' | 'none';
}

export interface SmartRestartFacts {
  coreRunning: boolean;
  coreHealthy: boolean;
  coreRole: string | null;
  componentsApiAvailable: boolean;
  components: RemoteComponentView[];
  webRunning: boolean;
  kernelChanged: boolean | null;
  nonKernelChanged: boolean | null;
  webChanged: boolean | null;
  includeStopped?: boolean;
}

export interface SmartRestartPlan {
  mode: 'microkernel' | 'monolith' | 'cold-start';
  restartKernel: boolean;
  restartComponents: string[];
  restartWeb: boolean;
  startWeb: boolean;
  skipKernelReason: string | null;
  reasons: string[];
}

export interface ComponentActionResult {
  ok: boolean;
  id: string;
  action: 'start' | 'stop' | 'restart' | 'rebuild';
  component?: RemoteComponentView;
  rebuild?: {
    buildOk?: boolean;
    exitCode?: number | null;
    durationMs?: number;
    swapped?: boolean;
    newGeneration?: number;
    error?: string;
  };
  error?: string;
}

// ─── Argument Parsing ───────────────────────────────────────

const COMPONENT_ID_TOKEN_RE = /^[a-z0-9][a-z0-9_-]*$/;

function emptyScope(): ParsedLifecycleScope {
  return {
    ok: true,
    mode: 'default',
    components: [],
    includeKernel: false,
    includeAllNonKernelComponents: false,
    includeWeb: false,
    includeHub: false,
    dryRun: false,
    rebuild: false,
    includeStopped: false,
    json: false,
    envFilter: 'auto',
    coreMode: 'auto',
  };
}

export function parseLifecycleArgs(args: string[]): ParsedLifecycleScope {
  const scope = emptyScope();
  let explicitSmart = false;
  let explicitAll = false;
  let hasExplicitTarget = false;
  const categories = new Set<string>();

  const addComponentId = (raw: string): string | null => {
    const id = raw.trim().toLowerCase();
    if (!id || !COMPONENT_ID_TOKEN_RE.test(id)) {
      return `Invalid target or component ID "${raw}"`;
    }
    hasExplicitTarget = true;
    if (id === 'lm-kernel') {
      scope.includeKernel = true;
      categories.add('kernel');
    } else if (!scope.components.includes(id)) {
      scope.components.push(id);
      categories.add('component');
    }
    return null;
  };

  const applyToken = (rawToken: string, allowComponentId: boolean): string | null => {
    const token = rawToken.trim().toLowerCase();
    if (!token) return null;
    switch (token) {
      case 'smart':
      case 'auto':
        explicitSmart = true;
        return null;
      case 'all':
      case 'full':
        explicitAll = true;
        hasExplicitTarget = true;
        scope.includeKernel = true;
        scope.includeWeb = true;
        categories.add('all');
        return null;
      case 'non-kernel':
      case 'nonkernel':
      case 'workers':
      case 'apps':
        hasExplicitTarget = true;
        scope.includeAllNonKernelComponents = true;
        scope.includeWeb = true;
        categories.add('non-kernel');
        return null;
      case 'components':
      case 'component':
        hasExplicitTarget = true;
        scope.includeAllNonKernelComponents = true;
        categories.add('components');
        return null;
      case 'kernel':
      case 'core':
      case 'api':
        hasExplicitTarget = true;
        scope.includeKernel = true;
        categories.add('kernel');
        return null;
      case 'web':
      case 'ui':
        hasExplicitTarget = true;
        scope.includeWeb = true;
        categories.add('web');
        return null;
      case 'hub':
        hasExplicitTarget = true;
        scope.includeHub = true;
        categories.add('hub');
        return null;
      default:
        if (!allowComponentId) {
          return `Unknown target "${rawToken}"`;
        }
        return addComponentId(token);
    }
  };

  const fail = (error: string): ParsedLifecycleScope => ({
    ...scope,
    ok: false,
    error,
  });

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    // Flags with values
    if (arg === '--component' || arg.startsWith('--component=')) {
      const val = arg === '--component' ? args[++i] : arg.slice('--component='.length);
      if (!val || val.startsWith('-')) return fail('Flag --component requires a component ID');
      for (const part of val.split(',')) {
        const err = addComponentId(part);
        if (err) return fail(err);
      }
      continue;
    }

    if (arg === '--only' || arg.startsWith('--only=')) {
      const val = arg === '--only' ? args[++i] : arg.slice('--only='.length);
      if (!val || val.startsWith('-')) return fail('Flag --only requires a comma-separated target list');
      for (const part of val.split(',')) {
        const err = applyToken(part, true);
        if (err) return fail(err);
      }
      continue;
    }

    if (arg === '--mode' || arg.startsWith('--mode=')) {
      const val = (arg === '--mode' ? args[++i] : arg.slice('--mode='.length))?.trim().toLowerCase();
      if (!val || (val !== 'kernel' && val !== 'legacy')) {
        return fail('Flag --mode must be "kernel" or "legacy"');
      }
      scope.coreMode = val;
      continue;
    }

    // Boolean / target flags
    if (arg === '--smart' || arg === '--auto') { explicitSmart = true; continue; }
    if (arg === '--all' || arg === '--full') { applyToken('all', false); continue; }
    if (arg === '--non-kernel' || arg === '--no-kernel') { applyToken('non-kernel', false); continue; }
    if (arg === '--components') { applyToken('components', false); continue; }
    if (arg === '--kernel' || arg === '--core') { applyToken('kernel', false); continue; }
    if (arg === '--web' || arg === '--ui') { applyToken('web', false); continue; }
    if (arg === '--hub') { applyToken('hub', false); continue; }
    if (arg === '--dry-run') { scope.dryRun = true; continue; }
    if (arg === '--rebuild') { scope.rebuild = true; continue; }
    if (arg === '--all-components' || arg === '--include-stopped') { scope.includeStopped = true; continue; }
    if (arg === '--json') { scope.json = true; continue; }
    if (arg === '--dev') {
      if (scope.envFilter === 'prod') return fail('Flags --dev and --prod cannot be used together');
      scope.envFilter = 'dev';
      continue;
    }
    if (arg === '--prod') {
      if (scope.envFilter === 'dev') return fail('Flags --dev and --prod cannot be used together');
      scope.envFilter = 'prod';
      continue;
    }

    if (arg.startsWith('-')) {
      return fail(`Unknown option "${arg}"`);
    }

    // Positional target(s) — comma-separated list allowed
    for (const part of arg.split(',')) {
      const err = applyToken(part, true);
      if (err) return fail(err);
    }
  }

  if (explicitSmart && hasExplicitTarget) {
    return fail('Cannot combine --smart with explicit targets (e.g. kernel, non-kernel, web, all, or component IDs)');
  }

  if (explicitSmart) {
    scope.mode = 'smart';
  } else if (!hasExplicitTarget) {
    scope.mode = 'default';
  } else if (explicitAll && categories.size === 1) {
    scope.mode = 'all';
  } else if (categories.size === 1) {
    const only = Array.from(categories)[0];
    if (only === 'non-kernel') scope.mode = 'non-kernel';
    else if (only === 'components') scope.mode = 'components';
    else if (only === 'kernel') scope.mode = 'kernel';
    else if (only === 'web') scope.mode = 'web';
    else if (only === 'hub') scope.mode = 'hub';
    else scope.mode = 'custom';
  } else {
    scope.mode = 'custom';
  }

  return scope;
}

// ─── Kernel vs Non-Kernel Classifier ────────────────────────

const KERNEL_TOP_FILES = new Set<string>([
  'cli.js',
  'index.js',
  'rest-server.js',
  'lifecycle.js',
  'relaunch-helper.js',
  'service-manager.js',
  'lifecycle-scope.js',
  'windows-session-guard.js',
  'project-settings.js',
  'startup-profiler.js',
]);

const KERNEL_PREFIXES = [
  'kernel/',
  'workspace/',
  'elevated/',
  'hub-client/',
  'cluster/',
  'fabric/',
  'bus/',
  'transport/',
  'auth/',
  'diagnostics/',
  'mcp-server/',
  'api/',
  'config/',
];

const KERNEL_UTILS_FILES = new Set<string>([
  'utils/core-runtime-files.js',
  'utils/log-rotate.js',
  'utils/process-safety.js',
  'utils/claude-mcp-config.js',
  'utils/api-token.js',
]);

const KERNEL_ROUTE_FILES = new Set<string>([
  'routes/index.js',
  'routes/core/components.routes.js',
  'routes/core/workspace.routes.js',
  'routes/core/elevated.routes.js',
  'routes/core/hub.routes.js',
  'routes/core/cluster.routes.js',
  'routes/core/fabric.routes.js',
  'routes/core/bus.routes.js',
  'routes/core/transport.routes.js',
  'routes/core/port-forward.routes.js',
  'routes/core/node.routes.js',
  'routes/core/node-profile.routes.js',
  'routes/core/machine-access.routes.js',
  'routes/core/peer-relay.routes.js',
  'routes/core/fleet.routes.js',
  'routes/core/lifecycle.routes.js',
  'routes/core/auth-tokens.routes.js',
  'routes/core/mcp.routes.js',
  'routes/core/mcp-api.routes.js',
  'routes/core/mcp-tools.routes.js',
  'routes/core/mcp-plugins.routes.js',
  'routes/core/backup.routes.js',
  'routes/core/dev-mode.routes.js',
  'routes/core/ui-pages.routes.js',
  'routes/core/shell-config.routes.js',
  'routes/core/project-settings.routes.js',
  'routes/core/skills.routes.js',
  'routes/core/assist-resources.routes.js',
  'routes/core/health.routes.js',
  'routes/core/origin-anchor.js',
  'routes/core/transport-keys.js',
]);

export function classifyDistPath(relPath: string): 'kernel' | 'non-kernel' {
  let norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (norm.endsWith('.ts') && !norm.endsWith('.d.ts')) {
    norm = norm.slice(0, -3) + '.js';
  }
  if (!norm) return 'non-kernel';

  // Out-of-process worker entrypoints are always non-kernel.
  if (norm.startsWith('components/workers/')) return 'non-kernel';

  // Component manager / catalog / IPC live in lm-kernel.
  if (norm.startsWith('components/')) return 'kernel';

  if (KERNEL_TOP_FILES.has(norm)) return 'kernel';
  if (KERNEL_UTILS_FILES.has(norm)) return 'kernel';
  if (KERNEL_ROUTE_FILES.has(norm)) return 'kernel';
  for (const prefix of KERNEL_PREFIXES) {
    if (norm.startsWith(prefix)) return 'kernel';
  }
  return 'non-kernel';
}

// ─── Content-Based Build Fingerprinting ─────────────────────

function walkFiles(rootDir: string, predicate: (rel: string) => boolean): string[] {
  const out: string[] = [];
  if (!rootDir || !fs.existsSync(rootDir)) return out;
  const visit = (dir: string, relPrefix: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        visit(full, rel);
      } else if (ent.isFile() && predicate(rel)) {
        out.push(rel);
      }
    }
  };
  visit(rootDir, '');
  out.sort();
  return out;
}

export function computeBuildFingerprint(opts: {
  coreDistDir: string;
  webDir: string;
  coreSrcDir?: string;
}): BuildFingerprint {
  const distFiles = walkFiles(opts.coreDistDir, (rel) =>
    rel.endsWith('.js') && !rel.endsWith('.d.ts') && !rel.endsWith('.map'),
  );

  const kernelHash = crypto.createHash('sha256');
  const nonKernelHash = crypto.createHash('sha256');
  const coreHash = crypto.createHash('sha256');
  let kernelFileCount = 0;
  let nonKernelFileCount = 0;
  let latestKernelDistMtimeMs: number | null = null;
  let latestNonKernelDistMtimeMs: number | null = null;

  for (const rel of distFiles) {
    const full = path.join(opts.coreDistDir, rel);
    let data: Buffer;
    let mtimeMs: number;
    try {
      const st = fs.statSync(full);
      mtimeMs = st.mtimeMs;
      data = fs.readFileSync(full);
    } catch {
      continue;
    }
    const fileDigest = crypto.createHash('sha256').update(data).digest('hex');
    const entry = `${rel}\0${fileDigest}\n`;
    coreHash.update(entry);
    const cls = classifyDistPath(rel);
    if (cls === 'kernel') {
      kernelHash.update(entry);
      kernelFileCount++;
      if (latestKernelDistMtimeMs === null || mtimeMs > latestKernelDistMtimeMs) {
        latestKernelDistMtimeMs = mtimeMs;
      }
    } else {
      nonKernelHash.update(entry);
      nonKernelFileCount++;
      if (latestNonKernelDistMtimeMs === null || mtimeMs > latestNonKernelDistMtimeMs) {
        latestNonKernelDistMtimeMs = mtimeMs;
      }
    }
  }

  let latestKernelSrcMtimeMs: number | null = null;
  let latestNonKernelSrcMtimeMs: number | null = null;
  const resolvedSrcDir = opts.coreSrcDir && fs.existsSync(opts.coreSrcDir) ? opts.coreSrcDir : null;
  if (resolvedSrcDir) {
    const srcFiles = walkFiles(resolvedSrcDir, (rel) =>
      rel.endsWith('.ts') && !rel.endsWith('.d.ts') && !rel.includes('__tests__/'),
    );
    for (const rel of srcFiles) {
      let mtimeMs: number;
      try {
        mtimeMs = fs.statSync(path.join(resolvedSrcDir, rel)).mtimeMs;
      } catch {
        continue;
      }
      if (classifyDistPath(rel) === 'kernel') {
        if (latestKernelSrcMtimeMs === null || mtimeMs > latestKernelSrcMtimeMs) {
          latestKernelSrcMtimeMs = mtimeMs;
        }
      } else {
        if (latestNonKernelSrcMtimeMs === null || mtimeMs > latestNonKernelSrcMtimeMs) {
          latestNonKernelSrcMtimeMs = mtimeMs;
        }
      }
    }
  }

  let webBuildId: string | null = null;
  let latestWebBuildMtimeMs: number | null = null;
  if (opts.webDir) {
    const buildIdFile = path.join(opts.webDir, '.next', 'BUILD_ID');
    const standaloneServer = path.join(opts.webDir, '.next', 'standalone', 'web', 'server.js');
    let idPart: string | null = null;
    let buildIdMtime: number | null = null;
    let serverMtime = 0;
    try {
      idPart = fs.readFileSync(buildIdFile, 'utf8').trim();
      buildIdMtime = fs.statSync(buildIdFile).mtimeMs;
      latestWebBuildMtimeMs = buildIdMtime;
    } catch { /* not built */ }
    try {
      serverMtime = Math.floor(fs.statSync(standaloneServer).mtimeMs);
      if (latestWebBuildMtimeMs === null || serverMtime > latestWebBuildMtimeMs) {
        latestWebBuildMtimeMs = serverMtime;
      }
    } catch { /* no standalone */ }
    if (idPart) {
      webBuildId = `${idPart}:${serverMtime}`;
    }
  }

  return {
    coreDistDir: opts.coreDistDir,
    coreSrcDir: resolvedSrcDir,
    webDir: opts.webDir,
    kernelHash: kernelHash.digest('hex'),
    nonKernelHash: nonKernelHash.digest('hex'),
    coreHash: coreHash.digest('hex'),
    kernelFileCount,
    nonKernelFileCount,
    latestKernelDistMtimeMs,
    latestNonKernelDistMtimeMs,
    latestKernelSrcMtimeMs,
    latestNonKernelSrcMtimeMs,
    webBuildId,
    latestWebBuildMtimeMs,
  };
}

export function defaultFingerprintPath(envKind: 'prod' | 'dev'): string {
  return path.join(os.homedir(), '.cache', 'lm-assist', `runtime-fingerprint-${envKind}.json`);
}

export function readRuntimeFingerprint(
  envKind: 'prod' | 'dev',
  filePath: string = defaultFingerprintPath(envKind),
): RuntimeFingerprint | null {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as RuntimeFingerprint;
    if (raw && raw.version === 1 && typeof raw.kernelHash === 'string' && typeof raw.nonKernelHash === 'string') {
      return raw;
    }
  } catch { /* missing or invalid */ }
  return null;
}

export function writeRuntimeFingerprint(
  envKind: 'prod' | 'dev',
  fp: RuntimeFingerprint,
  filePath: string = defaultFingerprintPath(envKind),
): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(fp, null, 2) + '\n', 'utf8');
  } catch { /* best effort */ }
}

export function detectBuildChanges(
  current: BuildFingerprint,
  baseline: RuntimeFingerprint | null,
  runtime: {
    corePid: number | null;
    coreStartedAtMs: number | null;
    webPid?: number | null;
    webStartedAtMs?: number | null;
  },
): BuildChanges {
  const pidMatches =
    baseline !== null &&
    baseline.corePid !== null &&
    runtime.corePid !== null &&
    baseline.corePid === runtime.corePid;

  const startMatches =
    baseline !== null &&
    baseline.coreStartedAtMs !== null &&
    runtime.coreStartedAtMs !== null &&
    Math.abs(baseline.coreStartedAtMs - runtime.coreStartedAtMs) <= 10_000;

  if (baseline && (pidMatches || startMatches)) {
    return {
      kernelChanged: current.kernelHash !== baseline.kernelHash,
      nonKernelChanged: current.nonKernelHash !== baseline.nonKernelHash,
      webChanged:
        current.webBuildId !== null && baseline.webBuildId !== null
          ? current.webBuildId !== baseline.webBuildId
          : null,
      source: 'fingerprint',
    };
  }

  const SLOP_MS = 2_000;
  const webRefStart = runtime.webStartedAtMs ?? runtime.coreStartedAtMs;

  if (current.latestKernelSrcMtimeMs !== null && runtime.coreStartedAtMs !== null) {
    return {
      kernelChanged: current.latestKernelSrcMtimeMs > runtime.coreStartedAtMs + SLOP_MS,
      nonKernelChanged:
        current.latestNonKernelSrcMtimeMs !== null
          ? current.latestNonKernelSrcMtimeMs > runtime.coreStartedAtMs + SLOP_MS
          : false,
      webChanged:
        current.latestWebBuildMtimeMs !== null && webRefStart !== null
          ? current.latestWebBuildMtimeMs > webRefStart + SLOP_MS
          : null,
      source: 'src-mtime',
    };
  }

  if (runtime.coreStartedAtMs !== null && (current.latestKernelDistMtimeMs !== null || current.latestNonKernelDistMtimeMs !== null)) {
    return {
      kernelChanged:
        current.latestKernelDistMtimeMs !== null
          ? current.latestKernelDistMtimeMs > runtime.coreStartedAtMs + SLOP_MS
          : null,
      nonKernelChanged:
        current.latestNonKernelDistMtimeMs !== null
          ? current.latestNonKernelDistMtimeMs > runtime.coreStartedAtMs + SLOP_MS
          : null,
      webChanged:
        current.latestWebBuildMtimeMs !== null && webRefStart !== null
          ? current.latestWebBuildMtimeMs > webRefStart + SLOP_MS
          : null,
      source: 'dist-mtime',
    };
  }

  return {
    kernelChanged: null,
    nonKernelChanged: null,
    webChanged: null,
    source: 'none',
  };
}

// ─── Pure Smart Restart Planner ─────────────────────────────

export function planSmartRestart(facts: SmartRestartFacts): SmartRestartPlan {
  const reasons: string[] = [];

  if (!facts.coreRunning || !facts.coreHealthy) {
    reasons.push(
      facts.coreRunning
        ? 'Core API is running but unhealthy — restarting Core'
        : 'Core API is not running — starting Core',
    );
    const startWeb = !facts.webRunning;
    const restartWeb = facts.webRunning && facts.webChanged === true;
    if (startWeb) reasons.push('Web UI is not running — starting Web UI');
    else if (restartWeb) reasons.push('Web UI build changed — restarting Web UI');
    else if (facts.webRunning) reasons.push('Web UI is running and unchanged — leaving Web UI up');
    return {
      mode: 'cold-start',
      restartKernel: true,
      restartComponents: [],
      restartWeb,
      startWeb,
      skipKernelReason: null,
      reasons,
    };
  }

  // Microkernel path
  if (facts.coreRole === 'lm-kernel' && facts.componentsApiAvailable) {
    const optional = facts.components.filter((c) => !c.required && c.enabled && c.hasEntry);
    const webCompActive = optional.some(
      (c) => c.id === 'web-ui' && (c.state === 'ready' || c.state === 'starting' || c.state === 'unhealthy'),
    );
    const unhealthy = optional.filter((c) => c.state === 'unhealthy').map((c) => c.id);
    const activeServiceWorkers = optional
      .filter(
        (c) =>
          c.id !== 'web-ui' &&
          (facts.includeStopped ||
            c.state === 'ready' ||
            c.state === 'starting' ||
            c.state === 'unhealthy' ||
            c.activation === 'always-on'),
      )
      .map((c) => c.id);

    if (facts.kernelChanged === true) {
      reasons.push('Kernel files changed — restarting lm-kernel');
      const startWeb = !webCompActive && !facts.webRunning;
      const restartWeb = !webCompActive && facts.webRunning && facts.webChanged === true;
      if (startWeb) reasons.push('Web UI is not running — starting Web UI');
      else if (restartWeb) reasons.push('Web UI build changed — restarting Web UI');
      else if (facts.webRunning && !webCompActive) reasons.push('Web UI build unchanged — leaving Web UI running');
      return {
        mode: 'microkernel',
        restartKernel: true,
        restartComponents: [],
        restartWeb,
        startWeb,
        skipKernelReason: null,
        reasons,
      };
    }

    const skipKernelReason = 'lm-kernel is healthy and kernel files are unchanged — kept running (Hub/MCP preserved)';
    const restartComponentsSet = new Set<string>();
    let restartWeb = false;
    let startWeb = false;

    const hasSpecificChange =
      facts.nonKernelChanged === true ||
      facts.webChanged === true ||
      unhealthy.length > 0 ||
      (!facts.webRunning && !webCompActive);

    if (hasSpecificChange) {
      if (facts.nonKernelChanged === true) {
        for (const id of activeServiceWorkers) restartComponentsSet.add(id);
        reasons.push(
          activeServiceWorkers.length > 0
            ? `Non-kernel files changed — hot-restarting ${activeServiceWorkers.length} worker(s)`
            : 'Non-kernel files changed — no active workers to restart (on-demand workers pick up new code on next request)',
        );
      } else if (unhealthy.length > 0) {
        for (const id of unhealthy) restartComponentsSet.add(id);
        reasons.push(`Unhealthy component(s) detected — restarting: ${unhealthy.join(', ')}`);
      }
      if (facts.webChanged === true) {
        if (webCompActive) {
          restartComponentsSet.add('web-ui');
          reasons.push('Web UI build changed — restarting managed web-ui component');
        } else {
          restartWeb = true;
          reasons.push('Web UI build changed — restarting Web UI');
        }
      } else if (!facts.webRunning && !webCompActive) {
        startWeb = true;
        reasons.push('Web UI is not running — starting Web UI');
      }
    } else {
      for (const id of activeServiceWorkers) restartComponentsSet.add(id);
      if (webCompActive) {
        restartComponentsSet.add('web-ui');
      } else if (facts.webRunning) {
        restartWeb = true;
      }
      reasons.push(
        'No kernel changes detected — hot-restarting non-kernel layer while keeping lm-kernel alive (use "restart kernel" or "restart all" to force a kernel restart)',
      );
    }

    return {
      mode: 'microkernel',
      restartKernel: false,
      restartComponents: Array.from(restartComponentsSet),
      restartWeb,
      startWeb,
      skipKernelReason,
      reasons,
    };
  }

  // Monolithic fallback path (no /components or role !== 'lm-kernel')
  const coreChanged = facts.kernelChanged === true || facts.nonKernelChanged === true;
  const coreUnchanged = facts.kernelChanged === false && facts.nonKernelChanged === false;

  if (coreUnchanged && facts.webChanged === true) {
    reasons.push('Only Web UI build changed — restarting Web UI without restarting Core API');
    return {
      mode: 'monolith',
      restartKernel: false,
      restartComponents: [],
      restartWeb: true,
      startWeb: false,
      skipKernelReason: 'Core API is healthy and unchanged; only Web UI changed',
      reasons,
    };
  }

  if (coreChanged && facts.webChanged === false && facts.webRunning) {
    reasons.push('Core files changed while Web UI build is unchanged — restarting Core API only');
    return {
      mode: 'monolith',
      restartKernel: true,
      restartComponents: [],
      restartWeb: false,
      startWeb: false,
      skipKernelReason: null,
      reasons,
    };
  }

  reasons.push('Monolithic Core mode (no /components API) — restarting Core API and Web UI');
  return {
    mode: 'monolith',
    restartKernel: true,
    restartComponents: [],
    restartWeb: facts.webRunning,
    startWeb: !facts.webRunning,
    skipKernelReason: null,
    reasons,
  };
}

// ─── Loopback HTTP Helpers ──────────────────────────────────

export function readApiToken(): Record<string, string> {
  try {
    const dir = process.env.LM_ASSIST_DATA_DIR || path.join(os.homedir(), '.lm-assist');
    const token = fs.readFileSync(path.join(dir, 'api-token'), 'utf8').trim();
    if (token) return { 'x-api-key': token };
  } catch { /* no token */ }
  return {};
}

export async function probeCoreHealth(port: number): Promise<CoreHealthInfo | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as any;
    const data = json?.data || {};
    const uptimeMs =
      typeof json?.uptimeMs === 'number'
        ? json.uptimeMs
        : typeof data?.uptime === 'number'
          ? data.uptime * 1000
          : null;
    const role = String(json?.role || data?.role || 'monolith');
    const pid = typeof json?.pid === 'number' ? json.pid : typeof data?.pid === 'number' ? data.pid : null;
    const comps = json?.components || data?.components || null;
    return {
      ok: true,
      role,
      pid,
      version: typeof data?.version === 'string' ? data.version : null,
      uptimeMs,
      projectPath: typeof data?.projectPath === 'string' ? data.projectPath : null,
      runningFrom: typeof data?.runningFrom === 'string' ? data.runningFrom : null,
      mcpEnabled: typeof json?.mcpEnabled === 'boolean' ? json.mcpEnabled : typeof data?.mcpEnabled === 'boolean' ? data.mcpEnabled : null,
      components: comps && typeof comps.total === 'number'
        ? {
            total: comps.total,
            ready: comps.ready ?? 0,
            stopped: comps.stopped ?? 0,
            disabled: comps.disabled ?? 0,
            unhealthy: comps.unhealthy ?? 0,
          }
        : null,
    };
  } catch {
    return null;
  }
}

export async function fetchComponents(port: number): Promise<RemoteComponentsResponse> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/components`, {
      headers: readApiToken(),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      return { available: false, status: res.status, components: [] };
    }
    const json = (await res.json()) as any;
    const components = Array.isArray(json?.data?.components)
      ? (json.data.components as RemoteComponentView[])
      : Array.isArray(json?.components)
        ? (json.components as RemoteComponentView[])
        : null;
    if (!components) {
      return { available: false, status: res.status, components: [], error: 'Unexpected /components payload' };
    }
    return {
      available: true,
      status: res.status,
      components,
      counts: json?.data?.counts || json?.counts,
    };
  } catch (err) {
    return {
      available: false,
      components: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function callComponentAction(
  port: number,
  id: string,
  action: 'start' | 'stop' | 'restart' | 'rebuild',
): Promise<ComponentActionResult> {
  const timeoutMs = action === 'rebuild' ? 180_000 : 30_000;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/components/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...readApiToken() },
      body: '{}',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as any;
    if (!res.ok || json?.success === false) {
      const msg =
        typeof json?.error === 'string'
          ? json.error
          : json?.error?.message || `HTTP ${res.status}`;
      return { ok: false, id, action, error: msg };
    }
    if (action === 'rebuild') {
      const data = json?.data || {};
      return {
        ok: data.buildOk !== false,
        id,
        action,
        rebuild: {
          buildOk: data.buildOk,
          exitCode: data.exitCode,
          durationMs: data.durationMs,
          swapped: data.swapped,
          newGeneration: data.newGeneration,
          error: data.error,
        },
        error: data.buildOk === false ? (data.error || `Build failed (exit ${data.exitCode})`) : undefined,
      };
    }
    return {
      ok: true,
      id,
      action,
      component: (json?.data?.component || json?.component) as RemoteComponentView | undefined,
    };
  } catch (err) {
    return {
      ok: false,
      id,
      action,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function resolveLiveCoreDistDir(
  health: CoreHealthInfo | null,
  fallbackRoot: string,
): { coreDistDir: string; coreSrcDir?: string } {
  const tryRoot = (coreDir: string): { coreDistDir: string; coreSrcDir?: string } | null => {
    const dist = path.join(coreDir, 'dist');
    if (fs.existsSync(path.join(dist, 'cli.js'))) {
      const src = path.join(coreDir, 'src');
      return { coreDistDir: dist, coreSrcDir: fs.existsSync(src) ? src : undefined };
    }
    return null;
  };
  if (health?.projectPath) {
    const p = health.projectPath;
    if (p.endsWith(`${path.sep}core`) || p.endsWith('/core') || p.endsWith('\\core')) {
      const hit = tryRoot(p);
      if (hit) return hit;
    } else {
      const hit = tryRoot(path.join(p, 'core'));
      if (hit) return hit;
    }
  }
  const fallback = tryRoot(path.join(fallbackRoot, 'core'));
  if (fallback) return fallback;
  return { coreDistDir: path.join(fallbackRoot, 'core', 'dist') };
}

export function formatDurationCompact(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (m < 60) return `${m}m${s ? `${s}s` : ''}`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  if (h < 24) return `${h}h${rm ? `${rm}m` : ''}`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return `${d}d${rh ? `${rh}h` : ''}`;
}

export function formatComponentsSection(
  components: RemoteComponentView[],
  filter: 'all' | 'kernel' | 'non-kernel' | 'components' = 'all',
  indent = '    ',
): string[] {
  const lines: string[] = [];
  const kernelComps = components.filter((c) => c.required || c.kind === 'kernel-builtin');
  const nonKernelComps = components.filter((c) => !c.required && c.kind !== 'kernel-builtin');

  const pad = (s: string, n: number) => s.length >= n ? s : s + ' '.repeat(n - s.length);
  const renderRows = (list: RemoteComponentView[]) => {
    for (const c of list) {
      const gen = c.hasEntry ? `gen:${c.generation}` : 'in-proc';
      const pid = c.pid ? `PID ${c.pid}` : '-';
      const err = c.state === 'unhealthy' && c.lastError ? `  ! ${c.lastError}` : '';
      lines.push(
        `${indent}  ${pad(c.id, 18)} ${pad(c.state, 10)} ${pad(c.activation, 10)} ${pad(c.statefulness, 10)} ${pad(gen, 8)} ${pid}${err}`,
      );
    }
  };

  if (filter === 'all' || filter === 'kernel') {
    lines.push(`${indent}Kernel (in-process):`);
    renderRows(kernelComps);
  }
  if (filter === 'all' || filter === 'non-kernel' || filter === 'components') {
    lines.push(`${indent}Non-Kernel (optional workers):`);
    renderRows(nonKernelComps);
  }
  return lines;
}

export function formatSingleComponentDetail(c: RemoteComponentView, indent = '  '): string[] {
  const lines: string[] = [];
  lines.push(`${indent}${c.id}${c.title && c.title !== c.id ? ` — ${c.title}` : ''}`);
  lines.push(`${indent}  Kind:         ${c.kind} (${c.required ? 'required / kernel' : 'optional / non-kernel'})`);
  lines.push(`${indent}  State:        ${c.state}${c.enabled ? '' : ' (disabled)'}`);
  lines.push(`${indent}  Activation:   ${c.activation} | ${c.statefulness}`);
  lines.push(`${indent}  PID / Gen:    ${c.pid ?? '-'} / ${c.hasEntry ? `gen ${c.generation}` : 'in-process'}`);
  if (c.uptimeMs !== null && c.uptimeMs !== undefined) {
    lines.push(`${indent}  Uptime:       ${formatDurationCompact(c.uptimeMs)}`);
  }
  if (typeof c.failures === 'number' && c.failures > 0) {
    lines.push(`${indent}  Failures:     ${c.failures}`);
  }
  if (c.lastError) {
    lines.push(`${indent}  Last Error:   ${c.lastError}`);
  }
  if (c.provides?.httpPrefixes?.length) {
    lines.push(`${indent}  HTTP Routes:  ${c.provides.httpPrefixes.join(', ')}`);
  }
  return lines;
}

// ─── CLI Bridge for core.sh ─────────────────────────────────

function readCliFlag(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && args[i + 1] !== undefined) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return undefined;
}

async function runCli(): Promise<void> {
  const sub = process.argv[2];
  const rest = process.argv.slice(3);

  if (sub === 'parse') {
    const sep = rest.indexOf('--');
    const parseArgs = sep >= 0 ? rest.slice(sep + 1) : rest;
    const parsed = parseLifecycleArgs(parseArgs);
    process.stdout.write(JSON.stringify(parsed) + '\n');
    process.exit(parsed.ok ? 0 : 1);
  }

  if (sub === 'plan') {
    const port = parseInt(readCliFlag(rest, '--port') || '3200', 10);
    const webPort = parseInt(readCliFlag(rest, '--web-port') || '3948', 10);
    const root = readCliFlag(rest, '--root') || process.cwd();
    const envKind = (readCliFlag(rest, '--env') === 'prod' ? 'prod' : 'dev') as 'prod' | 'dev';
    const includeStopped = rest.includes('--include-stopped');
    const webRunning = rest.includes('--web-running');

    const health = await probeCoreHealth(port);
    const compResp = health ? await fetchComponents(port) : { available: false, components: [] as RemoteComponentView[] };
    const { coreDistDir, coreSrcDir } = resolveLiveCoreDistDir(health, root);
    const webDir = path.join(root, 'web');
    const currentFp = computeBuildFingerprint({ coreDistDir, coreSrcDir, webDir });
    const baseline = readRuntimeFingerprint(envKind);
    const coreStartedAtMs =
      health && health.uptimeMs !== null ? Date.now() - health.uptimeMs : null;
    const changes = detectBuildChanges(currentFp, baseline, {
      corePid: health?.pid ?? null,
      coreStartedAtMs,
    });
    const plan = planSmartRestart({
      coreRunning: !!health,
      coreHealthy: !!health?.ok,
      coreRole: health?.role ?? null,
      componentsApiAvailable: compResp.available,
      components: compResp.components,
      webRunning,
      kernelChanged: changes.kernelChanged,
      nonKernelChanged: changes.nonKernelChanged,
      webChanged: changes.webChanged,
      includeStopped,
    });
    process.stdout.write(
      JSON.stringify({
        health,
        componentsAvailable: compResp.available,
        componentsCount: compResp.components.length,
        changes,
        plan,
      }) + '\n',
    );
    return;
  }

  if (sub === 'record-fingerprint') {
    const port = parseInt(readCliFlag(rest, '--port') || '3200', 10);
    const root = readCliFlag(rest, '--root') || process.cwd();
    const envKind = (readCliFlag(rest, '--env') === 'prod' ? 'prod' : 'dev') as 'prod' | 'dev';
    const health = await probeCoreHealth(port);
    const { coreDistDir, coreSrcDir } = resolveLiveCoreDistDir(health, root);
    const webDir = path.join(root, 'web');
    const currentFp = computeBuildFingerprint({ coreDistDir, coreSrcDir, webDir });
    const coreStartedAtMs =
      health && health.uptimeMs !== null ? Date.now() - health.uptimeMs : null;
    writeRuntimeFingerprint(envKind, {
      version: 1,
      envKind,
      corePid: health?.pid ?? null,
      coreStartedAtMs,
      coreDistDir,
      webDir,
      kernelHash: currentFp.kernelHash,
      nonKernelHash: currentFp.nonKernelHash,
      coreHash: currentFp.coreHash,
      webBuildId: currentFp.webBuildId,
      recordedAt: new Date().toISOString(),
    });
    process.stdout.write(JSON.stringify({ ok: true, envKind, corePid: health?.pid ?? null }) + '\n');
    return;
  }

  if (sub === 'components-status') {
    const port = parseInt(readCliFlag(rest, '--port') || '3200', 10);
    const filter = (readCliFlag(rest, '--filter') || 'all').toLowerCase();
    const asJson = rest.includes('--json');
    const resp = await fetchComponents(port);
    if (!resp.available) {
      if (asJson) {
        process.stdout.write(JSON.stringify(resp) + '\n');
      }
      process.exit(2);
    }
    if (asJson) {
      process.stdout.write(JSON.stringify(resp) + '\n');
      return;
    }
    if (filter === 'all' || filter === 'kernel' || filter === 'non-kernel' || filter === 'components') {
      const lines = formatComponentsSection(resp.components, filter as any, '    ');
      if (resp.counts) {
        process.stdout.write(
          `    Summary: ${resp.counts.ready} ready, ${resp.counts.stopped} stopped, ${resp.counts.disabled} disabled, ${resp.counts.unhealthy} unhealthy (total ${resp.counts.total})\n`,
        );
      }
      process.stdout.write(lines.join('\n') + '\n');
      return;
    }
    const single = resp.components.find((c) => c.id === filter);
    if (!single) {
      process.stderr.write(`Unknown component "${filter}"\n`);
      process.exit(1);
    }
    process.stdout.write(formatSingleComponentDetail(single, '    ').join('\n') + '\n');
    return;
  }

  if (sub === 'component-action') {
    const port = parseInt(readCliFlag(rest, '--port') || '3200', 10);
    const action = (readCliFlag(rest, '--action') || 'restart') as 'start' | 'stop' | 'restart' | 'rebuild';
    if (!['start', 'stop', 'restart', 'rebuild'].includes(action)) {
      process.stderr.write(`Invalid action "${action}"\n`);
      process.exit(1);
    }
    const resp = await fetchComponents(port);
    if (!resp.available) {
      process.stdout.write(JSON.stringify({ available: false, results: [], message: 'Core API has no /components endpoint (monolithic mode)' }) + '\n');
      process.exit(2);
    }

    const idsFlag = readCliFlag(rest, '--ids');
    const excludeWebUi = rest.includes('--exclude-web-ui');
    let targets: string[] = [];

    if (idsFlag) {
      targets = idsFlag.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (rest.includes('--all-optional')) {
      targets = resp.components
        .filter((c) => !c.required && c.enabled && c.hasEntry && (!excludeWebUi || c.id !== 'web-ui'))
        .map((c) => c.id);
    } else if (rest.includes('--always-on')) {
      targets = resp.components
        .filter((c) => !c.required && c.enabled && c.hasEntry && c.activation === 'always-on' && (!excludeWebUi || c.id !== 'web-ui'))
        .map((c) => c.id);
    } else if (rest.includes('--running')) {
      targets = resp.components
        .filter((c) => !c.required && c.enabled && c.hasEntry && (c.state === 'ready' || c.state === 'starting' || c.state === 'unhealthy' || c.state === 'draining') && (!excludeWebUi || c.id !== 'web-ui'))
        .map((c) => c.id);
    } else if (rest.includes('--active')) {
      targets = resp.components
        .filter((c) => !c.required && c.enabled && c.hasEntry && (c.state === 'ready' || c.state === 'starting' || c.state === 'unhealthy' || c.activation === 'always-on') && (!excludeWebUi || c.id !== 'web-ui'))
        .map((c) => c.id);
    }

    const results: ComponentActionResult[] = [];
    for (const id of targets) {
      const comp = resp.components.find((c) => c.id === id);
      if (!comp) {
        results.push({ ok: false, id, action, error: `Unknown component "${id}"` });
        continue;
      }
      if (comp.required && !comp.hasEntry) {
        results.push({ ok: false, id, action, error: `Component "${id}" is kernel-resident (in-process) — use "kernel" target instead` });
        continue;
      }
      results.push(await callComponentAction(port, id, action));
    }

    const allOk = results.every((r) => r.ok);
    process.stdout.write(JSON.stringify({ available: true, results }) + '\n');
    process.exit(allOk ? 0 : 1);
  }

  process.stderr.write(`Usage: lifecycle-scope <parse|plan|record-fingerprint|components-status|component-action> [options]\n`);
  process.exit(1);
}

if (require.main === module) {
  runCli().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
