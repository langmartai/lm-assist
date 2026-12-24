'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Cpu,
  Globe,
  ListChecks,
  PlugZap,
  RefreshCw,
  Server,
  WifiOff,
} from 'lucide-react';
import { useAppMode } from '@/contexts/AppModeContext';
import { useMachineContext } from '@/contexts/MachineContext';
import { useExperiment } from '@/hooks/useExperiment';
import { usePlatform } from '@/hooks/usePlatform';
import { buildNavHref } from '@/lib/nav-catalog';
import { getHubDomain } from '@/lib/utils';
import { LandingArchitectureFlow } from './LandingArchitectureFlow';
import { LandingFeatureGroups } from './LandingFeatureGroups';
import type {
  LandingComponentView,
  LandingHealthInfo,
  LandingIdeMcpStatus,
  LandingProfileStatus,
  LandingSnapshot,
} from './types';

function unwrap<T>(body: unknown): T | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as { data?: unknown; success?: boolean };
  if ('data' in obj && obj.data !== undefined) return obj.data as T;
  return body as T;
}

const EMPTY_SNAPSHOT: LandingSnapshot = {
  health: null,
  components: [],
  componentsAvailable: false,
  profileStatus: null,
  categoryCounts: {},
  totalMcpTools: null,
  antigravityMcp: null,
  geminiCliMcp: null,
  claudeCodeMcp: null,
  geminiAccounts: null,
  gmailAccounts: null,
  geminiTasks: null,
};

