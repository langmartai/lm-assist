'use client';

import { AssistContentPage } from '@/components/assist-content/AssistContentPage';

export default function GeminiPlaybooksRoute() {
  return (
    <AssistContentPage
      apiBasePath="/gemini-content"
      title="Gemini Playbooks"
      subtitle="The Gemini & Antigravity MCP bootstrap, initialize & guide playbooks — override any unit fleet-wide, live, no deploy."
    />
  );
}
