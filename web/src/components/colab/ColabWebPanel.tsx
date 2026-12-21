'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ExternalLink,
  Copy,
  Play,
  Square,
  Cpu,
  Coins,
  Terminal,
  Shield,
  Users,
  Code2,
} from 'lucide-react';
import { workerFetch } from '@/lib/api-client';

export interface ColabWebRuntimeInfo {
  accelerator?: string | null;
  acceleratorModel?: string | null;
  shape?: string | null;
  runtimeVersion?: string | null;
}

export interface ColabWebAccountCredit {
  profile: string;
  email: string | null;
  label: string | null;
  port: number;
  isDefault: boolean;
  reachable?: boolean;
  tabOpen?: boolean;
  connected?: boolean;
  error?: string;
  endpoint?: string | null;
  runtime?: ColabWebRuntimeInfo | null;
  computeUnitsBalance?: number | null;
  usageRatePerHour?: number | null;
  activeAssignments?: number | null;
  eligibleGpus?: string[];
  ineligibleGpus?: string[];
  eligibleTpus?: string[];
  sshHost?: string | null;
  sshProvider?: 'cloudflared' | 'ngrok' | null;
}

export interface ColabWebCreditsData {
  defaultProfile: string | null;
  totals: {
    accounts: number;
    computeUnitsBalance: number;
    usageRatePerHour: number;
    activeAssignments: number;
  };
  accounts: ColabWebAccountCredit[];
}

export interface ColabWebSshStatus {
  sshdRunning?: boolean;
  cloudflaredRunning?: boolean;
  ngrokRunning?: boolean;
  host?: string | null;
  sshCommand?: string | null;
  localCloudflaredInstalled?: boolean;
  output?: string;
  cached?: {
    profile: string;
    host: string;
    provider: 'cloudflared' | 'ngrok';
    sshPort: number | null;
    endpoint: string | null;
    updatedAt: string;
  } | null;
}

export interface ColabWebSshExecResult {
  account: string;
  host: string;
  provider: 'cloudflared' | 'ngrok';
  exitCode: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  truncated?: boolean;
}

export const WEB_ACCELERATORS = [
  { value: 'cpu', label: 'CPU (Standard)', code: null },
  { value: 't4', label: 'GPU — NVIDIA T4', code: 'T4' },
  { value: 'l4', label: 'GPU — NVIDIA L4', code: 'L4' },
  { value: 'g4', label: 'GPU — NVIDIA G4', code: 'G4' },
  { value: 'a100', label: 'GPU — NVIDIA A100', code: 'A100' },
  { value: 'h100', label: 'GPU — NVIDIA H100', code: 'H100' },
  { value: 'v5e-1', label: 'TPU — v5e-1', code: 'V5E1' },
  { value: 'v6e-1', label: 'TPU — v6e-1', code: 'V6E1' },
] as const;

export function formatColabRuntimeLabel(runtime?: ColabWebRuntimeInfo | null): string {
  if (!runtime) return '—';
  const accel = (runtime.accelerator || 'CPU').toUpperCase();
  const model = runtime.acceleratorModel && runtime.acceleratorModel.toUpperCase() !== 'NONE'
    ? runtime.acceleratorModel.toUpperCase()
    : null;
  if (accel === 'CPU' || accel === 'NONE') return 'CPU';
  return model ? `${accel} · ${model}` : accel;
}

export function buildColabSshCommand(
  host: string,
  provider?: 'cloudflared' | 'ngrok' | null,
  sshPort?: number | null,
): string {
  if (provider === 'ngrok') return `ssh -p ${sshPort || 22} root@${host}`;
  return `ssh -o ProxyCommand="cloudflared access ssh --hostname %h" root@${host}`;
}

