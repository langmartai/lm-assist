'use client';

import { useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { NAV_ICON_MAP } from '@/components/layout/Sidebar';
import {
  buildNavHref,
  componentStateTone,
  getVisibleNavGroups,
  OTHER_CONNECTORS,
  type NavGroupId,
  type NavGroupMeta,
} from '@/lib/nav-catalog';
import type { LandingSnapshot } from './types';

function CardLink({
  href,
  basePath,
  className,
  style,
  children,
}: {
  href: string;
  basePath: string;
  className?: string;
  style?: CSSProperties;
  children: React.ReactNode;
}) {
  const resolved = buildNavHref(href, basePath);
  if (basePath) {
    return (
      <a href={resolved} className={className} style={style}>
        {children}
      </a>
    );
  }
  return (
    <Link href={resolved} className={className} style={style}>
      {children}
    </Link>
  );
}

type GroupFilter = 'all' | NavGroupId;

const FILTER_TABS: Array<{ id: GroupFilter; label: string }> = [
  { id: 'all', label: 'All Groups' },
  { id: 'google', label: 'Google AI' },
  { id: 'core', label: 'Core & Kernel' },
  { id: 'claude', label: 'Claude (Optional)' },
  { id: 'ops', label: 'Platform & Ops' },
  { id: 'others', label: 'Others & Connectors' },
];

export interface LandingFeatureGroupsProps {
  snapshot: LandingSnapshot;
  isWindows: boolean;
  isExperiment: boolean;
  onlineMachinesCount: number;
  totalMachinesCount: number;
  basePath: string;
}

export function LandingFeatureGroups({
  snapshot,
  isWindows,
  isExperiment,
  onlineMachinesCount,
  totalMachinesCount,
  basePath,
}: LandingFeatureGroupsProps) {
  const [filter, setFilter] = useState<GroupFilter>('all');

  const groups = getVisibleNavGroups({ isWindows, isExperiment });
  const groupById = new Map<NavGroupId, NavGroupMeta>(groups.map((g) => [g.id, g]));

  const compStateOf = (componentId?: string): string | undefined => {
    if (!componentId || !snapshot.componentsAvailable) return undefined;
    return snapshot.components.find((c) => c.id === componentId)?.state;
  };

  const renderOrder: NavGroupId[] = ['google', 'core', 'claude', 'ops', 'others'];
  const visibleOrder = filter === 'all' ? renderOrder : renderOrder.filter((id) => id === filter);

  const googleGroup = groupById.get('google');
  const coreGroup = groupById.get('core');
  const claudeGroup = groupById.get('claude');
  const opsGroup = groupById.get('ops');
  const othersGroup = groupById.get('others');

  const renderBadge = (text: string, tone: 'green' | 'amber' | 'red' | 'blue' | 'grey') => (
    <span className={`landing-pill landing-pill-${tone}`}>
      <span className="landing-pill-dot" />
      {text}
    </span>
  );

  return (
    <section className="landing-section" aria-label="Feature Groups">
      <div className="landing-section-header">
        <div>
          <h2 className="landing-section-title">Feature Groups &amp; Surfaces</h2>
          <p className="landing-section-sub">
            Organized to match the left navigation: Google AI primary stack, Core &amp; Kernel infrastructure, optional Claude ecosystem, Platform &amp; Ops, and external connectors.
          </p>
        </div>
        <div className="landing-filter-tabs" role="tablist" aria-label="Filter feature groups">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              className={`landing-filter-tab ${filter === tab.id ? 'active' : ''}`}
              onClick={() => setFilter(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="landing-groups-stack">
        {visibleOrder.map((groupId) => {
          if (groupId === 'google' && googleGroup) {
            return (
              <div
                key="google"
                className="landing-group-card"
                style={
                  {
                    '--group-accent': googleGroup.accentVar,
                    '--group-accent-bg': googleGroup.accentBg,
                  } as CSSProperties
                }
              >
                <div className="landing-group-head">
                  <div className="landing-group-head-left">
                    <span className="landing-group-dot" style={{ background: googleGroup.accentVar }} />
                    <h3 className="landing-group-title">{googleGroup.label}</h3>
                    <span className="landing-group-pill-tag">Primary</span>
                  </div>
                  <span className="landing-group-desc">
                    {googleGroup.description}
                    {snapshot.geminiAccounts
                      ? ` · ${snapshot.geminiAccounts.total} shared Chrome CDP account${snapshot.geminiAccounts.total === 1 ? '' : 's'} (9225+)`
                      : ''}
                  </span>
                </div>

                <div className="landing-featured-grid">
                  {googleGroup.items.map((item) => {
                    const Icon = NAV_ICON_MAP[item.iconId];
                    const state = compStateOf(item.componentId);
                    const isGemini = item.href === '/gemini';
                    const isGeminiTasks = item.href === '/gemini-tasks';
                    const isAgy = item.href === '/antigravity';
                    const gt = snapshot.geminiTasks;
                    const gtActive = gt ? gt.running + gt.waiting : 0;
                    const gtHasQueue = gt ? gtActive + gt.ready + gt.blocked > 0 : false;
                    const mcpBadge = isGemini
                      ? snapshot.geminiCliMcp?.installed
                        ? 'CLI/App MCP Active'
                        : 'CLI/App MCP'
                      : isGeminiTasks
                        ? gtHasQueue && gt
                          ? `${gtActive} active · ${gt.ready} ready`
                          : 'Task Queue & DAG'
                        : isAgy
                          ? snapshot.antigravityMcp?.installed
                            ? 'IDE/agy MCP Active'
                            : 'IDE/agy MCP'
                          : 'GPU/TPU + SSH';
                    const mcpTone =
                      (isGemini && snapshot.geminiCliMcp?.installed) ||
                      (isAgy && snapshot.antigravityMcp?.installed) ||
                      (isGeminiTasks && gtActive > 0)
                        ? 'green'
                        : 'blue';

                    return (
                      <CardLink
                        key={item.href}
                        href={item.href}
                        basePath={basePath}
                        className="landing-featured-card"
                      >
                        <div className="landing-featured-top">
                          <div className="landing-tile-icon large">
                            <Icon size={20} strokeWidth={1.7} />
                          </div>
                          <div className="landing-featured-badges">
                            {renderBadge(mcpBadge, mcpTone)}
                            {state && renderBadge(state, componentStateTone(state))}
                          </div>
                        </div>
                        <div className="landing-featured-name">{item.label}</div>
                        <div className="landing-featured-desc">{item.shortDescription}</div>
                        <div className="landing-featured-meta">
                          <span className="font-mono">{item.href}</span>
                          <span className="landing-open-cta">
                            Open <ArrowRight size={12} />
                          </span>
                        </div>
                      </CardLink>
                    );
                  })}
                </div>
              </div>
            );
          }

          if (groupId === 'core' && coreGroup) {
            const coreItems = coreGroup.items.filter((i) => i.href !== '/');
            return (
              <div
                key="core"
                className="landing-group-card"
                style={
                  {
                    '--group-accent': coreGroup.accentVar,
                    '--group-accent-bg': coreGroup.accentBg,
                  } as CSSProperties
                }
              >
                <div className="landing-group-head">
                  <div className="landing-group-head-left">
                    <span className="landing-group-dot" style={{ background: coreGroup.accentVar }} />
                    <h3 className="landing-group-title">{coreGroup.label}</h3>
                    <span className="landing-group-pill-tag">Always-On</span>
                  </div>
                  <span className="landing-group-desc">{coreGroup.description}</span>
                </div>

                <div className="landing-tiles-grid">
                  {coreItems.map((item) => {
                    const Icon = NAV_ICON_MAP[item.iconId];
                    const metaPill =
                      item.href === '/machines' && totalMachinesCount > 0
                        ? `${onlineMachinesCount}/${totalMachinesCount} online`
                        : item.href === '/mcp-tools' && snapshot.totalMcpTools !== null
                          ? `${snapshot.totalMcpTools} tools`
                          : item.href === '/components' && snapshot.componentsAvailable
                            ? `${snapshot.components.length} modules`
                            : undefined;

                    return (
                      <CardLink key={item.href} href={item.href} basePath={basePath} className="landing-tile">
                        <div className="landing-tile-top">
                          <div className="landing-tile-icon">
                            <Icon size={16} strokeWidth={1.7} />
                          </div>
                          <div className="landing-tile-title-wrap">
                            <div className="landing-tile-title">{item.label}</div>
                            {metaPill && <span className="landing-mini-count">{metaPill}</span>}
                          </div>
                        </div>
                        <div className="landing-tile-desc">{item.shortDescription}</div>
                      </CardLink>
                    );
                  })}
                  <CardLink href="/settings" basePath={basePath} className="landing-tile">
                    <div className="landing-tile-top">
                      <div className="landing-tile-icon">
                        {(() => {
                          const Icon = NAV_ICON_MAP.settings;
                          return <Icon size={16} strokeWidth={1.7} />;
                        })()}
                      </div>
                      <div className="landing-tile-title-wrap">
                        <div className="landing-tile-title">Settings</div>
                      </div>
                    </div>
                    <div className="landing-tile-desc">Hub connection, IDE MCP activation &amp; preferences</div>
                  </CardLink>
                </div>
              </div>
            );
          }

          if (groupId === 'claude' && claudeGroup) {
            return (
              <div
                key="claude"
                className="landing-group-card"
                style={
                  {
                    '--group-accent': claudeGroup.accentVar,
                    '--group-accent-bg': claudeGroup.accentBg,
                  } as CSSProperties
                }
              >
                <div className="landing-group-head">
                  <div className="landing-group-head-left">
                    <span className="landing-group-dot" style={{ background: claudeGroup.accentVar }} />
                    <h3 className="landing-group-title">{claudeGroup.label} Ecosystem</h3>
                    <span className="landing-group-pill-tag">{claudeGroup.badgeText || 'Optional'}</span>
                  </div>
                  <span className="landing-group-desc">
                    {claudeGroup.description} Omitted from the focused <code>/mcp/gemini</code> profile.
                  </span>
                </div>

                <div className="landing-tiles-grid">
                  {claudeGroup.items.map((item) => {
                    const Icon = NAV_ICON_MAP[item.iconId];
                    const state = compStateOf(item.componentId);
                    return (
                      <CardLink key={item.href} href={item.href} basePath={basePath} className="landing-tile">
                        <div className="landing-tile-top">
                          <div className="landing-tile-icon">
                            <Icon size={16} strokeWidth={1.7} />
                          </div>
                          <div className="landing-tile-title-wrap">
                            <div className="landing-tile-title">{item.label}</div>
                            {state && (
                              <span className={`landing-state-dot tone-${componentStateTone(state)}`} title={`Component ${item.componentId}: ${state}`} />
                            )}
                          </div>
                        </div>
                        <div className="landing-tile-desc">{item.shortDescription}</div>
                      </CardLink>
                    );
                  })}
                </div>
              </div>
            );
          }

          if (groupId === 'ops' && opsGroup) {
            return (
              <div
                key="ops"
                className="landing-group-card"
                style={
                  {
                    '--group-accent': opsGroup.accentVar,
                    '--group-accent-bg': opsGroup.accentBg,
                  } as CSSProperties
                }
              >
                <div className="landing-group-head">
                  <div className="landing-group-head-left">
                    <span className="landing-group-dot" style={{ background: opsGroup.accentVar }} />
                    <h3 className="landing-group-title">{opsGroup.label}</h3>
                  </div>
                  <span className="landing-group-desc">{opsGroup.description}</span>
                </div>

                <div className="landing-tiles-grid">
                  {opsGroup.items.map((item) => {
                    const Icon = NAV_ICON_MAP[item.iconId];
                    const state = compStateOf(item.componentId);
                    return (
                      <CardLink key={item.href} href={item.href} basePath={basePath} className="landing-tile">
                        <div className="landing-tile-top">
                          <div className="landing-tile-icon">
                            <Icon size={16} strokeWidth={1.7} />
                          </div>
                          <div className="landing-tile-title-wrap">
                            <div className="landing-tile-title">{item.label}</div>
                            {state && (
                              <span className={`landing-state-dot tone-${componentStateTone(state)}`} title={`Component ${item.componentId}: ${state}`} />
                            )}
                          </div>
                        </div>
                        <div className="landing-tile-desc">{item.shortDescription}</div>
                      </CardLink>
                    );
                  })}
                </div>
              </div>
            );
          }

          if (groupId === 'others' && othersGroup) {
            return (
              <div
                key="others"
                className="landing-group-card"
                style={
                  {
                    '--group-accent': othersGroup.accentVar,
                    '--group-accent-bg': othersGroup.accentBg,
                  } as CSSProperties
                }
              >
                <div className="landing-group-head">
                  <div className="landing-group-head-left">
                    <span className="landing-group-dot" style={{ background: othersGroup.accentVar }} />
                    <h3 className="landing-group-title">Others &amp; Connectors</h3>
                  </div>
                  <span className="landing-group-desc">{othersGroup.description}</span>
                </div>

                <div className="landing-tiles-grid">
                  {OTHER_CONNECTORS.map((conn) => {
                    const Icon = NAV_ICON_MAP[conn.iconId];
                    const state = compStateOf(conn.componentId);
                    const toolCount = snapshot.categoryCounts[conn.mcpCategory];
                    const gmailInfo =
                      conn.id === 'gmail' && snapshot.gmailAccounts
                        ? `${snapshot.gmailAccounts.enabled}/${snapshot.gmailAccounts.total} active`
                        : undefined;

                    return (
                      <CardLink key={conn.id} href={conn.href} basePath={basePath} className="landing-tile">
                        <div className="landing-tile-top">
                          <div className="landing-tile-icon">
                            <Icon size={16} strokeWidth={1.7} />
                          </div>
                          <div className="landing-tile-title-wrap">
                            <div className="landing-tile-title">{conn.label}</div>
                            {conn.defaultOff && !gmailInfo && (
                              <span className="landing-mini-tag">default off</span>
                            )}
                            {gmailInfo && <span className="landing-mini-count">{gmailInfo}</span>}
                            {!gmailInfo && typeof toolCount === 'number' && toolCount > 0 && (
                              <span className="landing-mini-count">{toolCount} tools</span>
                            )}
                          </div>
                        </div>
                        <div className="landing-tile-desc">{conn.description}</div>
                        <div className="landing-tile-foot">
                          <span className="landing-surface-tag">{conn.surface}</span>
                          {state && renderBadge(state, componentStateTone(state))}
                        </div>
                      </CardLink>
                    );
                  })}
                </div>
              </div>
            );
          }

          return null;
        })}
      </div>
    </section>
  );
}
