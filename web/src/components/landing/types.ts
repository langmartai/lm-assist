import type { ComponentRuntimeState } from '@/lib/nav-catalog';

export interface LandingHealthInfo {
  status?: string;
  uptime?: number;
  version?: string;
  projectPath?: string;
}

export interface LandingComponentView {
  id: string;
  title: string;
  version?: string;
  description?: string;
  kind?: 'kernel-builtin' | 'service' | 'mcp-plugin' | 'web-ui';
  required: boolean;
  enabled: boolean;
  activation?: 'always-on' | 'on-demand' | 'manual';
  statefulness?: 'stateless' | 'stateful';
  platformSupported?: boolean;
  state: ComponentRuntimeState;
  provides?: {
    httpPrefixes?: string[];
    wsPrefixes?: string[];
    mcpToolCount?: number;
    uiTabs?: string[];
  };
}

export interface LandingProfileSummary {
  name: string;
  description?: string;
  tools: number;
  active?: boolean;
  unmatchedSelectors?: string[];
}

export interface LandingProfileStatus {
  active: string;
  profiles: LandingProfileSummary[];
}

export interface LandingIdeMcpStatus {
  installed: boolean;
  mode?: string;
  configPath?: string;
  cliInstalled?: boolean;
  appInstalled?: boolean;
  hubUrl?: string | null;
}

export interface LandingAccountSummary {
  total: number;
  enabled: number;
  defaultProfile?: string | null;
}

export interface LandingGeminiTasksSummary {
  total: number;
  running: number;
  waiting: number;
  ready: number;
  blocked: number;
  completed: number;
  failed: number;
}

export interface LandingSnapshot {
  health: LandingHealthInfo | null;
  components: LandingComponentView[];
  componentsAvailable: boolean;
  profileStatus: LandingProfileStatus | null;
  categoryCounts: Record<string, number>;
  totalMcpTools: number | null;
  antigravityMcp: LandingIdeMcpStatus | null;
  geminiCliMcp: LandingIdeMcpStatus | null;
  claudeCodeMcp: LandingIdeMcpStatus | null;
  geminiAccounts: LandingAccountSummary | null;
  gmailAccounts: LandingAccountSummary | null;
  geminiTasks?: LandingGeminiTasksSummary | null;
}
