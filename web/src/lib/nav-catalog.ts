/**
 * Pure, IO-free navigation and feature catalog shared by the grouped Sidebar
 * and the Overview Landing Page (`/`). Keeping one source of truth guarantees
 * consistent labels, icons, color accents, descriptions, and proxy-safe URLs.
 */

export type NavGroupId = 'core' | 'google' | 'claude' | 'ops' | 'others';

export type NavIconId =
  | 'home'
  | 'cpu'
  | 'plug-zap'
  | 'server'
  | 'boxes'
  | 'gemini'
  | 'list-checks'
  | 'antigravity'
  | 'colab'
  | 'claude'
  | 'layout-dashboard'
  | 'code2'
  | 'users'
  | 'target'
  | 'git-fork'
  | 'workflow'
  | 'bot'
  | 'folder-git2'
  | 'check-square'
  | 'search'
  | 'brain'
  | 'book-open'
  | 'book-text'
  | 'wand2'
  | 'list-todo'
  | 'database'
  | 'calendar-clock'
  | 'square-terminal'
  | 'activity'
  | 'scroll-text'
  | 'hard-drive'
  | 'mail'
  | 'whatsapp'
  | 'linkedin'
  | 'git-branch'
  | 'monitor'
  | 'container'
  | 'settings';

export type ComponentRuntimeState =
  | 'disabled'
  | 'stopped'
  | 'starting'
  | 'ready'
  | 'draining'
  | 'restarting'
  | 'rebuilding'
  | 'unhealthy';

export interface NavItemDef {
  href: string;
  label: string;
  iconId: NavIconId;
  shortDescription: string;
  groupId: NavGroupId;
  componentId?: string;
  linuxOnly?: boolean;
  experimentOnly?: boolean;
}

export interface NavGroupMeta {
  id: NavGroupId;
  label: string;
  shortLabel: string;
  description: string;
  accentVar: string;
  accentBg: string;
  badgeText?: string;
  items: NavItemDef[];
}

export interface ConnectorCardDef {
  id: string;
  label: string;
  href: string;
  iconId: NavIconId;
  componentId: string;
  mcpCategory: string;
  surface: string;
  description: string;
  defaultOff?: boolean;
}

