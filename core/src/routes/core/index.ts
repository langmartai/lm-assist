/**
 * Core Routes (lm-assist)
 *
 * Routes for the assistant-relevant backend features only.
 */

import type { RouteHandler, RouteContext } from '../index';

// Import route factories (20 routes)
import { createHealthRoutes } from './health.routes';
import { createAuthTokensRoutes } from './auth-tokens.routes';
import { createSessionsRoutes } from './sessions.routes';
import { createSessionProjectsRoutes } from './session-projects.routes';
import { createTasksRoutes } from './tasks.routes';
import { createTaskStoreRoutes } from './task-store.routes';
import { createTtydRoutes } from './ttyd.routes';
import { createHubRoutes } from './hub.routes';
import { createTmuxRoutes } from './tmux.routes';
import { createClaudeCodeRoutes } from './claude-code.routes';
import { createClaudeAIRoutes } from './claude-ai.routes';
import { createGeminiWebRoutes } from './gemini-web.routes';
import { createKnowledgeRoutes } from './knowledge.routes';
import { createKnowledgeSettingsRoutes } from './knowledge-settings.routes';
import { createSessionSearchRoutes } from './session-search.routes';
import { createAssistResourcesRoutes } from './assist-resources.routes';
import { createShellConfigRoutes } from './shell-config.routes';
import { createPlansRoutes } from './plans.routes';
import { createSessionDagRoutes } from './session-dag.routes';
import { createContextRoutes } from './context.routes';
import { createVectorRoutes } from './vector.routes';
import { createAgentRoutes } from './agent.routes';
import { createHarnessRoutes } from './harness.routes';
import { createGithubRoutes } from './github.routes';
import { createColabRoutes } from './colab.routes';
import { createColabWebRoutes } from './colab-web.routes';
import { createMcpApiRoutes } from './mcp-api.routes';
import { createMcpToolsRoutes } from './mcp-tools.routes';
import { createMcpPluginsRoutes } from './mcp-plugins.routes';
import { createAssistContentRoutes } from './assist-content.routes';
import { createGeminiContentRoutes } from './gemini-content.routes';
import { createBacklogRoutes } from './backlog.routes';
import { createGeminiTasksRoutes } from './gemini-tasks.routes';
import { createNodeProfileRoutes } from './node-profile.routes';
import { createDevModeRoutes } from './dev-mode.routes';
import { createProjectSettingsRoutes } from './project-settings.routes';
import { createSkillRoutes } from './skills.routes';
import { createTerminalRoutes } from './terminal.routes';
import { createAnnotationRoutes } from './annotation.routes';
import { createMemoryRoutes } from './memory.routes';
import { createMemoryMapRoutes } from './memory-map.routes';
import { createMemoryAutoSyncRoutes } from './memory-autosync.routes';
import { createMemoryHarvestRoutes } from './memory-harvest.routes';
import { createMemoryProposalsRoutes } from './memory-proposals.routes';
import { createMemoryReconcileRoutes } from './memory-reconcile.routes';
import { createMemoryValidateRoutes } from './memory-validate.routes';
import { createMemorySyncRoutes } from './memory-sync.routes';
import { createMemoryFilesRoutes } from './memory-files.routes';
import { createRuleMapRoutes } from './rule-map.routes';
import { createRuleSyncRoutes } from './rule-sync.routes';
import { createRuleFilesRoutes } from './rule-files.routes';
import { createPeerRelayRoutes } from './peer-relay.routes';
import { createBrowserRoutes } from './browser.routes';
import { createCcrRoutes } from './ccr.routes';
import { createTerminalStdRoutes } from './terminal-std.routes';
import { createPortForwardRoutes } from './port-forward.routes';
import { createSessionMessagingRoutes } from './session-messaging.routes';
import { createTransportRoutes } from './transport.routes';
import { createFilePreviewRoutes } from './file-preview.routes';
import { createUiPagesRoutes } from './ui-pages.routes';
import { createRemoteControlRoutes } from './remote-control.routes';
import { createDataBundleRoutes } from './data-bundle.routes';
import { createDataRoutes } from './data.routes';
import { createSchedulerRoutes } from './scheduler.routes';
import { createWorkerRoutes } from './worker.routes';
import { createMissionRoutes } from './mission.routes';
import { createMonitorStallsRoutes } from './monitor-stalls.routes';
import { createNodeRoutes } from './node.routes';
import { createClusterRoutes } from './cluster.routes';
import { createFabricRoutes } from './fabric.routes';
import { createBusRoutes } from './bus.routes';
import { createFleetRoutes } from './fleet.routes';
import { createLifecycleRoutes } from './lifecycle.routes';
import { createWhatsappRoutes } from './whatsapp.routes';
import { createLinkedinRoutes } from './linkedin.routes';
import { createGmailRoutes } from './gmail.routes';
import { createDesktopRoutes } from './desktop.routes';
import { createBackupRoutes } from './backup.routes';
import { createElevatedRoutes } from './elevated.routes';
import { createVmRoutes } from './vm.routes';
import { createContainerRoutes } from './container.routes';
import { createAntigravitySessionsRoutes } from './antigravity-sessions.routes';
import { createAntigravityWebRoutes } from './antigravity-web.routes';
import { createWorkspaceRoutes } from './workspace.routes';
import { createCoworkRoutes } from './cowork.routes';
import { createMachineAccessRoutes } from './machine-access.routes';
import { createVoiceRoutes } from './voice.routes';