function formatUptime(seconds?: number): string {
  if (!seconds || seconds < 0) return '';
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

export function LandingPage() {
  const { apiClient, proxy, hubConnected, hubUrl, localGatewayId } = useAppMode();
  const { machines, onlineMachines, selectedMachineId, selectedMachine } = useMachineContext();
  const { isExperiment } = useExperiment();
  const { isWindows } = usePlatform();

  const [snapshot, setSnapshot] = useState<LandingSnapshot>(EMPTY_SNAPSHOT);
  const [loading, setLoading] = useState(true);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);

  const machineId = selectedMachineId || proxy.machineId || undefined;
  const hubDomain = getHubDomain(hubUrl);

  const apiFetch = useCallback(
    async <T,>(path: string): Promise<T> =>
      apiClient.fetchPath<T>(path, { machineId }),
    [apiClient, machineId],
  );

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      // Tier 1: Fast, non-blocking metadata reads only (no CDP browser probes, no CLI exec).
      const [
        healthRes,
        componentsRes,
        profileRes,
        toolsRes,
        agyMcpRes,
        geminiMcpRes,
        geminiAccRes,
        gmailAccRes,
        geminiTasksRes,
      ] = await Promise.allSettled([
        apiFetch<unknown>('/health'),
        apiFetch<unknown>('/components'),
        apiFetch<unknown>('/mcp-tools/profile'),
        apiFetch<unknown>('/mcp-tools'),
        apiFetch<unknown>('/claude-code/ide-mcp/antigravity'),
        apiFetch<unknown>('/claude-code/ide-mcp/gemini-cli'),
        apiFetch<unknown>('/gemini-web/browser/accounts?probe=0&localOnly=1'),
        apiFetch<unknown>('/gmail/accounts?probe=0'),
        apiFetch<unknown>('/gemini-tasks'),
      ]);

      const next: LandingSnapshot = { ...EMPTY_SNAPSHOT };

      if (healthRes.status === 'fulfilled') {
        next.health = unwrap<LandingHealthInfo>(healthRes.value);
      }

      if (componentsRes.status === 'fulfilled') {
        const data = unwrap<{ components?: LandingComponentView[] }>(componentsRes.value);
        if (data && Array.isArray(data.components)) {
          next.components = data.components;
          next.componentsAvailable = true;
        }
      }

      if (profileRes.status === 'fulfilled') {
        const data = unwrap<LandingProfileStatus>(profileRes.value);
        if (data && typeof data.active === 'string' && Array.isArray(data.profiles)) {
          next.profileStatus = data;
        }
      }

      if (toolsRes.status === 'fulfilled') {
        const data = unwrap<{ tools?: Array<{ category?: string; enabled?: boolean }> }>(toolsRes.value);
        if (data && Array.isArray(data.tools)) {
          next.totalMcpTools = data.tools.length;
          const counts: Record<string, number> = {};
          for (const t of data.tools) {
            if (t?.category) {
              counts[t.category] = (counts[t.category] ?? 0) + 1;
            }
          }
          next.categoryCounts = counts;
        }
      }

      if (agyMcpRes.status === 'fulfilled') {
        const data = unwrap<LandingIdeMcpStatus>(agyMcpRes.value);
        if (data && typeof data.installed === 'boolean') next.antigravityMcp = data;
      }

      if (geminiMcpRes.status === 'fulfilled') {
        const data = unwrap<LandingIdeMcpStatus>(geminiMcpRes.value);
        if (data && typeof data.installed === 'boolean') next.geminiCliMcp = data;
      }

      if (geminiAccRes.status === 'fulfilled') {
        const data = unwrap<{
          defaultProfile?: string | null;
          accounts?: Array<{ enabled?: boolean }>;
        }>(geminiAccRes.value);
        if (data && Array.isArray(data.accounts)) {
          next.geminiAccounts = {
            total: data.accounts.length,
            enabled: data.accounts.filter((a) => a.enabled !== false).length,
            defaultProfile: data.defaultProfile ?? null,
          };
        }
      }

      if (gmailAccRes.status === 'fulfilled') {
        const data = unwrap<{
          defaultProfile?: string | null;
          accounts?: Array<{ enabled?: boolean }>;
        }>(gmailAccRes.value);
        if (data && Array.isArray(data.accounts)) {
          next.gmailAccounts = {
            total: data.accounts.length,
            enabled: data.accounts.filter((a) => Boolean(a.enabled)).length,
            defaultProfile: data.defaultProfile ?? null,
          };
        }
      }

      if (geminiTasksRes.status === 'fulfilled') {
        const data = unwrap<{
          counts?: {
            total?: number;
            running?: number;
            waiting?: number;
            ready?: number;
            blocked?: number;
            completed?: number;
            failed?: number;
          };
        }>(geminiTasksRes.value);
        if (data?.counts && typeof data.counts === 'object') {
          next.geminiTasks = {
            total: Number(data.counts.total ?? 0),
            running: Number(data.counts.running ?? 0),
            waiting: Number(data.counts.waiting ?? 0),
            ready: Number(data.counts.ready ?? 0),
            blocked: Number(data.counts.blocked ?? 0),
            completed: Number(data.counts.completed ?? 0),
            failed: Number(data.counts.failed ?? 0),
          };
        }
      }

      setSnapshot((prev) => ({
        ...next,
        // Preserve already-fetched Claude Code MCP status while Tier 2 refreshes
        claudeCodeMcp: prev.claudeCodeMcp,
      }));
      setLastUpdated(Date.now());
    } finally {
      setLoading(false);
    }

    // Tier 2: Background fetch for Claude Code MCP status (may run `claude mcp get`).
    apiFetch<unknown>('/claude-code/mcp')
      .then((raw) => {
        const data = unwrap<LandingIdeMcpStatus>(raw);
        if (data && typeof data.installed === 'boolean') {
          setSnapshot((prev) => ({ ...prev, claudeCodeMcp: data }));
        }
      })
      .catch(() => {
        /* non-blocking optional check */
      });
  }, [apiFetch]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const handleCopyUrl = useCallback(async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      setTimeout(() => {
        setCopiedUrl((cur) => (cur === url ? null : cur));
      }, 1800);
    } catch {
      /* ignore clipboard denial */
    }
  }, []);

  const readyComponents = snapshot.components.filter((c) => c.state === 'ready').length;
  const activeProfileObj = snapshot.profileStatus?.profiles.find(
    (p) => p.name === snapshot.profileStatus?.active,
  );

  const coreHealthy = snapshot.health?.status === 'healthy';
  const nodeLabel = selectedMachine?.hostname || (proxy.machineId ? proxy.machineId.slice(0, 12) : 'Local Node');

  const QuickLink = ({ href, className, children }: { href: string; className: string; children: React.ReactNode }) => {
    const resolved = buildNavHref(href, proxy.basePath);
    if (proxy.basePath) {
      return (
        <a href={resolved} className={className}>
          {children}
        </a>
      );
    }
    return (
      <Link href={resolved} className={className}>
        {children}
      </Link>
    );
  };

  return (
    <div className="landing-page scrollbar-thin">
      <div className="landing-container">
        {/* Hero Header */}
        <header className="landing-hero">
          <div className="landing-hero-left">
            <div className="landing-hero-brand">
              <img
                src={`${proxy.basePath || ''}/langmart-assist-icon.svg`}
                alt="lm-assist"
                width={38}
                height={38}
                style={{ borderRadius: 10, flexShrink: 0 }}
              />
              <div>
                <h1 className="landing-hero-title">
                  lm-assist <span className="landing-hero-accent">Control Plane</span>
                </h1>
                <p className="landing-hero-sub">
                  Cross-host AI engineering hub connecting Google Gemini, Antigravity, Colab, optional Claude workflows, and external connectors through one minimal kernel.
                </p>
              </div>
            </div>
          </div>

          <div className="landing-hero-actions">
            <QuickLink href="/gemini" className="btn btn-sm btn-primary">
              Open Gemini <ArrowRight size={13} />
            </QuickLink>
            <QuickLink href="/gemini-tasks" className="btn btn-sm btn-ghost">
              <ListChecks size={13} /> Gemini Tasks
            </QuickLink>
            <QuickLink href="/components" className="btn btn-sm btn-ghost">
              <Cpu size={13} /> Components
            </QuickLink>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => void loadSnapshot()}
              disabled={loading}
              title={lastUpdated ? `Last updated ${new Date(lastUpdated).toLocaleTimeString()}` : 'Refresh status'}
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : undefined} /> Refresh
            </button>
          </div>
        </header>

        {/* Live KPI Strip */}
        <div className="landing-kpi-strip">
          <div className="landing-kpi-card">
            <div className="landing-kpi-label">Core Kernel</div>
            <div className="landing-kpi-value">
              <span
                className={`landing-state-dot tone-${snapshot.health ? (coreHealthy ? 'green' : 'amber') : 'grey'}`}
              />
              <span>{snapshot.health ? (coreHealthy ? 'Healthy' : snapshot.health.status || 'Unknown') : loading ? 'Checking…' : 'Offline'}</span>
            </div>
            <div className="landing-kpi-meta">
              {snapshot.health?.version ? `v${snapshot.health.version}` : 'lm-kernel'}
              {snapshot.health?.uptime ? ` · up ${formatUptime(snapshot.health.uptime)}` : ''}
            </div>
          </div>

          <div className="landing-kpi-card">
            <div className="landing-kpi-label">Hub Relay</div>
            <div className="landing-kpi-value">
              {hubConnected ? (
                <Globe size={14} style={{ color: 'var(--color-status-green)' }} />
              ) : (
                <WifiOff size={14} style={{ color: 'var(--color-text-tertiary)' }} />
              )}
              <span>{hubConnected ? 'Connected' : 'Local-Only'}</span>
            </div>
            <div className="landing-kpi-meta">{hubConnected ? hubDomain : 'Outbound WS optional'}</div>
          </div>

          <div className="landing-kpi-card">
            <div className="landing-kpi-label">Fleet Nodes</div>
            <div className="landing-kpi-value">
              <Server size={14} style={{ color: 'var(--color-accent)' }} />
              <span>
                {machines.length > 0 ? `${onlineMachines.length} / ${machines.length}` : '1 / 1'}
              </span>
            </div>
            <div className="landing-kpi-meta">{nodeLabel}</div>
          </div>

          <div className="landing-kpi-card">
            <div className="landing-kpi-label">Components</div>
            <div className="landing-kpi-value">
              <Cpu size={14} style={{ color: 'var(--color-status-cyan)' }} />
              <span>
                {snapshot.componentsAvailable
                  ? `${readyComponents} / ${snapshot.components.length}`
                  : '—'}
              </span>
            </div>
            <div className="landing-kpi-meta">
              {snapshot.componentsAvailable ? 'Ready / registered' : 'Kernel manager unavailable'}
            </div>
          </div>

          <div className="landing-kpi-card">
            <div className="landing-kpi-label">MCP Default Profile</div>
            <div className="landing-kpi-value">
              <PlugZap size={14} style={{ color: 'var(--color-status-blue)' }} />
              <span className="font-mono">{snapshot.profileStatus?.active || '—'}</span>
            </div>
            <div className="landing-kpi-meta">
              {activeProfileObj
                ? `${activeProfileObj.tools} tools advertised`
                : snapshot.totalMcpTools !== null
                  ? `${snapshot.totalMcpTools} total tools`
                  : 'Profile info unavailable'}
            </div>
          </div>

          <QuickLink href="/gemini-tasks" className="landing-kpi-card" style={{ textDecoration: 'none' }}>
            <div className="landing-kpi-label">Gemini Tasks</div>
            <div className="landing-kpi-value">
              <ListChecks size={14} style={{ color: 'var(--color-status-blue)' }} />
              <span>
                {snapshot.geminiTasks
                  ? snapshot.geminiTasks.total === 0
                    ? '0 tasks'
                    : `${snapshot.geminiTasks.running + snapshot.geminiTasks.waiting} active · ${snapshot.geminiTasks.ready} ready`
                  : loading
                    ? 'Checking…'
                    : '—'}
              </span>
            </div>
            <div className="landing-kpi-meta">
              {snapshot.geminiTasks && snapshot.geminiTasks.total > 0
                ? `${snapshot.geminiTasks.blocked} blocked · ${snapshot.geminiTasks.completed} done`
                : 'Cross-Gemini task queue'}
            </div>
          </QuickLink>
        </div>

        {/* Architecture Flow Diagram */}
        <LandingArchitectureFlow
          snapshot={snapshot}
          hubConnected={hubConnected}
          hubUrl={hubUrl}
          hubDomain={hubDomain}
          localGatewayId={localGatewayId}
          basePath={proxy.basePath}
          copiedUrl={copiedUrl}
          onCopyUrl={(url) => void handleCopyUrl(url)}
        />

        {/* Grouped Feature Cards */}
        <LandingFeatureGroups
          snapshot={snapshot}
          isWindows={isWindows}
          isExperiment={isExperiment}
          onlineMachinesCount={onlineMachines.length}
          totalMachinesCount={machines.length}
          basePath={proxy.basePath}
        />
      </div>
    </div>
  );
}
