/**
 * Multi-account Google Colab Web (`colab.research.google.com`) CDP controller.
 *
 * Reuses the same isolated Chrome profiles and CDP ports (9225+) tracked in
 * `~/.lm-assist/gemini-web/accounts.json` so all signed-in Google accounts can
 * query status/compute units, create/connect runtimes, change hardware type
 * (CPU / T4 / L4 / G4 / A100 / H100 / v5e-1 / v6e-1 + High-RAM), disconnect,
 * run code cells, and bootstrap key-only SSH tunnels (cloudflared / ngrok).
 *
 * Uses locale-independent Colab command IDs, Shadow DOM traversal,
 * `/tun/m/assignments`, `/tun/m/ccu-info`, and `window.colab.global.notebook`
 * APIs so it works identically in English, Chinese, and other UI locales.
 */

import { execFile, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { evalInTab, httpPutJSON, listTargets, navigateTab, type CDPTarget } from '../utils/browser-control';
import { listGeminiAccounts, resolveGeminiAccountPort } from '../utils/gemini-web-accounts';
import {
  clearColabSshEntry,
  getColabSshEntry,
  listColabSshEntries,
  saveColabSshEntry,
} from './colab-ssh-store';

export const COLAB_WEB_READ_ACTIONS = [
  'accounts',
  'credits',
  'status',
  'sessions',
  'usage',
  'ssh-status',
] as const;

export const COLAB_WEB_WRITE_ACTIONS = [
  'open',
  'connect',
  'change-runtime',
  'disconnect',
  'exec-cell',
  'ssh-setup',
  'ssh-exec',
] as const;

export type ColabWebReadAction = (typeof COLAB_WEB_READ_ACTIONS)[number];
export type ColabWebWriteAction = (typeof COLAB_WEB_WRITE_ACTIONS)[number];

export interface ColabWebError {
  ok: false;
  code: string;
  message: string;
  data?: unknown;
}

export interface ColabWebOk<T = Record<string, unknown>> {
  ok: true;
  data: T;
}

export type ColabWebResult<T = Record<string, unknown>> = ColabWebOk<T> | ColabWebError;

export interface ColabWebCcuInfo {
  computeUnitsBalance: number | null;
  usageRatePerHour: number | null;
  activeAssignments: number | null;
  eligibleGpus: string[];
  ineligibleGpus: string[];
  eligibleTpus: string[];
}

const ACCELERATOR_MAP: Record<string, string> = {
  '': '',
  cpu: '',
  none: '',
  t4: 'GPU,T4',
  'gpu,t4': 'GPU,T4',
  l4: 'GPU,L4',
  'gpu,l4': 'GPU,L4',
  g4: 'GPU,G4',
  'gpu,g4': 'GPU,G4',
  a100: 'GPU,A100',
  'gpu,a100': 'GPU,A100',
  h100: 'GPU,H100',
  'gpu,h100': 'GPU,H100',
  v5e1: 'TPU,V5E1',
  'v5e-1': 'TPU,V5E1',
  'tpu,v5e1': 'TPU,V5E1',
  v6e1: 'TPU,V6E1',
  'v6e-1': 'TPU,V6E1',
  'tpu,v6e1': 'TPU,V6E1',
};

const VALID_LANGUAGES = new Set(['python3', 'ir', 'julia']);
const PUBKEY_PREFIX_RE = /^(?:ssh-(?:ed25519|rsa|dss)|ecdsa-sha2-nistp(?:256|384|521)|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)\s+[A-Za-z0-9+/=]+(?:\s+[^\r\n]*)?$/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Normalize a friendly hardware accelerator name to Colab's `mwc-radio` value. */
export function normalizeColabAccelerator(raw: string): string | null {
  const key = raw.trim().toLowerCase().replace(/\s+(gpu|tpu)$/i, '').replace(/\s+/g, '');
  if (Object.hasOwn(ACCELERATOR_MAP, key)) return ACCELERATOR_MAP[key];
  return null;
}

/** Parse the JSON array returned by `/tun/m/ccu-info?authuser=0`. */
export function parseColabCcuJson(raw: unknown): ColabWebCcuInfo {
  if (!Array.isArray(raw)) {
    return {
      computeUnitsBalance: null,
      usageRatePerHour: null,
      activeAssignments: null,
      eligibleGpus: [],
      ineligibleGpus: [],
      eligibleTpus: [],
    };
  }
  const strArr = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  return {
    computeUnitsBalance: typeof raw[0] === 'number' ? Number(raw[0].toFixed(2)) : null,
    usageRatePerHour: typeof raw[1] === 'number' ? raw[1] : null,
    activeAssignments: typeof raw[2] === 'number' ? raw[2] : null,
    eligibleGpus: strArr(raw[3]),
    ineligibleGpus: strArr(raw[4]),
    eligibleTpus: strArr(raw[6]),
  };
}

/** Validate an SSH public key (never accepts private keys or multiline payloads). */
export function validateSshPublicKey(key: string): string | null {
  const trimmed = key.trim();
  if (!trimmed || trimmed.includes('\n') || trimmed.includes('\r')) return null;
  if (/PRIVATE KEY/i.test(trimmed)) return null;
  return PUBKEY_PREFIX_RE.test(trimmed) ? trimmed : null;
}

const SSH_HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/;

/** Validate an SSH hostname/IP strictly (rejects flags, whitespace, shell chars). */
export function validateSshHost(raw: string): string | null {
  const s = raw.trim();
  return SSH_HOST_RE.test(s) ? s : null;
}

/** POSIX single-quote wrapper for remote `cd -- '...' && <command>`. */
export function buildRemoteSshCommand(command: string, cwd?: string): string {
  if (!cwd || !cwd.trim()) return command;
  const escaped = cwd.replace(/'/g, `'\\''`);
  return `cd -- '${escaped}' && ${command}`;
}

function truncateUtf8(buf: Buffer | string, maxBytes: number): { text: string; truncated: boolean } {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8');
  if (b.length <= maxBytes) return { text: b.toString('utf8'), truncated: false };
  return { text: b.subarray(0, maxBytes).toString('utf8'), truncated: true };
}

function resolveDefaultKeyPair(): { publicKey: string; privateKeyPath: string | null } | null {
  const sshDir = path.join(os.homedir(), '.ssh');
  if (!fs.existsSync(sshDir)) return null;
  const preferred = ['id_ed25519.pub', 'id_ecdsa.pub', 'id_rsa.pub'];
  let candidates: string[] = [];
  try {
    const files = fs.readdirSync(sshDir).filter((f) => f.endsWith('.pub'));
    candidates = [
      ...preferred.filter((p) => files.includes(p)),
      ...files.filter((f) => !preferred.includes(f)).sort(),
    ];
  } catch {
    return null;
  }
  for (const name of candidates) {
    try {
      const pubFile = path.join(sshDir, name);
      const ok = validateSshPublicKey(fs.readFileSync(pubFile, 'utf-8'));
      if (ok) {
        const privCandidate = pubFile.slice(0, -4);
        return { publicKey: ok, privateKeyPath: fs.existsSync(privCandidate) ? privCandidate : null };
      }
    } catch {
      /* skip unreadable */
    }
  }
  return null;
}

function runSshOnce(
  args: string[],
  timeoutMs: number,
  maxOutputBytes: number,
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }> {
  return new Promise((resolve) => {
    execFile(
      'ssh',
      args,
      { timeout: timeoutMs, maxBuffer: Math.max(maxOutputBytes * 2, 1024 * 1024), windowsHide: true },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
        const timedOut = Boolean(e?.killed);
        const exitCode = e ? (typeof e.code === 'number' ? e.code : (timedOut ? 124 : 255)) : 0;
        const outT = truncateUtf8(stdout || '', maxOutputBytes);
        const errT = truncateUtf8(stderr || (e && typeof e.code === 'string' ? e.message : ''), maxOutputBytes);
        resolve({
          exitCode,
          stdout: outT.text,
          stderr: errT.text,
          timedOut,
          truncated: outT.truncated || errT.truncated,
        });
      },
    );
  });
}

function hasLocalCloudflared(): boolean {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    execFileSync(cmd, ['cloudflared'], { stdio: 'ignore', timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Generate a safe Python bootstrap snippet for configuring key-only OpenSSH +
 * tunnel (`cloudflared` quick tunnel or `ngrok` TCP) inside a Colab runtime.
 */
export function buildColabSshSetupScript(opts: {
  publicKey: string;
  provider?: 'cloudflared' | 'ngrok';
  ngrokAuthToken?: string;
}): string {
  const provider = opts.provider === 'ngrok' ? 'ngrok' : 'cloudflared';
  const pubKeyJson = JSON.stringify(opts.publicKey);
  const sshPort = 2229;
  const basePy = [
    'import os, re, signal, subprocess, time, pathlib',
    `PUB_KEY = ${pubKeyJson}`,
    `SSH_PORT = ${sshPort}`,
    'def sh(cmd, check=False):',
    '    return subprocess.run(cmd, shell=True, text=True, capture_output=True, check=check)',
    'if not os.path.exists("/usr/sbin/sshd"):',
    '    sh("apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq openssh-server curl")',
    'sh("ssh-keygen -A")',
    'ssh_dir = pathlib.Path("/root/.ssh")',
    'ssh_dir.mkdir(mode=0o700, parents=True, exist_ok=True)',
    'os.chmod(ssh_dir, 0o700)',
    'auth_keys = ssh_dir / "authorized_keys"',
    'existing = auth_keys.read_text() if auth_keys.exists() else ""',
    'if PUB_KEY not in existing:',
    '    auth_keys.write_text((existing.rstrip() + "\\n" if existing.strip() else "") + PUB_KEY + "\\n")',
    'os.chmod(auth_keys, 0o600)',
    'pathlib.Path("/run/sshd").mkdir(parents=True, exist_ok=True)',
    'pid_file = pathlib.Path("/run/sshd-lm-assist.pid")',
    'if pid_file.exists():',
    '    try: os.kill(int(pid_file.read_text().strip()), signal.SIGTERM)',
    '    except Exception: pass',
    '    time.sleep(0.3)',
    'cfg = pathlib.Path("/etc/ssh/sshd_config.lm-assist")',
    'host_keys = "\\n".join(f"HostKey {p}" for p in sorted(pathlib.Path("/etc/ssh").glob("ssh_host_*_key")) if not p.name.endswith(".pub"))',
    'cfg.write_text(f"Port {SSH_PORT}\\nListenAddress 127.0.0.1\\nPidFile /run/sshd-lm-assist.pid\\nPermitRootLogin prohibit-password\\nPasswordAuthentication no\\nPubkeyAuthentication yes\\nKbdInteractiveAuthentication no\\nAuthorizedKeysFile /root/.ssh/authorized_keys\\nUsePAM no\\nSubsystem sftp /usr/lib/openssh/sftp-server\\n{host_keys}\\n")',
    'res_sshd = sh(f"/usr/sbin/sshd -f {cfg}")',
    'if res_sshd.returncode != 0:',
    '    raise RuntimeError("sshd failed: " + (res_sshd.stderr or res_sshd.stdout))',
  ];
  if (provider === 'cloudflared') {
    return [
      ...basePy,
      'if not os.path.exists("/usr/local/bin/cloudflared"):',
      '    sh("curl -fsSL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /usr/local/bin/cloudflared && chmod +x /usr/local/bin/cloudflared", check=True)',
      'cf_pid = pathlib.Path("/run/cloudflared-lm-assist.pid")',
      'if cf_pid.exists():',
      '    try: os.kill(int(cf_pid.read_text().strip()), signal.SIGTERM)',
      '    except Exception: pass',
      '    time.sleep(0.3)',
      'if os.path.exists("/tmp/cloudflared.log"): os.remove("/tmp/cloudflared.log")',
      'proc = subprocess.Popen(["/usr/local/bin/cloudflared", "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", f"ssh://127.0.0.1:{SSH_PORT}"], stdout=open("/tmp/cloudflared.log","w"), stderr=subprocess.STDOUT, start_new_session=True)',
      'cf_pid.write_text(str(proc.pid))',
      'host = None',
      'registered = False',
      'for _ in range(40):',
      '    txt = pathlib.Path("/tmp/cloudflared.log").read_text() if os.path.exists("/tmp/cloudflared.log") else ""',
      '    if not host:',
      '        m = re.search(r"https://([a-z0-9-]+\\.trycloudflare\\.com)", txt)',
      '        if m: host = m.group(1)',
      '    if "Registered tunnel connection" in txt:',
      '        registered = True',
      '    if host and registered:',
      '        break',
      '    time.sleep(1)',
      'if host and registered:',
      '    print("COLAB_SSH_READY=1")',
      '    print("COLAB_SSH_PROVIDER=cloudflared")',
      '    print("COLAB_SSH_HOST=" + host)',
      'else:',
      '    print("COLAB_SSH_READY=0")',
      '    if host: print("COLAB_SSH_HOST=" + host)',
      '    print("COLAB_SSH_LOG=" + (pathlib.Path("/tmp/cloudflared.log").read_text()[-600:] if os.path.exists("/tmp/cloudflared.log") else ""))',
    ].join('\n');
  }
  const tokenJson = JSON.stringify(opts.ngrokAuthToken || '');
  return [
    ...basePy,
    `NGROK_TOKEN = ${tokenJson}`,
    'sh("pip install -q pyngrok")',
    'from pyngrok import ngrok, conf',
    'conf.get_default().auth_token = NGROK_TOKEN',
    `t = ngrok.connect(${sshPort}, "tcp")`,
    'url = t.public_url.replace("tcp://", "")',
    'host, port = url.split(":", 1)',
    'print("COLAB_SSH_READY=1")',
    'print("COLAB_SSH_PROVIDER=ngrok")',
    'print("COLAB_SSH_HOST=" + host)',
    'print("COLAB_SSH_PORT=" + port)',
  ].join('\n');
}

export const COLAB_SSH_STATUS_SCRIPT = [
  'import os, re, subprocess, pathlib',
  'def pid_alive(p):',
  '    try:',
  '        os.kill(int(pathlib.Path(p).read_text().strip()), 0)',
  '        return True',
  '    except Exception:',
  '        return False',
  'sshd = pid_alive("/run/sshd-lm-assist.pid") or (subprocess.run("pgrep -x sshd", shell=True, capture_output=True, text=True).returncode == 0)',
  'cf = pid_alive("/run/cloudflared-lm-assist.pid")',
  'ng = subprocess.run("pgrep -f ngrok", shell=True, capture_output=True, text=True).returncode == 0',
  'host = None',
  'if os.path.exists("/tmp/cloudflared.log"):',
  '    m = re.search(r"https://([a-z0-9-]+\\.trycloudflare\\.com)", pathlib.Path("/tmp/cloudflared.log").read_text())',
  '    if m: host = m.group(1)',
  'print(f"COLAB_SSHD={1 if sshd else 0}")',
  'print(f"COLAB_CLOUDFLARED={1 if cf else 0}")',
  'print(f"COLAB_NGROK={1 if ng else 0}")',
  'if host: print(f"COLAB_SSH_HOST={host}")',
].join('\n');

const DISPATCH_CLICK_JS = `
  function dispatchColabClick(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 10, top: 10 };
    for (const type of ['pointerover','mouseover','pointerenter','mouseenter','pointerdown','mousedown','pointerup','mouseup','click']) {
      const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, clientX: (r.left || 0) + 10, clientY: (r.top || 0) + 10, view: window, button: 0 }));
    }
    return true;
  }
  function walkShadow(root, predicate) {
    if (!root) return null;
    for (const el of (root.querySelectorAll ? root.querySelectorAll('*') : [])) {
      if (predicate(el)) return el;
      if (el.shadowRoot) {
        const hit = walkShadow(el.shadowRoot, predicate);
        if (hit) return hit;
      }
    }
    return null;
  }
  function walkShadowAll(root, predicate, out = []) {
    if (!root) return out;
    for (const el of (root.querySelectorAll ? root.querySelectorAll('*') : [])) {
      if (predicate(el)) out.push(el);
      if (el.shadowRoot) walkShadowAll(el.shadowRoot, predicate, out);
    }
    return out;
  }
