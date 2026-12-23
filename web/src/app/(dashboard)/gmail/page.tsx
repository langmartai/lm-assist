'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  Mail,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Globe,
  Search,
  Trash2,
  Inbox,
  X,
  Power,
} from 'lucide-react';
import { detectAppMode, workerFetch } from '@/lib/api-client';

interface GmailAccountRow {
  profile: string;
  port: number;
  email: string | null;
  label: string | null;
  profileDir: string;
  enabled: boolean;
  isDefault: boolean;
  existsOnDisk: boolean;
  defaultSendAs?: string | null;
  live?: {
    reachable: boolean;
    loggedIn: boolean;
    reason: string;
    ui?: string;
    hint: string | null;
  };
}

interface GmailStatusData {
  provider: string;
  host: string;
  backend: string;
  profile: string;
  port: number;
  enabled: boolean;
  disabled: boolean;
  self: string | null;
  loggedIn: boolean | null;
  browserRunning: boolean;
  credentialOnDisk: boolean;
  needsAction: string | null;
  probeError: string | null;
  defaultSendAs: string | null;
  sendAsCount: number;
  ui: string;
}

interface GmailSummaryData {
  account: string | null;
  aliases: number;
  defaultSendAs: string | null;
  inbox: { total: number | null; unread: number | null; rendered: number };
  drafts: number | null;
  labels: number | null;
  newest: { subject: string | null; from: string | null; when: string | null; unread: boolean } | null;
  recent?: { todayArrived: number | null; todayUnread: number | null; unread7d: number | null };
  checkedAt?: number;
  ageMs?: number;
  cached?: boolean;
}

interface GmailThreadRow {
  threadId: string | null;
  unread: boolean;
  fromEmail: string | null;
  fromName: string | null;
  subject: string | null;
  snippet: string | null;
  date: string | null;
}

interface GmailThreadDetail {
  threadId: string;
  subject: string | null;
  source?: string;
  messages: Array<{
    messageId: string | null;
    fromName: string | null;
    fromEmail: string | null;
    date: string | null;
    body: string;
    truncated?: boolean;
  }>;
}

const MAILBOX_LABELS = ['inbox', 'starred', 'sent', 'drafts', 'all', 'trash'] as const;