export const NAV_GROUPS: NavGroupMeta[] = [
  {
    id: 'core',
    label: 'Core & Kernel',
    shortLabel: 'CORE',
    description: 'Minimal always-on kernel, Hub relay, MCP tool gateway, and fleet topology.',
    accentVar: 'var(--color-accent)',
    accentBg: 'rgba(232, 190, 100, 0.14)',
    items: [
      {
        href: '/',
        label: 'Overview',
        iconId: 'home',
        shortDescription: 'Architecture, Hub MCP flow & feature groups',
        groupId: 'core',
      },
      {
        href: '/components',
        label: 'Components',
        iconId: 'cpu',
        shortDescription: 'Kernel & on-demand optional component lifecycle',
        groupId: 'core',
        componentId: 'lm-kernel',
      },
      {
        href: '/mcp-tools',
        label: 'MCP & Hub',
        iconId: 'plug-zap',
        shortDescription: 'MCP tool registry, profiles & Hub connectors',
        groupId: 'core',
        componentId: 'lm-kernel',
      },
      {
        href: '/machines',
        label: 'Machines',
        iconId: 'server',
        shortDescription: 'Enrolled Windows & Linux fleet nodes',
        groupId: 'core',
        componentId: 'lm-kernel',
      },
      {
        href: '/clusters',
        label: 'Clusters',
        iconId: 'boxes',
        shortDescription: 'Fleet cluster partitioning & node placement',
        groupId: 'core',
        componentId: 'lm-kernel',
      },
    ],
  },
  {
    id: 'google',
    label: 'Google AI',
    shortLabel: 'GOOGLE',
    description: 'Primary engineering stack across Gemini Web/CLI/App, Antigravity, and Colab GPU/TPU.',
    accentVar: 'var(--color-status-blue)',
    accentBg: 'rgba(96, 165, 250, 0.14)',
    items: [
      {
        href: '/gemini',
        label: 'Gemini',
        iconId: 'gemini',
        shortDescription: 'Multi-account Gemini Web CDP, CLI & Desktop MCP',
        groupId: 'google',
        componentId: 'browser-bridges',
      },
      {
        href: '/gemini-tasks',
        label: 'Gemini Tasks',
        iconId: 'list-checks',
        shortDescription: 'Cross-Gemini & Antigravity active/pending task queue, DAG & scheduler',
        groupId: 'google',
        componentId: 'scheduler-mission',
      },
      {
        href: '/antigravity',
        label: 'Antigravity',
        iconId: 'antigravity',
        shortDescription: '5h/weekly quotas, remote machines & IDE/agy MCP',
        groupId: 'google',
        componentId: 'antigravity',
      },
      {
        href: '/colab',
        label: 'Colab',
        iconId: 'colab',
        shortDescription: 'Multi-account GPU/TPU runtimes, CCU & SSH tunnels',
        groupId: 'google',
        componentId: 'integrations',
      },
      {
        href: '/gemini-playbooks',
        label: 'Gemini Playbooks',
        iconId: 'scroll-text',
        shortDescription: 'Editable Gemini & Antigravity MCP bootstrap & guide playbooks',
        groupId: 'google',
        componentId: 'data-knowledge',
      },
    ],
  },
  {
    id: 'claude',
    label: 'Claude',
    shortLabel: 'CLAUDE',
    description: 'Optional Claude Code, CCR, Cowork, missions, memory, and session observability.',
    accentVar: 'var(--color-status-orange)',
    accentBg: 'rgba(251, 146, 60, 0.14)',
    badgeText: 'Optional',
    items: [
      {
        href: '/sessions',
        label: 'Claude Sessions',
        iconId: 'claude',
        shortDescription: 'Claude Code session transcripts, costs & DAGs',
        groupId: 'claude',
        componentId: 'sessions-claude',
      },
      {
        href: '/session-dashboard',
        label: 'Claude Session Dashboard',
        iconId: 'layout-dashboard',
        shortDescription: 'Multi-session live monitoring grid',
        groupId: 'claude',
        componentId: 'sessions-claude',
        experimentOnly: true,
      },
      {
        href: '/ccr',
        label: 'Claude Code (CCR)',
        iconId: 'code2',
        shortDescription: 'Bridge local Claude sessions to claude.ai/code',
        groupId: 'claude',
        componentId: 'sessions-claude',
      },
      {
        href: '/cowork',
        label: 'Claude Cowork',
        iconId: 'users',
        shortDescription: 'claude.ai Cowork chat & collaborative tasks',
        groupId: 'claude',
        componentId: 'browser-bridges',
      },
      {
        href: '/missions',
        label: 'Claude Missions',
        iconId: 'target',
        shortDescription: 'Fleet-elected autonomous mission autopilot',
        groupId: 'claude',
        componentId: 'scheduler-mission',
      },
      {
        href: '/mission-graph',
        label: 'Mission Graph',
        iconId: 'git-fork',
        shortDescription: 'Mission dependency & sub-task DAG',
        groupId: 'claude',
        componentId: 'scheduler-mission',
      },
      {
        href: '/mission-processes',
        label: 'Workflows',
        iconId: 'workflow',
        shortDescription: 'Mission workflow states & templates',
        groupId: 'claude',
        componentId: 'scheduler-mission',
      },
      {
        href: '/harness',
        label: 'Agent Harness',
        iconId: 'bot',
        shortDescription: 'Headless Claude, Qwen & OpenCode runs',
        groupId: 'claude',
        componentId: 'scheduler-mission',
      },
      {
        href: '/projects',
        label: 'Projects',
        iconId: 'folder-git2',
        shortDescription: 'Indexed Claude Code repositories & project settings',
        groupId: 'claude',
        componentId: 'sessions-claude',
      },
      {
        href: '/tasks',
        label: 'Tasks',
        iconId: 'check-square',
        shortDescription: 'Claude session task board & kanban tracker',
        groupId: 'claude',
        componentId: 'sessions-claude',
      },
      {
        href: '/search',
        label: 'Search',
        iconId: 'search',
        shortDescription: 'Full-text BM25/FTS5 Claude prompt & session search',
        groupId: 'claude',
        componentId: 'sessions-claude',
      },
      {
        href: '/memory',
        label: 'Claude Memory',
        iconId: 'brain',
        shortDescription: 'Cross-node Claude memory & rules sync',
        groupId: 'claude',
        componentId: 'data-knowledge',
      },
      {
        href: '/knowledge',
        label: 'Claude Knowledge',
        iconId: 'book-open',
        shortDescription: 'Extracted session knowledge base',
        groupId: 'claude',
        componentId: 'data-knowledge',
      },
      {
        href: '/skills',
        label: 'Claude Skills',
        iconId: 'wand2',
        shortDescription: 'Claude skills & slash-command analytics',
        groupId: 'claude',
        componentId: 'sessions-claude',
      },
      {
        href: '/assist-content',
        label: 'Claude Playbooks',
        iconId: 'book-text',
        shortDescription: 'Editable Claude MCP bootstrap & guide playbooks',
        groupId: 'claude',
        componentId: 'data-knowledge',
      },
    ],
  },
  {
    id: 'ops',
    label: 'Platform & Ops',
    shortLabel: 'OPS',
    description: 'Shared cross-AI backlog, datasets, job scheduling, host terminals, and resources.',
    accentVar: 'var(--color-status-cyan)',
    accentBg: 'rgba(34, 211, 238, 0.14)',
    items: [
      {
        href: '/backlog',
        label: 'Backlog',
        iconId: 'list-todo',
        shortDescription: 'Fleet-synced cross-AI backlog & dependency graph',
        groupId: 'ops',
        componentId: 'scheduler-mission',
      },
      {
        href: '/data',
        label: 'Data',
        iconId: 'database',
        shortDescription: 'Generic cache/vector/SQL datasets & backup bundles',
        groupId: 'ops',
        componentId: 'data-knowledge',
      },
      {
        href: '/scheduler',
        label: 'Scheduler',
        iconId: 'calendar-clock',
        shortDescription: 'Internal recurring cron & scheduled jobs',
        groupId: 'ops',
        componentId: 'scheduler-mission',
      },
      {
        href: '/terminal-dashboard',
        label: 'Terminals',
        iconId: 'square-terminal',
        shortDescription: 'Live web terminals (ttyd) & tmux panes',
        groupId: 'ops',
        componentId: 'terminal',
        linuxOnly: true,
      },
      {
        href: '/process-dashboard',
        label: 'Host Processes',
        iconId: 'activity',
        shortDescription: 'Active host agent processes & health',
        groupId: 'ops',
        componentId: 'terminal',
        linuxOnly: true,
      },
      {
        href: '/assist-resources',
        label: 'Resources',
        iconId: 'hard-drive',
        shortDescription: 'Local ~/.lm-assist files & diagnostic logs',
        groupId: 'ops',
        componentId: 'lm-kernel',
      },
    ],
  },
  {
    id: 'others',
    label: 'Connectors',
    shortLabel: 'EXT',
    description: 'Messaging, email, source-control, desktop GUI, and container/VM integrations.',
    accentVar: 'var(--color-status-green)',
    accentBg: 'rgba(74, 222, 128, 0.14)',
    items: [
      {
        href: '/gmail',
        label: 'Gmail',
        iconId: 'mail',
        shortDescription: 'Multi-account Gmail over Chrome CDP (default off)',
        groupId: 'others',
        componentId: 'integrations',
      },
    ],
  },
];