`;

function isColabPageUrl(url: string): boolean {
  return /^https?:\/\/colab\.research\.google\.com(\/|$)/i.test(url || '');
}

async function listColabTab(port: number): Promise<{ ok: true; tab: CDPTarget | null } | ColabWebError> {
  let targets: CDPTarget[];
  try {
    targets = await listTargets(port);
  } catch (e) {
    return { ok: false, code: 'DEBUG_PORT_UNREACHABLE', message: `CDP port ${port} unreachable: ${(e as Error).message}` };
  }
  const pages = targets.filter((t) => t.type === 'page' && isColabPageUrl(t.url));
  const notebookTab = pages.find((t) => /\/drive\/|\/github\/|\/notebooks\/|#create=/i.test(t.url));
  return { ok: true, tab: notebookTab || pages[0] || null };
}

async function ensureColabTab(
  port: number,
  opts: { openIfMissing?: boolean; url?: string; createNew?: boolean } = {},
): Promise<{ ok: true; tab: CDPTarget } | ColabWebError> {
  const existing = await listColabTab(port);
  if (!existing.ok) return existing;
  if (existing.tab && !opts.createNew && !opts.url) return { ok: true, tab: existing.tab };
  if (existing.tab && opts.url && existing.tab.url.startsWith(opts.url)) return { ok: true, tab: existing.tab };
  if (existing.tab && (opts.createNew || opts.url)) {
    const dest = opts.url || 'https://colab.research.google.com/#create=true';
    const nav = await navigateTab(port, existing.tab.id, { url: dest });
    if (!nav.ok) return { ok: false, code: 'NAVIGATE_FAILED', message: nav.error.message };
    await waitForColabLoaded(port, existing.tab.id, 20_000);
    return { ok: true, tab: { ...existing.tab, url: dest } };
  }
  if (opts.openIfMissing === false) {
    return { ok: false, code: 'NO_COLAB_TAB', message: `No colab.research.google.com tab open on CDP port ${port}.` };
  }
  const dest = opts.url || (opts.createNew ? 'https://colab.research.google.com/#create=true' : 'https://colab.research.google.com/');
  try {
    const tab = await httpPutJSON<CDPTarget>(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(dest)}`, 8000);
    await waitForColabLoaded(port, tab.id, 20_000);
    return { ok: true, tab };
  } catch (e) {
    return { ok: false, code: 'OPEN_TAB_FAILED', message: `Failed to open Colab tab on port ${port}: ${(e as Error).message}` };
  }
}