export function ColabWebSummaryBar({
  credits,
  loading,
}: {
  credits: ColabWebCreditsData | null;
  loading: boolean;
}) {
  const accounts = credits?.accounts ?? [];
  const reachableCount = accounts.filter((a) => a.reachable).length;
  const connectedCount = accounts.filter((a) => a.connected).length;
  const tileStyle = {
    padding: 12,
    borderRadius: 'var(--radius-md)',
    background: 'var(--color-bg-elevated)',
    border: '1px solid var(--color-border-default)',
  } as const;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
      <div style={tileStyle}>
        <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
          <Coins size={12} style={{ color: 'var(--color-accent)' }} /> Total Credits
        </div>
        <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--color-text-primary)', marginTop: 2 }}>
          {credits ? credits.totals.computeUnitsBalance.toFixed(2) : (loading ? '…' : '—')}
        </div>
        <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>compute units across {credits?.totals.accounts ?? 0} accounts</div>
      </div>
      <div style={tileStyle}>
        <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>Combined Burn Rate</div>
        <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--color-text-primary)', marginTop: 2 }}>
          {credits ? credits.totals.usageRatePerHour.toFixed(2) : (loading ? '…' : '—')}
        </div>
        <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>units / hr</div>
      </div>
      <div style={tileStyle}>
        <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>Active Runtimes</div>
        <div
          style={{
            fontSize: 22,
            fontWeight: 700,
            color: (credits?.totals.activeAssignments ?? 0) > 0 ? 'var(--color-status-green)' : 'var(--color-text-primary)',
            marginTop: 2,
          }}
        >
          {credits ? credits.totals.activeAssignments : (loading ? '…' : '—')}
        </div>
        <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>{connectedCount} notebook tab(s) connected</div>
      </div>
      <div style={tileStyle}>
        <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
          <Users size={12} style={{ color: 'var(--color-accent)' }} /> Browsers Reachable
        </div>
        <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--color-text-primary)', marginTop: 2 }}>
          {credits ? `${reachableCount} / ${credits.totals.accounts}` : (loading ? '…' : '—')}
        </div>
        <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>CDP profiles (ports 9225+)</div>
      </div>
    </div>
  );
}

export function ColabWebAccountCard({
  account,
  selected,
  busy,
  onSelect,
  onOpenTab,
  onDisconnectAll,
}: {
  account: ColabWebAccountCredit;
  selected: boolean;
  busy: boolean;
  onSelect: (profile: string) => void;
  onOpenTab: (profile: string) => void;
  onDisconnectAll: (profile: string) => void;
}) {
  const hasActive = Boolean(account.connected || (account.activeAssignments ?? 0) > 0);
  const statusColor = !account.reachable
    ? 'var(--color-status-red)'
    : account.connected
      ? 'var(--color-status-green)'
      : 'var(--color-text-secondary)';
  const statusLabel = !account.reachable
    ? (account.error || 'Offline')
    : account.connected
      ? 'Connected'
      : account.tabOpen
        ? 'Idle'
        : 'No tab';

  return (
    <div
      className="card"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        cursor: 'pointer',
        border: selected ? '1px solid var(--color-accent)' : '1px solid var(--color-border-default)',
        boxShadow: selected ? '0 0 0 1px var(--color-accent)' : undefined,
      }}
      onClick={() => onSelect(account.profile)}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13, color: 'var(--color-text-primary)' }}>
              {account.label || account.profile}
            </strong>
            <span className="badge" style={{ fontSize: 10 }}>:{account.port}</span>
            {account.isDefault && <span className="badge" style={{ fontSize: 10 }}>Default</span>}
          </div>
          <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', wordBreak: 'break-all' }}>
            {account.email || account.profile}
          </div>
        </div>
        <span style={{ fontSize: 11, color: statusColor, display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
          {account.reachable ? (
            account.connected ? <CheckCircle2 size={13} /> : <AlertTriangle size={12} style={{ opacity: 0.7 }} />
          ) : (
            <XCircle size={13} />
          )}
          {statusLabel}
        </span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, fontSize: 11 }}>
        <div>
          <div style={{ color: 'var(--color-text-tertiary)' }}>CCU</div>
          <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>
            {typeof account.computeUnitsBalance === 'number' ? account.computeUnitsBalance.toFixed(2) : '—'}
          </div>
        </div>
        <div>
          <div style={{ color: 'var(--color-text-tertiary)' }}>Rate/hr</div>
          <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>
            {typeof account.usageRatePerHour === 'number' ? account.usageRatePerHour.toFixed(2) : '—'}
          </div>
        </div>
        <div>
          <div style={{ color: 'var(--color-text-tertiary)' }}>Runtime</div>
          <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>
            {account.connected ? formatColabRuntimeLabel(account.runtime) : `${account.activeAssignments ?? 0} active`}
          </div>
        </div>
      </div>

      {(account.eligibleGpus?.length || account.ineligibleGpus?.length || account.eligibleTpus?.length) ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {(account.eligibleGpus || []).map((g) => (
            <span key={g} className="badge" style={{ fontSize: 10, color: 'var(--color-status-green)' }}>{g}</span>
          ))}
          {(account.eligibleTpus || []).map((t) => (
            <span key={t} className="badge" style={{ fontSize: 10 }}>{t}</span>
          ))}
          {(account.ineligibleGpus || []).map((g) => (
            <span key={g} className="badge" style={{ fontSize: 10, opacity: 0.45, textDecoration: 'line-through' }}>{g}</span>
          ))}
        </div>
      ) : null}

      {account.sshHost && (
        <div style={{ fontSize: 11, color: 'var(--color-accent)', display: 'flex', alignItems: 'center', gap: 4 }}>
          <Terminal size={11} />
          <code style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account.sshHost}</code>
        </div>
      )}

      <div style={{ display: 'flex', gap: 6, marginTop: 2, flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={selected ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'}
          style={{ fontSize: 11 }}
          onClick={() => onSelect(account.profile)}
        >
          {selected ? 'Selected' : 'Manage'}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ fontSize: 11 }}
          disabled={busy || !account.reachable}
          onClick={() => onOpenTab(account.profile)}
        >
          <ExternalLink size={11} /> Open
        </button>
        {hasActive && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ fontSize: 11, color: 'var(--color-status-red)' }}
            disabled={busy}
            onClick={() => onDisconnectAll(account.profile)}
          >
            <Square size={11} /> Disconnect
          </button>
        )}
      </div>
    </div>
  );
}