/**
 * Create all core routes
 */
export function createCoreRoutes(ctx: RouteContext): RouteHandler[] {
  return [
    ...createAgentRoutes(ctx),
    ...createHarnessRoutes(ctx),
    ...createGithubRoutes(ctx),
    ...createColabRoutes(ctx),
    ...createColabWebRoutes(ctx),
    ...createHealthRoutes(ctx),
    ...createAuthTokensRoutes(ctx),
    ...createSessionsRoutes(ctx),
    ...createSessionProjectsRoutes(ctx),
    ...createTasksRoutes(ctx),
    ...createTaskStoreRoutes(ctx),
    ...createTtydRoutes(ctx),
    ...createHubRoutes(ctx),
    ...createTmuxRoutes(ctx),
    ...createClaudeCodeRoutes(ctx),
    ...createClaudeAIRoutes(ctx),
    ...createGeminiWebRoutes(ctx),
    ...createKnowledgeRoutes(ctx),
    ...createKnowledgeSettingsRoutes(ctx),
    ...createSessionSearchRoutes(ctx),
    ...createAssistResourcesRoutes(ctx),
    ...createShellConfigRoutes(ctx),
    ...createPlansRoutes(ctx),
    ...createSessionDagRoutes(ctx),
    ...createContextRoutes(ctx),
    ...createVectorRoutes(ctx),
    ...createMcpApiRoutes(ctx),
    ...createMcpToolsRoutes(ctx),
    ...createMcpPluginsRoutes(ctx),
    ...createAssistContentRoutes(ctx),
    ...createGeminiContentRoutes(ctx),
    ...createBacklogRoutes(ctx),
    ...createGeminiTasksRoutes(ctx),
    ...createNodeProfileRoutes(),
    ...createDevModeRoutes(ctx),
    ...createProjectSettingsRoutes(ctx),
    ...createSkillRoutes(ctx),
    ...createTerminalRoutes(ctx),
    ...createAnnotationRoutes(ctx),
    ...createMemoryRoutes(ctx),
    ...createMemoryMapRoutes(ctx),
    ...createMemoryAutoSyncRoutes(ctx),
    ...createMemoryHarvestRoutes(ctx),
    ...createMemoryProposalsRoutes(ctx),
    ...createMemoryReconcileRoutes(ctx),
    ...createMemoryValidateRoutes(ctx),
    ...createMemorySyncRoutes(ctx),
    ...createMemoryFilesRoutes(ctx),
    ...createRuleFilesRoutes(ctx),
    ...createPeerRelayRoutes(ctx),
    ...createRuleMapRoutes(ctx),
    ...createRuleSyncRoutes(ctx),
    ...createBrowserRoutes(ctx),
    ...createCcrRoutes(ctx),
    ...createTerminalStdRoutes(ctx),
    ...createPortForwardRoutes(ctx),
    ...createSessionMessagingRoutes(ctx),
    ...createTransportRoutes(ctx),
    ...createFilePreviewRoutes(ctx),
    ...createUiPagesRoutes(ctx),
    ...createRemoteControlRoutes(ctx),
    // BEFORE the data routes — first match wins, and `/data/:dataset/fetch` would capture
    // POST /data/bundles/fetch.
    ...createDataBundleRoutes(ctx),
    ...createDataRoutes(ctx),
    ...createSchedulerRoutes(ctx),
    ...createWorkerRoutes(ctx),
    ...createMissionRoutes(ctx),
    ...createMonitorStallsRoutes(ctx),
    ...createNodeRoutes(ctx),
    ...createClusterRoutes(ctx),
    ...createFabricRoutes(ctx),
    ...createBusRoutes(ctx),
    ...createFleetRoutes(ctx),
    ...createLifecycleRoutes(ctx),
    ...createWhatsappRoutes(ctx),
    ...createLinkedinRoutes(ctx),
    ...createGmailRoutes(ctx),
    ...createDesktopRoutes(ctx),
    ...createBackupRoutes(ctx),
    ...createElevatedRoutes(ctx),
    ...createVmRoutes(ctx),
    ...createContainerRoutes(ctx),
    ...createAntigravitySessionsRoutes(ctx),
    ...createAntigravityWebRoutes(ctx),
    ...createWorkspaceRoutes(ctx),
    ...createCoworkRoutes(ctx),
    ...createMachineAccessRoutes(ctx),
    ...createVoiceRoutes(ctx),
  ];
}