async function waitForColabLoaded(port: number, tabId: string, timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ev = await evalInTab(port, tabId, {
      expression: `(() => ({ ready: document.readyState === 'complete', hasColab: Boolean(window.colab && window.colab.global && window.colab.global.notebook) || Boolean(document.querySelector('colab-external-homepage')) }))()`,
      timeoutMs: 4000,
    });
    const r = ev.ok && ev.result && typeof ev.result === 'object' ? (ev.result as { ready?: boolean; hasColab?: boolean }) : null;
    if (r?.ready && r?.hasColab) return true;
    await sleep(500);
  }
  return false;
}

async function waitForNotebookReady(port: number, tabId: string, timeoutMs = 25_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ev = await evalInTab(port, tabId, {
      expression: `Boolean(window.colab && window.colab.global && window.colab.global.notebook && window.colab.global.notebook.kernel)`,
      timeoutMs: 4000,
    });
    if (ev.ok && ev.result === true) return true;
    await sleep(500);
  }
  return false;
}

/** Strip secret proxy credentials (`runtimeProxyInfo.token`, etc.) from `/tun/m/assignments`. */
export function sanitizeColabAssignments(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  const SAFE_KEYS = [
    'endpoint',
    'variant',
    'machineShape',
    'accelerator',
    'runtimeVersion',
    'outcome',
    'idleTime',
    'sub',
    'subTier',
  ] as const;
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const clean: Record<string, unknown> = {};
      for (const k of SAFE_KEYS) {
        if (item[k] !== undefined) clean[k] = item[k];
      }
      return clean;
    });
}

async function readTabStatus(port: number, tab: CDPTarget): Promise<Record<string, unknown>> {
  const ev = await evalInTab(port, tab.id, {
    expression: `(async () => {
      const fetchTun = async (u) => {
        try {
          const r = await fetch(u, { credentials: 'include' });
          const raw = (await r.text()).replace(/^\\)\\]\\}'\\s*/, '');
          return r.ok ? JSON.parse(raw) : { error: 'http_' + r.status };
        } catch (e) { return { error: String((e && e.message) || e) }; }
      };
      const [asg, ccu] = await Promise.all([
        fetchTun('/tun/m/assignments?authuser=0'),
        fetchTun('/tun/m/ccu-info?authuser=0'),
      ]);
      const nb = window.colab && window.colab.global ? window.colab.global.notebook : null;
      const k = nb ? nb.kernel : null;
      let endpoint = null;
      let runtime = null;
      try {
        const ep = k && k.getEndpoint ? k.getEndpoint() : null;
        const mg = ep && ep.getManagedEndpoint ? ep.getManagedEndpoint() : null;
        if (mg && typeof mg === 'object') {
          endpoint = typeof mg.managedId === 'string' ? mg.managedId : null;
          runtime = {
            accelerator: mg.accelerator || 'CPU',
            acceleratorModel: mg.acceleratorModel || 'NONE',
            shape: mg.shape || 's',
            runtimeVersion: mg.runtimeVersion || null,
          };
        } else if (typeof ep === 'string') {
          endpoint = ep;
        }
      } catch {}
      const asgList = Array.isArray(asg && asg.assignments) ? asg.assignments : [];
      if (!endpoint && asgList.length > 0 && typeof asgList[0].endpoint === 'string') {
        endpoint = asgList[0].endpoint;
      }
      let connected = false;
      try { connected = Boolean(k && k.isConnected ? k.isConnected() : false); } catch {}
      let kernelState = null;
      try { kernelState = k && k.getState ? k.getState() : null; } catch {}
      const safeAsgList = asgList
        .filter((a) => a && typeof a === 'object')
        .map(({ runtimeProxyInfo, ...rest }) => rest);
      return {
        url: location.href,
        title: document.title,
        isNotebook: Boolean(nb),
        connected,
        kernelState,
        endpoint,
        runtime,
        assignments: safeAsgList,
        rawCcu: Array.isArray(ccu) ? ccu : null,
      };
    })()`,
    timeoutMs: 12_000,
  });
  if (!ev.ok || !ev.result || typeof ev.result !== 'object') {
    return { url: tab.url, title: tab.title || '', isNotebook: false, connected: false, error: !ev.ok ? ev.error.message : 'invalid_eval' };
  }
  const r = ev.result as Record<string, unknown>;
  const ccu = parseColabCcuJson(r.rawCcu);
  return {
    url: r.url,
    title: r.title,
    isNotebook: r.isNotebook,
    connected: r.connected,
    kernelState: r.kernelState,
    endpoint: r.endpoint,
    runtime: r.runtime ?? null,
    assignments: sanitizeColabAssignments(r.assignments),
    usage: ccu,
  };
}

