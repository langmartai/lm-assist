'use client';

import Link from 'next/link';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  Cpu,
  Globe,
  Layers,
  ListChecks,
  PlugZap,
  Shield,
  Terminal,
  WifiOff,
} from 'lucide-react';
import {
  AntigravityIcon,
  ClaudeIcon,
  GeminiIcon,
} from '@/components/layout/NavIcons';
import {
  buildMcpHubUrl,
  buildNavHref,
  componentStateTone,
} from '@/lib/nav-catalog';
import type { LandingComponentView, LandingSnapshot } from './types';

function FlowLink({
  href,
  basePath,
  className,
  children,
}: {
  href: string;
  basePath: string;
  className?: string;
  children: React.ReactNode;
}) {
  const resolved = buildNavHref(href, basePath);
  if (basePath) {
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
}

function StatusPill({
  label,
  tone,
}: {
  label: string;
  tone: 'green' | 'amber' | 'red' | 'blue' | 'grey';
}) {
  return (
    <span className={`landing-pill landing-pill-${tone}`}>
      <span className="landing-pill-dot" />
      {label}
    </span>
  );
}

export interface LandingArchitectureFlowProps {
  snapshot: LandingSnapshot;
  hubConnected: boolean;
  hubUrl: string | null;
  hubDomain: string;
  localGatewayId: string | null;
  basePath: string;
  copiedUrl?: string | null;
  onCopyUrl?: (url: string) => void;
}

const FEATURED_KERNEL_IDS = ['lm-kernel', 'workspace-ops', 'elevated'];
const FEATURED_OPTIONAL_IDS = [
  'antigravity',
  'browser-bridges',
  'sessions-claude',
  'data-knowledge',
  'scheduler-mission',
  'terminal',
  'desktop-gui',
  'infra-virt',
  'integrations',
];

function findComponent(list: LandingComponentView[], id: string): LandingComponentView | undefined {
  return list.find((c) => c.id === id);
}

export function LandingArchitectureFlow({
  snapshot,
  hubConnected,
  hubUrl,
  hubDomain,
  localGatewayId,
  basePath,
  copiedUrl = null,
  onCopyUrl,
}: LandingArchitectureFlowProps) {
  const profiles = snapshot.profileStatus?.profiles ?? [];
  const activeProfile = snapshot.profileStatus?.active ?? null;

  const findProfileCount = (name: string): number | null => {
    const hit = profiles.find((p) => p.name === name);
    return hit ? hit.tools : null;
  };

  const profileRows = [
    { name: 'gemini', label: 'Primary · Gemini & Antigravity (non-Claude)', recommended: true },
    { name: 'basic', label: 'Compact · Core + Claude Sessions & Memory', recommended: false },
    { name: 'admin', label: 'Full · Google AI + Claude + Plugins', recommended: false },
  ];

  const requiredComponents = snapshot.components.filter((c) => c.required);
  const optionalComponents = snapshot.components.filter((c) => !c.required);

  const kernelList =
    requiredComponents.length > 0
      ? requiredComponents
      : FEATURED_KERNEL_IDS.map((id) => ({
          id,
          title: id,
          required: true,
          enabled: true,
          state: 'ready' as const,
        }));

  const optionalSummary = optionalComponents.reduce(
    (acc, c) => {
      if (c.state === 'ready') acc.ready++;
      else if (c.state === 'unhealthy') acc.unhealthy++;
      else if (!c.enabled || c.state === 'disabled') acc.disabled++;
      else acc.onDemand++;
      return acc;
    },
    { ready: 0, onDemand: 0, disabled: 0, unhealthy: 0 },
  );

  const optionalDisplay =
    optionalComponents.length > 0
      ? optionalComponents
          .filter((c) => c.kind !== 'web-ui')
          .slice(0, 9)
      : FEATURED_OPTIONAL_IDS.map((id) => ({
          id,
          title: id,
          required: false,
          enabled: true,
          state: 'stopped' as const,
        }));

  const cleanHubHost = hubUrl ? hubUrl.replace(/^wss?:\/\//, '') : hubDomain;

  return (
    <section className="landing-section" aria-label="MCP to Hub and Core Architecture Flow">
      <div className="landing-section-header">
        <div>
          <h2 className="landing-section-title">
            <PlugZap size={16} style={{ color: 'var(--color-accent)' }} />
            How MCP Connects to Hub, Core Kernel &amp; Optional Components
          </h2>
          <p className="landing-section-sub">
            One outbound WebSocket relay with zero inbound ports. AI clients connect via profile-scoped MCP URLs or local stdio; optional modules load and hot-swap independently of the kernel.
          </p>
        </div>
        <div className="landing-header-links">
          <FlowLink href="/mcp-tools" basePath={basePath} className="landing-inline-link">
            Manage MCP &amp; Hub <ArrowRight size={12} />
          </FlowLink>
          <FlowLink href="/components" basePath={basePath} className="landing-inline-link">
            Components <ArrowRight size={12} />
          </FlowLink>
        </div>
      </div>

      <div className="landing-flow-grid">
        {/* Stage 1: AI Clients & Surfaces */}
        <div className="landing-flow-stage">
          <div className="landing-flow-stage-head">
            <span className="landing-flow-step">1</span>
            <span className="landing-flow-stage-title">AI Clients &amp; Surfaces</span>
          </div>
          <div className="landing-flow-stage-body">
            <FlowLink href="/gemini" basePath={basePath} className="landing-flow-item">
              <div className="landing-flow-item-icon" style={{ color: 'var(--color-status-blue)', background: 'rgba(96, 165, 250, 0.12)' }}>
                <GeminiIcon size={15} />
              </div>
              <div className="landing-flow-item-text">
                <div className="landing-flow-item-title">Gemini Chat</div>
                <div className="landing-flow-item-meta">Chat &amp; Tasks · /mcp/gemini</div>
              </div>
              <StatusPill label="Hub URL" tone="blue" />
            </FlowLink>

            <FlowLink href="/gemini-tasks" basePath={basePath} className="landing-flow-item">
              <div className="landing-flow-item-icon" style={{ color: 'var(--color-status-blue)', background: 'rgba(96, 165, 250, 0.12)' }}>
                <ListChecks size={14} />
              </div>
              <div className="landing-flow-item-text">
                <div className="landing-flow-item-title">Gemini Tasks</div>
                <div className="landing-flow-item-meta">
                  {snapshot.geminiTasks
                    ? `${snapshot.geminiTasks.running + snapshot.geminiTasks.waiting} active · ${snapshot.geminiTasks.ready} ready · ${snapshot.geminiTasks.blocked} blocked`
                    : 'Execution queue & DAG · gemini_task_*'}
                </div>
              </div>
              <StatusPill
                label={
                  snapshot.geminiTasks && snapshot.geminiTasks.running + snapshot.geminiTasks.waiting > 0
                    ? 'Running'
                    : 'Task Queue'
                }
                tone={
                  snapshot.geminiTasks && snapshot.geminiTasks.running + snapshot.geminiTasks.waiting > 0
                    ? 'green'
                    : 'blue'
                }
              />
            </FlowLink>

            <FlowLink href="/antigravity" basePath={basePath} className="landing-flow-item">
              <div className="landing-flow-item-icon" style={{ color: 'var(--color-status-blue)', background: 'rgba(96, 165, 250, 0.12)' }}>
                <AntigravityIcon size={15} />
              </div>
              <div className="landing-flow-item-text">
                <div className="landing-flow-item-title">Antigravity</div>
                <div className="landing-flow-item-meta">
                  {snapshot.antigravityMcp?.installed
                    ? `Active${snapshot.antigravityMcp.mode ? ` · ${snapshot.antigravityMcp.mode}` : ''}`
                    : 'Not configured'}
                </div>
              </div>
              <StatusPill
                label={snapshot.antigravityMcp?.installed ? 'Active' : snapshot.antigravityMcp ? 'Off' : 'Local'}
                tone={snapshot.antigravityMcp?.installed ? 'green' : 'grey'}
              />
            </FlowLink>

            <FlowLink href="/gemini" basePath={basePath} className="landing-flow-item">
              <div className="landing-flow-item-icon" style={{ color: 'var(--color-status-blue)', background: 'rgba(96, 165, 250, 0.12)' }}>
                <Terminal size={14} />
              </div>
              <div className="landing-flow-item-text">
                <div className="landing-flow-item-title">Gemini CLI &amp; App</div>
                <div className="landing-flow-item-meta">
                  {snapshot.geminiCliMcp?.installed
                    ? `Active${snapshot.geminiCliMcp.mode ? ` · ${snapshot.geminiCliMcp.mode}` : ''}`
                    : 'Not configured'}
                </div>
              </div>
              <StatusPill
                label={snapshot.geminiCliMcp?.installed ? 'Active' : snapshot.geminiCliMcp ? 'Off' : 'Local'}
                tone={snapshot.geminiCliMcp?.installed ? 'green' : 'grey'}
              />
            </FlowLink>

            <FlowLink href="/settings" basePath={basePath} className="landing-flow-item">
              <div className="landing-flow-item-icon" style={{ color: 'var(--color-status-orange)', background: 'rgba(251, 146, 60, 0.12)' }}>
                <ClaudeIcon size={15} />
              </div>
              <div className="landing-flow-item-text">
                <div className="landing-flow-item-title">Claude Code</div>
                <div className="landing-flow-item-meta">claude.ai · basic / admin</div>
              </div>
              <StatusPill
                label={
                  snapshot.claudeCodeMcp === null
                    ? 'Optional'
                    : snapshot.claudeCodeMcp.installed
                      ? 'Active'
                      : 'Off'
                }
                tone={snapshot.claudeCodeMcp?.installed ? 'green' : 'grey'}
              />
            </FlowLink>
          </div>
        </div>

        <div className="landing-flow-arrow" aria-hidden="true">
          <ArrowRight size={16} />
        </div>

        {/* Stage 2: Hub Relay & MCP Profiles */}
        <div className="landing-flow-stage landing-flow-stage-accent">
          <div className="landing-flow-stage-head">
            <span className="landing-flow-step">2</span>
            <span className="landing-flow-stage-title">Hub Relay &amp; MCP Profiles</span>
          </div>
          <div className="landing-flow-stage-body">
            <div className="landing-hub-card">
              <div className="landing-hub-status-row">
                {hubConnected ? (
                  <CheckCircle2 size={14} style={{ color: 'var(--color-status-green)', flexShrink: 0 }} />
                ) : (
                  <WifiOff size={14} style={{ color: 'var(--color-text-tertiary)', flexShrink: 0 }} />
                )}
                <span className="landing-hub-title">
                  {hubConnected ? 'Hub Connected' : 'Local-Only Mode'}
                </span>
                <StatusPill
                  label={hubConnected ? 'Online' : 'Offline'}
                  tone={hubConnected ? 'green' : 'grey'}
                />
              </div>
              <div className="landing-hub-meta">
                {hubConnected ? (
                  <>
                    <span>Relay: <code>{cleanHubHost}</code></span>
                    {localGatewayId && <span>Node ID: <code>{localGatewayId.slice(0, 12)}</code></span>}
                  </>
                ) : (
                  <span>
                    Single outbound <code>wss://</code> relay · zero inbound ports. Connect in{' '}
                    <FlowLink href="/settings" basePath={basePath} className="landing-text-link">
                      Settings
                    </FlowLink>{' '}
                    or use local stdio.
                  </span>
                )}
              </div>
            </div>

            <div className="landing-profile-list">
              {profileRows.map((row) => {
                const url = buildMcpHubUrl(hubDomain, row.name);
                const count = findProfileCount(row.name);
                const isDefault = activeProfile === row.name;
                const isCopied = copiedUrl === url;
                return (
                  <div
                    key={row.name}
                    className={`landing-profile-row ${row.recommended ? 'recommended' : ''}`}
                  >
                    <div className="landing-profile-top">
                      <span className="landing-profile-name">/mcp/{row.name}</span>
                      <div className="landing-profile-badges">
                        {isDefault && <span className="landing-mini-tag">default</span>}
                        {count !== null && (
                          <span className="landing-mini-count">{count} tools</span>
                        )}
                      </div>
                    </div>
                    <div className="landing-profile-sub">{row.label}</div>
                    <div className="landing-profile-url-row">
                      <code className="landing-profile-url">{url}</code>
                      <button
                        type="button"
                        className="landing-copy-btn"
                        onClick={() => onCopyUrl?.(url)}
                        title={`Copy ${url}`}
                        aria-label={`Copy ${row.name} MCP URL`}
                      >
                        {isCopied ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="landing-flow-arrow" aria-hidden="true">
          <ArrowRight size={16} />
        </div>

        {/* Stage 3: Minimal Core Kernel */}
        <div className="landing-flow-stage">
          <div className="landing-flow-stage-head">
            <span className="landing-flow-step">3</span>
            <span className="landing-flow-stage-title">Minimal Core Kernel</span>
          </div>
          <div className="landing-flow-stage-body">
            <div className="landing-stage-note">
              <Shield size={12} style={{ color: 'var(--color-accent)', flexShrink: 0 }} />
              <span>Always-on, zero heavy native addons. Keeps Hub &amp; MCP alive during component updates.</span>
            </div>

            {kernelList.map((comp) => (
              <FlowLink key={comp.id} href="/components" basePath={basePath} className="landing-flow-item compact">
                <div className="landing-flow-item-icon" style={{ color: 'var(--color-accent)', background: 'var(--color-accent-glow)' }}>
                  <Cpu size={14} />
                </div>
                <div className="landing-flow-item-text">
                  <div className="landing-flow-item-title font-mono">{comp.id}</div>
                  <div className="landing-flow-item-meta">
                    {comp.id === 'lm-kernel'
                      ? 'Hub WS · Fabric · Ingress · MCP'
                      : comp.id === 'workspace-ops'
                        ? 'fs · git · shell_exec · http_probe'
                        : comp.id === 'elevated'
                          ? 'Resident Windows privileged bridge'
                          : comp.title}
                  </div>
                </div>
                <StatusPill label={comp.state} tone={componentStateTone(comp.state)} />
              </FlowLink>
            ))}

            <div className="landing-flow-footer-note">
              <Globe size={12} />
              <span>Transport: local stdio · HTTP :3100 · Web :3848</span>
            </div>
          </div>
        </div>

        <div className="landing-flow-arrow" aria-hidden="true">
          <ArrowRight size={16} />
        </div>

        {/* Stage 4: Optional Components */}
        <div className="landing-flow-stage">
          <div className="landing-flow-stage-head">
            <span className="landing-flow-step">4</span>
            <span className="landing-flow-stage-title">Optional Components</span>
          </div>
          <div className="landing-flow-stage-body">
            <div className="landing-stage-note">
              <Layers size={12} style={{ color: 'var(--color-status-cyan)', flexShrink: 0 }} />
              <span>Isolated workers loaded on demand, restarted, or rebuilt without dropping MCP.</span>
            </div>

            {snapshot.componentsAvailable && optionalComponents.length > 0 && (
              <div className="landing-comp-summary">
                <span className="landing-comp-stat green">{optionalSummary.ready} ready</span>
                <span className="landing-comp-stat blue">{optionalSummary.onDemand} on-demand</span>
                <span className="landing-comp-stat grey">{optionalSummary.disabled} disabled</span>
                {optionalSummary.unhealthy > 0 && (
                  <span className="landing-comp-stat red">{optionalSummary.unhealthy} unhealthy</span>
                )}
              </div>
            )}

            <div className="landing-comp-grid">
              {optionalDisplay.map((comp) => {
                const live = findComponent(snapshot.components, comp.id);
                const state = live?.state ?? comp.state;
                const tone = componentStateTone(state);
                return (
                  <FlowLink
                    key={comp.id}
                    href="/components"
                    basePath={basePath}
                    className={`landing-comp-chip tone-${tone}`}
                  >
                    <Circle size={6} fill="currentColor" stroke="none" />
                    <span className="font-mono">{comp.id}</span>
                  </FlowLink>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
