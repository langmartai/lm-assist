'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Sparkles,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Globe,
  Send,
  Trash2,
  ExternalLink,
  Terminal,
  MessageSquare,
  ListChecks,
  X,
} from 'lucide-react';
import { detectAppMode, detectProxyInfo, workerFetch } from '@/lib/api-client';
import { buildNavHref } from '@/lib/nav-catalog';

interface GeminiLoginStatus {
  ok: boolean;
  port: number;
  loggedIn: boolean;
  email: string | null;
  policyName: string | null;
  modelCount: number | null;
  reason: string;
  hint: string;
  pageUrl: string | null;
}

interface GeminiModelItem {
  id?: string | null;
  name?: string | null;
  description?: string | null;
}

interface GeminiConvItem {
  id: string;
  bareId: string;
  title?: string | null;
}

interface GeminiOverviewData {
  status: GeminiLoginStatus;
  models: GeminiModelItem[];
  conversations: GeminiConvItem[];
  usage: { features?: Array<{ featureId?: unknown; enabled?: boolean; limit?: unknown; used?: unknown }> } | null;
}

interface IdeMcpStatus {
  installed: boolean;
  configPath: string;
  configExists: boolean;
  desktopConfigPath?: string | null;
  desktopConfigExists?: boolean;
  command?: string;
  args?: string[];
  cliInstalled?: boolean;
  cliPath?: string | null;
  appInstalled?: boolean;
  appPath?: string | null;
  mode?: string;
  hubUrl?: string | null;
}

interface GeminiAccountRow {
  profile: string;
  port: number;
  email: string | null;
  label: string | null;
  profileDir: string;
  enabled?: boolean;
  autoOpen?: boolean;
  isDefault: boolean;
  existsOnDisk: boolean;
  live?: {
    reachable: boolean;
    loggedIn: boolean;
    reason: string;
    pageUrl: string | null;
    hint: string | null;
  };
}

interface SendResult {
  conversationId?: string | null;
  responseId?: string | null;
  text?: string;
  url?: string;
  domMedia?: {
    imgs?: Array<{ src: string; alt: string; w: number; h: number }>;
    videos?: Array<{ tag: string; src: string; poster: string }>;
  };
  attachments?: Array<{ url: string; kind?: string }>;
}

const TOOL_OPTIONS = ['', 'Create image', 'Create video', 'Create music', 'Canvas'] as const;
const THINKING_OPTIONS = [
  { value: '', label: 'Thinking: default' },
  { value: 'low', label: 'Thinking: low' },
  { value: 'standard', label: 'Thinking: standard' },
  { value: 'medium', label: 'Thinking: medium' },
  { value: 'high', label: 'Thinking: high' },
] as const;