async function execCellInTab(
  port: number,
  tabId: string,
  code: string,
  opts: { timeoutMs?: number; cleanupCell?: boolean } = {},
): Promise<ColabWebResult<{ output: string; cellId: string | null; timedOut: boolean }>> {
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs)
      ? Math.min(Math.max(5_000, Math.floor(opts.timeoutMs)), 300_000)
      : 120_000;
  const insertEv = await evalInTab(port, tabId, {
    expression: `(async () => {
      const nb = window.colab && window.colab.global ? window.colab.global.notebook : null;
      if (!nb) return { ok: false, code: 'NO_NOTEBOOK', message: 'Active Colab tab is not a notebook.' };
      const k = nb.kernel;
      if (!k || !k.isConnected || !k.isConnected()) {
        return { ok: false, code: 'NOT_CONNECTED', message: 'Colab runtime is not connected. Call connect first.' };
      }
      if (!nb.isEditable || !nb.isEditable()) {
        return { ok: false, code: 'READ_ONLY_NOTEBOOK', message: 'Active notebook is read-only. Create or open a writable notebook first.' };
      }
      const cellId = nb.addNewCell('code');
      await new Promise(r => setTimeout(r, 300));
      const cells = nb.getCells();
      const cell = cells.find(c => (c.getId && c.getId() === cellId)) || cells[cells.length - 1];
      if (!cell || !cell.setText || !cell.manualExecute) {
        return { ok: false, code: 'CELL_API_UNAVAILABLE', message: 'Could not access new Colab code cell.' };
      }
      const prevExecCount = Number(cell.getExecutionCount ? cell.getExecutionCount() : 0) || 0;
      cell.setText(${JSON.stringify(code)});
      await new Promise(r => setTimeout(r, 150));
      cell.manualExecute();
      return { ok: true, cellId: cellId || null, prevExecCount };
    })()`,
    timeoutMs: 12_000,
  });
  const ins = insertEv.ok && insertEv.result && typeof insertEv.result === 'object'
    ? (insertEv.result as { ok?: boolean; code?: string; message?: string; cellId?: string | null; prevExecCount?: number })
    : null;
  if (!ins?.ok) {
    return {
      ok: false,
      code: ins?.code || 'CELL_EXEC_FAILED',
      message: ins?.message || (!insertEv.ok ? insertEv.error.message : 'Failed inserting Colab cell.'),
    };
  }
  const cellId = ins.cellId || null;
  const prevExecCount = Number(ins.prevExecCount ?? 0) || 0;

  // Give execution a moment to flip isRunning/isBusy true before polling for completion.
  await sleep(1500);
  const deadline = Date.now() + timeoutMs;
  let timedOut = true;
  let output = '';
  while (Date.now() < deadline) {
    const pollEv = await evalInTab(port, tabId, {
      expression: `(() => {
        const nb = window.colab.global.notebook;
        const cells = nb.getCells();
        const cell = (${JSON.stringify(cellId)} && cells.find(c => c.getId && c.getId() === ${JSON.stringify(cellId)})) || cells[cells.length - 1];
        if (!cell) return { done: true, output: '' };
        const busy = Boolean((cell.isRunning && cell.isRunning()) || (cell.isBusy && cell.isBusy()));
        const execCount = Number(cell.getExecutionCount ? cell.getExecutionCount() : 0) || 0;
        let outs = [];
        try {
          const json = cell.getModel && cell.getModel().toJson ? cell.getModel().toJson() : null;
          if (json && Array.isArray(json.outputs)) outs = json.outputs;
        } catch {}
        const fmt = (o) => {
          if (!o || typeof o !== 'object') return '';
          if (o.output_type === 'stream') {
            return Array.isArray(o.text) ? o.text.join('') : String(o.text || '');
          }
          if (o.output_type === 'execute_result' || o.output_type === 'display_data') {
            const tp = o.data && o.data['text/plain'];
            return Array.isArray(tp) ? tp.join('') : String(tp || '');
          }
          if (o.output_type === 'error') {
            return [o.ename, o.evalue].filter(Boolean).join(': ') + '\\n';
          }
          return '';
        };
        const out = outs.map(fmt).join('');
        const advanced = execCount > ${prevExecCount};
        return { done: !busy && advanced, busy, execCount, outLen: outs.length, output: out };
      })()`,
      timeoutMs: 8000,
    });
    const st = pollEv.ok && pollEv.result && typeof pollEv.result === 'object'
      ? (pollEv.result as { done?: boolean; output?: string })
      : null;
    if (st) {
      output = st.output || output;
      if (st.done) {
        timedOut = false;
        break;
      }
    }
    await sleep(1000);
  }

  if (opts.cleanupCell && cellId) {
    await evalInTab(port, tabId, {
      expression: `(() => {
        try {
          const nb = window.colab.global.notebook;
          const cell = nb.getCells().find(c => c.getId && c.getId() === ${JSON.stringify(cellId)});
          if (cell && nb.removeCells) nb.removeCells([cell]);
        } catch {}
      })()`,
      timeoutMs: 4000,
    }).catch(() => undefined);
  }
  return { ok: true, data: { output, cellId, timedOut } };
}