export function ColabWebPanel({
  apiBase,
  onError,
  onNotice,
}: {
  apiBase: string;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
}) {
  const [credits, setCredits] = useState<ColabWebCreditsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [selectedProfile, setSelectedProfile] = useState<string>('');

  // Runtime controls
  const [notebookUrl, setNotebookUrl] = useState('');
  const [createNew, setCreateNew] = useState(false);
  const [gpu, setGpu] = useState('cpu');
  const [highRam, setHighRam] = useState(false);

  // SSH controls
  const [sshProvider, setSshProvider] = useState<'cloudflared' | 'ngrok'>('cloudflared');
  const [ngrokAuthToken, setNgrokAuthToken] = useState('');
  const [publicKey, setPublicKey] = useState('');
  const [sshStatus, setSshStatus] = useState<ColabWebSshStatus | null>(null);
  const [sshCwd, setSshCwd] = useState('/content');
  const [sshCommandInput, setSshCommandInput] = useState('nvidia-smi || uname -a');
  const [sshExecResult, setSshExecResult] = useState<ColabWebSshExecResult | null>(null);

  // Code cell runner
  const [cellCode, setCellCode] = useState(
    "import torch\nprint('CUDA:', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU')",
  );
  const [cellOutput, setCellOutput] = useState<{ output: string; timedOut?: boolean } | null>(null);

  const loadCredits = useCallback(async () => {
    setLoading(true);
    try {
      const res = await workerFetch(`${apiBase}/colab-web/credits?probe=1`);
      const json = await res.json();
      if (!json.success) {
        onError(json.error?.message || 'Failed to load Colab Web accounts');
        return;
      }
      const data = json.data as ColabWebCreditsData;
      setCredits(data);
      setSelectedProfile((prev) => {
        if (prev && data.accounts.some((a) => a.profile === prev)) return prev;
        return data.defaultProfile || data.accounts[0]?.profile || '';
      });
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [apiBase, onError]);

  useEffect(() => {
    loadCredits();
  }, [loadCredits]);

  const selectAccount = (profile: string) => {
    if (profile !== selectedProfile) {
      setSelectedProfile(profile);
      setSshStatus(null);
      setSshExecResult(null);
      setCellOutput(null);
    }
  };

  const selected = credits?.accounts.find((a) => a.profile === selectedProfile) ?? null;
  const activeSshHost = sshStatus?.host || sshStatus?.cached?.host || selected?.sshHost || null;
  const activeSshProvider = sshStatus?.cached?.provider || selected?.sshProvider || sshProvider;
  const activeSshPort = sshStatus?.cached?.sshPort ?? null;
  const readySshCmd = activeSshHost ? buildColabSshCommand(activeSshHost, activeSshProvider, activeSshPort) : null;

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotice(`Copied ${label} to clipboard.`);
    } catch {
      onError(`Could not copy ${label} automatically.`);
    }
  };

  const callPost = async (path: string, body: Record<string, unknown>, successMsg: string) => {
    setBusy(true);
    onError(null);
    onNotice(null);
    try {
      const res = await workerFetch(`${apiBase}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) {
        onError(json.error?.code ? `${json.error.code}: ${json.error.message}` : (json.error?.message || 'Request failed'));
        return null;
      }
      onNotice(successMsg);
      return json.data as Record<string, unknown>;
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleOpenTab = async (profile: string) => {
    const body: Record<string, unknown> = { account: profile };
    if (profile === selectedProfile && notebookUrl.trim()) body.notebookUrl = notebookUrl.trim();
    if (profile === selectedProfile && createNew) body.createNew = true;
    const data = await callPost('/colab-web/open', body, `Opened Colab tab for ${profile}.`);
    if (data) await loadCredits();
  };

  const handleChangeRuntime = async () => {
    if (!selected) return;
    const body: Record<string, unknown> = {
      account: selected.profile,
      gpu,
      highRam,
    };
    if (notebookUrl.trim()) body.notebookUrl = notebookUrl.trim();
    if (createNew) body.createNew = true;
    const data = await callPost(
      '/colab-web/change-runtime',
      body,
      `Switched ${selected.profile} runtime to ${gpu.toUpperCase()}.`,
    );
    if (data) await loadCredits();
  };

  const handleConnect = async (sshAfter: boolean) => {
    if (!selected) return;
    const body: Record<string, unknown> = {
      account: selected.profile,
      gpu,
      highRam,
      sshAfter,
      timeoutMs: 120_000,
    };
    if (notebookUrl.trim()) body.notebookUrl = notebookUrl.trim();
    if (createNew) body.createNew = true;
    if (sshAfter) {
      body.provider = sshProvider;
      if (publicKey.trim()) body.publicKey = publicKey.trim();
      if (sshProvider === 'ngrok' && ngrokAuthToken.trim()) {
        body.ngrokAuthToken = ngrokAuthToken.trim();
        setNgrokAuthToken('');
      }
    }
    const data = await callPost(
      '/colab-web/connect',
      body,
      sshAfter
        ? `Connected ${selected.profile} (${gpu.toUpperCase()}) with SSH tunnel.`
        : `Connected ${selected.profile} (${gpu.toUpperCase()}).`,
    );
    if (data) {
      if (data.ssh && typeof data.ssh === 'object') {
        const sh = data.ssh as Record<string, unknown>;
        setSshStatus({
          host: typeof sh.host === 'string' ? sh.host : null,
          sshCommand: typeof sh.sshCommand === 'string' ? sh.sshCommand : null,
          localCloudflaredInstalled: Boolean(sh.localCloudflaredInstalled),
          output: typeof sh.output === 'string' ? sh.output : undefined,
        });
      }
      await loadCredits();
    }
  };

  const handleDisconnect = async (profile: string, all: boolean) => {
    const data = await callPost(
      '/colab-web/disconnect',
      all ? { account: profile, all: true } : { account: profile, deleteRuntime: true },
      all ? `Disconnected all runtimes for ${profile}.` : `Disconnected runtime for ${profile}.`,
    );
    if (data) {
      if (profile === selectedProfile) {
        setSshStatus(null);
        setSshExecResult(null);
      }
      await loadCredits();
    }
  };

  const handleSshSetup = async () => {
    if (!selected) return;
    const body: Record<string, unknown> = {
      account: selected.profile,
      provider: sshProvider,
    };
    if (publicKey.trim()) body.publicKey = publicKey.trim();
    if (sshProvider === 'ngrok') {
      body.ngrokAuthToken = ngrokAuthToken.trim();
      setNgrokAuthToken('');
    }
    const data = await callPost('/colab-web/ssh/setup', body, `SSH setup completed for ${selected.profile}.`);
    if (data) {
      setSshStatus({
        sshdRunning: Boolean(data.ready),
        cloudflaredRunning: sshProvider === 'cloudflared' && Boolean(data.ready),
        ngrokRunning: sshProvider === 'ngrok' && Boolean(data.ready),
        host: typeof data.host === 'string' ? data.host : null,
        sshCommand: typeof data.sshCommand === 'string' ? data.sshCommand : null,
        localCloudflaredInstalled: Boolean(data.localCloudflaredInstalled),
        output: typeof data.output === 'string' ? data.output : undefined,
      });
      await loadCredits();
    }
  };

  const handleSshStatus = async () => {
    if (!selected) return;
    setBusy(true);
    onError(null);
    try {
      const res = await workerFetch(`${apiBase}/colab-web/ssh/status?account=${encodeURIComponent(selected.profile)}`);
      const json = await res.json();
      if (!json.success) {
        onError(json.error?.code ? `${json.error.code}: ${json.error.message}` : (json.error?.message || 'SSH status failed'));
        return;
      }
      setSshStatus(json.data as ColabWebSshStatus);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSshExec = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !sshCommandInput.trim()) return;
    setBusy(true);
    onError(null);
    try {
      const body: Record<string, unknown> = {
        account: selected.profile,
        command: sshCommandInput,
      };
      if (sshCwd.trim()) body.cwd = sshCwd.trim();
      const res = await workerFetch(`${apiBase}/colab-web/ssh/exec`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) {
        onError(json.error?.code ? `${json.error.code}: ${json.error.message}` : (json.error?.message || 'SSH exec failed'));
        return;
      }
      setSshExecResult(json.data as ColabWebSshExecResult);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExecCell = async () => {
    if (!selected || !cellCode.trim()) return;
    const data = await callPost(
      '/colab-web/exec-cell',
      { account: selected.profile, code: cellCode },
      `Executed cell on ${selected.profile}.`,
    );
    if (data) {
      setCellOutput({
        output: typeof data.output === 'string' ? data.output : '',
        timedOut: Boolean(data.timedOut),
      });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Toolbar + KPI Summary */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
          Controls signed-in Chrome profiles from <code>~/.lm-assist/gemini-web/accounts.json</code> (works on Windows &amp; Linux).
        </div>
        <button className="btn btn-ghost btn-sm" onClick={loadCredits} disabled={loading || busy}>
          <RefreshCw size={14} style={loading ? { animation: 'spin 1s linear infinite' } : undefined} /> Refresh All Accounts
        </button>
      </div>

      <ColabWebSummaryBar credits={credits} loading={loading} />

      {/* Multi-Account Grid */}
      {credits && credits.accounts.length === 0 ? (
        <div className="card" style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
          No browser profiles registered yet. Sign in from the <strong>Gemini</strong> page to create isolated Chrome profiles on ports <code>9225+</code>.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
          {(credits?.accounts ?? []).map((acc) => (
            <ColabWebAccountCard
              key={acc.profile}
              account={acc}
              selected={acc.profile === selectedProfile}
              busy={busy}
              onSelect={selectAccount}
              onOpenTab={handleOpenTab}
              onDisconnectAll={(p) => handleDisconnect(p, true)}
            />
          ))}
        </div>
      )}

      {/* Selected Account Control Workspace */}
      {selected && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Runtime & Hardware Controls */}
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Cpu size={16} style={{ color: 'var(--color-accent)' }} />
                <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>
                  Runtime Controls — {selected.label || selected.profile}
                </strong>
                <span className="badge" style={{ fontSize: 11 }}>:{selected.port}</span>
                {selected.connected && (
                  <span className="badge" style={{ fontSize: 11, color: 'var(--color-status-green)' }}>
                    {formatColabRuntimeLabel(selected.runtime)}
                  </span>
                )}
              </div>
              {selected.endpoint && (
                <code style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>{selected.endpoint}</code>
              )}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <input
                className="input"
                style={{ flex: '1 1 260px', fontSize: 12 }}
                placeholder="Notebook URL (optional, defaults to current tab)"
                value={notebookUrl}
                onChange={(e) => setNotebookUrl(e.target.value)}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--color-text-secondary)' }}>
                <input type="checkbox" checked={createNew} onChange={(e) => setCreateNew(e.target.checked)} />
                Create new
              </label>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <select
                className="input"
                style={{ width: 210, fontSize: 12 }}
                value={gpu}
                onChange={(e) => setGpu(e.target.value)}
                aria-label="Target accelerator"
              >
                {WEB_ACCELERATORS.map((a) => {
                  const unavailable = Boolean(a.code && selected.ineligibleGpus?.includes(a.code));
                  return (
                    <option key={a.value} value={a.value}>
                      {a.label}{unavailable ? ' (unavailable)' : ''}
                    </option>
                  );
                })}
              </select>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--color-text-secondary)' }}>
                <input type="checkbox" checked={highRam} onChange={(e) => setHighRam(e.target.checked)} />
                High-RAM
              </label>
              <button className="btn btn-ghost btn-sm" disabled={busy || !selected.reachable} onClick={() => handleOpenTab(selected.profile)}>
                <ExternalLink size={13} /> Open Tab
              </button>
              <button className="btn btn-ghost btn-sm" disabled={busy || !selected.reachable} onClick={handleChangeRuntime}>
                Switch Runtime
              </button>
              <button className="btn btn-primary btn-sm" disabled={busy || !selected.reachable} onClick={() => handleConnect(false)}>
                <Play size={13} /> Connect
              </button>
              <button className="btn btn-primary btn-sm" disabled={busy || !selected.reachable} onClick={() => handleConnect(true)}>
                <Terminal size={13} /> Connect + SSH
              </button>
              <button
                className="btn btn-ghost btn-sm"
                style={{ color: 'var(--color-status-red)' }}
                disabled={busy || !selected.reachable}
                onClick={() => handleDisconnect(selected.profile, false)}
              >
                <Square size={13} /> Disconnect
              </button>
              <button
                className="btn btn-ghost btn-sm"
                style={{ color: 'var(--color-status-red)' }}
                disabled={busy || !selected.reachable}
                onClick={() => handleDisconnect(selected.profile, true)}
              >
                Disconnect All
              </button>
            </div>
          </div>

          {/* SSH Tunnel & Remote Shell */}
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Shield size={16} style={{ color: 'var(--color-accent)' }} />
                <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>SSH Tunnel &amp; Remote Shell</strong>
                {activeSshHost ? (
                  <span className="badge" style={{ fontSize: 11, color: 'var(--color-status-green)' }}>
                    Tunnel cached ({activeSshProvider})
                  </span>
                ) : (
                  <span className="badge" style={{ fontSize: 11 }}>No cached tunnel</span>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-ghost btn-sm" disabled={busy || !selected.reachable} onClick={handleSshStatus}>
                  <RefreshCw size={13} /> SSH Status
                </button>
                <button className="btn btn-primary btn-sm" disabled={busy || !selected.reachable} onClick={handleSshSetup}>
                  <Terminal size={13} /> Setup SSH Tunnel
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <select
                className="input"
                style={{ width: 150, fontSize: 12 }}
                value={sshProvider}
                onChange={(e) => setSshProvider(e.target.value as 'cloudflared' | 'ngrok')}
                aria-label="SSH tunnel provider"
              >
                <option value="cloudflared">cloudflared</option>
                <option value="ngrok">ngrok</option>
              </select>
              {sshProvider === 'ngrok' && (
                <input
                  className="input"
                  type="password"
                  style={{ width: 220, fontSize: 12 }}
                  placeholder="ngrok auth token (not saved)"
                  value={ngrokAuthToken}
                  onChange={(e) => setNgrokAuthToken(e.target.value)}
                />
              )}
              <input
                className="input"
                style={{ flex: '1 1 240px', fontSize: 12, fontFamily: 'monospace' }}
                placeholder="SSH public key override (optional, defaults to ~/.ssh/*.pub)"
                value={publicKey}
                onChange={(e) => setPublicKey(e.target.value)}
              />
            </div>

            {sshStatus && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11 }}>
                <span className="badge" style={{ color: sshStatus.sshdRunning ? 'var(--color-status-green)' : undefined }}>
                  sshd: {sshStatus.sshdRunning ? 'up' : 'down'}
                </span>
                <span className="badge" style={{ color: sshStatus.cloudflaredRunning ? 'var(--color-status-green)' : undefined }}>
                  cloudflared: {sshStatus.cloudflaredRunning ? 'up' : 'down'}
                </span>
                <span className="badge" style={{ color: sshStatus.ngrokRunning ? 'var(--color-status-green)' : undefined }}>
                  ngrok: {sshStatus.ngrokRunning ? 'up' : 'down'}
                </span>
                {sshStatus.localCloudflaredInstalled !== undefined && (
                  <span className="badge" style={{ color: sshStatus.localCloudflaredInstalled ? 'var(--color-status-green)' : 'var(--color-status-amber, #f59e0b)' }}>
                    local cloudflared: {sshStatus.localCloudflaredInstalled ? 'installed' : 'missing'}
                  </span>
                )}
              </div>
            )}

            {readySshCmd && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--color-bg-elevated)',
                  border: '1px solid var(--color-border-default)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <code style={{ flex: 1, fontSize: 12, wordBreak: 'break-all' }}>{readySshCmd}</code>
                <button className="btn btn-ghost btn-sm" onClick={() => copyText(readySshCmd, 'SSH command')}>
                  <Copy size={12} /> Copy
                </button>
              </div>
            )}

            <form onSubmit={handleSshExec} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <input
                className="input"
                style={{ width: 140, fontSize: 12, fontFamily: 'monospace' }}
                placeholder="cwd (/content)"
                value={sshCwd}
                onChange={(e) => setSshCwd(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: '1 1 260px', fontSize: 12, fontFamily: 'monospace' }}
                placeholder="Remote shell command..."
                value={sshCommandInput}
                onChange={(e) => setSshCommandInput(e.target.value)}
              />
              <button
                className="btn btn-primary btn-sm"
                type="submit"
                disabled={busy || !sshCommandInput.trim() || !activeSshHost}
              >
                <Play size={13} /> Run SSH
              </button>
            </form>

            {sshExecResult && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--color-bg-elevated)',
                  border: '1px solid var(--color-border-default)',
                  fontSize: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11, color: 'var(--color-text-secondary)' }}>
                  <span style={{ color: sshExecResult.exitCode === 0 ? 'var(--color-status-green)' : 'var(--color-status-red)' }}>
                    exit {sshExecResult.exitCode}
                  </span>
                  <span>{sshExecResult.durationMs}ms</span>
                  <code>{sshExecResult.host}</code>
                  {sshExecResult.timedOut && <span style={{ color: 'var(--color-status-amber, #f59e0b)' }}>timed out</span>}
                  {sshExecResult.truncated && <span style={{ color: 'var(--color-status-amber, #f59e0b)' }}>truncated</span>}
                </div>
                {sshExecResult.stdout && (
                  <pre style={{ margin: 0, maxHeight: 260, overflow: 'auto', fontSize: 11, whiteSpace: 'pre-wrap' }}>
                    {sshExecResult.stdout}
                  </pre>
                )}
                {sshExecResult.stderr && (
                  <pre style={{ margin: 0, maxHeight: 160, overflow: 'auto', fontSize: 11, whiteSpace: 'pre-wrap', color: 'var(--color-status-amber, #f59e0b)' }}>
                    {sshExecResult.stderr}
                  </pre>
                )}
              </div>
            )}
          </div>

          {/* Quick Code Cell Runner */}
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Code2 size={16} style={{ color: 'var(--color-accent)' }} />
                <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>Quick Notebook Cell</strong>
              </div>
              <button className="btn btn-primary btn-sm" disabled={busy || !selected.connected || !cellCode.trim()} onClick={handleExecCell}>
                <Play size={13} /> Run Cell
              </button>
            </div>
            <textarea
              className="input"
              rows={3}
              style={{ fontFamily: 'monospace', fontSize: 12, resize: 'vertical' }}
              value={cellCode}
              onChange={(e) => setCellCode(e.target.value)}
            />
            {cellOutput && (
              <pre
                style={{
                  margin: 0,
                  padding: 10,
                  maxHeight: 220,
                  overflow: 'auto',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--color-bg-elevated)',
                  border: '1px solid var(--color-border-default)',
                  fontSize: 11,
                  whiteSpace: 'pre-wrap',
                }}
              >
                {cellOutput.output || (cellOutput.timedOut ? '(timed out)' : '(no output)')}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