export const OTHER_CONNECTORS: ConnectorCardDef[] = [
  {
    id: 'gmail',
    label: 'Gmail',
    href: '/gmail',
    iconId: 'mail',
    componentId: 'integrations',
    mcpCategory: 'gmail',
    surface: 'Web UI + MCP',
    description: 'Multi-account Gmail over Chrome CDP with inbox triage, drafts, raw RFC822 reads, and per-account toggle.',
    defaultOff: true,
  },
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    href: '/mcp-tools',
    iconId: 'whatsapp',
    componentId: 'integrations',
    mcpCategory: 'whatsapp',
    surface: 'Hub API + MCP',
    description: 'Cloud API messaging relayed through the Hub with local chat cache, search, media, and outbound replies.',
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    href: '/mcp-tools',
    iconId: 'linkedin',
    componentId: 'integrations',
    mcpCategory: 'linkedin',
    surface: 'CDP + MCP',
    description: 'Authenticated Chrome CDP bridge for messages, feed, notifications, posts, articles, and outreach.',
  },
  {
    id: 'github',
    label: 'GitHub',
    href: '/mcp-tools',
    iconId: 'git-branch',
    componentId: 'integrations',
    mcpCategory: 'github',
    surface: 'REST / gh / git + MCP',
    description: 'Multi-account GitHub actions across REST API, gh CLI, and local git without exposing tokens.',
  },
  {
    id: 'desktop-gui',
    label: 'Desktop GUI & OCR',
    href: '/components',
    iconId: 'monitor',
    componentId: 'desktop-gui',
    mcpCategory: 'desktop',
    surface: 'Optional Component + MCP',
    description: 'Cross-platform X11/Win32 screenshots, OCR text search/click, window controls, clipboard, and input.',
  },
  {
    id: 'infra-virt',
    label: 'VMs & Containers',
    href: '/components',
    iconId: 'container',
    componentId: 'infra-virt',
    mcpCategory: 'vm',
    surface: 'Optional Component + MCP',
    description: 'Hyper-V/KVM virtual machine lifecycle and label-guarded Docker container management.',
  },
];