async function changeRuntimeInTab(
  port: number,
  tabId: string,
  opts: { accelerator?: string; highRam?: boolean; language?: string; runtimeVersion?: string },
): Promise<ColabWebResult<Record<string, unknown>>> {
  let targetValue: string | undefined;
  if (opts.accelerator !== undefined) {
    const norm = normalizeColabAccelerator(opts.accelerator);
    if (norm === null) {
      return {
        ok: false,
        code: 'INVALID_ACCELERATOR',
        message: `Unsupported accelerator "${opts.accelerator}". Use cpu, t4, l4, g4, a100, h100, v5e-1, or v6e-1.`,
      };
    }
    targetValue = norm;
  }
  if (opts.language !== undefined && !VALID_LANGUAGES.has(opts.language.toLowerCase())) {
    return { ok: false, code: 'INVALID_LANGUAGE', message: `language must be python3, ir, or julia.` };
  }

  const ev = await evalInTab(port, tabId, {
    expression: `(async () => {${DISPATCH_CLICK_JS}
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const rt = document.getElementById('runtime-menu-button');
      if (!rt) return { ok: false, code: 'NO_RUNTIME_MENU', message: 'Runtime menu button not found.' };
      const menu = document.getElementById('runtime-menu');
      if (!menu || getComputedStyle(menu).display === 'none') {
        dispatchColabClick(rt);
        for (let i = 0; i < 12; i++) {
          await sleep(100);
          const m = document.getElementById('runtime-menu');
          if (m && getComputedStyle(m).display !== 'none') break;
        }
      }
      const item = document.querySelector('#runtime-menu [command="change-runtime-type"], [command="change-runtime-type"]');
      if (!item) return { ok: false, code: 'NO_MENU_ITEM', message: 'change-runtime-type menu item not found.' };
      dispatchColabClick(item);
      let dlg = null;
      for (let i = 0; i < 20; i++) {
        await sleep(150);
        const dlgs = Array.from(document.querySelectorAll('md-dialog'));
        for (let j = dlgs.length - 1; j >= 0; j--) {
          const d = dlgs[j];
          if (d && (d.open || d.hasAttribute('open')) && walkShadow(d, (e) => e.tagName === 'MWC-RADIO' && e.getAttribute('name') === 'accelerator')) {
            dlg = d;
            break;
          }
        }
        if (dlg) break;
      }
      if (!dlg) return { ok: false, code: 'NO_DIALOG', message: 'Change runtime type dialog did not open.' };
      const cancel = () => { const c = walkShadow(dlg, (e) => e.tagName === 'MD-TEXT-BUTTON' && e.getAttribute('value') === 'cancel'); if (c) c.click(); };
      const wantVal = ${JSON.stringify(targetValue ?? null)};
      let selected = null;
      if (wantVal !== null) {
        const radios = walkShadowAll(dlg, (e) => e.tagName === 'MWC-RADIO' && e.getAttribute('name') === 'accelerator');
        const hit = radios.find(r => (r.getAttribute('value') || '') === wantVal);
        if (!hit) { cancel(); return { ok: false, code: 'ACCELERATOR_NOT_FOUND', message: 'Accelerator option not found: ' + wantVal }; }
        if (hit.disabled || hit.hasAttribute('disabled')) {
          cancel();
          return { ok: false, code: 'ACCELERATOR_UNAVAILABLE', message: 'Accelerator ' + wantVal + ' is disabled for this account.' };
        }
        hit.click();
        hit.checked = true;
        hit.dispatchEvent(new Event('change', { bubbles: true }));
        selected = wantVal || 'CPU';
        await sleep(250);
      }
      const wantHighRam = ${JSON.stringify(typeof opts.highRam === 'boolean' ? opts.highRam : null)};
      if (wantHighRam !== null) {
        const sw = walkShadow(dlg, (e) => e.tagName === 'MD-SWITCH');
        if (sw) {
          if (sw.disabled || sw.hasAttribute('disabled')) {
            if (wantHighRam) { cancel(); return { ok: false, code: 'HIGH_RAM_UNAVAILABLE', message: 'High-RAM switch is disabled for this accelerator/account.' }; }
          } else if (Boolean(sw.selected ?? sw.checked) !== wantHighRam) {
            sw.click();
          }
          await sleep(150);
        }
      }
      const wantLang = ${JSON.stringify(opts.language ? opts.language.toLowerCase() : null)};
      if (wantLang) {
        const opt = walkShadow(dlg, (e) => e.tagName === 'MD-SELECT-OPTION' && e.getAttribute('value') === wantLang);
        if (opt) opt.click();
      }
      const wantVer = ${JSON.stringify(opts.runtimeVersion ?? null)};
      if (wantVer !== null) {
        const opt = walkShadow(dlg, (e) => e.tagName === 'MD-SELECT-OPTION' && e.getAttribute('value') === wantVer);
        if (opt) opt.click();
      }
      const save = walkShadow(dlg, (e) => e.tagName === 'MD-FILLED-BUTTON' && e.getAttribute('value') === 'ok');
      if (!save) { cancel(); return { ok: false, code: 'NO_SAVE_BUTTON', message: 'Save button not found in dialog.' }; }
      save.click();
      await sleep(700);
      // Confirm runtime-reset warning dialog if one appears on an already-connected VM.
      const confirmDlg = Array.from(document.querySelectorAll('md-dialog, mwc-dialog')).find((e) => e !== dlg && (e.open || e.hasAttribute('open')));
      if (confirmDlg) {
        const okBtn = walkShadow(confirmDlg, (e) => (e.tagName === 'MD-FILLED-BUTTON' || e.tagName === 'MD-TEXT-BUTTON' || e.tagName === 'MWC-BUTTON') && (e.getAttribute('value') === 'ok' || e.getAttribute('dialogaction') === 'ok'));
        if (okBtn) okBtn.click();
        await sleep(500);
      }
      return { ok: true, selected, highRam: wantHighRam, language: wantLang, runtimeVersion: wantVer };
    })()`,
    timeoutMs: 20_000,
  });
  const r = ev.ok && ev.result && typeof ev.result === 'object' ? (ev.result as Record<string, unknown>) : null;
  if (!ev.ok || !r?.ok) {
    return {
      ok: false,
      code: String(r?.code || 'CHANGE_RUNTIME_FAILED'),
      message: String(r?.message || (!ev.ok ? ev.error.message : 'Failed changing runtime type.')),
    };
  }
  return { ok: true, data: r };
}

async function unassignEndpoints(port: number, tabId: string, endpoints: string[]): Promise<Array<{ endpoint: string; ok: boolean; status?: number }>> {
  const ev = await evalInTab(port, tabId, {
    expression: `(async () => {
      const results = [];
      for (const ep of ${JSON.stringify(endpoints)}) {
        try {
          const g = await fetch('/tun/m/unassign/' + encodeURIComponent(ep) + '?authuser=0', { credentials: 'include' });
          const gt = (await g.text()).replace(/^\\)\\]\\}'\\s*/, '');
          const token = (() => { try { return JSON.parse(gt).token || ''; } catch { return ''; } })();
          const p = await fetch('/tun/m/unassign/' + encodeURIComponent(ep) + '?authuser=0', {
            method: 'POST',
            credentials: 'include',
            headers: token ? { 'X-Goog-Colab-Token': token } : {},
          });
          results.push({ endpoint: ep, ok: p.ok, status: p.status });
        } catch (e) {
          results.push({ endpoint: ep, ok: false, error: String((e && e.message) || e) });
        }
      }
      return results;
    })()`,
    timeoutMs: 15_000,
  });
  return ev.ok && Array.isArray(ev.result) ? (ev.result as Array<{ endpoint: string; ok: boolean; status?: number }>) : [];
}

/**
 * Execute any multi-account Colab Web action over Chrome CDP.
 * Shared by `/colab-web/*` REST routes and `colab_web_query` / `colab_web_mutate` MCP tools.
 */
