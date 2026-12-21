'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  RefreshCw,
  CheckCircle2,
  XCircle,
  Send,
  Plus,
  Server,
  Cloud,
  Gauge,
  MessageSquare,
  ExternalLink,
  Cpu,
  Users,
  X,
} from 'lucide-react';
import { workerFetch } from '@/lib/api-client';

interface QuotaBucket {
  id: string;
  label: string;
  window: '5h' | 'weekly' | string;
  remainingFraction: number | null;
  remainingPercent: number | null;
  resetAt: string | null;
  resetMessage: string | null;
  rateLimited: boolean;
}

interface QuotaGroup {
  name: string;
  modelsDescription: string | null;
  fiveHour: QuotaBucket | null;
  weekly: QuotaBucket | null;
  buckets: QuotaBucket[];
}

interface RateLimitSummary {
  totalModels: number;
  availableModels: number;
  rateLimitedModels: number;
  lowestRemainingPercent: number | null;
  earliestResetAt: string | null;
  lowestFiveHourPercent?: number | null;
  earliestFiveHourResetAt?: string | null;
  lowestWeeklyPercent?: number | null;
  earliestWeeklyResetAt?: string | null;
}

interface ModelQuota {
  id: number;
  label: string;
  slug: string | null;
  badge: string | null;
  description: string | null;
  isDefault: boolean;
  remainingFraction: number | null;
  remainingPercent: number | null;
  resetAt: string | null;
  rateLimited: boolean;
}

interface MachineProfile {
  id: string;
  name: string;
  version: string | null;
  online: boolean;
  status: 'online' | 'offline' | 'unknown';
  lastSeenAt: string | null;
  isSelected?: boolean;
}

interface AccountRow {
  profile: string;
  email: string | null;
  label: string | null;
  port: number;
  isDefault?: boolean;
  reachable?: boolean;
  hasTab?: boolean;
  loggedIn?: boolean;
  planName?: string | null;
  onlineMachines?: number;
  totalMachines?: number;
  rateLimitSummary?: RateLimitSummary | null;
  quotaGroups?: QuotaGroup[];
  error?: string;
}

interface AllAccountRateLimitRow {
  profile: string;
  email: string | null;
  label: string | null;
  port: number;
  isDefault?: boolean;
  ok: boolean;
  planName: string | null;
  summary: RateLimitSummary | null;
  quotaGroups?: QuotaGroup[];
  quotaFootnote?: string | null;
  models: ModelQuota[];
  error?: string;
}

interface SessionItem {
  title: string;
  href: string;
  convId: string;
  instanceId: string | null;
  source: 'remote-control' | 'cloud';
  project: string | null;
  machine: string | null;
  unread?: boolean;
}

interface ConversationTurn {
  role: 'user' | 'agent';
  text: string;
  timestamp: string | null;
}

interface OpenConversation {
  url: string;
  project: string | null;
  title: string | null;
  turns: ConversationTurn[];
  running: boolean;
  pendingActions?: string[];
}

function fmtRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diffSec = Math.round((ms - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  const suffix = diffSec >= 0 ? 'from now' : 'ago';
  if (abs < 60) return `${abs}s ${suffix}`;
  if (abs < 3600) return `${Math.round(abs / 60)}m ${suffix}`;
  if (abs < 86400) return `${(abs / 3600).toFixed(1)}h ${suffix}`;
  const days = Math.floor(abs / 86400);
  const hours = Math.round((abs % 86400) / 3600);
  return hours > 0 ? `${days}d ${hours}h ${suffix}` : `${days}d ${suffix}`;
}

function fmtResetLabel(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const abs = d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `resets ${fmtRelativeTime(iso)} (${abs})`;
}

function quotaColor(pct: number | null | undefined, rateLimited?: boolean): string {
  if (rateLimited || (pct !== null && pct !== undefined && pct <= 0)) return 'var(--color-status-red)';
  if (pct !== null && pct !== undefined && pct < 25) return '#f59e0b';
  return 'var(--color-status-green)';
}

export default function AntigravityWebPanel({ apiBase }: { apiBase: string }) {
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [selectedProfile, setSelectedProfile] = useState<string>('');
  const [viewMode, setViewMode] = useState<'workspace' | 'all-quotas'>('workspace');

  const [models, setModels] = useState<ModelQuota[]>([]);
  const [quotaGroups, setQuotaGroups] = useState<QuotaGroup[]>([]);
  const [quotaFootnote, setQuotaFootnote] = useState<string | null>(null);
  const [quotaSummary, setQuotaSummary] = useState<RateLimitSummary | null>(null);
  const [planName, setPlanName] = useState<string | null>(null);
  const [allQuotas, setAllQuotas] = useState<AllAccountRateLimitRow[]>([]);

  const [machines, setMachines] = useState<MachineProfile[]>([]);
  const [selectedLocation, setSelectedLocation] = useState<string | null>(null);
  const [selectedInstance, setSelectedInstance] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>('');

  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [sessionFilter, setSessionFilter] = useState('');
  const [activeSession, setActiveSession] = useState<SessionItem | null>(null);
  const [conversation, setConversation] = useState<OpenConversation | null>(null);

  const [promptText, setPromptText] = useState('');
  const [createNew, setCreateNew] = useState(false);

  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [loadingConv, setLoadingConv] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fetchJson = useCallback(
    async (path: string, init?: RequestInit) => {
      const res = await workerFetch(`${apiBase}${path}`, init);
      const json = await res.json();
      if (!json.success) {
        throw new Error(json.error?.message || `Request failed (${path})`);
      }
      return json.data;
    },
    [apiBase],
  );

  const loadAccounts = useCallback(
    async (probe = true) => {
      setLoadingAccounts(true);
      setError(null);
      try {
        const data = await fetchJson(`/antigravity-web/accounts?probe=${probe ? '1' : '0'}`);
        const list = (data.accounts || []) as AccountRow[];
        setAccounts(list);
        setSelectedProfile((prev) => {
          if (prev && list.some((a) => a.profile === prev)) return prev;
          const def = list.find((a) => a.isDefault) || list[0];
          return def ? def.profile : '';
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoadingAccounts(false);
      }
    },
    [fetchJson],
  );

  const loadWorkspace = useCallback(
    async (profile: string) => {
      if (!profile) return;
      setLoadingWorkspace(true);
      setError(null);
      try {
        const q = `account=${encodeURIComponent(profile)}&openIfMissing=1`;
        const [rlData, machData, sessData] = await Promise.all([
          fetchJson(`/antigravity-web/rate-limits?${q}`),
          fetchJson(`/antigravity-web/machines?${q}`),
          fetchJson(`/antigravity-web/sessions?${q}&limit=60`),
        ]);
        setPlanName(rlData.planName || null);
        setQuotaSummary(rlData.summary || null);
        setQuotaGroups((rlData.quotaGroups || []) as QuotaGroup[]);
        setQuotaFootnote(rlData.quotaFootnote || null);
        setModels((rlData.models || []) as ModelQuota[]);
        const defModel = ((rlData.models || []) as ModelQuota[]).find((m) => m.isDefault);
        if (defModel) setSelectedModel((prev) => prev || defModel.label);

        setMachines((machData.machines || []) as MachineProfile[]);
        setSelectedLocation(machData.selectedLocation || null);
        setSelectedInstance(machData.selectedInstance || null);
        setSessions((sessData.sessions || []) as SessionItem[]);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoadingWorkspace(false);
      }
    },
    [fetchJson],
  );

  const loadAllQuotas = useCallback(async () => {
    setLoadingWorkspace(true);
    setError(null);
    try {
      const data = await fetchJson('/antigravity-web/rate-limits?all=1&openIfMissing=0');
      setAllQuotas((data.accounts || []) as AllAccountRateLimitRow[]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingWorkspace(false);
    }
  }, [fetchJson]);

  useEffect(() => {
    loadAccounts(true);
  }, [loadAccounts]);

  useEffect(() => {
    if (viewMode === 'workspace' && selectedProfile) {
      setActiveSession(null);
      setConversation(null);
      loadWorkspace(selectedProfile);
    } else if (viewMode === 'all-quotas') {
      loadAllQuotas();
    }
  }, [viewMode, selectedProfile, loadWorkspace, loadAllQuotas]);

  const handleOpenTab = async (profile: string) => {
    setBusyAction(`open:${profile}`);
    setError(null);
    setNotice(null);
    try {
      await fetchJson('/antigravity-web/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: profile }),
      });
      setNotice(`Opened Antigravity Web tab for ${profile}.`);
      await loadAccounts(true);
      if (profile === selectedProfile && viewMode === 'workspace') {
        await loadWorkspace(profile);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConnectMachine = async (machineTarget: string) => {
    if (!selectedProfile) return;
    setBusyAction(`connect:${machineTarget}`);
    setError(null);
    setNotice(null);
    try {
      const data = await fetchJson('/antigravity-web/connect-machine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: selectedProfile, machine: machineTarget }),
      });
      setSelectedLocation(data.selectedLocation || null);
      setSelectedInstance(data.selectedInstance || null);
      if (Array.isArray(data.sessions)) {
        setSessions(data.sessions as SessionItem[]);
      }
      setNotice(`Connected to ${machineTarget === 'cloud' ? 'Cloud (Remote)' : machineTarget}.`);
      await loadWorkspace(selectedProfile);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSelectSession = async (sess: SessionItem) => {
    if (!selectedProfile) return;
    setActiveSession(sess);
    setCreateNew(false);
    setLoadingConv(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        account: selectedProfile,
        href: sess.href,
        convId: sess.convId,
        ...(sess.instanceId ? { instanceId: sess.instanceId } : {}),
      });
      const data = await fetchJson(`/antigravity-web/session?${qs.toString()}`);
      setConversation({
        url: data.url || '',
        project: data.project || sess.project,
        title: data.title || sess.title,
        turns: (data.turns || []) as ConversationTurn[],
        running: Boolean(data.running),
        pendingActions: (data.pendingActions || []) as string[],
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingConv(false);
    }
  };

  const handleSwitchModel = async (modelLabel: string) => {
    setSelectedModel(modelLabel);
    if (!selectedProfile || !modelLabel) return;
    setBusyAction('model');
    setError(null);
    try {
      await fetchJson('/antigravity-web/switch-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: selectedProfile, model: modelLabel }),
      });
      setNotice(`Switched model to ${modelLabel}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSend = async () => {
    const prompt = promptText.trim();
    if (!selectedProfile || !prompt) return;
    setBusyAction('send');
    setError(null);
    setNotice(null);
    try {
      const endpoint = createNew || !activeSession ? '/antigravity-web/create' : '/antigravity-web/send';
      const body: Record<string, unknown> = {
        account: selectedProfile,
        prompt,
        createNew: createNew || !activeSession,
        waitForReply: true,
        timeoutMs: 45000,
        ...(selectedModel ? { model: selectedModel } : {}),
        ...(!createNew && activeSession
          ? {
              convId: activeSession.convId,
              href: activeSession.href,
              ...(activeSession.instanceId ? { instanceId: activeSession.instanceId } : {}),
            }
          : {}),
      };
      const data = await fetchJson(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      setPromptText('');
      setCreateNew(false);
      if (data.conversation) {
        setConversation(data.conversation as OpenConversation);
      }
      setNotice('Prompt sent to Antigravity Web session.');
      await loadWorkspace(selectedProfile);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(null);
    }
  };

  const filteredSessions = sessions.filter((s) => {
    const q = sessionFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      s.title.toLowerCase().includes(q) ||
      (s.project || '').toLowerCase().includes(q) ||
      (s.machine || '').toLowerCase().includes(q)
    );
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Error / Notice banners */}
      {error && (
        <div
          style={{
            padding: '8px 12px',
            borderRadius: 'var(--radius-md)',
            background: 'var(--color-bg-elevated)',
            border: '1px solid var(--color-status-red)',
            color: 'var(--color-status-red)',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <XCircle size={14} />
          <span style={{ flex: 1 }}>{error}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setError(null)}>
            <X size={12} />
          </button>
        </div>
      )}
      {notice && (
        <div
          style={{
            padding: '8px 12px',
            borderRadius: 'var(--radius-md)',
            background: 'var(--color-bg-elevated)',
            border: '1px solid var(--color-status-green)',
            color: 'var(--color-status-green)',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <CheckCircle2 size={14} />
          <span style={{ flex: 1 }}>{notice}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setNotice(null)}>
            <X size={12} />
          </button>
        </div>
      )}

      {/* Multi-Account Bar */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Users size={15} style={{ color: 'var(--color-accent)' }} />
          <strong style={{ fontSize: 13, color: 'var(--color-text-primary)' }}>
            Google Accounts (Shared Chrome CDP 9225+)
          </strong>
          <div style={{ flex: 1 }} />
          <button
            className={`btn btn-sm ${viewMode === 'workspace' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setViewMode('workspace')}
          >
            Account Workspace
          </button>
          <button
            className={`btn btn-sm ${viewMode === 'all-quotas' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setViewMode('all-quotas')}
          >
            <Gauge size={13} /> All Accounts Rate Limits
          </button>
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => {
              loadAccounts(true);
              if (viewMode === 'workspace' && selectedProfile) loadWorkspace(selectedProfile);
              else if (viewMode === 'all-quotas') loadAllQuotas();
            }}
            disabled={loadingAccounts || loadingWorkspace}
          >
            <RefreshCw
              size={13}
              style={loadingAccounts || loadingWorkspace ? { animation: 'spin 1s linear infinite' } : undefined}
            />{' '}
            Refresh
          </button>
        </div>

        {accounts.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
            {loadingAccounts
              ? 'Loading registered Chrome accounts...'
              : 'No Gemini Web / Chrome CDP accounts found. Add accounts in the Gemini Web page first.'}
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {accounts.map((acc) => {
              const active = acc.profile === selectedProfile && viewMode === 'workspace';
              const limited = (acc.rateLimitSummary?.rateLimitedModels ?? 0) > 0;
              return (
                <div
                  key={acc.profile}
                  onClick={() => {
                    setSelectedProfile(acc.profile);
                    setViewMode('workspace');
                  }}
                  style={{
                    cursor: 'pointer',
                    padding: '8px 12px',
                    borderRadius: 'var(--radius-md)',
                    background: active ? 'var(--color-bg-elevated)' : 'transparent',
                    border: `1px solid ${active ? 'var(--color-accent)' : 'var(--color-border-default)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                    minWidth: 190,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: acc.loggedIn
                          ? 'var(--color-status-green)'
                          : acc.reachable
                            ? '#f59e0b'
                            : 'var(--color-status-red)',
                      }}
                    />
                    <strong style={{ fontSize: 12, color: 'var(--color-text-primary)' }}>
                      {acc.label || acc.profile}
                    </strong>
                    <span className="badge" style={{ fontSize: 10 }}>:{acc.port}</span>
                    {acc.isDefault && <span className="badge" style={{ fontSize: 10 }}>default</span>}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                    {acc.email || acc.profile}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, flexWrap: 'wrap' }}>
                    {acc.planName && <span className="badge" style={{ fontSize: 10 }}>{acc.planName}</span>}
                    {typeof acc.onlineMachines === 'number' && (
                      <span style={{ fontSize: 10, color: 'var(--color-text-secondary)' }}>
                        {acc.onlineMachines}/{acc.totalMachines ?? 0} machines
                      </span>
                    )}
                    {acc.rateLimitSummary && (
                      <span
                        style={{
                          fontSize: 10,
                          color: limited
                            ? 'var(--color-status-red)'
                            : quotaColor(acc.rateLimitSummary.lowestWeeklyPercent ?? acc.rateLimitSummary.lowestRemainingPercent),
                        }}
                      >
                        {typeof acc.rateLimitSummary.lowestFiveHourPercent === 'number' ||
                        typeof acc.rateLimitSummary.lowestWeeklyPercent === 'number'
                          ? `5h ${acc.rateLimitSummary.lowestFiveHourPercent ?? '—'}% · wk ${acc.rateLimitSummary.lowestWeeklyPercent ?? '—'}%`
                          : `min ${acc.rateLimitSummary.lowestRemainingPercent ?? '—'}%`}
                      </span>
                    )}
                    {!acc.hasTab && (
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ padding: '1px 6px', fontSize: 10 }}
                        disabled={busyAction === `open:${acc.profile}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenTab(acc.profile);
                        }}
                      >
                        <ExternalLink size={10} /> Open
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* All-Accounts Rate Limits View */}
      {viewMode === 'all-quotas' ? (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Gauge size={16} style={{ color: 'var(--color-accent)' }} />
            <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>
              Multi-Account Antigravity Rate Limits
            </strong>
          </div>
          {allQuotas.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
              {loadingWorkspace ? 'Probing rate limits across accounts...' : 'No rate limit data loaded.'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {allQuotas.map((row) => (
                <div
                  key={row.profile}
                  style={{
                    padding: 12,
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-elevated)',
                    border: '1px solid var(--color-border-default)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13 }}>{row.label || row.profile}</strong>
                    <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                      {row.email || row.profile} (:{row.port})
                    </span>
                    {row.planName && <span className="badge" style={{ fontSize: 11 }}>{row.planName}</span>}
                    <div style={{ flex: 1 }} />
                    {row.ok && row.summary ? (
                      <span style={{ fontSize: 11, color: row.summary.rateLimitedModels > 0 ? 'var(--color-status-red)' : 'var(--color-status-green)' }}>
                        5h {row.summary.lowestFiveHourPercent ?? '—'}% · weekly {row.summary.lowestWeeklyPercent ?? '—'}% · {row.summary.availableModels}/{row.summary.totalModels} models
                      </span>
                    ) : (
                      <button className="btn btn-ghost btn-sm" onClick={() => handleOpenTab(row.profile)}>
                        <ExternalLink size={12} /> Open Tab
                      </button>
                    )}
                  </div>
                  {row.ok && row.quotaGroups && row.quotaGroups.length > 0 && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 8 }}>
                      {row.quotaGroups.map((g) => (
                        <div
                          key={g.name}
                          style={{
                            padding: '8px 10px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--color-bg-root)',
                            border: '1px solid var(--color-border-default)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                            {g.name}
                          </div>
                          {[
                            { tag: '5-Hour', bucket: g.fiveHour },
                            { tag: 'Weekly', bucket: g.weekly },
                          ]
                            .filter((x): x is { tag: string; bucket: QuotaBucket } => Boolean(x.bucket))
                            .map(({ tag, bucket }) => {
                              const pct = bucket.remainingPercent ?? 0;
                              const color = quotaColor(bucket.remainingPercent, bucket.rateLimited);
                              return (
                                <div key={bucket.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                                    <span style={{ fontWeight: 500, minWidth: 50 }}>{tag}</span>
                                    <span style={{ flex: 1, fontSize: 10, color: 'var(--color-text-secondary)' }}>
                                      {bucket.resetAt ? fmtResetLabel(bucket.resetAt) : 'Full (no active reset)'}
                                    </span>
                                    <strong style={{ color, minWidth: 34, textAlign: 'right' }}>
                                      {bucket.remainingPercent !== null ? `${bucket.remainingPercent}%` : '—'}
                                    </strong>
                                  </div>
                                  <div style={{ height: 5, borderRadius: 3, background: 'var(--color-bg-elevated)', overflow: 'hidden' }}>
                                    <div style={{ width: `${pct}%`, height: '100%', background: color }} />
                                  </div>
                                </div>
                              );
                            })}
                        </div>
                      ))}
                    </div>
                  )}
                  {row.ok && row.models.length > 0 ? (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {row.models.map((m) => (
                        <div
                          key={m.id}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 'var(--radius-sm)',
                            border: `1px solid ${m.rateLimited ? 'var(--color-status-red)' : 'var(--color-border-default)'}`,
                            fontSize: 11,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                          }}
                        >
                          <span>{m.label}</span>
                          <strong
                            style={{
                              color: m.rateLimited
                                ? 'var(--color-status-red)'
                                : (m.remainingPercent ?? 100) < 25
                                  ? '#f59e0b'
                                  : 'var(--color-status-green)',
                            }}
                          >
                            {m.remainingPercent !== null ? `${m.remainingPercent}%` : '—'}
                          </strong>
                        </div>
                      ))}
                    </div>
                  ) : (
                    !row.ok && <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>{row.error}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Row 1: Remote Machines & Rate Limits */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
            {/* Remote Machines Card */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Server size={15} style={{ color: 'var(--color-accent)' }} />
                <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>
                  Remote Machine Profiles
                </strong>
                <div style={{ flex: 1 }} />
                {selectedLocation && (
                  <span className="badge" style={{ fontSize: 11 }}>active: {selectedLocation}</span>
                )}
              </div>

              {/* Cloud option */}
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--color-bg-elevated)',
                  border: '1px solid var(--color-border-default)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <Cloud size={15} style={{ color: 'var(--color-accent)' }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Cloud (Remote Agents)</div>
                  <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                    Google-hosted remote environment
                  </div>
                </div>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={busyAction === 'connect:cloud'}
                  onClick={() => handleConnectMachine('cloud')}
                >
                  {busyAction === 'connect:cloud' ? 'Connecting...' : 'Connect'}
                </button>
              </div>

              {machines.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                  {loadingWorkspace ? 'Loading remote machines...' : 'No Remote Control machines registered.'}
                </div>
              ) : (
                machines.map((m) => (
                  <div
                    key={m.id}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--color-bg-elevated)',
                      border: `1px solid ${m.isSelected ? 'var(--color-accent)' : 'var(--color-border-default)'}`,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: m.online ? 'var(--color-status-green)' : 'var(--color-text-secondary)',
                      }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>{m.name}</span>
                        {m.version && <span className="badge" style={{ fontSize: 10 }}>{m.version}</span>}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                        {m.status} · last seen {fmtRelativeTime(m.lastSeenAt)}
                      </div>
                    </div>
                    <button
                      className={`btn btn-sm ${m.isSelected ? 'btn-primary' : 'btn-ghost'}`}
                      disabled={busyAction === `connect:${m.name}`}
                      onClick={() => handleConnectMachine(m.name)}
                    >
                      {busyAction === `connect:${m.name}` ? 'Connecting...' : m.isSelected ? 'Connected' : 'Connect'}
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Rate Limits Card */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Gauge size={15} style={{ color: 'var(--color-accent)' }} />
                <strong style={{ fontSize: 14, color: 'var(--color-text-primary)' }}>
                  Antigravity Rate Limits
                </strong>
                {planName && <span className="badge" style={{ fontSize: 11 }}>{planName}</span>}
                <div style={{ flex: 1 }} />
                {quotaSummary && (
                  <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                    {quotaSummary.availableModels}/{quotaSummary.totalModels} ready
                  </span>
                )}
              </div>

              {quotaGroups.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {quotaGroups.map((g) => (
                    <div
                      key={g.name}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--color-bg-elevated)',
                        border: '1px solid var(--color-border-default)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <strong style={{ fontSize: 12, color: 'var(--color-text-primary)' }}>{g.name}</strong>
                      </div>
                      {g.modelsDescription && (
                        <div style={{ fontSize: 10, color: 'var(--color-text-secondary)' }}>{g.modelsDescription}</div>
                      )}
                      {[
                        { tag: '5-Hour Limit', bucket: g.fiveHour },
                        { tag: 'Weekly Limit', bucket: g.weekly },
                      ]
                        .filter((x): x is { tag: string; bucket: QuotaBucket } => Boolean(x.bucket))
                        .map(({ tag, bucket }) => {
                          const pct = bucket.remainingPercent ?? 0;
                          const color = quotaColor(bucket.remainingPercent, bucket.rateLimited);
                          return (
                            <div key={bucket.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                                <span style={{ fontWeight: 500 }}>{tag}</span>
                                <div style={{ flex: 1 }} />
                                <span style={{ fontSize: 10, color: 'var(--color-text-secondary)' }}>
                                  {bucket.resetAt ? fmtResetLabel(bucket.resetAt) : 'Full'}
                                </span>
                                <strong style={{ color, minWidth: 34, textAlign: 'right' }}>
                                  {bucket.remainingPercent !== null ? `${bucket.remainingPercent}%` : '—'}
                                </strong>
                              </div>
                              <div style={{ height: 5, borderRadius: 3, background: 'var(--color-bg-root)', overflow: 'hidden' }}>
                                <div style={{ width: `${pct}%`, height: '100%', background: color }} />
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  ))}
                  {quotaFootnote && (
                    <div style={{ fontSize: 10, color: 'var(--color-text-secondary)', lineHeight: 1.35 }}>
                      {quotaFootnote}
                    </div>
                  )}
                </div>
              )}

              {models.length === 0 && quotaGroups.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                  {loadingWorkspace ? 'Fetching model quotas...' : 'No model quota data available.'}
                </div>
              ) : models.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 200, overflowY: 'auto' }} className="scrollbar-thin">
                  {models.map((m) => {
                    const pct = m.remainingPercent ?? 0;
                    const barColor = m.rateLimited
                      ? 'var(--color-status-red)'
                      : pct < 25
                        ? '#f59e0b'
                        : 'var(--color-status-green)';
                    return (
                      <div key={m.id} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                          <span style={{ fontWeight: m.isDefault ? 600 : 400 }}>{m.label}</span>
                          {m.isDefault && <span className="badge" style={{ fontSize: 10 }}>default</span>}
                          {m.rateLimited && (
                            <span className="badge" style={{ fontSize: 10, color: 'var(--color-status-red)' }}>
                              rate limited
                            </span>
                          )}
                          <div style={{ flex: 1 }} />
                          <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                            {m.resetAt ? `resets ${fmtRelativeTime(m.resetAt)}` : ''}
                          </span>
                          <strong style={{ fontSize: 11, color: barColor, minWidth: 34, textAlign: 'right' }}>
                            {m.remainingPercent !== null ? `${m.remainingPercent}%` : '—'}
                          </strong>
                        </div>
                        <div
                          style={{
                            height: 5,
                            borderRadius: 3,
                            background: 'var(--color-bg-elevated)',
                            overflow: 'hidden',
                          }}
                        >
                          <div style={{ width: `${pct}%`, height: '100%', background: barColor }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>

          {/* Row 2: Interactive Web Sessions + Composer */}
          <div
            className="card"
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(240px, 310px) 1fr',
              gap: 16,
              minHeight: 420,
            }}
          >
            {/* Sessions Sidebar */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                borderRight: '1px solid var(--color-border-default)',
                paddingRight: 12,
                minHeight: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <MessageSquare size={14} style={{ color: 'var(--color-accent)' }} />
                <strong style={{ fontSize: 13 }}>Web Sessions ({sessions.length})</strong>
                <div style={{ flex: 1 }} />
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    setActiveSession(null);
                    setConversation(null);
                    setCreateNew(true);
                  }}
                >
                  <Plus size={12} /> New
                </button>
              </div>
              <input
                className="input"
                style={{ fontSize: 12 }}
                placeholder="Filter sessions by title, project, machine..."
                value={sessionFilter}
                onChange={(e) => setSessionFilter(e.target.value)}
              />
              <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 360 }} className="scrollbar-thin">
                {filteredSessions.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', padding: 8 }}>
                    {loadingWorkspace ? 'Loading sessions...' : 'No matching sessions.'}
                  </div>
                ) : (
                  filteredSessions.map((s) => {
                    const isActive = activeSession?.href === s.href;
                    return (
                      <button
                        key={s.href}
                        onClick={() => handleSelectSession(s)}
                        style={{
                          textAlign: 'left',
                          padding: '8px 10px',
                          borderRadius: 'var(--radius-md)',
                          background: isActive ? 'var(--color-bg-elevated)' : 'transparent',
                          border: `1px solid ${isActive ? 'var(--color-accent)' : 'transparent'}`,
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                        }}
                      >
                        <div
                          style={{
                            fontSize: 12,
                            fontWeight: 500,
                            color: 'var(--color-text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {s.title}
                        </div>
                        <div style={{ fontSize: 10, color: 'var(--color-text-secondary)', display: 'flex', gap: 6 }}>
                          {s.project && <span>{s.project}</span>}
                          {s.machine && <span>· {s.machine}</span>}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Conversation Viewer & Composer */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 13, color: 'var(--color-text-primary)' }}>
                  {createNew || !activeSession
                    ? 'New Antigravity Session'
                    : conversation?.title || activeSession.title}
                </strong>
                {selectedInstance && <span className="badge" style={{ fontSize: 10 }}>{selectedInstance}</span>}
                {conversation?.running && (
                  <span className="badge" style={{ fontSize: 10, color: 'var(--color-status-green)' }}>
                    running
                  </span>
                )}
                <div style={{ flex: 1 }} />
                {models.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Cpu size={13} style={{ color: 'var(--color-text-secondary)' }} />
                    <select
                      className="input"
                      style={{ width: 'auto', fontSize: 11, padding: '4px 8px' }}
                      value={selectedModel}
                      disabled={busyAction === 'model'}
                      onChange={(e) => handleSwitchModel(e.target.value)}
                    >
                      {models.map((m) => (
                        <option key={m.id} value={m.label}>
                          {m.label} ({m.remainingPercent !== null ? `${m.remainingPercent}%` : '—'})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Transcript */}
              <div
                style={{
                  flex: 1,
                  minHeight: 220,
                  maxHeight: 340,
                  overflowY: 'auto',
                  padding: 12,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--color-bg-elevated)',
                  border: '1px solid var(--color-border-default)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
                className="scrollbar-thin"
              >
                {loadingConv ? (
                  <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>Loading conversation...</div>
                ) : conversation && conversation.turns.length > 0 ? (
                  conversation.turns.map((t, idx) => (
                    <div
                      key={idx}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-md)',
                        background: t.role === 'user' ? 'var(--color-bg-root)' : 'transparent',
                        border: '1px solid var(--color-border-default)',
                      }}
                    >
                      <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: 4 }}>
                        {t.role === 'user' ? 'You' : 'Antigravity'}
                        {t.timestamp ? ` · ${t.timestamp}` : ''}
                      </div>
                      <div style={{ fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{t.text}</div>
                    </div>
                  ))
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                    {createNew || !activeSession
                      ? 'Type a prompt below to start a new interactive Antigravity Web session on the connected machine or cloud.'
                      : 'No messages parsed for this session yet.'}
                  </div>
                )}
              </div>

              {/* Composer */}
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
                <textarea
                  className="input"
                  rows={2}
                  style={{ flex: 1, fontSize: 12, resize: 'vertical' }}
                  placeholder={
                    createNew || !activeSession
                      ? 'Send prompt to start a new Antigravity session...'
                      : 'Send follow-up input to this Antigravity session...'
                  }
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                />
                <button
                  className="btn btn-primary btn-sm"
                  style={{ height: 36 }}
                  disabled={!promptText.trim() || busyAction === 'send' || !selectedProfile}
                  onClick={handleSend}
                >
                  <Send size={13} /> {busyAction === 'send' ? 'Sending...' : 'Send'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