export interface VisibleNavOptions {
  isWindows: boolean;
  isExperiment: boolean;
}

/** Return nav groups with platform/experiment filters applied; drop empty groups. */
export function getVisibleNavGroups(opts: VisibleNavOptions): NavGroupMeta[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      if (item.linuxOnly && opts.isWindows) return false;
      if (item.experimentOnly && !opts.isExperiment) return false;
      return true;
    }),
  })).filter((group) => group.items.length > 0);
}

/** Exact match for `/`; prefix match for all other routes. */
export function isNavHrefActive(href: string, effectivePath: string): boolean {
  const normalized = effectivePath || '/';
  if (href === '/') {
    return normalized === '/';
  }
  return normalized === href || normalized.startsWith(`${href}/`);
}

/** Build a proxy-safe href respecting the hub web proxy basePath. */
export function buildNavHref(href: string, basePath: string): string {
  if (!basePath) return href;
  if (href === '/') return `${basePath}/`;
  return `${basePath}${href}`;
}

/** Build the public MCP connector URL for a hub domain and optional profile pin. */
export function buildMcpHubUrl(hubDomain: string, profile?: string): string {
  const domain = (hubDomain || 'langmart.ai').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const cleanProfile = profile?.trim();
  if (!cleanProfile) return `https://mcp.${domain}/mcp`;
  return `https://mcp.${domain}/mcp/${encodeURIComponent(cleanProfile)}`;
}

/** Map component runtime state to a consistent semantic status tone. */
export function componentStateTone(state?: string): 'green' | 'amber' | 'red' | 'blue' | 'grey' {
  switch (state) {
    case 'ready':
      return 'green';
    case 'starting':
    case 'restarting':
    case 'rebuilding':
    case 'draining':
      return 'amber';
    case 'unhealthy':
      return 'red';
    case 'stopped':
      return 'blue';
    case 'disabled':
    default:
      return 'grey';
  }
}