export async function colabWebAction(
  action: string,
  params: Record<string, unknown> = {},
): Promise<ColabWebResult> {
  const str = (k: string): string => (typeof params[k] === 'string' ? (params[k] as string) : '');
  const optStr = (k: string): string | undefined => (typeof params[k] === 'string' && (params[k] as string).trim() ? (params[k] as string).trim() : undefined);
  const optNum = (k: string): number | undefined =>
    typeof params[k] === 'number' && Number.isFinite(params[k]) ? (params[k] as number) : undefined;
  const rawPort = optNum('port') && (optNum('port') as number) > 0 ? Math.floor(optNum('port') as number) : undefined;
  const account = optStr('account');
  const profile = optStr('profile');

  if (action === 'accounts' || action === 'credits') {
    const probe = params.probe !== false && params.probe !== '0' && params.probe !== 'false';
    const openIfMissing = params.openIfMissing === true || params.openIfMissing === '1' || params.openIfMissing === 'true';
    const { defaultProfile, accounts } = listGeminiAccounts();
    const sshEntries = listColabSshEntries();
    if (!probe && action === 'accounts') return { ok: true, data: { defaultProfile, accounts } };
    const rows = await Promise.all(
      accounts.map(async (acc) => {
        const sshMeta = sshEntries[acc.profile.toLowerCase()] ?? null;
        if (!probe) {
          return {
            profile: acc.profile,
            email: acc.email,
            label: acc.label,
            port: acc.port,
            isDefault: acc.isDefault,
            sshHost: sshMeta?.host ?? null,
            sshProvider: sshMeta?.provider ?? null,
          };
        }
        const tabRes = openIfMissing
          ? await ensureColabTab(acc.port, { openIfMissing: true })
          : await listColabTab(acc.port);
        if (!tabRes.ok) {
          return action === 'credits'
            ? { profile: acc.profile, email: acc.email, label: acc.label, port: acc.port, isDefault: acc.isDefault, reachable: false, tabOpen: false, error: tabRes.code, sshHost: sshMeta?.host ?? null }
            : { ...acc, sshHost: sshMeta?.host ?? null, colab: { reachable: false, tabOpen: false, error: tabRes.code } };
        }
        if (!tabRes.tab) {
          return action === 'credits'
            ? { profile: acc.profile, email: acc.email, label: acc.label, port: acc.port, isDefault: acc.isDefault, reachable: true, tabOpen: false, connected: false, sshHost: sshMeta?.host ?? null }
            : { ...acc, sshHost: sshMeta?.host ?? null, colab: { reachable: true, tabOpen: false, connected: false } };
        }
        const st = await readTabStatus(acc.port, tabRes.tab);
        if (action === 'credits') {
          const u = (st.usage as ColabWebCcuInfo | undefined) ?? parseColabCcuJson(null);
          return {
            profile: acc.profile,
            email: acc.email,
            label: acc.label,
            port: acc.port,
            isDefault: acc.isDefault,
            reachable: true,
            tabOpen: true,
            connected: Boolean(st.connected),
            endpoint: st.endpoint ?? null,
            runtime: st.runtime ?? null,
            computeUnitsBalance: u.computeUnitsBalance,
            usageRatePerHour: u.usageRatePerHour,
            activeAssignments: u.activeAssignments,
            eligibleGpus: u.eligibleGpus,
            ineligibleGpus: u.ineligibleGpus,
            eligibleTpus: u.eligibleTpus,
            sshHost: sshMeta?.host ?? null,
            sshProvider: sshMeta?.provider ?? null,
          };
        }
        return { ...acc, sshHost: sshMeta?.host ?? null, colab: { reachable: true, tabOpen: true, ...st } };
      }),
    );
    if (action === 'credits') {
      const rArr = rows as Array<{ computeUnitsBalance?: number | null; usageRatePerHour?: number | null; activeAssignments?: number | null }>;
      const totalCcu = Number(rArr.reduce((s, r) => s + (r.computeUnitsBalance ?? 0), 0).toFixed(2));
      const totalRate = Number(rArr.reduce((s, r) => s + (r.usageRatePerHour ?? 0), 0).toFixed(2));
      const totalActive = rArr.reduce((s, r) => s + (r.activeAssignments ?? 0), 0);
      return {
        ok: true,
        data: {
          defaultProfile,
          totals: {
            accounts: rows.length,
            computeUnitsBalance: totalCcu,
            usageRatePerHour: totalRate,
            activeAssignments: totalActive,
          },
          accounts: rows,
        },
      };
    }
    return { ok: true, data: { defaultProfile, accounts: rows } };
  }

  const resolved = resolveGeminiAccountPort({ port: rawPort, account, profile });
  if (!resolved.ok) return resolved;
  const port = resolved.port;
  const profileKey =
    resolved.profile ||
    resolved.account?.profile ||
    listGeminiAccounts().accounts.find((a) => a.port === port)?.profile ||
    `port-${port}`;

  switch (action) {
    case 'status':
    case 'sessions':
    case 'usage': {
      const tabRes = await ensureColabTab(port, { openIfMissing: params.openIfMissing !== false });
      if (!tabRes.ok) return tabRes;
      const st = await readTabStatus(port, tabRes.tab);
      const sshMeta = getColabSshEntry(profileKey);
      if (action === 'sessions') {
        return {
          ok: true,
          data: {
            port,
            account: profileKey,
            assignments: st.assignments,
            connected: st.connected,
            endpoint: st.endpoint,
            runtime: st.runtime,
            url: st.url,
            sshHost: sshMeta?.host ?? null,
          },
        };
      }
      if (action === 'usage') return { ok: true, data: { port, account: profileKey, ...(st.usage as Record<string, unknown>) } };
      return { ok: true, data: { port, account: profileKey, ...st, ssh: sshMeta } };
    }

    case 'open': {
      const createNew = params.createNew === true;
      const tabRes = await ensureColabTab(port, { openIfMissing: true, url: optStr('url') || optStr('notebookUrl'), createNew });
      if (!tabRes.ok) return tabRes;
      const st = await readTabStatus(port, tabRes.tab);
      return { ok: true, data: { port, account: profileKey, ...st } };
    }

    case 'change-runtime': {
      const tabRes = await ensureColabTab(port, { openIfMissing: true, url: optStr('notebookUrl'), createNew: params.createNew === true });
      if (!tabRes.ok) return tabRes;
      await waitForNotebookReady(port, tabRes.tab.id, 20_000);
      const accel = optStr('accelerator') ?? optStr('gpu') ?? optStr('runtimeType');
      const cr = await changeRuntimeInTab(port, tabRes.tab.id, {
        accelerator: accel,
        highRam: typeof params.highRam === 'boolean' ? params.highRam : undefined,
        language: optStr('language'),
        runtimeVersion: typeof params.runtimeVersion === 'string' ? params.runtimeVersion : undefined,
      });
      if (!cr.ok) return cr;
      let connectData: Record<string, unknown> | null = null;
      if (params.connectAfter === true || params.sshAfter === true) {
        const conn = await colabWebAction('connect', { port, timeoutMs: optNum('timeoutMs') });
        if (!conn.ok) return conn;
        connectData = conn.data;
      }
      let sshData: Record<string, unknown> | null = null;
      if (params.sshAfter === true) {
        const sh = await colabWebAction('ssh-setup', {
          port,
          provider: params.provider,
          publicKey: optStr('publicKey'),
          ngrokAuthToken: optStr('ngrokAuthToken'),
          timeoutMs: optNum('timeoutMs'),
        });
        if (!sh.ok) return sh;
        sshData = sh.data;
      }
      return {
        ok: true,
        data: {
          port,
          account: profileKey,
          ...cr.data,
          ...(connectData ? { connection: connectData } : {}),
          ...(sshData ? { ssh: sshData } : {}),
        },
      };
    }

    case 'connect': {
      const createNew = params.createNew === true;
      const tabRes = await ensureColabTab(port, {
        openIfMissing: true,
        url: optStr('notebookUrl'),
        createNew,
      });
      if (!tabRes.ok) return tabRes;
      const ready = await waitForNotebookReady(port, tabRes.tab.id, 25_000);
      if (!ready) {
        return { ok: false, code: 'NO_NOTEBOOK', message: 'Colab notebook failed to initialize (open a writable notebook or pass createNew:true).' };
      }
      const accel = optStr('accelerator') ?? optStr('gpu') ?? optStr('runtimeType');
      let runtimeChanged: Record<string, unknown> | null = null;
      if (accel !== undefined || params.highRam !== undefined || params.language !== undefined) {
        const cr = await changeRuntimeInTab(port, tabRes.tab.id, {
          accelerator: accel,
          highRam: typeof params.highRam === 'boolean' ? params.highRam : undefined,
          language: optStr('language'),
          runtimeVersion: typeof params.runtimeVersion === 'string' ? params.runtimeVersion : undefined,
        });
        if (!cr.ok) return cr;
        runtimeChanged = cr.data;
      }
      // Click Colab's connect button (Shadow DOM) or attemptAutoconnect.
      await evalInTab(port, tabRes.tab.id, {
        expression: `(() => {${DISPATCH_CLICK_JS}
          const nb = window.colab.global.notebook;
          if (nb.kernel && nb.kernel.isConnected && nb.kernel.isConnected()) return 'already';
          const btn = walkShadow(document, (e) => e.id === 'connect' && e.tagName === 'COLAB-TOOLBAR-BUTTON');
          if (btn) { dispatchColabClick(btn); return 'clicked'; }
          if (nb.attemptAutoconnect) { nb.attemptAutoconnect(); return 'autoconnect'; }
          return 'missing';
        })()`,
        timeoutMs: 8000,
      });
      const timeoutMs =
        typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs)
          ? Math.min(Math.max(10_000, Math.floor(params.timeoutMs)), 180_000)
          : 90_000;
      const deadline = Date.now() + timeoutMs;
      let st = await readTabStatus(port, tabRes.tab);
      while (Date.now() < deadline && !st.connected) {
        await sleep(2000);
        st = await readTabStatus(port, tabRes.tab);
      }
      let sshData: Record<string, unknown> | null = null;
      if (st.connected && params.sshAfter === true) {
        const sh = await colabWebAction('ssh-setup', {
          port,
          provider: params.provider,
          publicKey: optStr('publicKey'),
          ngrokAuthToken: optStr('ngrokAuthToken'),
        });
        sshData = sh.ok ? sh.data : { ready: false, error: { code: sh.code, message: sh.message } };
      }
      return {
        ok: true,
        data: {
          port,
          account: profileKey,
          timedOut: !st.connected,
          ...(runtimeChanged ? { runtimeChanged } : {}),
          ...(sshData ? { ssh: sshData } : {}),
          ...st,
        },
      };
    }

    case 'disconnect': {
      const tabRes = await ensureColabTab(port, { openIfMissing: false });
      if (!tabRes.ok) return tabRes;
      const deleteRuntime = params.deleteRuntime !== false;
      const explicitEndpoint = optStr('endpoint');
      if (params.all === true || explicitEndpoint) {
        const before = await readTabStatus(port, tabRes.tab);
        const asgs = Array.isArray(before.assignments) ? (before.assignments as Array<{ endpoint?: string }>) : [];
        const targets = explicitEndpoint ? [explicitEndpoint] : asgs.map((a) => a.endpoint).filter((e): e is string => Boolean(e));
        const unassigned = targets.length > 0 ? await unassignEndpoints(port, tabRes.tab.id, targets) : [];
        await evalInTab(port, tabRes.tab.id, {
          expression: `(() => { try { const k = window.colab?.global?.notebook?.kernel; if (k && k.disconnect) k.disconnect(true); } catch {} })()`,
          timeoutMs: 4000,
        }).catch(() => undefined);
        await sleep(600);
        const after = await readTabStatus(port, tabRes.tab);
        if (params.all === true || !after.connected) clearColabSshEntry(profileKey);
        return { ok: true, data: { port, account: profileKey, unassigned, connected: after.connected, assignments: after.assignments } };
      }
      await evalInTab(port, tabRes.tab.id, {
        expression: `(async () => {
          const nb = window.colab && window.colab.global ? window.colab.global.notebook : null;
          const k = nb ? nb.kernel : null;
          if (!k) return { ok: false };
          if (${JSON.stringify(deleteRuntime)} && k.unassignCurrentVm) {
            await k.unassignCurrentVm({ skipConfirm: true });
            return { ok: true, mode: 'unassign' };
          }
          if (k.disconnect) { k.disconnect(true); return { ok: true, mode: 'disconnect' }; }
          return { ok: false };
        })()`,
        timeoutMs: 15_000,
      });
      await sleep(1500);
      const after = await readTabStatus(port, tabRes.tab);
      if (deleteRuntime || !after.connected) clearColabSshEntry(profileKey);
      return { ok: true, data: { port, account: profileKey, deleteRuntime, connected: after.connected, endpoint: after.endpoint, assignments: after.assignments } };
    }

    case 'exec-cell': {
      const code = str('code');
      if (!code.trim()) return { ok: false, code: 'MISSING_CODE', message: 'code is required' };
      const tabRes = await ensureColabTab(port, { openIfMissing: false });
      if (!tabRes.ok) return tabRes;
      return execCellInTab(port, tabRes.tab.id, code, {
        timeoutMs: optNum('timeoutMs'),
        cleanupCell: params.cleanupCell === true,
      });
    }

    case 'ssh-setup': {
      const provider = params.provider === 'ngrok' ? 'ngrok' : 'cloudflared';
      if (provider === 'ngrok' && !optStr('ngrokAuthToken')) {
        return { ok: false, code: 'MISSING_NGROK_TOKEN', message: 'ngrokAuthToken is required when provider="ngrok".' };
      }
      let pubKey: string | null = null;
      let privKeyPath: string | null = null;
      if (optStr('publicKey')) {
        pubKey = validateSshPublicKey(str('publicKey'));
        if (!pubKey) return { ok: false, code: 'INVALID_PUBLIC_KEY', message: 'publicKey must be a single-line OpenSSH public key (never a private key).' };
      } else if (optStr('sshPublicKeyPath')) {
        const kp = str('sshPublicKeyPath');
        if (!kp.endsWith('.pub')) return { ok: false, code: 'INVALID_PUBLIC_KEY_PATH', message: 'sshPublicKeyPath must end with .pub.' };
        try {
          pubKey = validateSshPublicKey(fs.readFileSync(kp, 'utf-8'));
        } catch (e) {
          return { ok: false, code: 'KEY_READ_FAILED', message: (e as Error).message };
        }
        if (!pubKey) return { ok: false, code: 'INVALID_PUBLIC_KEY', message: 'File does not contain a valid OpenSSH public key.' };
        const privCandidate = kp.slice(0, -4);
        if (fs.existsSync(privCandidate)) privKeyPath = privCandidate;
      } else {
        const pair = resolveDefaultKeyPair();
        if (pair) {
          pubKey = pair.publicKey;
          privKeyPath = pair.privateKeyPath;
        }
      }
      if (!pubKey) {
        return { ok: false, code: 'MISSING_PUBLIC_KEY', message: 'No SSH public key provided or found under ~/.ssh/*.pub.' };
      }

      if (params.autoConnect === true) {
        const conn = await colabWebAction('connect', {
          port,
          createNew: params.createNew === true,
          notebookUrl: optStr('notebookUrl'),
          accelerator: optStr('accelerator') ?? optStr('gpu'),
          highRam: typeof params.highRam === 'boolean' ? params.highRam : undefined,
        });
        if (!conn.ok) return conn;
      }

      const tabRes = await ensureColabTab(port, { openIfMissing: false });
      if (!tabRes.ok) return tabRes;
      const script = buildColabSshSetupScript({
        publicKey: pubKey,
        provider,
        ngrokAuthToken: optStr('ngrokAuthToken'),
      });
      const exec = await execCellInTab(port, tabRes.tab.id, script, {
        timeoutMs: optNum('timeoutMs') ?? 150_000,
        cleanupCell: params.cleanupCell === true,
      });
      if (!exec.ok) return exec;
      const out = exec.data.output;
      const host = out.match(/COLAB_SSH_HOST=([^\s\r\n]+)/)?.[1] ?? null;
      const sshPortStr = out.match(/COLAB_SSH_PORT=(\d+)/)?.[1] ?? null;
      const sshPort = sshPortStr ? Number(sshPortStr) : null;
      const ready = /COLAB_SSH_READY=1/.test(out);
      const localCloudflared = hasLocalCloudflared();
      const sshCommand = host
        ? provider === 'cloudflared'
          ? `ssh -o ProxyCommand="cloudflared access ssh --hostname %h" root@${host}`
          : `ssh -p ${sshPort || 22} root@${host}`
        : null;
      if (ready && host) {
        const st = await readTabStatus(port, tabRes.tab);
        saveColabSshEntry({
          profile: profileKey,
          host,
          provider,
          sshPort,
          sshKeyPath: privKeyPath,
          endpoint: typeof st.endpoint === 'string' ? st.endpoint : null,
        });
      }
      return {
        ok: true,
        data: {
          port,
          account: profileKey,
          provider,
          ready,
          host,
          ...(sshPort ? { sshPort } : {}),
          sshCommand,
          localCloudflaredInstalled: localCloudflared,
          timedOut: exec.data.timedOut,
          output: out.slice(-2000),
        },
      };
    }

    case 'ssh-exec': {
      const command = str('command');
      if (!command.trim()) return { ok: false, code: 'MISSING_COMMAND', message: 'command is required' };
      const cached = getColabSshEntry(profileKey);
      const rawHost = optStr('host') || cached?.host || '';
      if (!rawHost) {
        return {
          ok: false,
          code: 'NO_SSH_TUNNEL',
          message: `No active SSH tunnel cached for "${profileKey}". Run ssh-setup first or pass host.`,
        };
      }
      const host = validateSshHost(rawHost);
      if (!host) {
        return { ok: false, code: 'INVALID_SSH_HOST', message: `Invalid SSH host "${rawHost}".` };
      }
      const provider: 'cloudflared' | 'ngrok' =
        params.provider === 'ngrok' || (!params.provider && cached?.provider === 'ngrok') ? 'ngrok' : 'cloudflared';
      if (provider === 'cloudflared' && !hasLocalCloudflared()) {
        return {
          ok: false,
          code: 'CLOUDFLARED_NOT_INSTALLED',
          message: 'cloudflared is not installed on this host (install via winget install Cloudflare.cloudflared or pass a Linux node).',
        };
      }
      const rawPortArg = optNum('sshPort');
      const sshPort =
        rawPortArg !== undefined && rawPortArg >= 1 && rawPortArg <= 65535
          ? Math.floor(rawPortArg)
          : (cached?.sshPort ?? null);
      const keyPath = optStr('sshKeyPath') || cached?.sshKeyPath || resolveDefaultKeyPair()?.privateKeyPath || null;
      const remoteCmd = buildRemoteSshCommand(command, optStr('cwd'));
      const timeoutMs = optNum('timeoutMs') ? Math.min(Math.max(1000, Math.floor(optNum('timeoutMs') as number)), 300_000) : 60_000;
      const maxOutputBytes = optNum('maxOutputBytes') ? Math.min(Math.max(256, Math.floor(optNum('maxOutputBytes') as number)), 131_072) : 65_536;
      const nullHosts = process.platform === 'win32' ? 'NUL' : '/dev/null';
      const args: string[] = [
        ...(keyPath ? ['-i', keyPath] : []),
        '-o', 'StrictHostKeyChecking=no',
        '-o', `UserKnownHostsFile=${nullHosts}`,
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=20',
        ...(provider === 'cloudflared'
          ? ['-o', 'ProxyCommand=cloudflared access ssh --hostname %h']
          : (sshPort ? ['-p', String(sshPort)] : [])),
        `root@${host}`,
        remoteCmd,
      ];

      const started = Date.now();
      let res = await runSshOnce(args, timeoutMs, maxOutputBytes);
      // Fresh trycloudflare.com hostnames can take ~8-12s for DNS propagation.
      if (provider === 'cloudflared' && params.retryDns !== false) {
        let attempts = 0;
        while (res.exitCode !== 0 && /no such host|could not resolve hostname/i.test(res.stderr) && attempts < 4 && Date.now() - started < timeoutMs) {
          attempts += 1;
          await sleep(4000);
          res = await runSshOnce(args, Math.max(10_000, timeoutMs - (Date.now() - started)), maxOutputBytes);
        }
      }
      return {
        ok: true,
        data: {
          account: profileKey,
          port,
          provider,
          host,
          ...(sshPort ? { sshPort } : {}),
          durationMs: Date.now() - started,
          ...res,
        },
      };
    }

    case 'ssh-status': {
      const tabRes = await ensureColabTab(port, { openIfMissing: false });
      if (!tabRes.ok) return tabRes;
      const exec = await execCellInTab(port, tabRes.tab.id, COLAB_SSH_STATUS_SCRIPT, {
        timeoutMs: 30_000,
        cleanupCell: params.cleanupCell !== false,
      });
      if (!exec.ok) return exec;
      const out = exec.data.output;
      const host = out.match(/COLAB_SSH_HOST=([^\s\r\n]+)/)?.[1] ?? null;
      const cached = getColabSshEntry(profileKey);
      const effectiveHost = host || cached?.host || null;
      const effectiveProvider = cached?.provider === 'ngrok' || (!/COLAB_CLOUDFLARED=1/.test(out) && /COLAB_NGROK=1/.test(out))
        ? 'ngrok'
        : 'cloudflared';
      return {
        ok: true,
        data: {
          port,
          account: profileKey,
          sshdRunning: /COLAB_SSHD=1/.test(out),
          cloudflaredRunning: /COLAB_CLOUDFLARED=1/.test(out),
          ngrokRunning: /COLAB_NGROK=1/.test(out),
          host: effectiveHost,
          cached,
          sshCommand: effectiveHost
            ? effectiveProvider === 'ngrok'
              ? `ssh -p ${cached?.sshPort || 22} root@${effectiveHost}`
              : `ssh -o ProxyCommand="cloudflared access ssh --hostname %h" root@${effectiveHost}`
            : null,
          localCloudflaredInstalled: hasLocalCloudflared(),
          output: out.trim(),
        },
      };
    }

    default:
      return { ok: false, code: 'UNKNOWN_ACTION', message: `Unknown Colab Web action: ${action}` };
  }
}