export default function GeminiPage() {
  const apiBase =
    typeof window !== 'undefined'
      ? detectAppMode().baseUrl || `http://${window.location.hostname}:3100`
      : 'http://localhost:3100';

  const [cdpPort, setCdpPort] = useState(9225);
  const [portInitialized, setPortInitialized] = useState(false);
  const [profileName, setProfileName] = useState('default');
  const [newProfileName, setNewProfileName] = useState('');
  const [newAccountLabel, setNewAccountLabel] = useState('');
  const [confirmRemoveProfile, setConfirmRemoveProfile] = useState<string | null>(null);
  const [deleteProfileData, setDeleteProfileData] = useState(false);
  const [accounts, setAccounts] = useState<GeminiAccountRow[]>([]);
  const [overview, setOverview] = useState<GeminiOverviewData | null>(null);
  const [mcpStatus, setMcpStatus] = useState<IdeMcpStatus | null>(null);
  const [mcpMode, setMcpMode] = useState<'both' | 'stdio' | 'hub'>('both');
  const [mcpProfile, setMcpProfile] = useState('gemini');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedModel, setSelectedModel] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState('');
  const [selectedTool, setSelectedTool] = useState('');
  const [targetConvId, setTargetConvId] = useState('');
  const [createNew, setCreateNew] = useState(true);
  const [prompt, setPrompt] = useState('');
  const [sendResult, setSendResult] = useState<SendResult | null>(null);

  const selectAccount = useCallback((acc: GeminiAccountRow) => {
    setPortInitialized(true);
    setCdpPort(acc.port);
    setProfileName(acc.profile);
    setTargetConvId('');
    setCreateNew(true);
    setSendResult(null);
    setSelectedModel('');
    setOverview(null);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ovRes, mcpRes, accRes] = await Promise.all([
        workerFetch(`${apiBase}/gemini-web/browser/overview?port=${encodeURIComponent(String(cdpPort))}&limit=20`).catch(() => null),
        workerFetch(`${apiBase}/claude-code/ide-mcp/gemini-cli`).catch(() => null),
        workerFetch(`${apiBase}/gemini-web/browser/accounts?probe=1`).catch(() => null),
      ]);
      if (ovRes) {
        const j = await ovRes.json();
        if (j.success && j.data) setOverview(j.data as GeminiOverviewData);
      }
      if (mcpRes) {
        const m = await mcpRes.json();
        if (m.success && m.data) setMcpStatus(m.data as IdeMcpStatus);
      }
      if (accRes) {
        const a = await accRes.json();
        if (a.success && Array.isArray(a.data?.accounts)) {
          const rows = a.data.accounts as GeminiAccountRow[];
          setAccounts(rows);
          if (!portInitialized && rows.length > 0) {
            const def = rows.find((r) => r.isDefault) || rows[0];
            setPortInitialized(true);
            setProfileName(def.profile);
            if (def.port !== cdpPort) {
              setCdpPort(def.port);
            }
          }
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [apiBase, cdpPort, portInitialized]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleOpenLogin = async (override?: { profile: string; port?: number; label?: string }) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const targetProfile = (override?.profile ?? profileName).trim() || 'default';
      const body: Record<string, unknown> = { profile: targetProfile, headless: false };
      if (override?.port) body.port = override.port;
      if (override?.label && override.label.trim()) body.label = override.label.trim();
      const res = await workerFetch(`${apiBase}/gemini-web/browser/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error?.message || 'Failed to launch Gemini login browser');
      } else {
        if (json.data?.port) setCdpPort(Number(json.data.port));
        setProfileName(targetProfile);
        setNotice(json.data?.note || `Gemini browser ready for ${targetProfile}.`);
        await loadAll();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const prof = newProfileName.trim();
    if (!prof) return;
    await handleOpenLogin({ profile: prof, label: newAccountLabel.trim() || undefined });
    setNewProfileName('');
    setNewAccountLabel('');
  };

  const handleToggleAutoOpen = async (profile: string, nextAutoOpen: boolean) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetch(`${apiBase}/gemini-web/browser/accounts/auto-open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, autoOpen: nextAutoOpen }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error?.message || 'Failed to update auto-restore setting');
      } else {
        setNotice(`Auto-restore Chrome ${nextAutoOpen ? 'enabled' : 'disabled'} for ${profile}.`);
        await loadAll();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEnabled = async (profile: string, nextEnabled: boolean) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetch(`${apiBase}/gemini-web/browser/accounts/enabled`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, enabled: nextEnabled }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error?.message || 'Failed to update account active state');
      } else {
        setNotice(`Gemini account ${profile} ${nextEnabled ? 'activated' : 'disabled (will not be checked or auto-restored)'}.`);
        await loadAll();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveAccount = async (profile: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetch(`${apiBase}/gemini-web/browser/accounts/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile,
          closeBrowser: true,
          deleteProfileDir: deleteProfileData,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error?.message || 'Failed to remove account');
      } else {
        setConfirmRemoveProfile(null);
        setDeleteProfileData(false);
        const removedDetail = json.data?.profileDirDeleted
          ? ' (Chrome closed & profile directory deleted)'
          : ' (Chrome closed & removed from registry)';
        setNotice(`Removed Gemini account ${profile}${removedDetail}.`);
        if (profileName === profile) {
          setPortInitialized(false);
        }
        await loadAll();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSetDefaultAccount = async (profile: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetch(`${apiBase}/gemini-web/browser/accounts/default`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile }),
      });
      const json = await res.json();
      if (!json.success) setError(json.error?.message || 'Failed to set default account');
      else {
        setNotice(`Default Gemini Web account set to ${profile}.`);
        await loadAll();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleMcpAction = async (op: 'activate' | 'deactivate') => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetch(`${apiBase}/claude-code/ide-mcp/gemini-cli/${op}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: mcpMode,
          ...(mcpProfile.trim() ? { profile: mcpProfile.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error?.message || `Failed to ${op} Gemini MCP`);
      } else {
        setMcpStatus(json.data as IdeMcpStatus);
        setNotice(`Gemini CLI/App MCP ${op}d.`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body: Record<string, unknown> = {
        port: cdpPort,
        prompt: prompt.trim(),
        createNew: targetConvId.trim() ? false : createNew,
      };
      if (targetConvId.trim()) body.convId = targetConvId.trim();
      if (selectedModel) body.model = selectedModel;
      if (thinkingLevel) body.thinkingLevel = thinkingLevel;
      if (selectedTool) body.tool = selectedTool;

      const res = await workerFetch(`${apiBase}/gemini-web/browser/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error?.message || 'Gemini send failed');
        return;
      }
      setSendResult(json.data as SendResult);
      if (json.data?.conversationId) setTargetConvId(json.data.conversationId);
      setCreateNew(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteConv = async (convId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await workerFetch(`${apiBase}/gemini-web/browser/conversations/${encodeURIComponent(convId)}/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ port: cdpPort }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error?.message || `Failed to delete ${convId}`);
      } else {
        setNotice(`Deleted ${convId}`);
        if (targetConvId === convId) setTargetConvId('');
        await loadAll();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const st = overview?.status;
  const models = overview?.models || [];
  const convs = overview?.conversations || [];
  const activeAccount = accounts.find((a) => a.port === cdpPort) || null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden', background: 'var(--color-bg-root)' }}>
      {/* Header */}
      <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--color-border-default)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', flexShrink: 0 }}>
        <Sparkles size={20} style={{ color: 'var(--color-accent)' }} />
        <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--color-text-primary)' }}>Google Gemini</div>
        {st?.policyName && <span className="badge" style={{ fontSize: 11 }}>{st.policyName}</span>}
        <div style={{ flex: 1 }} />
        {accounts.length > 0 && (
          <label style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
            Account
            <select
              className="input"
              aria-label="Active Gemini Web account"
              style={{ width: 'auto', minWidth: 220, maxWidth: 320, fontSize: 12 }}
              value={String(cdpPort)}
              onChange={(e) => {
                const nextPort = Number(e.target.value);
                const found = accounts.find((a) => a.port === nextPort);
                if (found) selectAccount(found);
                else {
                  setPortInitialized(true);
                  setCdpPort(nextPort || 9225);
                }
              }}
            >
              {accounts.map((acc) => {
                const name = acc.label ? `${acc.label} (${acc.email || acc.profile})` : (acc.email || acc.profile);
                const dot = acc.live?.loggedIn ? '●' : acc.live?.reachable ? '◐' : '○';
                return (
                  <option key={acc.profile} value={String(acc.port)}>
                    {`${dot} ${name} :${acc.port}${acc.isDefault ? ' [default]' : ''}`}
                  </option>
                );
              })}
              {!activeAccount && (
                <option value={String(cdpPort)}>{`Custom port :${cdpPort}`}</option>
              )}
            </select>
          </label>
        )}
        <label style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
          CDP Port
          <input
            className="input"
            type="number"
            style={{ width: 82, fontSize: 12 }}
            value={cdpPort}
            onChange={(e) => {
              const p = Number(e.target.value) || 9225;
              setPortInitialized(true);
              setCdpPort(p);
              const found = accounts.find((a) => a.port === p);
              if (found) setProfileName(found.profile);
            }}
          />
        </label>
        {(() => {
          const basePath = typeof window !== 'undefined' ? detectProxyInfo().basePath : '';
          const tasksHref = buildNavHref('/gemini-tasks', basePath);
          return basePath ? (
            <a href={tasksHref} className="btn btn-ghost btn-sm" style={{ textDecoration: 'none' }}>
              <ListChecks size={14} /> Gemini Tasks
            </a>
          ) : (
            <Link href={tasksHref} className="btn btn-ghost btn-sm" style={{ textDecoration: 'none' }}>
              <ListChecks size={14} /> Gemini Tasks
            </Link>
          );
        })()}
        <button className="btn btn-ghost btn-sm" onClick={loadAll} disabled={loading || busy}>
          <RefreshCw size={14} style={loading ? { animation: 'spin 1s linear infinite' } : undefined} /> Refresh
        </button>
      </div>

      {error && (
        <div style={{ margin: '12px 20px 0', padding: '8px 12px', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-elevated)', border: '1px solid var(--color-status-red)', color: 'var(--color-status-red)', fontSize: 12, display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <XCircle size={14} />
          <span style={{ flex: 1, whiteSpace: 'pre-wrap' }}>{error}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setError(null)}><X size={12} /></button>
        </div>
      )}

      {notice && (
        <div style={{ margin: '12px 20px 0', padding: '8px 12px', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-elevated)', border: '1px solid var(--color-status-green)', color: 'var(--color-status-green)', fontSize: 12, display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <CheckCircle2 size={14} />
          <span style={{ flex: 1 }}>{notice}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setNotice(null)}><X size={12} /></button>
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 20 }} className="scrollbar-thin">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* Registered Gemini Web Accounts */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>
              Gemini Web Accounts ({accounts.length})
            </strong>
            <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
              Each account uses an isolated Chrome profile and auto-assigned CDP port (9225+). Click an account to switch.
            </span>
          </div>
          {accounts.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
              No accounts registered yet — enter a profile name below and click Open Login Browser.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {accounts.map((acc) => {
                const active = acc.port === cdpPort;
                const isEnabled = acc.enabled !== false;
                const signedIn = isEnabled && Boolean(acc.live?.loggedIn);
                const reachable = isEnabled && Boolean(acc.live?.reachable);
                return (
                  <div
                    key={acc.profile}
                    onClick={() => { if (!active && !busy) selectAccount(acc); }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-md)',
                      border: `1px solid ${active ? 'var(--color-accent)' : 'var(--color-border-default)'}`,
                      background: active ? 'var(--color-bg-elevated)' : 'transparent',
                      opacity: isEnabled ? 1 : 0.65,
                      cursor: active ? 'default' : 'pointer',
                      fontSize: 12,
                    }}
                  >
                    {acc.label && (
                      <span className="badge badge-amber" style={{ fontSize: 11 }}>
                        {acc.label}
                      </span>
                    )}
                    <strong style={{ color: 'var(--color-text-primary)', minWidth: 140 }}>
                      {acc.email || acc.profile}
                    </strong>
                    <span style={{ color: 'var(--color-text-secondary)' }}>
                      profile <code>{acc.profile}</code> · port <code>{acc.port}</code>
                    </span>
                    {acc.isDefault && <span className="badge" style={{ fontSize: 10 }}>default</span>}
                    <span
                      style={{
                        color: !isEnabled
                          ? 'var(--color-text-secondary)'
                          : signedIn
                            ? 'var(--color-status-green)'
                            : reachable
                              ? 'var(--color-status-amber, #f59e0b)'
                              : 'var(--color-text-secondary)',
                      }}
                    >
                      {!isEnabled ? 'Disabled (not checked)' : signedIn ? 'Signed in' : reachable ? (acc.live?.reason || 'Sign-in needed') : 'Browser closed'}
                    </span>
                    <div style={{ flex: 1 }} />
                    <button
                      className="btn btn-ghost btn-sm"
                      style={{
                        color: isEnabled ? 'var(--color-status-green)' : 'var(--color-text-secondary)',
                      }}
                      disabled={busy}
                      title="Enable or disable checking, syncing, and auto-restoring this account"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleEnabled(acc.profile, !isEnabled);
                      }}
                    >
                      {isEnabled ? 'Active: On' : 'Active: Off'}
                    </button>
                    <button
                      className={active ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'}
                      disabled={busy || active}
                      onClick={(e) => {
                        e.stopPropagation();
                        selectAccount(acc);
                      }}
                    >
                      {active ? 'Active' : 'Switch'}
                    </button>
                    {!acc.isDefault && (
                      <button
                        className="btn btn-ghost btn-sm"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSetDefaultAccount(acc.profile);
                        }}
                      >
                        Set Default
                      </button>
                    )}
                    <button
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      title="Automatically reopen Chrome if this Gemini browser window is closed"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleAutoOpen(acc.profile, acc.autoOpen === false);
                      }}
                    >
                      {acc.autoOpen === false ? 'Auto-restore: Off' : 'Auto-restore: On'}
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenLogin({ profile: acc.profile, port: acc.port });
                      }}
                    >
                      {reachable ? 'Focus / Check' : 'Open Browser'}
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      style={{ color: 'var(--color-status-red)' }}
                      disabled={busy}
                      title="Remove this Gemini account from lm-assist"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteProfileData(false);
                        setConfirmRemoveProfile(confirmRemoveProfile === acc.profile ? null : acc.profile);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                    {confirmRemoveProfile === acc.profile && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          width: '100%',
                          marginTop: 4,
                          padding: '8px 10px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--color-bg-root)',
                          border: '1px solid var(--color-status-red)',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span style={{ color: 'var(--color-text-primary)' }}>
                          Remove <strong>{acc.email || acc.profile}</strong>?
                        </span>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--color-text-secondary)' }}>
                          <input
                            type="checkbox"
                            checked={deleteProfileData}
                            onChange={(e) => setDeleteProfileData(e.target.checked)}
                          />
                          Also delete saved Chrome profile folder
                        </label>
                        <div style={{ flex: 1 }} />
                        <button
                          className="btn btn-ghost btn-sm"
                          disabled={busy}
                          onClick={() => setConfirmRemoveProfile(null)}
                        >
                          Cancel
                        </button>
                        <button
                          className="btn btn-sm"
                          style={{ background: 'var(--color-status-red)', color: '#fff', border: 'none' }}
                          disabled={busy}
                          onClick={() => handleRemoveAccount(acc.profile)}
                        >
                          Confirm Remove
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <form
            onSubmit={handleAddAccount}
            style={{
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
              alignItems: 'center',
              paddingTop: 8,
              borderTop: '1px solid var(--color-border-default)',
            }}
          >
            <input
              className="input"
              style={{ width: 170, fontSize: 12 }}
              placeholder="New profile (e.g. work)"
              value={newProfileName}
              onChange={(e) => setNewProfileName(e.target.value)}
            />
            <input
              className="input"
              style={{ width: 150, fontSize: 12 }}
              placeholder="Label (optional)"
              value={newAccountLabel}
              onChange={(e) => setNewAccountLabel(e.target.value)}
            />
            <button
              className="btn btn-primary btn-sm"
              type="submit"
              disabled={busy || !newProfileName.trim()}
            >
              Add Account &amp; Sign In
            </button>
          </form>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
          {/* Gemini Web Browser Card */}
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Globe size={16} style={{ color: 'var(--color-accent)' }} />
                <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>Gemini Web Browser</strong>
              </div>
              {st?.loggedIn ? (
                <span style={{ fontSize: 12, color: 'var(--color-status-green)', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <CheckCircle2 size={14} /> Signed in
                </span>
              ) : (
                <span style={{ fontSize: 12, color: 'var(--color-status-amber, #f59e0b)', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <AlertTriangle size={14} /> {st?.reason || 'Not connected'}
                </span>
              )}
            </div>

            {st ? (
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {st.loggedIn && (
                  <div>Account: <strong style={{ color: 'var(--color-text-primary)' }}>{st.email || '(signed in)'}</strong></div>
                )}
                <div>Port: <code>{st.port}</code>{st.modelCount !== null ? ` · Models: ${st.modelCount}` : ''}</div>
                {st.pageUrl && <div>Tab: <code style={{ wordBreak: 'break-all' }}>{st.pageUrl}</code></div>}
                <div>{st.hint}</div>
              </div>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>Checking browser status...</div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
              <input
                className="input"
                style={{ width: 140, fontSize: 12 }}
                placeholder="Profile name"
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
              />
              <button className="btn btn-primary btn-sm" onClick={() => handleOpenLogin()} disabled={busy}>
                Open Login Browser
              </button>
            </div>
          </div>

          {/* Gemini CLI & Desktop App MCP Card */}
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Terminal size={16} style={{ color: 'var(--color-accent)' }} />
                <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>Gemini CLI &amp; Desktop MCP</strong>
              </div>
              {mcpStatus?.installed ? (
                <span style={{ fontSize: 12, color: 'var(--color-status-green)', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <CheckCircle2 size={14} /> Configured ({mcpStatus.mode})
                </span>
              ) : (
                <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>Not configured</span>
              )}
            </div>

            {mcpStatus && (
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div>CLI: {mcpStatus.cliInstalled ? <code>{mcpStatus.cliPath}</code> : 'not detected'}</div>
                {mcpStatus.appPath && <div>Desktop App: <code>{mcpStatus.appPath}</code></div>}
                <div>Config: <code style={{ wordBreak: 'break-all' }}>{mcpStatus.configPath}</code></div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
              <select className="input" style={{ width: 'auto', fontSize: 12 }} value={mcpMode} onChange={(e) => setMcpMode(e.target.value as 'both' | 'stdio' | 'hub')}>
                <option value="both">Mode: both (stdio + hub)</option>
                <option value="stdio">Mode: stdio only</option>
                <option value="hub">Mode: hub only</option>
              </select>
              <input
                className="input"
                style={{ width: 120, fontSize: 12 }}
                placeholder="profile (opt)"
                value={mcpProfile}
                onChange={(e) => setMcpProfile(e.target.value)}
              />
              <button className="btn btn-primary btn-sm" onClick={() => handleMcpAction('activate')} disabled={busy}>
                Activate
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => handleMcpAction('deactivate')} disabled={busy}>
                Deactivate
              </button>
            </div>
          </div>
        </div>

        {/* Prompt & Media Composer */}
        {st?.loggedIn && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>Prompt &amp; Media Composer</strong>
            <form onSubmit={handleSend} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <select className="input" style={{ width: 190, fontSize: 12 }} value={selectedModel} onChange={(e) => setSelectedModel(e.target.value)}>
                  <option value="">Model: current</option>
                  {models.map((m, idx) => (
                    <option key={m.id || m.name || idx} value={String(m.name || m.id || '')}>
                      {m.name || m.id}
                    </option>
                  ))}
                </select>
                <select className="input" style={{ width: 170, fontSize: 12 }} value={thinkingLevel} onChange={(e) => setThinkingLevel(e.target.value)}>
                  {THINKING_OPTIONS.map((t) => (
                    <option key={t.value} value={t.value}>{t.label}</option>
                  ))}
                </select>
                <select className="input" style={{ width: 170, fontSize: 12 }} value={selectedTool} onChange={(e) => setSelectedTool(e.target.value)}>
                  {TOOL_OPTIONS.map((t) => (
                    <option key={t} value={t}>{t ? `Tool: ${t}` : 'Tool: none'}</option>
                  ))}
                </select>
                <input
                  className="input"
                  style={{ width: 180, fontSize: 12, fontFamily: 'monospace' }}
                  placeholder="convId (blank = new)"
                  value={targetConvId}
                  onChange={(e) => setTargetConvId(e.target.value)}
                />
                {!targetConvId.trim() && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--color-text-secondary)' }}>
                    <input type="checkbox" checked={createNew} onChange={(e) => setCreateNew(e.target.checked)} />
                    New chat
                  </label>
                )}
              </div>
              <textarea
                className="input"
                rows={3}
                style={{ width: '100%', fontSize: 13 }}
                placeholder="Ask Gemini or describe an image/video..."
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
              <div>
                <button className="btn btn-primary btn-sm" type="submit" disabled={busy || !prompt.trim()}>
                  <Send size={13} /> Send via CDP
                </button>
              </div>
            </form>

            {sendResult && (
              <div style={{ marginTop: 6, padding: 12, borderRadius: 'var(--radius-md)', background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border-default)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                  Conversation: <code>{sendResult.conversationId || 'unknown'}</code>
                  {sendResult.responseId ? <> · Response: <code>{sendResult.responseId}</code></> : null}
                </div>
                <div style={{ fontSize: 13, color: 'var(--color-text-primary)', whiteSpace: 'pre-wrap' }}>
                  {sendResult.text || '(no text)'}
                </div>
                {(sendResult.attachments?.length || 0) > 0 && (
                  <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <strong>Media / Attachments:</strong>
                    {sendResult.attachments!.map((a, i) => (
                      <a key={i} href={a.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--color-accent)' }}>
                        {a.url}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Recent Conversations */}
        {st?.loggedIn && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <MessageSquare size={16} style={{ color: 'var(--color-accent)' }} />
              <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>
                Recent Gemini Conversations ({convs.length})
              </strong>
            </div>
            {convs.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>No conversations found.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {convs.map((c) => (
                  <div
                    key={c.id}
                    style={{
                      padding: '8px 12px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--color-bg-elevated)',
                      border: '1px solid var(--color-border-default)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-primary)' }}>
                        {c.title || c.id}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                        <code>{c.id}</code>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setTargetConvId(c.id);
                          setCreateNew(false);
                        }}
                      >
                        Reply here
                      </button>
                      <a
                        className="btn btn-ghost btn-sm"
                        href={`https://gemini.google.com/app/${c.bareId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink size={12} />
                      </a>
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ color: 'var(--color-status-red)' }}
                        disabled={busy}
                        onClick={() => handleDeleteConv(c.id)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