export default function GmailPage() {
  const apiBase =
    typeof window !== 'undefined'
      ? detectAppMode().baseUrl || `http://${window.location.hostname}:3100`
      : 'http://localhost:3100';

  const [accounts, setAccounts] = useState<GmailAccountRow[]>([]);
  const [selectedProfile, setSelectedProfile] = useState<string>('gmail');
  const [profileInitialized, setProfileInitialized] = useState(false);

  const [status, setStatus] = useState<GmailStatusData | null>(null);
  const [summary, setSummary] = useState<GmailSummaryData | null>(null);

  const [newProfileName, setNewProfileName] = useState('');
  const [newAccountLabel, setNewAccountLabel] = useState('');
  const [newAccountEnableNow, setNewAccountEnableNow] = useState(false);

  const [confirmRemoveProfile, setConfirmRemoveProfile] = useState<string | null>(null);
  const [deleteProfileData, setDeleteProfileData] = useState(false);

  const [activeLabel, setActiveLabel] = useState<string>('inbox');
  const [searchQuery, setSearchQuery] = useState('');
  const [threads, setThreads] = useState<GmailThreadRow[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [selectedThread, setSelectedThread] = useState<GmailThreadDetail | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectAccount = useCallback((acc: GmailAccountRow) => {
    setProfileInitialized(true);
    setSelectedProfile(acc.profile);
    setStatus(null);
    setSummary(null);
    setThreads([]);
    setSelectedThread(null);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const accRes = await workerFetch(`${apiBase}/gmail/accounts?probe=1`).catch(() => null);
      let nextProfile = selectedProfile;
      let rows: GmailAccountRow[] = [];
      if (accRes) {
        const a = await accRes.json();
        if (a.success && Array.isArray(a.data?.accounts)) {
          rows = a.data.accounts as GmailAccountRow[];
          setAccounts(rows);
          if (!profileInitialized && rows.length > 0) {
            const def = rows.find((r) => r.isDefault) || rows[0];
            nextProfile = def.profile;
            setProfileInitialized(true);
            setSelectedProfile(def.profile);
          } else if (rows.length > 0 && !rows.some((r) => r.profile === nextProfile)) {
            const def = rows.find((r) => r.isDefault) || rows[0];
            nextProfile = def.profile;
            setSelectedProfile(def.profile);
          }
        }
      }

      const activeRow = rows.find((r) => r.profile === nextProfile) || null;
      const stRes = await workerFetch(
        `${apiBase}/gmail/status?account=${encodeURIComponent(nextProfile)}`,
      ).catch(() => null);
      if (stRes) {
        const stJson = await stRes.json();
        if (stJson.success && stJson.data) {
          const stData = stJson.data as GmailStatusData;
          setStatus(stData);
          if (stData.enabled && stData.loggedIn) {
            const sumRes = await workerFetch(
              `${apiBase}/gmail/summary?account=${encodeURIComponent(nextProfile)}`,
            ).catch(() => null);
            if (sumRes) {
              const sumJson = await sumRes.json();
              if (sumJson.success && sumJson.data) {
                setSummary(sumJson.data as GmailSummaryData);
              }
            }
          } else {
            setSummary(null);
          }
        } else if (activeRow && !activeRow.enabled) {
          setStatus(null);
          setSummary(null);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [apiBase, selectedProfile, profileInitialized]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleToggleEnabled = async (profile: string, nextEnabled: boolean) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetch(`${apiBase}/gmail/accounts/enabled`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, enabled: nextEnabled }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error || 'Failed to update Gmail account active state');
      } else {
        setNotice(
          `Gmail account ${profile} ${nextEnabled ? 'activated' : 'disabled (will not be checked or kept alive)'}.`,
        );
        await loadAll();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSetDefaultAccount = async (profile: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetch(`${apiBase}/gmail/accounts/default`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error || 'Failed to set default Gmail account');
      } else {
        setNotice(`Default Gmail account set to ${profile}.`);
        await loadAll();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenLogin = async (opts: {
    profile: string;
    port?: number;
    label?: string;
    enabled?: boolean;
  }) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body: Record<string, unknown> = {
        profile: opts.profile.trim() || 'gmail',
        headless: false,
      };
      if (opts.port) body.port = opts.port;
      if (opts.label && opts.label.trim()) body.label = opts.label.trim();
      if (typeof opts.enabled === 'boolean') body.enabled = opts.enabled;
      const res = await workerFetch(`${apiBase}/gmail/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error || 'Failed to launch Gmail login browser');
      } else {
        setSelectedProfile(opts.profile.trim() || 'gmail');
        setProfileInitialized(true);
        setNotice(json.data?.note || `Gmail browser launched for ${opts.profile}.`);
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
    await handleOpenLogin({
      profile: prof,
      label: newAccountLabel.trim() || undefined,
      enabled: newAccountEnableNow,
    });
    setNewProfileName('');
    setNewAccountLabel('');
    setNewAccountEnableNow(false);
  };

  const handleRemoveAccount = async (profile: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetch(`${apiBase}/gmail/accounts/remove`, {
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
        setError(json.error || 'Failed to remove Gmail account');
      } else {
        setConfirmRemoveProfile(null);
        setDeleteProfileData(false);
        const detail = json.data?.profileDirDeleted
          ? ' (Chrome closed & profile directory deleted)'
          : ' (Chrome closed & removed from registry)';
        setNotice(`Removed Gmail account ${profile}${detail}.`);
        if (selectedProfile === profile) {
          setProfileInitialized(false);
        }
        await loadAll();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshSummaryLive = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await workerFetch(
        `${apiBase}/gmail/summary?account=${encodeURIComponent(selectedProfile)}&refresh=true`,
      );
      const json = await res.json();
      if (!json.success) {
        setError(json.error || 'Failed to refresh Gmail summary');
      } else {
        setSummary(json.data as GmailSummaryData);
        setNotice('Refreshed live mailbox summary.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleLoadThreads = async (override?: { label?: string; query?: string }) => {
    const lbl = override?.label ?? activeLabel;
    const q = (override?.query ?? searchQuery).trim();
    setThreadsLoading(true);
    setError(null);
    try {
      const url = q
        ? `${apiBase}/gmail/search?account=${encodeURIComponent(selectedProfile)}&q=${encodeURIComponent(q)}&limit=25`
        : `${apiBase}/gmail/threads?account=${encodeURIComponent(selectedProfile)}&label=${encodeURIComponent(lbl)}&limit=25`;
      const res = await workerFetch(url);
      const json = await res.json();
      if (!json.success) {
        setError(json.error || 'Failed to load Gmail threads');
      } else {
        setThreads((json.data?.threads || []) as GmailThreadRow[]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setThreadsLoading(false);
    }
  };

  const handleOpenThread = async (threadId: string) => {
    setThreadLoading(true);
    setError(null);
    try {
      const res = await workerFetch(
        `${apiBase}/gmail/thread?account=${encodeURIComponent(selectedProfile)}&id=${encodeURIComponent(threadId)}&full=true`,
      );
      const json = await res.json();
      if (!json.success) {
        setError(json.error || 'Failed to read thread');
      } else {
        setSelectedThread(json.data as GmailThreadDetail);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setThreadLoading(false);
    }
  };

  const activeAccount = accounts.find((a) => a.profile === selectedProfile) || null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden', background: 'var(--color-bg-root)' }}>
      {/* Header */}
      <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--color-border-default)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', flexShrink: 0 }}>
        <Mail size={20} style={{ color: 'var(--color-accent)' }} />
        <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--color-text-primary)' }}>Gmail</div>
        <span className="badge" style={{ fontSize: 11 }}>Multi-Account · Default Off</span>
        <div style={{ flex: 1 }} />
        {accounts.length > 0 && (
          <label style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
            Account
            <select
              className="input"
              aria-label="Active Gmail account"
              style={{ width: 'auto', minWidth: 220, maxWidth: 320, fontSize: 12 }}
              value={selectedProfile}
              onChange={(e) => {
                const found = accounts.find((a) => a.profile === e.target.value);
                if (found) selectAccount(found);
              }}
            >
              {accounts.map((acc) => {
                const name = acc.label ? `${acc.label} (${acc.email || acc.profile})` : (acc.email || acc.profile);
                const dot = !acc.enabled ? '⊘' : acc.live?.loggedIn ? '●' : acc.live?.reachable ? '◐' : '○';
                return (
                  <option key={acc.profile} value={acc.profile}>
                    {`${dot} ${name} :${acc.port}${acc.isDefault ? ' [default]' : ''}${acc.enabled ? '' : ' [off]'}`}
                  </option>
                );
              })}
            </select>
          </label>
        )}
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
          {/* Registered Gmail Accounts */}
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>
                Gmail Accounts ({accounts.length})
              </strong>
              <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                Each account uses an isolated Chrome profile (9224 primary, 9240+ extra). New accounts default to Off so they are not checked until activated.
              </span>
            </div>

            {accounts.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                No Gmail accounts registered yet — enter a profile name below to add one.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {accounts.map((acc) => {
                  const selected = acc.profile === selectedProfile;
                  const isEnabled = Boolean(acc.enabled);
                  const signedIn = isEnabled && Boolean(acc.live?.loggedIn);
                  const reachable = isEnabled && Boolean(acc.live?.reachable);
                  return (
                    <div
                      key={acc.profile}
                      onClick={() => { if (!selected && !busy) selectAccount(acc); }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        flexWrap: 'wrap',
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-md)',
                        border: `1px solid ${selected ? 'var(--color-accent)' : 'var(--color-border-default)'}`,
                        background: selected ? 'var(--color-bg-elevated)' : 'transparent',
                        opacity: isEnabled ? 1 : 0.65,
                        cursor: selected ? 'default' : 'pointer',
                        fontSize: 12,
                      }}
                    >
                      {acc.label && (
                        <span className="badge badge-amber" style={{ fontSize: 11 }}>
                          {acc.label}
                        </span>
                      )}
                      <strong style={{ color: 'var(--color-text-primary)', minWidth: 160 }}>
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
                        {!isEnabled
                          ? 'Disabled (not checked)'
                          : signedIn
                            ? 'Signed in'
                            : reachable
                              ? 'Sign-in needed'
                              : 'Browser closed'}
                      </span>
                      <div style={{ flex: 1 }} />
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{
                          color: isEnabled ? 'var(--color-status-green)' : 'var(--color-text-secondary)',
                        }}
                        disabled={busy}
                        title="Enable or disable checking and keep-alive for this Gmail account"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleEnabled(acc.profile, !isEnabled);
                        }}
                      >
                        <Power size={12} /> {isEnabled ? 'Active: On' : 'Active: Off'}
                      </button>
                      <button
                        className={selected ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'}
                        disabled={busy || selected}
                        onClick={(e) => {
                          e.stopPropagation();
                          selectAccount(acc);
                        }}
                      >
                        {selected ? 'Selected' : 'Select'}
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
                        title="Remove this Gmail account from lm-assist"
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
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--color-text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={newAccountEnableNow}
                  onChange={(e) => setNewAccountEnableNow(e.target.checked)}
                />
                Activate immediately
              </label>
              <button
                className="btn btn-primary btn-sm"
                type="submit"
                disabled={busy || !newProfileName.trim()}
              >
                Add Account &amp; Sign In
              </button>
            </form>
          </div>

          {/* Selected Account Connection & Summary */}
          {activeAccount && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Globe size={16} style={{ color: 'var(--color-accent)' }} />
                    <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>
                      Browser Session · {activeAccount.label || activeAccount.profile}
                    </strong>
                  </div>
                  {!activeAccount.enabled ? (
                    <span style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <Power size={13} /> Disabled
                    </span>
                  ) : status?.loggedIn ? (
                    <span style={{ fontSize: 12, color: 'var(--color-status-green)', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <CheckCircle2 size={14} /> Signed in
                    </span>
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--color-status-amber, #f59e0b)', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <AlertTriangle size={14} /> {status?.needsAction || 'Not connected'}
                    </span>
                  )}
                </div>

                {!activeAccount.enabled ? (
                  <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div>
                      This Gmail account is currently <strong>disabled</strong> (default off), so lm-assist skips CDP probes, keep-alive ticks, and arrival watches for it.
                    </div>
                    <div>
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() => handleToggleEnabled(activeAccount.profile, true)}
                      >
                        Activate Account
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div>
                      Signed-in Email:{' '}
                      <strong style={{ color: 'var(--color-text-primary)' }}>
                        {status?.self || activeAccount.email || '(not detected yet)'}
                      </strong>
                    </div>
                    <div>
                      Default Send-As:{' '}
                      <code>{status?.defaultSendAs || activeAccount.defaultSendAs || '(same as signed-in)'}</code>
                      {status?.sendAsCount ? ` (${status.sendAsCount} identities)` : ''}
                    </div>
                    <div>
                      Profile: <code>{activeAccount.profile}</code> · Port: <code>{activeAccount.port}</code>
                    </div>
                    {status?.probeError && (
                      <div style={{ color: 'var(--color-status-amber, #f59e0b)' }}>{status.probeError}</div>
                    )}
                    <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() => handleOpenLogin({ profile: activeAccount.profile, port: activeAccount.port })}
                      >
                        Open / Focus Login Browser
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {activeAccount.enabled && status?.loggedIn && (
                <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Inbox size={16} style={{ color: 'var(--color-accent)' }} />
                      <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>Mailbox Overview</strong>
                    </div>
                    <button className="btn btn-ghost btn-sm" disabled={busy} onClick={handleRefreshSummaryLive}>
                      <RefreshCw size={12} /> Observe Live
                    </button>
                  </div>
                  {summary ? (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, fontSize: 12 }}>
                      <div style={{ padding: 8, borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-elevated)' }}>
                        <div style={{ color: 'var(--color-text-secondary)', fontSize: 11 }}>Today</div>
                        <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                          {summary.recent?.todayArrived ?? '?'}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                          {summary.recent?.todayUnread ?? '?'} unread
                        </div>
                      </div>
                      <div style={{ padding: 8, borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-elevated)' }}>
                        <div style={{ color: 'var(--color-text-secondary)', fontSize: 11 }}>7d Unread</div>
                        <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                          {summary.recent?.unread7d ?? '?'}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                          Drafts: {summary.drafts ?? '?'}
                        </div>
                      </div>
                      <div style={{ padding: 8, borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-elevated)' }}>
                        <div style={{ color: 'var(--color-text-secondary)', fontSize: 11 }}>Inbox Total</div>
                        <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                          {summary.inbox?.total ?? '?'}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                          Labels: {summary.labels ?? '?'}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                      Click &ldquo;Observe Live&rdquo; to fetch mailbox counts.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Mailbox Thread Explorer */}
          {activeAccount?.enabled && status?.loggedIn && (
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>Mailbox Threads</strong>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {MAILBOX_LABELS.map((lbl) => (
                    <button
                      key={lbl}
                      className={activeLabel === lbl && !searchQuery.trim() ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'}
                      disabled={threadsLoading}
                      onClick={() => {
                        setActiveLabel(lbl);
                        setSearchQuery('');
                        handleLoadThreads({ label: lbl, query: '' });
                      }}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleLoadThreads();
                  }}
                  style={{ display: 'flex', gap: 6, flex: 1, minWidth: 220, justifyContent: 'flex-end' }}
                >
                  <input
                    className="input"
                    style={{ flex: 1, maxWidth: 320, fontSize: 12 }}
                    placeholder="Gmail search (e.g. from:alice is:unread)"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  <button className="btn btn-primary btn-sm" type="submit" disabled={threadsLoading}>
                    <Search size={12} /> {threadsLoading ? 'Loading...' : 'Load'}
                  </button>
                </form>
              </div>

              {threads.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                  Click a mailbox tab or &ldquo;Load&rdquo; to fetch threads from {activeAccount.email || activeAccount.profile}.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {threads.map((t, idx) => (
                    <div
                      key={t.threadId || idx}
                      onClick={() => { if (t.threadId) handleOpenThread(t.threadId); }}
                      style={{
                        padding: '8px 12px',
                        borderRadius: 'var(--radius-md)',
                        background: selectedThread?.threadId === t.threadId ? 'var(--color-bg-elevated)' : 'transparent',
                        border: `1px solid ${selectedThread?.threadId === t.threadId ? 'var(--color-accent)' : 'var(--color-border-default)'}`,
                        cursor: t.threadId ? 'pointer' : 'default',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                        <span style={{ color: t.unread ? 'var(--color-accent)' : 'var(--color-text-tertiary)' }}>
                          {t.unread ? '●' : '○'}
                        </span>
                        <strong style={{ color: 'var(--color-text-primary)', fontWeight: t.unread ? 600 : 500 }}>
                          {t.fromName || t.fromEmail || '(unknown sender)'}
                        </strong>
                        <span style={{ flex: 1 }} />
                        <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>{t.date || ''}</span>
                      </div>
                      <div style={{ fontSize: 13, fontWeight: t.unread ? 600 : 400, color: 'var(--color-text-primary)' }}>
                        {t.subject || '(no subject)'}
                      </div>
                      {t.snippet && (
                        <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {t.snippet}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {threadLoading && (
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>Loading thread...</div>
              )}

              {selectedThread && !threadLoading && (
                <div style={{ marginTop: 6, padding: 12, borderRadius: 'var(--radius-md)', background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border-default)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                        {selectedThread.subject || '(no subject)'}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                        Thread <code>{selectedThread.threadId}</code> · {selectedThread.messages.length} message(s)
                      </div>
                    </div>
                    <button className="btn btn-ghost btn-sm" onClick={() => setSelectedThread(null)}>
                      <X size={12} /> Close
                    </button>
                  </div>
                  {selectedThread.messages.map((m, i) => (
                    <div
                      key={m.messageId || i}
                      style={{
                        padding: 10,
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--color-bg-root)',
                        border: '1px solid var(--color-border-default)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--color-text-secondary)' }}>
                        <strong>
                          {m.fromName ? `${m.fromName}${m.fromEmail ? ` <${m.fromEmail}>` : ''}` : m.fromEmail || '(unknown)'}
                        </strong>
                        <span>{m.date || ''}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--color-text-primary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                        {m.body || '(empty body)'}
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
