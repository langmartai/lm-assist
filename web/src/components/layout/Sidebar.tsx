'use client';

import { useCallback, useEffect, useMemo, useState, type ComponentType, type CSSProperties, type MouseEvent } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import {
  Home,
  Cpu,
  PlugZap,
  Server,
  Boxes,
  LayoutDashboard,
  Code2,
  Users,
  Target,
  GitFork,
  Workflow,
  Bot,
  FolderGit2,
  CheckSquare,
  Search,
  Brain,
  BookOpen,
  BookText,
  Wand2,
  ListTodo,
  ListChecks,
  Database,
  CalendarClock,
  SquareTerminal,
  Activity,
  ScrollText,
  HardDrive,
  Mail,
  GitBranch,
  Monitor,
  Container,
  Settings,
  PanelLeftOpen,
  PanelLeftClose,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { useExperiment } from '@/hooks/useExperiment';
import { usePlatform } from '@/hooks/usePlatform';
import { detectProxyInfo } from '@/lib/api-client';
import {
  buildNavHref,
  getVisibleNavGroups,
  isNavHrefActive,
  type NavGroupId,
  type NavIconId,
} from '@/lib/nav-catalog';
import {
  AntigravityIcon,
  ClaudeIcon,
  ColabIcon,
  GeminiIcon,
  LinkedInIcon,
  WhatsAppIcon,
  type NavIconProps,
} from './NavIcons';

const COLLAPSED_GROUPS_KEY = 'lm-assist:sidebar-groups-v1';

export const NAV_ICON_MAP: Record<NavIconId, ComponentType<NavIconProps>> = {
  home: Home,
  cpu: Cpu,
  'plug-zap': PlugZap,
  server: Server,
  boxes: Boxes,
  gemini: GeminiIcon,
  'list-checks': ListChecks,
  antigravity: AntigravityIcon,
  colab: ColabIcon,
  claude: ClaudeIcon,
  'layout-dashboard': LayoutDashboard,
  code2: Code2,
  users: Users,
  target: Target,
  'git-fork': GitFork,
  workflow: Workflow,
  bot: Bot,
  'folder-git2': FolderGit2,
  'check-square': CheckSquare,
  search: Search,
  brain: Brain,
  'book-open': BookOpen,
  'book-text': BookText,
  wand2: Wand2,
  'list-todo': ListTodo,
  database: Database,
  'calendar-clock': CalendarClock,
  'square-terminal': SquareTerminal,
  activity: Activity,
  'scroll-text': ScrollText,
  'hard-drive': HardDrive,
  mail: Mail,
  whatsapp: WhatsAppIcon,
  linkedin: LinkedInIcon,
  'git-branch': GitBranch,
  monitor: Monitor,
  container: Container,
  settings: Settings,
};

/** In proxy mode, use <a> for full-page navigation (client-side nav is unreliable through the proxy shim). */
function NavAnchor({
  href,
  basePath,
  className,
  style,
  title,
  ariaLabel,
  onMouseEnter,
  onMouseLeave,
  children,
}: {
  href: string;
  basePath: string;
  className?: string;
  style?: CSSProperties;
  title?: string;
  ariaLabel?: string;
  onMouseEnter?: (e: MouseEvent<HTMLElement>) => void;
  onMouseLeave?: () => void;
  children: React.ReactNode;
}) {
  const resolved = buildNavHref(href, basePath);
  if (basePath) {
    return (
      <a
        href={resolved}
        className={className}
        style={style}
        title={title}
        aria-label={ariaLabel || title}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
      >
        {children}
      </a>
    );
  }
  return (
    <Link
      href={resolved}
      className={className}
      style={style}
      title={title}
      aria-label={ariaLabel || title}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {children}
    </Link>
  );
}

interface TooltipState {
  label: string;
  description: string;
  groupLabel?: string;
  accentVar?: string;
  accentBg?: string;
  top: number;
  left: number;
}

export interface SidebarContentProps {
  effectivePath: string;
  basePath: string;
  isWindows: boolean;
  isExperiment: boolean;
  expanded?: boolean;
  onToggleExpanded?: () => void;
  collapsedGroups?: Partial<Record<NavGroupId, boolean>>;
  onToggleGroup?: (groupId: NavGroupId) => void;
}

/**
 * Pure presentational sidebar content — safe to render in Node SSR tests
 * without Next.js router or React context mocks.
 */
export function SidebarContent({
  effectivePath,
  basePath,
  isWindows,
  isExperiment,
  expanded = false,
  onToggleExpanded,
  collapsedGroups = {},
  onToggleGroup,
}: SidebarContentProps) {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const groups = useMemo(
    () => getVisibleNavGroups({ isWindows, isExperiment }),
    [isWindows, isExperiment],
  );

  const showTooltip = useCallback(
    (
      e: MouseEvent<HTMLElement>,
      info: {
        label: string;
        description: string;
        groupLabel?: string;
        accentVar?: string;
        accentBg?: string;
      },
    ) => {
      if (expanded) return;
      const rect = e.currentTarget.getBoundingClientRect();
      setTooltip({
        ...info,
        top: Math.max(12, Math.min(rect.top + rect.height / 2, window.innerHeight - 44)),
        left: rect.right + 10,
      });
    },
    [expanded],
  );

  const hideTooltip = useCallback(() => {
    setTooltip(null);
  }, []);

  const settingsActive = isNavHrefActive('/settings', effectivePath);
  const homeActive = isNavHrefActive('/', effectivePath);
  const logoSrc = `${basePath || ''}/langmart-assist-icon.svg`;

  return (
    <nav
      className={`sidebar ${expanded ? 'sidebar-expanded' : ''}`}
      aria-label="Primary navigation"
    >
      {/* Pinned Top Brand Logo → Overview (/) */}
      <NavAnchor
        href="/"
        basePath={basePath}
        className={`sidebar-brand ${expanded ? 'expanded' : ''} ${homeActive ? 'is-home' : ''}`}
        title="lm-assist — Overview"
        ariaLabel="lm-assist Overview"
        onMouseEnter={(e) =>
          showTooltip(e, {
            label: 'lm-assist Overview',
            description: 'Architecture, Hub MCP flow & feature groups',
            groupLabel: 'Core & Kernel',
            accentVar: 'var(--color-accent)',
            accentBg: 'rgba(232, 190, 100, 0.14)',
          })
        }
        onMouseLeave={hideTooltip}
      >
        <img
          src={logoSrc}
          alt="lm-assist"
          width={30}
          height={30}
          style={{ borderRadius: 8, flexShrink: 0 }}
        />
        {expanded && (
          <div className="sidebar-brand-text">
            <span className="sidebar-brand-title">lm-assist</span>
            <span className="sidebar-brand-sub">Control Plane</span>
          </div>
        )}
      </NavAnchor>

      {/* Scrollable Grouped Navigation */}
      <div className="sidebar-scroll" onScroll={hideTooltip}>
        {groups.map((group, groupIndex) => {
          const isGroupCollapsed = expanded && Boolean(collapsedGroups[group.id]);
          const groupStyle = {
            '--group-accent': group.accentVar,
            '--group-accent-bg': group.accentBg,
          } as CSSProperties;

          return (
            <div
              key={group.id}
              className={`sidebar-group ${groupIndex > 0 ? 'has-divider' : ''}`}
              style={groupStyle}
              data-group={group.id}
            >
              {expanded ? (
                <button
                  type="button"
                  className="sidebar-group-header"
                  onClick={() => onToggleGroup?.(group.id)}
                  aria-expanded={!isGroupCollapsed}
                >
                  <span
                    className="sidebar-group-dot"
                    style={{ background: group.accentVar }}
                  />
                  <span className="sidebar-group-label">{group.label}</span>
                  {group.badgeText && (
                    <span className="sidebar-group-badge">{group.badgeText}</span>
                  )}
                  <span className="sidebar-group-count">{group.items.length}</span>
                  {isGroupCollapsed ? (
                    <ChevronRight size={12} className="sidebar-group-chevron" />
                  ) : (
                    <ChevronDown size={12} className="sidebar-group-chevron" />
                  )}
                </button>
              ) : (
                <div
                  className="sidebar-group-pill"
                  title={`${group.label}${group.badgeText ? ` (${group.badgeText})` : ''}`}
                >
                  <span
                    className="sidebar-group-dot"
                    style={{ background: group.accentVar }}
                  />
                  <span className="sidebar-group-short">{group.shortLabel}</span>
                </div>
              )}

              {!isGroupCollapsed && (
                <div className="sidebar-group-items">
                  {group.items.map((item) => {
                    const isActive = isNavHrefActive(item.href, effectivePath);
                    const Icon = NAV_ICON_MAP[item.iconId] || Home;
                    const itemTitle = `${item.label} — ${item.shortDescription}`;

                    return (
                      <NavAnchor
                        key={item.href}
                        href={item.href}
                        basePath={basePath}
                        className={`sidebar-item ${expanded ? 'sidebar-item-expanded' : ''} ${isActive ? 'active' : ''}`}
                        title={itemTitle}
                        ariaLabel={item.label}
                        onMouseEnter={(e) =>
                          showTooltip(e, {
                            label: item.label,
                            description: item.shortDescription,
                            groupLabel: group.badgeText ? `${group.label} · ${group.badgeText}` : group.label,
                            accentVar: group.accentVar,
                            accentBg: group.accentBg,
                          })
                        }
                        onMouseLeave={hideTooltip}
                      >
                        <Icon
                          size={18}
                          strokeWidth={isActive ? 2 : 1.6}
                          style={{ flexShrink: 0 }}
                        />
                        {expanded && (
                          <span className="sidebar-item-label">{item.label}</span>
                        )}
                      </NavAnchor>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Pinned Footer: Settings + Desktop Expand Toggle */}
      <div className="sidebar-separator" />
      <div
        className={`sidebar-footer-actions ${expanded ? 'expanded' : ''}`}
        style={
          {
            '--group-accent': 'var(--color-accent)',
            '--group-accent-bg': 'var(--color-accent-glow)',
          } as CSSProperties
        }
      >
        <NavAnchor
          href="/settings"
          basePath={basePath}
          className={`sidebar-item ${expanded ? 'sidebar-item-expanded' : ''} ${settingsActive ? 'active' : ''}`}
          title="Settings — Hub connection, IDE MCP & preferences"
          ariaLabel="Settings"
          onMouseEnter={(e) =>
            showTooltip(e, {
              label: 'Settings',
              description: 'Hub connection, IDE MCP activation & preferences',
              groupLabel: 'System',
              accentVar: 'var(--color-accent)',
              accentBg: 'rgba(232, 190, 100, 0.14)',
            })
          }
          onMouseLeave={hideTooltip}
        >
          <Settings size={18} strokeWidth={settingsActive ? 2 : 1.6} style={{ flexShrink: 0 }} />
          {expanded && <span className="sidebar-item-label">Settings</span>}
        </NavAnchor>

        {onToggleExpanded && (
          <button
            type="button"
            className={`sidebar-item sidebar-expand-btn ${expanded ? 'sidebar-item-expanded' : ''}`}
            onClick={() => {
              hideTooltip();
              onToggleExpanded();
            }}
            title={expanded ? 'Collapse sidebar' : 'Expand sidebar labels'}
            aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
          >
            {expanded ? (
              <PanelLeftClose size={17} strokeWidth={1.6} style={{ flexShrink: 0 }} />
            ) : (
              <PanelLeftOpen size={17} strokeWidth={1.6} style={{ flexShrink: 0 }} />
            )}
            {expanded && <span className="sidebar-item-label">Collapse</span>}
          </button>
        )}
      </div>

      {/* Non-clipped fixed floating tooltip for compact rail */}
      {tooltip && !expanded && (
        <div
          className="sidebar-tooltip"
          style={{
            top: tooltip.top,
            left: tooltip.left,
          }}
          role="tooltip"
        >
          <div className="sidebar-tooltip-header">
            <span className="sidebar-tooltip-label">{tooltip.label}</span>
            {tooltip.groupLabel && (
              <span
                className="sidebar-tooltip-group"
                style={{
                  color: tooltip.accentVar || 'var(--color-text-secondary)',
                  background: tooltip.accentBg || 'var(--color-bg-hover)',
                }}
              >
                {tooltip.groupLabel}
              </span>
            )}
          </div>
          <div className="sidebar-tooltip-desc">{tooltip.description}</div>
        </div>
      )}
    </nav>
  );
}

export interface SidebarProps {
  expanded?: boolean;
  onToggleExpanded?: () => void;
}

export function Sidebar({ expanded = false, onToggleExpanded }: SidebarProps) {
  const pathname = usePathname();
  const { isExperiment } = useExperiment();
  const { isWindows } = usePlatform();
  const [collapsedGroups, setCollapsedGroups] = useState<Partial<Record<NavGroupId, boolean>>>({});

  useEffect(() => {
    try {
      const raw = localStorage.getItem(COLLAPSED_GROUPS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<Record<NavGroupId, boolean>>;
        if (parsed && typeof parsed === 'object') {
          setCollapsedGroups(parsed);
        }
      }
    } catch {
      /* ignore storage errors */
    }
  }, []);

  const handleToggleGroup = useCallback((groupId: NavGroupId) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      try {
        localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const proxy = useMemo(() => {
    if (typeof window === 'undefined') return { isProxied: false, basePath: '', machineId: null };
    return detectProxyInfo();
  }, []);

  // Strip basePath prefix from pathname for active-state detection
  const effectivePath = proxy.isProxied
    ? pathname.replace(proxy.basePath, '') || '/'
    : pathname || '/';

  return (
    <SidebarContent
      effectivePath={effectivePath}
      basePath={proxy.basePath}
      isWindows={isWindows}
      isExperiment={isExperiment}
      expanded={expanded}
      onToggleExpanded={onToggleExpanded}
      collapsedGroups={collapsedGroups}
      onToggleGroup={handleToggleGroup}
    />
  );
}
